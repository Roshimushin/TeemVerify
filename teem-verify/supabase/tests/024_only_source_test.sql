-- A flagged fact can be saved below Tier 1, and can't be saved as or moved to Tier 1.
begin;
-- The tier guard's own test has used up its hourly limit.
set local teem.approved_change = 'test database';
do $$
declare
  flag constant jsonb := '{"only_source": {"kind": "involved", "name": "Rivertown police", "role": "policed the march"}}';
  src constant jsonb := '[{"url": "https://r.gov/1", "location": "p. 1", "source_type": "primary"}]';
  b uuid;
begin
  b := save_block(jsonb_build_object('claim_text', '29 officers were hurt.', 'tier', 3, 'context', flag), src);
  begin
    update blocks set tier = 1 where id = b;
    raise exception 'a flagged fact moved to Tier 1';
  exception when check_violation then null; end;
  begin
    perform save_block(jsonb_build_object('claim_text', '30 officers were hurt.', 'tier', 1, 'context', flag), src);
    raise exception 'a flagged fact was saved as Tier 1';
  exception when check_violation then null; end;
  -- Taking the flag off and raising the tier together is fine. So is other context on a Tier 1.
  update blocks set tier = 1, context = '{"views": []}' where id = b;
end $$;
rollback;
