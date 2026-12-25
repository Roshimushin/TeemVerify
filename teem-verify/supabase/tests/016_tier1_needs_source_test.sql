-- Each check raises an error if it fails. Nothing here is real data.
create or replace function pg_temp.want(label text, got bigint, expected bigint) returns void language plpgsql as $$
begin
  if got is distinct from expected then raise exception '%: got %, expected %', label, got, expected; end if;
end $$;
-- Runs the statement and the commit-time checks, and expects them to refuse it.
create or replace function pg_temp.refused(sql text) returns void language plpgsql as $$
begin
  begin
    execute sql;
    set constraints all immediate;
  exception when check_violation then
    if sqlerrm not like 'tier 1 needs a source%' then raise; end if;
    return;
  end;
  raise exception 'should have been refused: %', sql;
end $$;

set role service_role;
set teem.approved_change = 'test: only the source rule is under test here';
select pg_temp.refused($$insert into blocks (claim_text, tier) values ('t16 bare', 1)$$);
select pg_temp.refused($$select save_block('{"claim_text":"t16 none","tier":1}')$$);
select pg_temp.refused($$select save_block('{"claim_text":"t16 wiki","tier":1}', '[{"url":"https://w.org","source_type":"encyclopedia"}]')$$);
select pg_temp.refused($$select save_block('{"claim_text":"t16 verdict","tier":1}', '[{"url":"https://f.org","source_type":"fact_checker"}]')$$);
select pg_temp.refused($$select save_block('{"claim_text":"t16 no link","tier":1}', '[{"url":"a book","source_type":"primary"}]')$$);
select pg_temp.want('refused saves leave nothing', (select count(*) from blocks where claim_text like 't16%'), 0);
select pg_temp.want('and no stray sources', (select count(*) from exhibits where source_url in ('https://w.org', 'https://f.org', 'a book')), 0);

select save_block('{"claim_text":"t16 good","tier":1}', '[{"url":"https://t16.gov/a","location":"p. 1","source_type":"primary"}]');
select save_block('{"claim_text":"t16 two","tier":1}', '[{"url":"https://t16.gov/a","location":"p. 1","source_type":"primary"},{"url":"https://t16.com/b","source_type":"secondary"}]');
select pg_temp.want('a source is stored once', (select count(*) from exhibits where source_url like 'https://t16%'), 2);
insert into blocks (claim_text, tier) select 't16 tier ' || n, n from generate_series(2, 4) n;
select pg_temp.want('tiers 2 to 4 save without one', (select count(*) from blocks where claim_text like 't16 tier%'), 3);

select pg_temp.refused($$update blocks set tier = 1 where claim_text = 't16 tier 3'$$);
select pg_temp.refused($$delete from block_exhibits where block_id = (select id from blocks where claim_text = 't16 good')$$);
select pg_temp.refused($$delete from exhibits where source_url = 'https://t16.gov/a'$$);
select pg_temp.refused($$update exhibits set source_type = 'encyclopedia' where source_url = 'https://t16.gov/a'$$);
delete from block_exhibits where block_id = (select id from blocks where claim_text = 't16 two')
  and exhibit_id = (select id from exhibits where source_url = 'https://t16.com/b');
select pg_temp.want('one of two sources can go', (select count(*) from block_exhibits be join blocks b on b.id = be.block_id where b.claim_text = 't16 two'), 1);
update blocks set reason = 'edited' where claim_text = 't16 good';

-- Swapping the source, or adding one while moving up to Tier 1, works in either order in one transaction.
begin;
update blocks set tier = 1 where claim_text = 't16 tier 2';
insert into block_exhibits select b.id, e.id from blocks b, exhibits e where b.claim_text = 't16 tier 2' and e.source_url = 'https://t16.com/b';
commit;
begin;
delete from block_exhibits where block_id = (select id from blocks where claim_text = 't16 good');
insert into block_exhibits select b.id, e.id from blocks b, exhibits e where b.claim_text = 't16 good' and e.source_url = 'https://t16.com/b';
commit;
select pg_temp.want('three Tier 1s, all sourced', (select count(*) from blocks where claim_text like 't16%' and tier = 1), 3);
reset role;
