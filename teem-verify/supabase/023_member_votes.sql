-- How one member of Congress voted, across every roll call held. Verify gives these records to a
-- check; Vote can read the member_votes view as it is: a roll call is a Civic Decision, a member is a
-- Civic Actor, and each row links the two. Adds only. Safe to re-run.

-- The House's files name people by Bioguide ID and the Senate's by LIS ID. This gives each person one
-- ID, the Bioguide ID, in both chambers. Filled by scripts/members-to-sql.py.
create table if not exists congress_members (
  person_id   text primary key,        -- Bioguide ID
  lis_id      text unique,             -- the Senate's own ID, for anyone who has served there
  full_name   text not null,
  first_names text[] not null,         -- given name and nicknames, e.g. {Robert,Bobby}
  last_name   text not null,
  source_url  text not null,
  imported_at timestamptz not null default now()
);
alter table congress_members enable row level security;

-- What people call the bill, e.g. {Laken Riley Act}. The record itself gives only its number.
alter table roll_calls add column if not exists bill_names text[] not null default '{}';

-- One row per member per roll call. person_id is null when the member isn't in congress_members.
-- A missing row means "not in the records held", never "didn't vote": that is vote = 'not_voting'.
create or replace view member_votes with (security_invoker = true) as
select m.person_id, coalesce(m.full_name, v.member_name) as name, v.party, v.state, r.chamber, v.vote,
       r.vote_date, r.bill, r.bill_names, r.question, r.result, r.law,
       r.congress, r.session, r.roll_number, r.source_url, r.id as roll_call_id
  from roll_call_votes v
  join roll_calls r on r.id = v.roll_call_id
  left join congress_members m
    on case r.chamber when 'house' then m.person_id = v.member_id else m.lis_id = v.member_id end;

-- Server only, like the tables under it.
revoke all on congress_members, member_votes from anon, authenticated;
grant select on member_votes to service_role;
