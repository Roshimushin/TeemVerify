-- Recorded votes in Congress, member by member (Foundation Set, first slice: Public Law 119-21).
-- Imported by scripts/roll-calls-to-sql.py from the House Clerk's and the Senate's own files, so no
-- vote is typed or summarized by an AI. Adds tables only. Safe to re-run.

create table if not exists roll_calls (
  id            uuid primary key default gen_random_uuid(),
  chamber       text not null check (chamber in ('house', 'senate')),
  congress      integer not null,
  session       integer not null check (session in (1, 2)),
  roll_number   integer not null,
  vote_date     date not null,
  bill          text not null,       -- as the record names it, e.g. "H R 1"
  question      text not null,       -- what was voted on, e.g. "On Passage"
  result        text not null,
  -- The record's own totals. "yea" covers Aye, "nay" covers No.
  yeas          integer not null,
  nays          integer not null,
  present       integer not null,
  not_voting    integer not null,
  tie_breaker   text,                -- Senate only: who broke a tie, and how
  law           text,                -- e.g. "Public Law 119-21", when the bill became one
  source_url    text not null,
  source_sha256 text not null,       -- fingerprint of the file the votes were read from
  imported_at   timestamptz not null default now(),
  unique (chamber, congress, session, roll_number)
);

create table if not exists roll_call_votes (
  roll_call_id  uuid not null references roll_calls (id) on delete cascade,
  -- The chamber's own ID: Bioguide for the House, LIS for the Senate.
  member_id     text not null,
  member_name   text not null,
  party         text not null,
  state         text not null,
  vote          text not null check (vote in ('yea', 'nay', 'present', 'not_voting')),
  primary key (roll_call_id, member_id)
);
create index if not exists roll_call_votes_member_idx on roll_call_votes (member_id);

-- Each stored vote beside the record's own totals; ok is false if any member is missing or miscounted.
create or replace view roll_call_check with (security_invoker = true) as
select r.id, r.chamber, r.congress, r.session, r.roll_number,
       count(v.member_id) as members,
       count(*) filter (where v.vote = 'yea') = r.yeas
         and count(*) filter (where v.vote = 'nay') = r.nays
         and count(*) filter (where v.vote = 'present') = r.present
         and count(*) filter (where v.vote = 'not_voting') = r.not_voting as ok
  from roll_calls r left join roll_call_votes v on v.roll_call_id = r.id
 group by r.id;

-- Claims researched for a chosen subject rather than seen on a page. The entry's reach records how
-- each claim was found.
alter table claim_queue drop constraint if exists claim_queue_stream_check;
alter table claim_queue add constraint claim_queue_stream_check
  check (stream in ('page', 'fact_checker_seed', 'trending', 'foundation'));

-- Same as the other tables: only the Edge Function (service role) reads and writes.
alter table roll_calls      enable row level security;
alter table roll_call_votes enable row level security;
