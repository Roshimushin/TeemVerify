-- Each check raises an error if it fails. Nothing here is real data.
create or replace function pg_temp.refused(sql text, wanted text) returns void language plpgsql as $$
begin
  begin
    execute sql;
  exception when others then
    if sqlerrm not like wanted then raise exception 'wrong error for [%]: %', sql, sqlerrm; end if;
    return;
  end;
  raise exception 'should have been refused: %', sql;
end $$;
create or replace function pg_temp.want(label text, got bigint, expected bigint) returns void language plpgsql as $$
begin
  if got is distinct from expected then raise exception '%: got %, expected %', label, got, expected; end if;
  raise notice 'ok: %', label;
end $$;

-- The server function connects as service_role, so test as that role.
set role service_role;
insert into blocks (claim_text, tier) select 'test claim ' || n, 2 from generate_series(1, 40) n;
select pg_temp.want('saving 40 new blocks is allowed', (select count(*) from blocks where claim_text like 'test claim%'), 40);

select pg_temp.refused($$update blocks set tier = 1 where claim_text like 'test claim%'$$, '%more than 10 tier changes%');
select pg_temp.want('a bulk change saves nothing', (select count(*) from blocks where tier <> 2 and claim_text like 'test claim%'), 0);

update blocks set reason = 'edited' where claim_text like 'test claim%';
update blocks set tier = 2 where claim_text like 'test claim%';
select pg_temp.want('edits that keep the tier do not count', (select count(*) from tier_guard_log), 0);

do $$ begin for n in 1..10 loop update blocks set tier = 3 where claim_text = 'test claim ' || n; end loop; end $$;
select pg_temp.want('10 single changes are allowed', (select count(*) from blocks where tier = 3), 10);
select pg_temp.refused($$update blocks set tier = 3 where claim_text = 'test claim 11'$$, '%more than 10 tier changes%');

select pg_temp.refused($$delete from blocks where claim_text = 'test claim 40'$$, '%deleting stored facts%');
select pg_temp.refused($$truncate blocks cascade$$, '%can''t be emptied%');
select pg_temp.refused($$truncate tier_guard_log$$, '%can''t be emptied%');
select pg_temp.refused($$delete from tier_guard_log$$, '%append-only%');

begin;
set local teem.approved_change = 'test approval';
update blocks set tier = 4 where tier = 2 and claim_text like 'test claim%';
delete from blocks where claim_text = 'test claim 40';
commit;
select pg_temp.want('an approved change goes through', (select count(*) from blocks where tier = 4), 29);
select pg_temp.want('and is logged with its approval', (select count(*) from tier_guard_log where approval = 'test approval'), 31);
select pg_temp.refused($$update blocks set tier = 1 where claim_text = 'test claim 12'$$, '%more than 10 tier changes%');
reset role;
