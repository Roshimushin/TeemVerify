---
name: audit
description: Draws an audit of researched facts for Becket and writes it to Notion, then logs Becket's answers and reports the error rate. Use when Becket runs /audit or /audit N, asks for the audit list, or gives answers to an open audit.
---

# Audit

Becket checks a sample of researched Tier 1 and Tier 4 facts. The default is 60; later audits are
about 10 a week. An audit never changes a tier or a rule.

Each entry asks two short questions: what the source shows, and whether the fact would matter to a
lot of voters. The second is stored apart and only helps choose what gets researched next. It never
affects which facts are drawn, which stay random.

Call the server with `sh teem-verify/scripts/verify-api.sh '<json>'`.

## Draw one (`/audit N`)

1. `{"action":"audit_pool"}` gives how many facts are waiting and every Tier 4 claim. If fewer than N
   are waiting, tell Becket how many there are and stop.
2. From that Tier 4 list, pick every claim about a named living or dead person. These are always
   audited. If there are more of them than N, the audit is that much longer: say so.
3. `{"action":"audit_draw","size":N,"required_ids":[...]}` gives the entries, without tiers. Keep
   the `audit_id`. Never look the tiers up before Becket has answered.
4. For each entry, open the exhibits and copy the exact passage that bears on the claim, word for
   word. If the page can't be opened or the passage isn't there, say that in the entry. Never write
   a passage from memory.
5. Create the page "Audit, <date>" under the Verify Hub in Notion
   (https://app.notion.com/p/4053fe04aa5a8190aa95d3ee16f66c72), with the `audit_id` at the top and
   one short entry per fact, in the order given:

   > **1.** <claim> (<scope>, as of <date>)
   > <One plain sentence for each technical term, only if there is one>
   > From <source name>: "<exact passage>" <link>
   > Does this source prove the claim, disprove it, or neither?
   > Would this matter to a lot of voters? Yes or no.

   Write it to be read aloud: plain sentences, no tables, no codes. Don't mention tiers, don't say
   which entries are required, and don't hint at an answer.

   Explain any term in the claim or the passage that an ordinary reader might misread, before the
   passage. Example: "To itemize means to list your deductions one by one on a tax return instead of
   taking the standard amount." Say only what the term means in general, never how it bears on this
   claim.
6. `{"action":"audit_report","audit_id":"...","notion_url":"..."}` saves the page's address.

## Take answers

Becket may answer by voice, in any order, over several sittings. "Proves", "disproves" and
"neither" are the only answers to the first question, and yes or no to the second; if one is unclear,
ask about that entry only. Reasons are optional, so don't ask for them. "True, but not worth my time"
answers only the second question.

1. `{"action":"audit_answer","audit_id":"...","answers":[{"position":1,"answer":"proves","matters":true,"note":"..."}]}`.
   `matters` is the second question. Either one can be left out and logged later, also on entries
   answered before this question existed.
   An answer is final once logged, so read back anything uncertain first.
2. Add both answers under each entry, and the AI's tier once Becket has answered the first question.
3. Mismatches are queued for review by the server. Don't argue for the AI's tier.

## Report

`{"action":"audit_report","audit_id":"..."}`, then write at the top of the page:

- The error rate over the random picks, always with the sample size: "2 of 48 were wrong (4%)".
- The same for Tier 1 and for Tier 4.
- Apart from those, the claims about named people. They weren't picked at random, so never add them
  to the error rate.
- How many entries are unanswered, and each mismatch in one line.
- Under its own heading, "Relevance", from `relevance`: how many would matter to a lot of voters, with
  the sample size, and named people apart. Never mix it with the error rate. It's one person's guess
  about others, so call it a signal.

If several mismatches share a cause, propose a rule change as a note for Becket. Never edit the
Fact Library Rules or `prompts.ts`.
