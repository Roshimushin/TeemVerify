-- member_votes: one person has one ID in both chambers, and an unlisted member still shows.
begin;
insert into congress_members (person_id, lis_id, full_name, first_names, last_name, source_url)
values ('X000001', 'S901', 'Example Mover', '{Example}', 'Mover', 'https://example.com');
insert into roll_calls (id, chamber, congress, session, roll_number, vote_date, bill, bill_names, question, result,
                        yeas, nays, present, not_voting, source_url, source_sha256)
values ('00000000-0000-0000-0000-000000000231', 'house', 1, 1, 1, '2000-01-01', 'H R 0', '{Example Act}', 'On Passage', 'Passed',
        1, 1, 0, 0, 'https://example.com/h.xml', 'x'),
       ('00000000-0000-0000-0000-000000000232', 'senate', 1, 1, 1, '2000-02-01', 'H.R. 0', '{Example Act}', 'On Passage', 'Passed',
        0, 1, 0, 0, 'https://example.com/s.xml', 'x');
insert into roll_call_votes values
  ('00000000-0000-0000-0000-000000000231', 'X000001', 'Mover', 'X', 'AA', 'yea'),
  ('00000000-0000-0000-0000-000000000231', 'U000001', 'Unlisted', 'Y', 'BB', 'nay'),
  ('00000000-0000-0000-0000-000000000232', 'S901', 'Example Mover', 'X', 'AA', 'nay');
do $$ begin
  assert (select array_agg(chamber || ' ' || vote order by vote_date) from member_votes where person_id = 'X000001')
         = '{house yea,senate nay}', 'one person should have both chambers'' votes';
  assert (select count(*) = 1 and bool_and(name = 'Unlisted') from member_votes where person_id is null and congress = 1),
         'a member missing from the list should still show';
end $$;
-- A visitor's login reads nothing.
set local role anon;
do $$ begin
  begin
    perform 1 from member_votes;
    raise exception 'anon could read member votes';
  exception when insufficient_privilege then null;
  end;
end $$;
rollback;
