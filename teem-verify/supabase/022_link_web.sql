-- The web of facts: every link between two facts keeps a record of why it was made (Dec 27, 2026).
-- Safe to re-run. Changes no fact, tier or existing link.
--
-- link_decisions is the log: one line for each time two facts were compared, including the pairs that
-- were left unlinked. A line holds everything needed to judge the decision again later, by a person or
-- another AI: both claims as worded then, their tiers, the similarity score, the relation, the reason
-- in plain words, and which model decided under which version of the instructions.
-- block_links holds the web as it stands now. Every link points at the log line behind it.

-- 1. The log. Append-only, and without foreign keys, so it outlives any change to the facts.
create table if not exists link_decisions (
  id               uuid primary key default gen_random_uuid(),
  from_block_id    uuid not null,        -- the related fact
  to_block_id      uuid not null,        -- the fact it's shown on
  relation         text not null check (relation in
                     ('coi', 'supports', 'counters', 'context', 'same_event', 'not_enough', 'none')),
  reason           text not null check (btrim(reason) <> ''),
  from_text        text not null,
  to_text          text not null,
  from_tier        smallint not null,
  to_tier          smallint not null,
  similarity       real,                 -- closeness on the map: topic only, never evidence
  embedding_model  text,
  unsure           boolean not null default false, -- the judge said a careful person could disagree
  judge_model      text not null,        -- the AI model that decided, or 'unknown'
  judge_rules      text not null,        -- the version of the instructions it followed
  actor            text not null,        -- 'model' (server), 'claude_code' or 'becket'
  created_at       timestamptz not null default clock_timestamp(),
  check (from_block_id <> to_block_id)
);
create index if not exists link_decisions_pair_idx
  on link_decisions (least(from_block_id, to_block_id), greatest(from_block_id, to_block_id), created_at);
create index if not exists link_decisions_created_idx on link_decisions (created_at);
alter table link_decisions enable row level security;

create or replace function append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception '% is append-only', tg_table_name;
end;
$$;
drop trigger if exists link_decisions_append_only on link_decisions;
create trigger link_decisions_append_only before update or delete on link_decisions
  for each row execute function append_only();
drop trigger if exists link_decisions_no_truncate on link_decisions;
create trigger link_decisions_no_truncate before truncate on link_decisions
  for each statement execute function append_only();

-- 2. Links made before the log existed get a line too, which says how little was recorded.
alter table block_links drop constraint if exists block_links_relation_check;
-- not_enough: true, and easy to mistake for proof, but it doesn't establish the other claim.
alter table block_links add constraint block_links_relation_check
  check (relation in ('coi', 'supports', 'counters', 'context', 'same_event', 'not_enough'));
alter table block_links add column if not exists decision_id uuid references link_decisions (id);

do $$
declare
  l record;
  new_id uuid;
begin
  for l in
    select k.*, a.claim_text a_text, a.tier a_tier, b.claim_text b_text, b.tier b_tier
      from block_links k join blocks a on a.id = k.from_block_id join blocks b on b.id = k.to_block_id
     where k.decision_id is null
  loop
    insert into link_decisions (from_block_id, to_block_id, relation, reason, from_text, to_text,
                                from_tier, to_tier, judge_model, judge_rules, actor, created_at)
    values (l.from_block_id, l.to_block_id, l.relation,
            coalesce(nullif(btrim(l.note), ''), 'No reason was recorded: this link is older than the log.'),
            l.a_text, l.b_text, l.a_tier, l.b_tier, 'unknown', 'before the log', l.actor, l.created_at)
    returning id into new_id;
    update block_links set decision_id = new_id where id = l.id;
  end loop;
end $$;
-- From here on, no link can exist without a reason on record.
alter table block_links alter column decision_id set not null;

-- 3. The bar for a related fact: Tier 1 or 2, researched, and with a source of its own. An imported
--    fact-check is stored as Tier 2 before anyone has researched it, so its tier alone isn't enough.
--    This view is the only place the bar is set. It never changes a tier.
create or replace view citable_blocks with (security_invoker = true) as
select b.id, b.claim_text, b.tier, b.scope, b.embedding, b.embedding_model
  from blocks b
 where b.tier <= 2
   and exists (select 1 from tier_history h
                where h.block_id = b.id and h.new_tier = b.tier and h.actor in ('claude_code', 'model', 'becket'))
   and exists (select 1 from block_exhibits x join exhibits e on e.id = x.exhibit_id
                where x.block_id = b.id and e.source_type in ('primary', 'secondary'))
   and not exists (select 1 from audit_skips s where s.block_id = b.id);

-- 4. The only way to make a link: log the decision, then bring the web in line with it. The latest
--    decision about a pair wins, except that a link Becket confirmed stays until Becket changes it.
create or replace function record_link_decisions(decisions jsonb) returns integer
language plpgsql set search_path = public, extensions
as $$
declare
  d jsonb;
  a blocks;
  b blocks;
  new_id uuid;
  kind text;
  logged integer := 0;
