-- Blind first review (Build Queue, Dec 23, 2026; approved by Becket Dec 25, 2026). Safe to re-run.
-- Becket picks a tier before seeing the speaker, party, outlet or the AI's tier; then all of it is
-- shown and the final pick is logged. Nothing here changes a tier: a disagreement goes to review.

-- A claim with its names taken out, prepared once and redone if the claim or its reason changes.
create table if not exists blind_versions (
  block_id          uuid primary key references blocks (id) on delete cascade,
  -- What it was made from, to tell when it's out of date.
  claim_text        text not null,
  reason            text,
  -- Which claims get a blind review is decided in blind.ts (BLIND_TOPICS), so it can be widened
  -- without preparing anything again.
  topic             text not null check (topic in ('politics', 'public_figure', 'other')),
  can_blind         boolean not null,
  why_not           text,
  blinded_claim     text not null,
  blinded_evidence  text not null,
  queued_at         timestamptz, -- Becket pressed Confirm on its card, so it comes up first
  created_at        timestamptz not null default now(),
  check (can_blind or why_not is not null)
);

-- The log: first pick, final pick, and why it changed.
create table if not exists blind_reviews (
  id                  uuid primary key default gen_random_uuid(),
  block_id            uuid not null references blocks (id) on delete cascade,
  -- The claim, what Becket was shown, and the AI's tier, in case the block changes later.
  claim_text          text not null,
  shown_claim         text not null,
  ai_tier             smallint not null check (ai_tier between 1 and 4),
  blinded             boolean not null,
  not_blinded_reason  text,
  first_tier          smallint check (first_tier between 1 and 4), -- null: revealed before a pick
  first_at            timestamptz not null default now(),
  final_tier          smallint check (final_tier between 1 and 4),
  change_reason       text,
  final_at            timestamptz,
  check (blinded or not_blinded_reason is not null),
  check (not blinded or first_tier is not null),
  constraint blind_change_needs_reason check (
    final_tier is null or first_tier is null or final_tier = first_tier
    or coalesce(btrim(change_reason), '') <> '')
);
create unique index if not exists blind_reviews_open_idx on blind_reviews (block_id) where final_tier is null;
create index if not exists blind_reviews_block_idx on blind_reviews (block_id);

alter table blind_versions enable row level security;
alter table blind_reviews  enable row level security;

-- A pick can't be edited afterwards, or the log couldn't show a change of mind.
create or replace function blind_reviews_keep_picks() returns trigger
language plpgsql set search_path = ''
as $$
begin
  if old.final_tier is not null
     or row(new.block_id, new.claim_text, new.shown_claim, new.ai_tier, new.blinded, new.not_blinded_reason, new.first_tier, new.first_at)
        is distinct from
        row(old.block_id, old.claim_text, old.shown_claim, old.ai_tier, old.blinded, old.not_blinded_reason, old.first_tier, old.first_at) then
    raise exception 'A logged pick can''t be changed';
  end if;
  return new;
end;
$$;
drop trigger if exists blind_reviews_keep_picks on blind_reviews;
create trigger blind_reviews_keep_picks before update on blind_reviews
  for each row execute function blind_reviews_keep_picks();

-- AI drafts not yet reviewed as they stand now. topic is null until a blind version is prepared.
create or replace view blind_queue with (security_invoker = true) as
select b.id, b.claim_text, b.tier, b.reason, b.scope, b.as_of, b.context, b.created_at,
       v.topic, v.can_blind, v.why_not, v.blinded_claim, v.blinded_evidence, v.queued_at,
       -- False for an imported fact-check still waiting for research: it only has an outlet's
       -- verdict, so there's no evidence to judge yet.
       exists (select 1 from tier_history h
                where h.block_id = b.id and h.actor in ('claude_code', 'model')) as researched
  from blocks b
  left join blind_versions v
    on v.block_id = b.id and v.claim_text = b.claim_text and v.reason is not distinct from b.reason
 where b.status = 'ai_draft'
   and not exists (select 1 from blind_reviews r
                    where r.block_id = b.id and r.claim_text = b.claim_text and r.ai_tier = b.tier);

-- Logs the final pick. Agreeing with the stored tier marks the claim reviewed; disagreeing leaves
-- it as it is and lists it for review. All in one step, so the log and the claim can't differ.
create or replace function finish_blind_review(review_id uuid, final smallint, why text default null)
returns text
language plpgsql set search_path = public
as $$
declare
  r blind_reviews;
  b blocks;
begin
  update blind_reviews
     set final_tier = final, change_reason = nullif(btrim(why), ''), final_at = now()
   where id = review_id and final_tier is null
  returning * into r;
  if r.id is null then raise exception 'No such review, or it was already finished'; end if;

  select * into b from blocks where id = r.block_id for update;
  if b.claim_text <> r.claim_text or b.tier <> r.ai_tier then return 'changed'; end if;
  if final = b.tier then
    update blocks set status = 'reviewed' where id = b.id;
    insert into tier_history (block_id, old_tier, new_tier, reason, actor)
    values (b.id, b.tier, b.tier,
            case when r.blinded then 'Confirmed by Becket after a blind first pick of Tier ' || r.first_tier
                 else 'Confirmed by Becket, not blinded' end, 'becket');
    return 'reviewed';
  end if;
  insert into review_items (kind, block_id, detail)
  values ('blind_mismatch', b.id, jsonb_build_object('blind_review_id', r.id, 'ai_tier', r.ai_tier,
          'first_tier', r.first_tier, 'final_tier', final, 'note', r.change_reason, 'claim', r.claim_text));
  return 'disagrees';
end;
$$;

alter table review_items drop constraint if exists review_items_kind_check;
alter table review_items add constraint review_items_kind_check
  check (kind in ('tier_mismatch', 'possible_duplicate', 'audit_mismatch', 'blind_mismatch'));

alter table api_spend drop constraint if exists api_spend_purpose_check;
alter table api_spend add constraint api_spend_purpose_check
  check (purpose in ('compare', 'check', 'triage', 'image', 'recheck', 'exhibit', 'blind'));
