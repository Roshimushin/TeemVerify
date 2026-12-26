-- Audits made mostly of cause-and-effect claims (Build Queue, Dec 25, 2026). Safe to re-run.
-- Changes no existing data. In each ten: eight cause claims and two random text facts.
--
-- A text fact is still answered proves, disproves or neither. A cause claim is split into links, and
-- each link gets its own answer: does the evidence support it strongly, weakly or not at all?
-- The two kinds are never counted together. An audit still never changes a tier.
--
-- draw_audit (014) stays for a set of text facts only.

alter table audit_entries add column if not exists kind text not null default 'text';
alter table audit_entries drop constraint if exists audit_entries_kind_check;
alter table audit_entries add constraint audit_entries_kind_check check (kind in ('text', 'cause'));

-- Cause claims can have any tier (most are Tier 2). Text facts stay Tier 1 or Tier 4.
alter table audit_entries drop constraint if exists audit_entries_ai_tier_check;
alter table audit_entries add constraint audit_entries_ai_tier_check
  check (ai_tier in (1, 4) or (kind = 'cause' and ai_tier between 1 and 4));

-- A cause claim is answered link by link, never as a whole.
alter table audit_entries drop constraint if exists audit_entries_cause_by_link;
alter table audit_entries add constraint audit_entries_cause_by_link check (kind = 'text' or answer is null);

alter table audits add column if not exists cause_wanted integer;

create table if not exists audit_links (
  audit_id     uuid not null,
  position     integer not null,
  link         integer not null check (link >= 1),
  link_text    text not null,
  supports     text check (supports in ('strongly', 'weakly', 'not_at_all')),
  note         text,
  answered_at  timestamptz,
  primary key (audit_id, position, link),
  foreign key (audit_id, position) references audit_entries (audit_id, position) on delete cascade
);
alter table audit_links enable row level security;

-- Every researched fact of any tier that isn't in an audit yet. Whoever draws the audit reads these
-- and says which are cause claims. The tier is left out so it can't steer that.
create or replace view audit_candidates with (security_invoker = true) as
select b.id, b.claim_text
  from blocks b
 where exists (select 1 from tier_history h
                where h.block_id = b.id and h.new_tier = b.tier and h.actor in ('claude_code', 'model'))
   and not exists (select 1 from audit_entries e where e.block_id = b.id);

-- Draws a mixed audit. cause_ids is every waiting cause claim, not a selection: the picks are random.
-- Text facts fill the places cause claims can't. Required claims come on top of the size, so they
-- never take a random place.
create or replace function draw_mixed_audit(audit_size int, cause_ids uuid[], required_ids uuid[] default '{}')
returns uuid
language plpgsql
set search_path = public
as $$
declare
  wanted int := round(audit_size * 0.8);
  causes int;
  available int;
  new_id uuid;
begin
  if audit_size is null or audit_size < 1 then raise exception 'An audit needs at least 1 fact'; end if;
  cause_ids := coalesce(cause_ids, '{}');
  required_ids := coalesce(required_ids, '{}');
  lock table audit_entries in exclusive mode;
  if exists (select 1 from unnest(cause_ids) c where not exists (select 1 from audit_candidates a where a.id = c)) then
    raise exception 'Every cause claim must be a researched claim waiting for audit';
  end if;
  if exists (select 1 from unnest(required_ids) r
              where not exists (select 1 from audit_pool p where p.id = r and p.tier = 4)) then
    raise exception 'Every required claim must be a Tier 4 claim waiting for audit';
  end if;

  select least(wanted, count(distinct c)) into causes from unnest(cause_ids) c where c <> all (required_ids);
  select count(*) into available from audit_pool p where p.id <> all (cause_ids) and p.id <> all (required_ids);
  if available < audit_size - causes then
    raise exception 'Only % cause claims and % text facts are waiting for audit, too few for a set of %', causes, available, audit_size;
  end if;

  insert into audits (size_asked, cause_wanted) values (audit_size, wanted) returning id into new_id;
  insert into audit_entries (audit_id, position, block_id, required, kind, claim_text, ai_tier)
  select new_id, row_number() over (order by random()), b.id, picked.required,
         case when b.id = any (cause_ids) then 'cause' else 'text' end, b.claim_text, b.tier
    from (
      (select a.id, false as required from audit_candidates a
        where a.id = any (cause_ids) and a.id <> all (required_ids) order by random() limit causes)
      union all
      (select p.id, false from audit_pool p
        where p.id <> all (cause_ids) and p.id <> all (required_ids) order by random() limit audit_size - causes)
      union all
      (select distinct r, true from unnest(required_ids) r)
    ) picked join blocks b on b.id = picked.id;
  return new_id;
end;
$$;