begin
  perform pg_advisory_xact_lock(hashtext('link_decisions'));
  for d in select * from jsonb_array_elements(decisions) loop
    select * into strict a from blocks where id = (d->>'from_block_id')::uuid;
    select * into strict b from blocks where id = (d->>'to_block_id')::uuid;
    kind := d->>'relation';
    insert into link_decisions (from_block_id, to_block_id, relation, reason, from_text, to_text, from_tier,
                                to_tier, similarity, embedding_model, unsure, judge_model, judge_rules, actor)
    values (a.id, b.id, kind, d->>'reason', a.claim_text, b.claim_text, a.tier, b.tier,
            case when a.embedding_model = b.embedding_model then 1 - (a.embedding <=> b.embedding) end,
            case when a.embedding_model = b.embedding_model then a.embedding_model end,
            coalesce((d->>'unsure')::boolean, false), d->>'judge_model', d->>'judge_rules', d->>'actor')
    returning id into new_id;
    logged := logged + 1;

    -- Conflict of interest is a separate question from how two claims relate, so neither replaces the other.
    continue when exists (
      select 1 from block_links l
       where l.status = 'confirmed' and (l.relation = 'coi') = (kind = 'coi')
         and least(l.from_block_id, l.to_block_id) = least(a.id, b.id)
         and greatest(l.from_block_id, l.to_block_id) = greatest(a.id, b.id));
    delete from block_links l
     where l.status = 'proposed' and (l.relation = 'coi') = (kind = 'coi')
       and least(l.from_block_id, l.to_block_id) = least(a.id, b.id)
       and greatest(l.from_block_id, l.to_block_id) = greatest(a.id, b.id);
    if kind <> 'none' then
      insert into block_links (from_block_id, to_block_id, relation, note, actor, decision_id)
      values (a.id, b.id, kind, d->>'reason', d->>'actor', new_id);
    end if;
  end loop;
  return logged;
end;
$$;

-- 5. Pairs worth comparing: each fact with its nearest facts that clear the bar, and each fact that
--    clears the bar with its nearest facts of any kind. Weak facts are never compared with each
--    other, so adding many of them can't flood the web. A pair comes back if either is reworded.
create or replace function link_candidates(
  for_blocks      uuid[] default null,
  max_pairs       int default 20,
  neighbours      int default 4,
  match_threshold float default 0.85
)
returns table (a_id uuid, a_text text, a_scope text, a_citable boolean,
               b_id uuid, b_text text, b_scope text, b_citable boolean, similarity float)
language sql stable set search_path = public, extensions
as $$
  with near as (
    select c.id as c_id, o.id as o_id, 1 - (c.embedding <=> o.embedding) as s,
           row_number() over (partition by o.id order by c.embedding <=> o.embedding) as rank_for_o,
           row_number() over (partition by c.id order by c.embedding <=> o.embedding) as rank_for_c
      from citable_blocks c
      join blocks o on o.id <> c.id and o.embedding_model = c.embedding_model
     where not exists (select 1 from audit_skips k where k.block_id = o.id)
  ), pairs as (
    select distinct least(c_id, o_id) as a, greatest(c_id, o_id) as b, s
      from near
     where s >= match_threshold
       and ((rank_for_o <= neighbours and (for_blocks is null or o_id = any (for_blocks)))
         or (rank_for_c <= neighbours and (for_blocks is null or c_id = any (for_blocks))))
  )
  select a.id, a.claim_text, a.scope, exists (select 1 from citable_blocks c where c.id = a.id),
         b.id, b.claim_text, b.scope, exists (select 1 from citable_blocks c where c.id = b.id), p.s
    from pairs p join blocks a on a.id = p.a join blocks b on b.id = p.b
   where not exists (
     select 1 from link_decisions d
      where least(d.from_block_id, d.to_block_id) = p.a and greatest(d.from_block_id, d.to_block_id) = p.b
        and d.relation <> 'coi' and d.judge_model <> 'unknown'
        and array[d.from_text, d.to_text] @> array[a.claim_text, b.claim_text])
   order by p.s desc, a.id, b.id
   limit max_pairs;
$$;

-- 6. What a card shows: the related facts that clear the bar, with the reason for each link. Support,
--    counterpoints and shared events read the same from either side; the other kinds only point one way.
create or replace view related_facts with (security_invoker = true) as
select l.to_block_id as block_id, l.from_block_id as related_id, l.relation, l.status, l.note as reason,
       l.decision_id, d.judge_model, d.created_at as decided_at, d.similarity, c.claim_text, c.tier
  from block_links l join link_decisions d on d.id = l.decision_id join citable_blocks c on c.id = l.from_block_id
 where l.relation <> 'coi'
union all
select l.from_block_id, l.to_block_id, l.relation, l.status, l.note,
       l.decision_id, d.judge_model, d.created_at, d.similarity, c.claim_text, c.tier
  from block_links l join link_decisions d on d.id = l.decision_id join citable_blocks c on c.id = l.to_block_id
 where l.relation in ('counters', 'same_event');

