-- A Tier 1 fact must have a source (Becket, Dec 25, 2026). Safe to re-run. Changes no existing data.
-- Run after 015 and after deploying the server function that uses save_block.
--
-- A source is a web link to a primary record or to reporting. An encyclopedia or a fact-checker's
-- verdict alone doesn't count, as in the Fact Library Rules.
--
-- Checked when a transaction commits, so a block and its sources can be saved in either order inside
-- one transaction. Refused, with nothing saved:
--   * saving a block as Tier 1, or moving one to Tier 1, with no source
--   * removing or changing a Tier 1 block's last source
-- Limit: this checks that a source is attached, not that the source proves the claim. The audit
-- does that.

create or replace function tier1_check_source(checked_block uuid) returns void
language plpgsql security definer set search_path = ''
as $$
begin
  -- Looks at how things stand at commit, not at the row that set this off.
  if exists (select 1 from public.blocks b where b.id = checked_block and b.tier = 1)
     and not exists (
       select 1 from public.block_exhibits be join public.exhibits e on e.id = be.exhibit_id
        where be.block_id = checked_block
          and e.source_type in ('primary', 'secondary')
          and e.source_url ~* '^https?://[^[:space:]]+$') then
    raise exception 'tier 1 needs a source: block % has none', checked_block
      using errcode = 'check_violation',
            hint = 'Nothing in this transaction was saved. Attach a primary record or reporting, or use Tier 3; see 016_tier1_needs_source.sql.';
  end if;
end;
$$;

create or replace function tier1_source_on_block() returns trigger
language plpgsql security definer set search_path = ''
as $$ begin perform public.tier1_check_source(new.id); return null; end; $$;

create or replace function tier1_source_on_link() returns trigger
language plpgsql security definer set search_path = ''
as $$ begin perform public.tier1_check_source(old.block_id); return null; end; $$;

create or replace function tier1_source_on_exhibit() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  perform public.tier1_check_source(be.block_id) from public.block_exhibits be where be.exhibit_id = new.id;
  return null;
end;
$$;

drop trigger if exists tier1_needs_source on blocks;
create constraint trigger tier1_needs_source after insert or update of tier on blocks
  deferrable initially deferred for each row when (new.tier = 1) execute function tier1_source_on_block();

-- Also fires when an exhibit is deleted, which removes its links.
drop trigger if exists tier1_needs_source on block_exhibits;
create constraint trigger tier1_needs_source after delete or update on block_exhibits
  deferrable initially deferred for each row execute function tier1_source_on_link();

drop trigger if exists tier1_needs_source on exhibits;
create constraint trigger tier1_needs_source after update of source_url, source_type on exhibits
  deferrable initially deferred for each row execute function tier1_source_on_exhibit();

revoke execute on function tier1_check_source(uuid), tier1_source_on_block(), tier1_source_on_link(),
  tier1_source_on_exhibit() from public, anon, authenticated;
