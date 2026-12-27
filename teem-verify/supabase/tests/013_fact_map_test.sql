do $$
begin
  assert (select count(*) from exhibits) = 3, 'one row per address and location';
  assert (select count(*) from block_exhibits where block_id = '00000000-0000-0000-0000-000000000001') = 1, 'A keeps one link';
  assert (select count(*) from block_exhibits where block_id = '00000000-0000-0000-0000-000000000002') = 3, 'B keeps every link';
  assert (select exhibit_id from challenges limit 1) = '10000000-0000-0000-0000-000000000001', 'a challenge follows its source';
  assert (select tier from blocks where claim_text = 'old A') = 1 and (select tier from blocks where claim_text = 'old B') = 2, 'no tier changed';
  assert (select embedding_model from blocks where claim_text = 'old A') = 'gte-small', 'old points are labelled';
  assert (select embedding_model from blocks where claim_text = 'old B') is null, 'no point, no label';
  assert (select updated_at from blocks where claim_text = 'old A') = '2026-01-01', 'updated_at is untouched';
  assert (select count(*) from match_blocks(array_fill(0.1, array[384])::extensions.vector)) = 1, 'same model matches';
  assert (select count(*) from match_blocks(array_fill(0.1, array[384])::extensions.vector, query_model => 'other')) = 0, 'other models never do';
  begin
    perform record_link_decisions('[{"from_block_id": "00000000-0000-0000-0000-000000000001", "to_block_id": "00000000-0000-0000-0000-000000000002",
      "relation": "supports", "reason": "r", "judge_model": "m", "judge_rules": "v", "actor": "model"}]');
    update block_links set status = 'confirmed';
    raise exception 'an unconfirmed link was saved as confirmed';
  exception when check_violation then null;
  end;
  begin
    insert into exhibits (source_url, source_type) values ('https://b.gov/y', 'primary');
    raise exception 'a duplicate source was saved';
  exception when unique_violation then null;
  end;
end $$;