-- 7. Second opinions, each given without seeing the first answer: a second model every week, and Becket
--    on the hardest ones. Every line says who judged, so other people's judgments can be added later.
create table if not exists link_checks (
  id               uuid primary key default gen_random_uuid(),
  decision_id      uuid not null references link_decisions (id),
  relation         text not null check (relation in
                     ('supports', 'counters', 'context', 'same_event', 'not_enough', 'none')),
  reason           text not null check (btrim(reason) <> ''),
  unsure           boolean not null default false,
  agrees           boolean not null,     -- the same relation, in the same direction
  checker_kind     text not null check (checker_kind in ('model', 'becket', 'expert', 'crowd')),
  checker          text not null,        -- the model's id, or who the person is
  checker_company  text,                 -- models only
  same_company     boolean,              -- models only. true: shares its maker, and probably its blind spots
  checked_at       timestamptz not null default clock_timestamp(),
  unique (decision_id, checker),
  check ((checker_kind = 'model') = (checker_company is not null and same_company is not null))
);
alter table link_checks enable row level security;
drop trigger if exists link_checks_append_only on link_checks;
create trigger link_checks_append_only before update or delete on link_checks
  for each row execute function append_only();
drop trigger if exists link_checks_no_truncate on link_checks;
create trigger link_checks_no_truncate before truncate on link_checks
  for each statement execute function append_only();

-- Random links, plus a few pairs that were left unlinked, so the checker can't assume that every
-- pair is linked and a wrongly dropped counterpoint can be caught too. Mixed, with no answers shown.
create or replace function draw_link_checks(links int default 10, left_out int default 2)
returns table (decision_id uuid, a_text text, b_text text)
language sql volatile set search_path = public
as $$
  with pool as (
    select d.*, exists (select 1 from block_links l where l.decision_id = d.id) as linked
      from link_decisions d
     where d.relation <> 'coi' and d.judge_model <> 'unknown'
       and not exists (select 1 from link_checks k where k.decision_id = d.id and k.checker_kind = 'model')
  ), picked as (
    (select * from pool where linked order by random() limit links)
    union all
    (select * from pool where relation = 'none' order by random() limit left_out)
  )
  select id, from_text, to_text from picked order by random();
$$;

-- The hardest links, for a person: where two models disagreed or either one was unsure. A disagreement
-- about whether a claim is supported or countered comes first. A couple that both models were sure
-- about are mixed in, to catch the errors they share.
create or replace function draw_hard_links(hard int default 6, agreed int default 2)
returns table (decision_id uuid, a_text text, b_text text)
language sql volatile set search_path = public
as $$
  with pool as (
    select d.id, d.from_text, d.to_text,
           bool_or(not k.agrees) as disagreed,
           bool_or(d.unsure or k.unsure) as unsure,
           bool_or(not k.agrees and (d.relation = 'counters') <> (k.relation = 'counters')
                   or not k.agrees and (d.relation = 'supports') <> (k.relation = 'supports')) as matters
      from link_decisions d join link_checks k on k.decision_id = d.id and k.checker_kind = 'model'
     where not exists (select 1 from link_checks p where p.decision_id = d.id and p.checker_kind <> 'model')
     group by d.id
  ), picked as (
    (select * from pool where disagreed or unsure order by matters desc, disagreed desc, random() limit hard)
    union all
    (select * from pool where not disagreed and not unsure order by random() limit agreed)
  )
  select id, from_text, to_text from picked order by random();
$$;

-- "direction" is which claim the checker says is the related fact: 'a_to_b' or 'b_to_a'.
create or replace function record_link_checks(checks jsonb, kind text, who text, company text default null) returns integer
language plpgsql set search_path = public
as $$
declare
  c jsonb;
  d link_decisions;
  saved integer := 0;
begin
  for c in select * from jsonb_array_elements(checks) loop
    select * into strict d from link_decisions where id = (c->>'decision_id')::uuid;
    insert into link_checks (decision_id, relation, reason, unsure, agrees, checker_kind, checker, checker_company, same_company)
    values (d.id, c->>'relation', c->>'reason', coalesce((c->>'unsure')::boolean, false),
            c->>'relation' = d.relation
              and (d.relation in ('counters', 'same_event', 'none') or c->>'direction' = 'a_to_b'),
            kind, who, company, lower(company) = 'anthropic');
    saved := saved + 1;
  end loop;
  return saved;
end;
$$;

revoke execute on function record_link_decisions(jsonb), link_candidates(uuid[], int, int, float),
  draw_link_checks(int, int), draw_hard_links(int, int), record_link_checks(jsonb, text, text, text) from public, anon, authenticated;
grant execute on function record_link_decisions(jsonb), link_candidates(uuid[], int, int, float),
  draw_link_checks(int, int), draw_hard_links(int, int), record_link_checks(jsonb, text, text, text) to service_role;

-- Both paid steps count toward the same daily cap as everything else.
alter table api_spend drop constraint if exists api_spend_purpose_check;
alter table api_spend add constraint api_spend_purpose_check
  check (purpose in ('compare', 'check', 'triage', 'image', 'recheck', 'exhibit', 'blind', 'link', 'link_check'));
