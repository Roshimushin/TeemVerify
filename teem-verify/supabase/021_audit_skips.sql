-- Claims that audits skip, such as leftovers from early testing (Build Queue, Dec 26, 2026).
-- Changes nothing in blocks. To put a claim back in audits, delete its row here.
-- Safe to re-run: the first claims are added only when the table is new, so a claim that was taken
-- off the list stays off.

do $$
begin
  if to_regclass('public.audit_skips') is not null then return; end if;

  create table public.audit_skips (
    block_id    uuid primary key references public.blocks (id) on delete cascade,
    reason      text not null check (btrim(reason) <> ''),
    skipped_on  date not null default current_date
  );
  alter table public.audit_skips enable row level security;

  insert into public.audit_skips (block_id, reason)
  select b.id, 'Leftover from early testing'
    from public.blocks b
   where b.id in (
     'ff663d2c-91ce-4f96-928e-75511a29ac24', -- The Eiffel Tower is located in Paris, France.
     '52bdfc0f-cbea-4c5b-a4e2-22e232354bba', -- The Eiffel Tower is not located in Paris.
     'ea490812-8ed0-44a5-add5-20617bf4e7af', -- The Eiffel Tower is 330 meters tall, including its antennas.
     '9d854fea-aff2-4487-b491-13a519c7ed71', -- Paris is the capital of France.
     'c5271417-683d-4e66-aa41-b46b6df6197d', -- Berlin is the capital of France.
     '7374a3ec-728f-4048-9258-6dea6553bc5a', -- In 2023, an unnamed city council voted 7-2 to approve a new stadium.
     'cd80e1cc-9892-4c9d-80f2-42d1298bdc80'  -- The writer's mayor spent 40 million dollars on a bridge.
   );
end $$;

-- Every audit list and draw reads one of these two views, so skipping here covers them all.
-- They are the views from 014 and 020 with the last line added.
create or replace view audit_pool with (security_invoker = true) as
select b.id, b.claim_text, b.tier
  from blocks b
 where b.tier in (1, 4)
   and exists (select 1 from tier_history h
                where h.block_id = b.id and h.new_tier = b.tier and h.actor in ('claude_code', 'model'))
   and not exists (select 1 from audit_entries e where e.block_id = b.id)
   and not exists (select 1 from audit_skips s where s.block_id = b.id);

create or replace view audit_candidates with (security_invoker = true) as
select b.id, b.claim_text
  from blocks b
 where exists (select 1 from tier_history h
                where h.block_id = b.id and h.new_tier = b.tier and h.actor in ('claude_code', 'model'))
   and not exists (select 1 from audit_entries e where e.block_id = b.id)
   and not exists (select 1 from audit_skips s where s.block_id = b.id);
