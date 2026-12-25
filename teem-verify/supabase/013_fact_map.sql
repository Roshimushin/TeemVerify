-- Keep the fact map clean (Build Queue, Dec 24, 2026). Safe to re-run.
-- No block's claim, tier or status changes. The only rows removed are duplicate source rows, and
-- every link to them moves to the copy that's kept.

-- 1. One row per source: the same address and location share one exhibit.
create temporary table if not exists exhibit_merge as
  select id, first_value(id) over (
           partition by source_url, coalesce(location, '') order by created_at, id) as keep_id
    from exhibits;
delete from exhibit_merge where id = keep_id;

insert into block_exhibits (block_id, exhibit_id)
  select be.block_id, m.keep_id from block_exhibits be join exhibit_merge m on m.id = be.exhibit_id
  on conflict do nothing;
update challenges c set exhibit_id = m.keep_id from exhibit_merge m where c.exhibit_id = m.id;
-- Links to the removed copies go with them (on delete cascade); the kept links were added above.
delete from exhibits e using exhibit_merge m where e.id = m.id;
drop table exhibit_merge;

-- Hashed, because an address or a quoted location can be too long for an ordinary index.
create unique index if not exists exhibits_one_row_per_source
  on exhibits (md5(source_url), md5(coalesce(location, '')));

-- 2. More kinds of link between blocks. AI may only propose one; Becket confirms.
alter table block_links drop constraint if exists block_links_relation_check;
alter table block_links add constraint block_links_relation_check
  check (relation in ('coi', 'supports', 'counters', 'context', 'same_event'));
alter table block_links
  add column if not exists status text not null default 'proposed'
    check (status in ('proposed', 'confirmed')),
  add column if not exists confirmed_by text,
  add column if not exists confirmed_at timestamptz;
alter table block_links drop constraint if exists block_links_confirmed_by_becket;
alter table block_links add constraint block_links_confirmed_by_becket
  check (status = 'proposed' or (confirmed_by is not null and confirmed_by = 'becket'));

-- 3. Which model placed each point on the map. Points from different models can't be compared, so
--    the searches only look at points from the model they're given. An unlabelled point is never
--    compared; embed_missing re-embeds it. Everything stored so far came from gte-small.
do $$
begin
  if not exists (select 1 from information_schema.columns
                  where table_schema = 'public' and table_name = 'blocks' and column_name = 'embedding_model') then
    alter table blocks add column embedding_model text;
    alter table non_fact_tags add column embedding_model text;
    -- Labels only: updated_at stays as it was.
    alter table blocks disable trigger blocks_updated_at;
    update blocks set embedding_model = 'gte-small' where embedding is not null;
    alter table blocks enable trigger blocks_updated_at;
    update non_fact_tags set embedding_model = 'gte-small' where embedding is not null;
  end if;
end $$;

drop function if exists match_blocks(extensions.vector, float, int);
create or replace function match_blocks(
  query_embedding extensions.vector(384),
  match_threshold float default 0.85,
  match_count     int default 5,
  query_model     text default 'gte-small'
)
returns table (id uuid, claim_text text, tier smallint, status text, reason text, similarity float)
language sql stable
set search_path = public, extensions
as $$
  select b.id, b.claim_text, b.tier, b.status, b.reason,
         1 - (b.embedding <=> query_embedding) as similarity
  from blocks b
  where b.embedding is not null
    and b.embedding_model = query_model
    and 1 - (b.embedding <=> query_embedding) >= match_threshold
  order by b.embedding <=> query_embedding
  limit match_count;
$$;

drop function if exists match_non_facts(extensions.vector, float, int);
create or replace function match_non_facts(
  query_embedding extensions.vector(384),
  match_threshold float default 0.95,
  match_count     int default 1,
  query_model     text default 'gte-small'
)
returns table (id uuid, statement_text text, tag text, similarity float)
language sql stable
set search_path = public, extensions
as $$
  select n.id, n.statement_text, n.tag, 1 - (n.embedding <=> query_embedding) as similarity
  from non_fact_tags n
  where n.embedding is not null
    and n.embedding_model = query_model
    and 1 - (n.embedding <=> query_embedding) >= match_threshold
  order by n.embedding <=> query_embedding
  limit match_count;
$$;

-- 4. Things for Becket to look at. Nothing here changes a tier or merges a block by itself.
create table if not exists review_items (
  id              uuid primary key default gen_random_uuid(),
  kind            text not null check (kind in ('tier_mismatch', 'possible_duplicate')),
  block_id        uuid not null references blocks (id) on delete cascade,
  other_block_id  uuid references blocks (id) on delete cascade,
  detail          jsonb not null default '{}',
  -- "not_duplicate": the pair was compared and says different things, so it isn't asked again.
  status          text not null default 'open' check (status in ('open', 'resolved', 'not_duplicate')),
  created_at      timestamptz not null default now(),
  resolved_at     timestamptz,
  check (kind <> 'possible_duplicate' or (other_block_id is not null and block_id < other_block_id))
);
create unique index if not exists review_items_pair_idx
  on review_items (block_id, other_block_id) where kind = 'possible_duplicate';
create index if not exists review_items_status_idx on review_items (status, created_at);
alter table review_items enable row level security;

-- The closest pairs of stored blocks that haven't been compared yet.
create or replace function likely_duplicates(match_threshold float default 0.95, match_count int default 20)
returns table (a_id uuid, a_text text, a_tier smallint, b_id uuid, b_text text, b_tier smallint, similarity float)
language sql stable
set search_path = public, extensions
as $$
  select a.id, a.claim_text, a.tier, b.id, b.claim_text, b.tier, 1 - (a.embedding <=> b.embedding)
    from blocks a
    join blocks b on a.id < b.id and a.embedding_model = b.embedding_model
     and a.layer is not distinct from b.layer
   where 1 - (a.embedding <=> b.embedding) >= match_threshold
     and not exists (select 1 from review_items r
                      where r.kind = 'possible_duplicate' and r.block_id = a.id and r.other_block_id = b.id)
   order by a.embedding <=> b.embedding
   limit match_count;
$$;
