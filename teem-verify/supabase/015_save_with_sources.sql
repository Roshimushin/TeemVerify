-- Save a block and its sources together (Dec 25, 2026). Safe to re-run. Changes no existing data.
--
-- The server function used to save a block first and its sources afterwards, in separate requests, so
-- a failure in between could leave a fact with no source. This does both in one step: all or nothing.
-- Run this before deploying the server function that calls it, and 016 after.

create or replace function save_block(new_block jsonb, sources jsonb default '[]') returns uuid
language plpgsql set search_path = public, extensions
as $$
declare
  b blocks := jsonb_populate_record(null::blocks, new_block);
  s jsonb;
  saved_id uuid;
begin
  insert into blocks (claim_text, tier, status, flavor, scope, as_of, reason, embedding, embedding_model,
                      layer, label, charged, context, provenance)
  values (b.claim_text, b.tier, coalesce(b.status, 'ai_draft'), b.flavor, b.scope, b.as_of, b.reason,
          b.embedding, b.embedding_model, b.layer, b.label, b.charged, b.context, b.provenance)
  returning id into saved_id;

  for s in select * from jsonb_array_elements(coalesce(sources, '[]')) loop
    -- One row per source: a stored one with the same address and location is reused (013_fact_map.sql).
    insert into exhibits (source_url, location, source_type)
    values (s->>'url', s->>'location', s->>'source_type')
    on conflict do nothing;
    insert into block_exhibits (block_id, exhibit_id)
      select saved_id, e.id from exhibits e
       where e.source_url = s->>'url' and coalesce(e.location, '') = coalesce(s->>'location', '')
    on conflict do nothing;
  end loop;
  return saved_id;
end;
$$;

revoke execute on function save_block(jsonb, jsonb) from public, anon, authenticated;
grant execute on function save_block(jsonb, jsonb) to service_role;
