-- Run by run.sh against a throwaway database.
begin;
insert into blocks (id, claim_text, tier) values ('00000000-0000-0000-0000-000000000171', 'Blind test claim.', 1);
insert into blind_reviews (id, block_id, claim_text, shown_claim, ai_tier, blinded, first_tier)
values ('00000000-0000-0000-0000-000000000172', '00000000-0000-0000-0000-000000000171', 'Blind test claim.', 'Shown.', 1, true, 2);
do $$
begin
  begin
    update blind_reviews set first_tier = 1 where id = '00000000-0000-0000-0000-000000000172';
    raise exception 'a first pick was rewritten' using errcode = 'TV001';
  exception when raise_exception then null; end;
  begin
    perform finish_blind_review('00000000-0000-0000-0000-000000000172', 1::smallint, ' ');
    raise exception 'a change was logged without a reason' using errcode = 'TV001';
  exception when check_violation then null; end;
  if (select status from blocks where id = '00000000-0000-0000-0000-000000000171') <> 'ai_draft' then
    raise exception 'a refused final pick still confirmed the claim' using errcode = 'TV001';
  end if;
  if finish_blind_review('00000000-0000-0000-0000-000000000172', 1::smallint, 'Read the record.') <> 'reviewed' then
    raise exception 'agreeing did not mark the claim reviewed' using errcode = 'TV001';
  end if;
  begin
    update blind_reviews set change_reason = 'Other' where id = '00000000-0000-0000-0000-000000000172';
    raise exception 'a finished review was rewritten' using errcode = 'TV001';
  exception when raise_exception then null; end;
end $$;
rollback;
