---
name: audit
description: Draws an audit of researched facts for Becket and writes it to Notion, then logs Becket's answers and reports the error rate. Use when Becket runs /audit or /audit N, asks for the audit list, or gives answers to an open audit.
---

# Audit

Becket checks a sample of researched claims, 10 by default. In each ten, eight are cause-and-effect
claims, where judgment and bias come in, and two are random text facts, which guard against a real
quote being misread. An audit never changes a tier or a rule.

Each entry asks what the evidence shows, and whether the claim would matter to a lot of voters. The
voters answer is stored apart and only helps choose what gets researched next. It never affects
which claims are drawn, which stay random.

Call the server with `sh teem-verify/scripts/verify-api.sh '<json>'`.

## Draw one (`/audit N`)

1. `{"action":"audit_candidates"}` lists every researched claim waiting for audit, without tiers.
   Pick out **every** cause claim, not the interesting ones: the server chooses among them at random.
   A cause claim says one thing made another happen, or changed how much of it there is. "The law
   will close 300 hospitals" is one. These are text facts: what a law says ("the law raised the cap to
   $40,000"), and that someone said or estimated something ("the budget office estimated...").
2. `{"action":"audit_pool"}` gives every Tier 4 claim. Pick every one about a named living or dead
   person. These are always audited, on top of N, so say so if the audit is longer.
3. `{"action":"audit_draw","size":N,"cause_ids":[...],"required_ids":[...]}` gives the entries,
   without tiers. Keep the `audit_id`. Never look the tiers up before Becket has answered. `mix` says
   how many of each kind were drawn. If there weren't enough cause claims, text facts fill the rest:
   write "Only X cause claims were waiting, so this set has X cause claims and Y text facts" at the
   top of the page. If the server refuses the size, tell Becket how many are waiting and stop.
   (Leaving `cause_ids` out draws text facts only, for when Becket asks for that.)
4. For each entry, open the exhibits and copy the exact passage that bears on the claim, word for
   word. If the page can't be opened or the passage isn't there, say that in the entry. Never write
   a passage from memory.
5. Create the page "Audit, <date>" under the Verify Hub in Notion
   (https://app.notion.com/p/4053fe04aa5a8190aa95d3ee16f66c72), with the `audit_id` at the top and
   one short entry per claim, in the order given. For a text fact (`"kind":"text"`):

   > **1.** <claim> (<scope>, as of <date>)
   > <One plain sentence for each technical term, only if there is one>
   > From <source name>: "<exact passage>" <link>
   > Does this source prove the claim, disprove it, or neither?
   > Would this matter to a lot of voters? Yes or no.

   For a cause claim (`"kind":"cause"`), split it into its chain, with as few links as it really has,
   and ask about one link at a time:

   > **2.** <claim> (<scope>, as of <date>)
   > <One plain sentence for each technical term, only if there is one>
   > **Link 1:** <one thing> led to <the next thing>.
   > Evidence, from <source name>: "<exact passage>" <link>
   > Other possible causes: <each one, with how much it adds if a source says>
   > Strongest counterpoint: <the best case against this link, from a source, with a link>
   > Does this evidence support the link: strongly, weakly, or not at all?
   > **Link 2:** ...
   > Would this matter to a lot of voters? Yes or no.

   Start from the entry's `linked` claims, then its exhibits, then a search. If no source gives another
   cause or a counterpoint, say "None found"; never make one up. Never ask about the whole story at
   once, and don't say which links look weak.

   Write it to be read aloud: plain sentences, no tables, no codes. Don't mention tiers, don't say
   which entries are required, and don't hint at an answer.

   Explain any term in the claim or the passage that an ordinary reader might misread, before the
   passage. Example: "To itemize means to list your deductions one by one on a tax return instead of
   taking the standard amount." Say only what the term means in general, never how it bears on this
   claim.
6. `{"action":"audit_chain","audit_id":"...","chains":[{"position":2,"links":["...","..."]}]}` saves
   each cause claim's links, worded as on the page. They're fixed once one is answered.
7. `{"action":"audit_report","audit_id":"...","notion_url":"..."}` saves the page's address.

## Take answers

Becket may answer by voice, in any order, over several sittings. "Proves", "disproves" and
"neither" are the only answers for a text fact; "strongly", "weakly" and "not at all" for each link
of a cause claim; and yes or no to the voters question. If one is unclear,
ask about that entry only. Reasons are optional, so don't ask for them. "True, but not worth my time"
answers only the voters question.

1. `{"action":"audit_answer","audit_id":"...","answers":[{"position":1,"answer":"proves","matters":true,"note":"..."}]}`.
   For a cause claim, one item for each link:
   `{"position":2,"link":1,"supports":"strongly","note":"..."}`, with `strongly`, `weakly` or
   `not_at_all`.
   `matters` is the voters question. Either one can be left out and logged later, also on entries
   answered before this question existed.
   An answer is final once logged, so read back anything uncertain first.
2. Add the answers under each entry. Add the AI's tier once Becket has answered the text fact, or
   every link of the cause claim; the server gives it then.
3. Mismatches are queued for review by the server. Don't argue for the AI's tier.

## Report

`{"action":"audit_report","audit_id":"..."}`, then write at the top of the page, with the two kinds under their own headings. Never add them
together: an error rate for text facts says nothing about cause claims.

**Text facts**

- The error rate over the random picks, always with the sample size: "2 of 48 were wrong (4%)".
- The same for Tier 1 and for Tier 4.
- Apart from those, the claims about named people. They weren't picked at random, so never add them
  to the error rate.
- How many are unanswered, and each mismatch in one line.

**Cause claims**, from `cause_claims`

- How many links were answered, and how many strongly, weakly and not at all. Don't call it an error
  rate.
- How many claims are finished, and each one in `conflicts` in one line. A claim is as strong as its
  weakest link, and it conflicts when that link clearly doesn't fit the AI's tier.
- The shortfall, if `short` is above 0, and the claims about named people apart.

**Both kinds**

- Under its own heading, "Relevance", from `relevance`: how many would matter to a lot of voters, with
  the sample size, and named people apart. Never mix it with the error rate. It's one person's guess
  about others, so call it a signal.

If several mismatches share a cause, propose a rule change as a note for Becket. Never edit the
Fact Library Rules or `prompts.ts`.
