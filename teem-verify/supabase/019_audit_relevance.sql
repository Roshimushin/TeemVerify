-- A second audit answer: "Would this matter to a lot of voters?" (Build Queue, Dec 25, 2026).
-- Safe to re-run. It's stored apart from the accuracy answer and never changes a tier. One person's
-- answer is a guess about others, so it only helps choose what gets researched next.
-- draw_audit doesn't read it: the accuracy sample stays random.

alter table audit_entries add column if not exists matters_to_voters boolean;
alter table audit_entries add column if not exists matters_answered_at timestamptz;
