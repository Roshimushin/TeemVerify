-- Becket's audit of researched facts (Build Queue, Dec 24, 2026). Safe to re-run.
-- An audit never changes a tier or a rule: a mismatch goes to review.

create table if not exists audits (
  id          uuid primary key default gen_random_uuid(),
  size_asked  integer not null,
  notion_url  text,
  created_at  timestamptz not null default now()
);

create table if not exists audit_entries (
  audit_id     uuid not null references audits (id) on delete cascade,
  position     integer not null,
  block_id     uuid not null references blocks (id) on delete cascade,
  -- Refuted claims about named people are always audited. They aren't a random pick, so they're
  -- reported apart from the error rate.
  required     boolean not null default false,
  -- The wording and tier when the audit was drawn, in case the block changes later.
  claim_text   text not null,
  ai_tier      smallint not null check (ai_tier in (1, 4)),
  answer       text check (answer in ('proves', 'disproves', 'neither')),
  note         text,
  answered_at  timestamptz,
  primary key (audit_id, block_id),
  unique (audit_id, position)
);
alter table audits        enable row level security;
alter table audit_entries enable row level security;

alter table review_items drop constraint if exists review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('tier_mismatch', 'possible_duplicate', 'audit_mismatch'));

-- Tier 1 and Tier 4 facts that research put there, not yet in any audit.
create or replace view audit_pool with (security_invoker = true) as
select b.id, b.claim_text, b.tier
  from blocks b
 where b.tier in (1, 4)
   and exists (select 1 from tier_history h
                where h.block_id = b.id and h.new_tier = b.tier and h.actor in ('claude_code', 'model'))
   and not exists (select 1 from audit_entries e where e.block_id = b.id);

-- Draws an audit: every required claim, then random picks up to the size. Refuses if there
-- aren't enough facts. The order is shuffled so nothing hints at a tier.
create or replace function draw_audit(audit_size int, required_ids uuid[] default '{}')
returns uuid
language plpgsql
set search_path = public
as $$
declare
  available int;
  new_id uuid;
begin
  if audit_size < 1 then raise exception 'An audit needs at least 1 fact'; end if;
  lock table audit_entries in exclusive mode;
  if exists (select 1 from unnest(required_ids) r
              where not exists (select 1 from audit_pool p where p.id = r and p.tier = 4)) then
    raise exception 'Every required claim must be a Tier 4 claim waiting for audit';
  end if;
  select count(*) into available from audit_pool;
  if available < audit_size then
    raise exception 'Only % researched Tier 1 and Tier 4 facts are waiting for audit, fewer than the % asked for', available, audit_size;
  end if;
  insert into audits (size_asked) values (audit_size) returning id into new_id;
  insert into audit_entries (audit_id, position, block_id, required, claim_text, ai_tier)
  select new_id, row_number() over (order by random()), picked.id, picked.required, picked.claim_text, picked.tier
    from (
      select id, claim_text, tier, id = any (required_ids) as required
        from audit_pool
       order by (id = any (required_ids)) desc, random()
       limit greatest(audit_size, coalesce(array_length(required_ids, 1), 0))
    ) picked;
  return new_id;
end;
$$;
