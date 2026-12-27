# Teem Verify

Part of [TeemPlay](../README.md). A personal prototype: a Chrome extension that labels claims on the pages you read with four tiers.

- **Tier 1:** verified
- **Tier 2:** good-faith conclusion
- **Tier 3:** unverified (someone looked, and the evidence doesn't settle it)
- **Tier 4:** refuted

A claim nobody has looked into yet has no tier. It shows grayed out as "Not checked yet".

Every check and every piece of reviewer feedback is saved to a block store (Supabase Postgres with pgvector), which is meant to grow into the real fact library.

**Status:** early prototype, desktop Chrome only, single user. All labels are AI drafts until a person reviews them.

Claims about politics and public figures get a blind first review: you pick a tier with the speaker, party, outlet and the AI's tier hidden, then see everything and settle on a final pick. Both picks are logged. Open it from the extension's button.

Small changes are built by the Teem Build Watcher from a queue Becket keeps in Notion.

## Layout

- `extension/`: the Chrome extension. Load this folder in Chrome with "Load unpacked".
- `supabase/`: database scripts for the block store, and the `verify-api` server function.
- `scripts/`: deploy, export, research queue and test scripts. They read their keys from `.env` in this folder, which is never committed. `scripts/cloud/` holds the versions the Teem Build Watcher uses in Claude's cloud, which need no `.env`.
- `scripts/update.ps1`: brings this computer's copy up to date with `main`, and `scripts/schedule-updates.ps1` runs it every 5 minutes. Chrome then reloads the extension by itself within a minute, once no check is running and Verify's own pages are closed. Refresh pages that were already open.
- `design-preview/`: a page for checking the on-page marks and cards.
- `demo/`: the page to record the Verify demo from, an invented story about Measure 12. Open `demo/index.html` in Chrome. It needs no server and no extension.
- `SOURCES.md`: the outlets checked first.

Run Supabase commands from this folder, because the tool looks for `supabase/` where it runs. `scripts/deploy.ps1` does this itself. Paths written inside the code, such as `scripts/deploy.ps1`, are relative to this folder.
