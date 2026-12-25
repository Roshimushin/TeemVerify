# Teem Verify

Part of [TeemPlay](../README.md). A personal prototype: a Chrome extension that labels claims on the pages you read with four tiers.

- **Tier 1:** verified
- **Tier 2:** good-faith conclusion
- **Tier 3:** unverified
- **Tier 4:** refuted

Every check and every piece of reviewer feedback is saved to a block store (Supabase Postgres with pgvector), which is meant to grow into the real fact library.

**Status:** early prototype, desktop Chrome only, single user. All labels are AI drafts until a person reviews them.

Claims about politics and public figures get a blind first review: you pick a tier with the speaker, party, outlet and the AI's tier hidden, then see everything and settle on a final pick. Both picks are logged. Open it from the extension's button.

Small changes are built by the Teem Build Watcher from a queue Becket keeps in Notion.

## Layout

- `extension/`: the Chrome extension. Load this folder in Chrome with "Load unpacked".
- `supabase/`: database scripts for the block store, and the `verify-api` server function.
- `scripts/`: deploy, export, research queue and test scripts. They read their keys from `.env` in this folder, which is never committed. `scripts/cloud/` holds the versions the Teem Build Watcher uses in Claude's cloud, which need no `.env`.
- `design-preview/`: a page for checking the on-page marks and cards.
- `SOURCES.md`: the outlets checked first.

Run Supabase commands from this folder, because the tool looks for `supabase/` where it runs. `scripts/deploy.ps1` does this itself. Paths written inside the code, such as `scripts/deploy.ps1`, are relative to this folder.
