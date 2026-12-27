-- A fact whose only source was involved in it can't be Tier 1 (Becket, Dec 27, 2026). Safe to re-run.
-- Changes no existing data: the flag is new, so no stored fact has one yet.
--
-- The flag is blocks.context.only_source, set by the server function (onlysource.ts). A record that
-- is the event itself, like a court's own ruling, isn't flagged, so it can still be Tier 1.
-- Limit: this trusts the flag. Whether a source was involved is judged by the check, not here.

alter table blocks drop constraint if exists tier1_not_only_source;
alter table blocks add constraint tier1_not_only_source
  check (tier <> 1 or context is null or not (context ? 'only_source'));
