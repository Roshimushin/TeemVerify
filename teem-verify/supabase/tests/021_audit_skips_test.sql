-- Claims on the skip list stay out of every audit list and draw, and come back when taken off it.
begin;
-- Two of the test claims from the script, one from each audit list, saved as research would.
insert into blocks (id, claim_text, tier) values
  ('c5271417-683d-4e66-aa41-b46b6df6197d', 'Berlin is the capital of France.', 4),
  ('cd80e1cc-9892-4c9d-80f2-42d1298bdc80', 'The writer''s mayor spent 40 million dollars on a bridge.', 3);
insert into tier_history (block_id, new_tier, actor) values
  ('c5271417-683d-4e66-aa41-b46b6df6197d', 4, 'model'),
  ('cd80e1cc-9892-4c9d-80f2-42d1298bdc80', 3, 'model');
-- Then the script's first run, which is when it fills the list.
drop table audit_skips cascade;
\ir ../021_audit_skips.sql

do $$
declare
  berlin constant uuid := 'c5271417-683d-4e66-aa41-b46b6df6197d';
  mayor  constant uuid := 'cd80e1cc-9892-4c9d-80f2-42d1298bdc80';
  other  constant uuid := '00000000-0000-0000-0000-000000000021';
  drawn  uuid;
begin
  assert (select count(*) from audit_skips where block_id in (berlin, mayor) and reason <> '' and skipped_on is not null) = 2,
    'the test claims should be on the list, with a reason and a date';
  assert (select count(*) from blocks where (id, tier) in ((berlin, 4), (mayor, 3))) = 2, 'the claims themselves stay';

  insert into blocks (id, claim_text, tier) values (other, 't21 other', 4);
  insert into tier_history (block_id, new_tier, actor) values (other, 4, 'model');
  assert exists (select 1 from audit_pool where id = other), 'other claims still wait for audit';
  assert not exists (select 1 from audit_pool where id in (berlin, mayor)), 'the pool should skip them';
  assert not exists (select 1 from audit_candidates where id in (berlin, mayor)), 'the candidates should skip them';

  begin
    perform draw_mixed_audit(1, array[mayor]);
    raise exception 'a skipped cause claim was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Every cause claim%' then raise; end if;
  end;
  begin
    perform draw_mixed_audit(1, '{}', array[berlin]);
    raise exception 'a skipped required claim was accepted';
  exception when raise_exception then
    if sqlerrm not like 'Every required claim%' then raise; end if;
  end;

  -- Taking them off the list puts them back.
  delete from audit_skips where block_id in (berlin, mayor);
  assert (select count(*) from audit_pool where id = berlin) = 1, 'a Tier 4 claim should be back in the pool';
  assert (select count(*) from audit_candidates where id in (berlin, mayor)) = 2, 'both should be back in the candidates';

  -- On the list again, a draw of everything that waits leaves them out.
  insert into audit_skips (block_id, reason) values (berlin, 'test'), (mayor, 'test');
  drawn := draw_audit((select count(*)::int from audit_pool));
  assert exists (select 1 from audit_entries where audit_id = drawn and block_id = other), 'the draw should take the rest';
  assert not exists (select 1 from audit_entries where audit_id = drawn and block_id in (berlin, mayor)), 'the draw should skip them';
end $$;

-- Running the script again must not put back a claim that was taken off the list.
delete from audit_skips where block_id = 'c5271417-683d-4e66-aa41-b46b6df6197d';
\ir ../021_audit_skips.sql
do $$ begin
  assert not exists (select 1 from audit_skips where block_id = 'c5271417-683d-4e66-aa41-b46b6df6197d'), 'a re-run should not re-add it';
end $$;
rollback;
