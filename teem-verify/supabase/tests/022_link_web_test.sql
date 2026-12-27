begin;
do $$
declare
  old_from constant uuid := '00000000-0000-0000-0000-000000002201';
  old_to   constant uuid := '00000000-0000-0000-0000-000000002202';
  ids uuid[];
  src uuid;
  answer jsonb;
  function_result integer;
begin
  -- Older links are in the log once, and say that no reason was kept.
  assert (select count(*) from link_decisions where from_block_id = old_from) = 1, 'one line per older link';
  assert (select d.reason like 'No reason was recorded%' and d.judge_model = 'unknown' and d.from_tier = 2 and d.to_text = 'old link to'
            from block_links l join link_decisions d on d.id = l.decision_id where l.from_block_id = old_from), 'the line is honest';
  begin
    insert into block_links (from_block_id, to_block_id, relation) values (old_to, old_from, 'context');
    raise exception 'a link was saved with no reason on record';
  exception when not_null_violation then null;
  end;
  begin
    update link_decisions set reason = 'changed';
    raise exception 'the log was changed';
  exception when raise_exception then assert sqlerrm like '%append-only', sqlerrm;
  end;

  -- 1 and 2: Tier 1 and 2, researched and sourced. 3: Tier 3. 4: an imported Tier 2 nobody researched.
  -- 5: Tier 2 with no source.
  insert into exhibits (source_url, source_type) values ('https://web.gov/1', 'primary') returning id into src;
  with b as (
    insert into blocks (claim_text, tier, embedding, embedding_model)
    select 'web ' || n, tier, ('[' || n || ',100' || repeat(',0', 382) || ']')::extensions.vector, 'web-test'
      from (values (1, 1), (2, 2), (3, 3), (4, 2), (5, 2)) v(n, tier) returning id, claim_text)
  select array_agg(id order by claim_text) into ids from b;
  insert into tier_history (block_id, new_tier, actor)
    select b.id, b.tier, case b.claim_text when 'web 4' then 'seed_import' else 'claude_code' end from blocks b where b.id = any (ids);
  insert into block_exhibits (block_id, exhibit_id) select unnest(ids[1:4]), src;
  assert (select array_agg(id order by claim_text) from citable_blocks where id = any (ids)) = ids[1:2], 'only 1 and 2 clear the bar';

  -- Weak facts are compared with credible ones, never with each other.
  assert (select count(*) from link_candidates(ids, 100)) = 7, 'every pair with a credible fact in it';
  assert not exists (select 1 from link_candidates(ids, 100) where not a_citable and not b_citable), 'no weak pairs';

  -- The latest decision wins, and "none" takes the link away but leaves the log.
  function_result := record_link_decisions(jsonb_build_array(
    jsonb_build_object('from_block_id', ids[1], 'to_block_id', ids[3], 'relation', 'supports', 'reason', 'first', 'judge_model', 'm', 'judge_rules', 'v', 'actor', 'model'),
    jsonb_build_object('from_block_id', ids[3], 'to_block_id', ids[1], 'relation', 'counters', 'reason', 'second', 'judge_model', 'm', 'judge_rules', 'v', 'actor', 'model'),
    jsonb_build_object('from_block_id', ids[1], 'to_block_id', ids[2], 'relation', 'none', 'reason', 'apart', 'judge_model', 'm', 'judge_rules', 'v', 'actor', 'model')));
  assert function_result = 3, 'three lines';
  assert (select array_agg(relation) from block_links where from_block_id = any (ids)) = array['counters'], 'one link is left';
  assert (select count(*) from link_candidates(ids, 100)) = 5, 'a decided pair is not compared again';
  -- A counterpoint reads from both sides, but only the credible fact is shown.
  assert (select array_agg(related_id) from related_facts where block_id = ids[3]) = array[ids[1]], 'shown on the weak claim';
  assert not exists (select 1 from related_facts where block_id = ids[1]), 'the weak claim is not shown as a counterpoint';
  -- A tier that falls below the bar takes the fact out of view at once.
  set local teem.approved_change = 'test';
  update blocks set tier = 3 where id = ids[1];
  assert not exists (select 1 from related_facts where block_id = ids[3]), 'a demoted fact is no longer shown';

  -- Confirmed links stand; the disagreement is still logged.
  update block_links set status = 'confirmed', confirmed_by = 'becket' where from_block_id = ids[3];
  perform record_link_decisions(jsonb_build_array(jsonb_build_object('from_block_id', ids[1], 'to_block_id', ids[3],
    'relation', 'none', 'reason', 'third', 'judge_model', 'm', 'judge_rules', 'v', 'actor', 'model')));
  assert (select relation || status from block_links where from_block_id = ids[3]) = 'countersconfirmed', 'a confirmed link stays';
  assert (select count(*) from link_decisions where ids[3] in (from_block_id, to_block_id)) = 3, 'three lines on the pair';

  -- The weekly check draws linked and left-out pairs, and never an older link with no reason.
  assert (select count(*) from draw_link_checks(10, 2) k join link_decisions d on d.id = k.decision_id where d.judge_model = 'unknown') = 0, 'no older links';
  select jsonb_agg(jsonb_build_object('decision_id', d.id, 'relation', 'counters', 'direction', 'b_to_a', 'reason', 'r'))
    into answer from link_decisions d where d.reason in ('second', 'apart');
  perform record_link_checks(answer, 'model', 'other-model', 'OtherCo');
  assert (select k.agrees and not k.same_company from link_checks k join link_decisions d on d.id = k.decision_id where d.reason = 'second'), 'order does not matter for a counterpoint';
  assert (select not k.agrees from link_checks k join link_decisions d on d.id = k.decision_id where d.reason = 'apart'), 'a disagreement is recorded';

  -- A person gets the disagreement and one the models agreed on, each only until it's judged.
  assert (select count(*) from draw_hard_links(5, 0)) = 1 and (select count(*) from draw_hard_links(5, 5)) = 2, 'one hard, one agreed';
  select jsonb_agg(jsonb_build_object('decision_id', h.decision_id, 'relation', 'none', 'reason', 'r')) into answer from draw_hard_links(5, 0) h;
  perform record_link_checks(answer, 'becket', 'Becket');
  assert (select agrees and same_company is null from link_checks where checker_kind = 'becket'), 'who judged is on record';
  assert (select count(*) from draw_hard_links(5, 0)) = 0, 'not asked twice';
end $$;
rollback;
