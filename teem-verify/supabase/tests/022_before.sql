-- A link made before the log existed.
insert into blocks (id, claim_text, tier) values
  ('00000000-0000-0000-0000-000000002201', 'old link from', 2), ('00000000-0000-0000-0000-000000002202', 'old link to', 2);
insert into block_links (from_block_id, to_block_id, relation, actor)
  values ('00000000-0000-0000-0000-000000002201', '00000000-0000-0000-0000-000000002202', 'supports', 'claude_code');
