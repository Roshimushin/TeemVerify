-- Guard for stored facts (Build Queue, Dec 25, 2026). Safe to re-run. Changes no existing data.
--
-- What it stops:
--   * changing the tier of more than 10 existing blocks within an hour, in one statement or many
--   * deleting any block, or emptying the blocks or tier history tables
-- Saving new blocks and one-at-a-time corrections work as before.
--
-- To make a larger change that Becket has approved, open a transaction and name the approval:
--   begin;
--   set local teem.approved_change = 'Becket, Dec 25: move 40 imported blocks to Tier 3';
--   update blocks ...;
--   commit;
-- The approval ends with the transaction, and every change made under it is logged with that text.
-- Claude never sets it without Becket's yes to that exact change.
--
-- Limit: anyone with full database access could switch these triggers off. This protects against
-- mistakes, not against misuse.

create table if not exists tier_guard_log (
  id          bigint generated always as identity primary key,
  block_id    uuid not null,        -- no foreign key, so the record outlives a deleted block
  action      text not null check (action in ('tier_change', 'delete')),
  old_tier    smallint,
  new_tier    smallint,
  claim_text  text,
  approval    text,                 -- null for ordinary changes within the limit
  created_at  timestamptz not null default clock_timestamp()
);
create index if not exists tier_guard_log_recent_idx on tier_guard_log (action, created_at);
alter table tier_guard_log enable row level security;

-- The approval text for this transaction, or null.
create or replace function tier_guard_approval() returns text
language sql stable set search_path = ''
as $$ select nullif(btrim(current_setting('teem.approved_change', true)), '') $$;

create or replace function tier_guard_on_change() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  hourly_limit constant integer := 10;
  approval text := public.tier_guard_approval();
  recent integer;
begin
  if approval is null then
    -- One at a time, so two sessions can't both slip in under the limit.
    perform pg_advisory_xact_lock(hashtext('tier_guard'));
    select count(*) into recent from public.tier_guard_log g
     where g.action = 'tier_change' and g.approval is null
       and g.created_at > clock_timestamp() - interval '1 hour';
    if recent >= hourly_limit then
      raise exception 'tier guard: more than % tier changes within an hour needs Becket''s approval', hourly_limit
        using hint = 'Nothing in this transaction was saved. Ask Becket; see 012_tier_guard.sql.';
    end if;
  end if;
  insert into public.tier_guard_log (block_id, action, old_tier, new_tier, claim_text, approval)
  values (old.id, 'tier_change', old.tier, new.tier, old.claim_text, approval);
  return null;
end;
$$;

create or replace function tier_guard_on_delete() returns trigger
language plpgsql security definer set search_path = ''
as $$
declare
  approval text := public.tier_guard_approval();
begin
  if approval is null then
    raise exception 'tier guard: deleting stored facts needs Becket''s approval'
      using hint = 'Nothing in this transaction was saved. Ask Becket; see 012_tier_guard.sql.';
  end if;
  insert into public.tier_guard_log (block_id, action, old_tier, claim_text, approval)
  values (old.id, 'delete', old.tier, old.claim_text, approval);
  return old;
end;
$$;

create or replace function tier_guard_no_truncate() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'tier guard: % can''t be emptied', tg_table_name;
end;
$$;

drop trigger if exists tier_guard_change on blocks;
create trigger tier_guard_change after update on blocks
  for each row when (old.tier is distinct from new.tier) execute function tier_guard_on_change();

drop trigger if exists tier_guard_delete on blocks;
create trigger tier_guard_delete before delete on blocks
  for each row execute function tier_guard_on_delete();

drop trigger if exists tier_guard_truncate on blocks;
create trigger tier_guard_truncate before truncate on blocks
  for each statement execute function tier_guard_no_truncate();

drop trigger if exists tier_guard_truncate on tier_history;
create trigger tier_guard_truncate before truncate on tier_history
  for each statement execute function tier_guard_no_truncate();

-- The log is append-only too, or clearing it would reset the hourly count.
create or replace function tier_guard_log_append_only() returns trigger
language plpgsql set search_path = ''
as $$
begin
  raise exception 'tier_guard_log is append-only';
end;
$$;

drop trigger if exists tier_guard_log_append_only on tier_guard_log;
create trigger tier_guard_log_append_only before update or delete on tier_guard_log
  for each row execute function tier_guard_log_append_only();

drop trigger if exists tier_guard_truncate on tier_guard_log;
create trigger tier_guard_truncate before truncate on tier_guard_log
  for each statement execute function tier_guard_no_truncate();

-- Trigger functions aren't meant to be called from outside.
revoke execute on function tier_guard_on_change(), tier_guard_on_delete(), tier_guard_approval() from public;
