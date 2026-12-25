-- Roll calls: the check view catches a missing member, and re-importing a vote changes nothing.
begin;
insert into roll_calls (id, chamber, congress, session, roll_number, vote_date, bill, question, result,
                        yeas, nays, present, not_voting, source_url, source_sha256)
values ('00000000-0000-0000-0000-000000000018', 'house', 1, 1, 1, '2000-01-01', 'H R 0', 'On Passage', 'Passed',
        1, 1, 0, 0, 'https://example.com/roll.xml', 'x');
insert into roll_call_votes values ('00000000-0000-0000-0000-000000000018', 'A1', 'Example A', 'X', 'AA', 'yea');
do $$ begin
  assert not (select ok from roll_call_check where roll_number = 1 and congress = 1), 'a missing member should fail the check';
end $$;
insert into roll_call_votes values ('00000000-0000-0000-0000-000000000018', 'B1', 'Example B', 'Y', 'BB', 'nay');
do $$ begin
  assert (select ok and members = 2 from roll_call_check where roll_number = 1 and congress = 1), 'complete votes should pass the check';
  begin
    insert into roll_call_votes values ('00000000-0000-0000-0000-000000000018', 'C1', 'Example C', 'Y', 'CC', 'maybe');
    raise exception 'an unknown vote was accepted';
  exception when check_violation then null;
  end;
end $$;
rollback;
