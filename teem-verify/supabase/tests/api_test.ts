// Run with: sh supabase/tests/run.sh --api
// The embedding and the comparison are stand-ins: words in common place a claim on the map, and
// "not" makes it the opposite. Everything else is the server function's own code.
import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";

let calls = 0;
// Set to make the stand-in answer a challenge re-check, or a live check.
const linkRequests: string[] = [];
let recheck: Record<string, unknown> | null = null;
const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9 ]/g, "").split(" ").filter((w) => w && w !== "not" && w !== "the").sort().join(" ");
Deno.serve({ port: 3998, onListen: () => {} }, async (req) => {
  calls++;
  const body = await req.json();
  if (String(body.system).includes("claims in a fact library relate")) {
    // Stand-in for linking: a pair that mentions "turnout" is linked, with B as the related fact.
    const list = [...body.messages[0].content.matchAll(/(\d+)\. A: (.*)\n   B: (.*)/g)];
    linkRequests.push(body.messages[0].content);
    const results = list.map(([, i, a, b]) => ({
      index: Number(i), related: "B", reason: `Why: ${a}`,
      relation: /turnout/.test(a + b) ? "context" : "none",
    }));
    return Response.json({
      id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ results }) }], usage: { input_tokens: 10, output_tokens: 10 },
    });
  }
  if (recheck) {
    return Response.json({
      id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify(recheck) }], usage: { input_tokens: 10, output_tokens: 10 },
    });
  }
  if (String(body.system).includes("blind review")) {
    // Stand-in for hiding names: "Senator Vale" becomes "Politician A"; "Leaky" forgets one.
    const claims = JSON.parse(body.messages[0].content) as { index: number; claim: string }[];
    const results = claims.map(({ index, claim }) => ({
      index, topic: /Vale/.test(claim) ? "politics" : "other", hidden: ["Senator Vale", "Vale"],
      blinded_claim: /Leaky/.test(claim) ? claim : claim.replace(/Senator Vale/g, "Politician A"),
      blinded_evidence: "The roll call lists the vote.",
      can_blind: !/ said /.test(claim), why_not: / said /.test(claim) ? "It's about who said it." : "",
    }));
    return Response.json({
      id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
      content: [{ type: "text", text: JSON.stringify({ results }) }], usage: { input_tokens: 10, output_tokens: 10 },
    });
  }
  const pairs = [...body.messages[0].content.matchAll(/(\d+)\. A: (.*)\n   B: (.*)/g)];
  const results = pairs.map(([, i, a, b]) => ({
    index: Number(i),
    relation: plain(a) !== plain(b) ? "different" : / not /.test(a) === / not /.test(b) ? "same" : "opposite",
  }));
  return Response.json({
    id: "m", type: "message", role: "assistant", model: body.model, stop_reason: "end_turn",
    content: [{ type: "text", text: JSON.stringify({ results }) }], usage: { input_tokens: 10, output_tokens: 10 },
  });
});

const { blockDetail, checkSentences, submitResults, linkBlocks } = await import("../functions/verify-api/check.ts");
const { queueAdd } = await import("../functions/verify-api/batch.ts");
const { auditAnswer, auditCandidates, auditChain, auditDraw, auditPool, auditRelevance, auditReport } = await import("../functions/verify-api/audit.ts");
const { challengeBlock, confirmBlock } = await import("../functions/verify-api/feedback.ts");
const { sourcedTier } = await import("../functions/verify-api/library.ts");
const { blindFinal, blindNext, blindPick, blindPrepare, blindReport } = await import("../functions/verify-api/blind.ts");
const { linkFacts, linkLog } = await import("../functions/verify-api/links.ts");
const { reportDuplicates } = await import("../functions/verify-api/library.ts");

const db = createClient("http://localhost:3999", "x", {
  global: {
    fetch: (input, init) => {
      const headers = new Headers(init?.headers);
      headers.delete("authorization");
      return fetch(String(input).replace("/rest/v1", ""), { ...init, headers });
    },
  },
});
const embed = (text: string) => {
  const v = new Array(384).fill(0);
  for (const w of plain(text).split(" ")) v[[...w].reduce((h, c) => (h * 31 + c.charCodeAt(0)) % 384, 7)] += 1;
  if (/ not /.test(text)) v[0] += 0.3;
  const size = Math.hypot(...v);
  return Promise.resolve(JSON.stringify(v.map((x) => x / size)));
};
const must = async <T>(q: PromiseLike<{ data: T; error: unknown }>) => {
  const { data, error } = await q;
  if (error) throw error;
  return data as NonNullable<T>;
};
const item = (text: string, tier: number, url: string, extra = {}) => ({
  kind: "claim", text, tier, reason: "r", scope: null, as_of: null, resolve_by: null, quote: null,
  exhibits: [{ url, location: "p. 1", source_type: "primary" }], ...extra,
});
let n = 0;
async function research(...items: unknown[]) {
  const key = `sentence ${++n}`;
  await must(db.from("sentence_memory").insert({ sentence_hash: key, sentence_text: key, kind: "claim", outcome: [] }).select());
  const [q] = await must(db.from("claim_queue").insert({ sentence_hash: key, sentence_text: key, page_url: "https://p.com" }).select("id"));
  // deno-lint-ignore no-explicit-any
  const { saved } = await submitResults(db as any, embed, { results: [{ queue_id: q.id, items: items as any }] });
  assertEquals(saved, [{ queue_id: q.id, ok: true }]);
  const [m] = await must(db.from("sentence_memory").select("outcome").eq("sentence_hash", key));
  return m.outcome[0];
}
const like = (text: string) => must(db.from("blocks").select("id, tier, claim_text, embedding_model, block_exhibits(exhibits(source_url))").ilike("claim_text", text));

Deno.test({ name: "fact map", sanitizeResources: false, sanitizeOps: false }, async (t) => {
  await t.step("the same fact twice is one block with two sources", async () => {
    await research(item("Brookhaven opened a public library in 2024.", 1, "https://a.gov/1"));
    const second = await research(item("In 2024 Brookhaven opened a public library.", 1, "https://b.gov/2"));
    const rows = await like("%Brookhaven%library%");
    assertEquals(rows.length, 1);
    assertEquals(rows[0].block_exhibits.length, 2);
    assertEquals(rows[0].embedding_model, "gte-small");
    assertEquals(second.block_id, rows[0].id);
    assertEquals((await must(db.from("sightings").select("id").eq("block_id", rows[0].id))).length, 2);
  });

  await t.step("its opposite is a second block, with a proposed link", async () => {
    await research(item("Brookhaven opened not a public library in 2024.", 4, "https://a.gov/1"));
    assertEquals((await like("%Brookhaven%library%")).length, 2);
    const links = await must(db.from("block_links").select("relation, status").neq("from_block_id", "00000000-0000-0000-0000-000000002201"));
    assertEquals(links, [{ relation: "counters", status: "proposed" }]);
    assertEquals((await must(db.from("exhibits").select("id").eq("source_url", "https://a.gov/1"))).length, 1);
  });

  await t.step("a different tier goes to review and changes nothing", async () => {
    const found = await research(item("Brookhaven opened a public library in 2024.", 3, "https://c.gov/3"));
    assertEquals(found.tier, 1);
    const [row] = (await like("Brookhaven opened a public%"));
    assertEquals(row.tier, 1);
    const review = await must(db.from("review_items").select("kind, status, block_id, detail").eq("kind", "tier_mismatch"));
    assertEquals(review.length, 1);
    assertEquals([review[0].block_id, review[0].status, review[0].detail.stored_tier, review[0].detail.found_tier], [row.id, "open", 1, 3]);
  });

  await t.step("different layers of one label stay separate", async () => {
    await research(
      item("The senator raised his arm.", 1, "https://d.gov/4", { layer: "form", label: "salute" }),
      item("The senator raised his arm.", 2, "https://d.gov/4", { layer: "meaning", label: "salute" }),
    );
    assertEquals((await like("The senator raised%")).length, 2);
  });

  await t.step("the batch queues a claim whose opposite is stored, and skips one that's stored", async () => {
    // deno-lint-ignore no-explicit-any
    await research(item("Glenville closed its hospital in 2025 after a vote.", 1, "https://e.gov/5"));
    const { added } = await queueAdd(db as any, embed, { entries: [
      { text: "Glenville closed not its hospital in 2025 after a vote.", source: "gdelt" },
      { text: "In 2025 Glenville closed its hospital after a vote.", source: "gdelt" },
    ] });
    assertEquals(added.map((a) => a.result), ["queued", "in_library"]);
  });

  await t.step("stored duplicates are listed once and never merged", async () => {
    const text = ["Ashford built a bridge in 1990.", "In 1990 Ashford built a bridge."];
    for (const claim_text of text) {
      await must(db.from("blocks").insert({ claim_text, tier: 2, embedding: await embed(claim_text), embedding_model: "gte-small" }).select());
    }
    // deno-lint-ignore no-explicit-any
    const first = await reportDuplicates(db as any, {});
    assertEquals(first.duplicates.length, 1);
    const before = calls;
    // deno-lint-ignore no-explicit-any
    const again = await reportDuplicates(db as any, {});
    assertEquals([again.compared, again.duplicates.length, calls - before], [0, 1, 0]);
    assertEquals((await like("%Ashford%")).length, 2);
  });

  await t.step("a confirmed link isn't reset by a new proposal", async () => {
    const [a, b] = await like("%Ashford%");
    const link = { from_block_id: a.id, to_block_id: b.id, relation: "same_event" };
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => linkBlocks(db as any, link), Error, "needs a note");
    // deno-lint-ignore no-explicit-any
    await linkBlocks(db as any, { ...link, note: "One opening, told twice." });
    await must(db.from("block_links").update({ status: "confirmed", confirmed_by: "becket" }).match(link).select());
    // deno-lint-ignore no-explicit-any
    await linkBlocks(db as any, { ...link, relation: "context", note: "Another reading." });
    assertEquals(await must(db.from("block_links").select("status").match(link)), [{ status: "confirmed" }]);
  });

  await t.step("an audit draws only researched facts, hides the tiers and adds up", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    for (let i = 0; i < 8; i++) await research(item(`Town${i} has station${i} number${i}.`, i % 2 ? 4 : 1, `https://t.gov/${i}`));
    const pool = await auditPool(d);
    const imported = await like("%Ashford%"); // stored without a research history
    assertEquals(pool.tier4.some((c) => imported.some((b) => b.id === c.id)), false);
    await assertRejects(() => auditDraw(d, { size: 500 }), Error, "Only ");
    assertEquals((await must(db.from("audits").select("id"))).length, 0);

    const named = pool.tier4[0].id;
    const { audit_id, entries } = await auditDraw(d, { size: 5, required_ids: [named] });
    assertEquals(entries.length, 5);
    assertEquals(JSON.stringify(entries).includes("tier"), false);
    const key = await must(db.from("audit_entries").select("position, ai_tier, required").eq("audit_id", audit_id).order("position"));
    assertEquals(key.filter((e) => e.required).length, 1);

    // One wrong answer on a random pick, one entry left unanswered.
    const random = key.filter((e) => !e.required);
    const right = (tier: number) => tier === 1 ? "proves" : "disproves";
    const { logged } = await auditAnswer(d, { audit_id, answers: [
      { position: random[0].position, answer: "neither" },
      ...[random[1], random[2], key.find((e) => e.required)!].map((e) => ({ position: e.position, answer: right(e.ai_tier) as "proves" })),
    ] });
    assertEquals(logged.map((l) => l.agrees), [false, true, true, true]);
    const again = await auditAnswer(d, { audit_id, answers: [{ position: random[0].position, answer: "proves" }] });
    assertEquals(again.logged[0].logged, false);

    const report = await auditReport(d, { audit_id });
    assertEquals([report.total, report.unanswered], [5, 1]);
    assertEquals(report.random.all, { answered: 3, errors: 1, error_rate: 1 / 3 });
    assertEquals(report.random.tier1.answered + report.random.tier4.answered, 3);
    assertEquals(report.required_named_people, { answered: 1, errors: 0, error_rate: 0 });
    assertEquals((await must(db.from("review_items").select("id").eq("kind", "audit_mismatch"))).length, 1);
    assertEquals((await auditPool(d)).waiting, pool.waiting - 5);

    // Relevance is a second answer: apart from accuracy, final, and never a hint about the tier.
    const tiers = () => must(db.from("blocks").select("id, tier").order("id"));
    const before = await tiers();
    const open = random[3].position;
    const only = await auditAnswer(d, { audit_id, answers: [{ position: open, matters: false }] });
    assertEquals(only.logged, [{ position: open, matters_logged: true }]);
    const late = await auditAnswer(d, { audit_id, answers: [{ position: random[0].position, matters: true }] });
    assertEquals(late.logged, [{ position: random[0].position, matters_logged: true }]);
    const both = await auditAnswer(d, { audit_id, answers: [{ position: open, answer: right(random[3].ai_tier) as "proves", matters: true }] });
    assertEquals([both.logged[0].logged, both.logged[0].agrees, both.logged[0].matters_logged], [true, true, false]);
    await assertRejects(() => auditAnswer(d, { audit_id, answers: [{ position: open }] }), Error, "needs answer");
    // deno-lint-ignore no-explicit-any
    await assertRejects(() => auditAnswer(d, { audit_id, answers: [{ position: open, matters: "yes" as any }] }), Error, "true or false");

    const after = await auditReport(d, { audit_id });
    assertEquals(after.random.all, { answered: 4, errors: 1, error_rate: 1 / 4 });
    assertEquals(after.relevance, { random: { answered: 2, matters: 1 }, required_named_people: { answered: 0, matters: 0 } });
    assertEquals(after.mismatches.length, 1);
    const claimAt = (position: number) => entries.find((e) => e.position === position)!.claim;
    assertEquals(await auditRelevance(d), { matters: [claimAt(random[0].position)], does_not_matter: [claimAt(open)] });
    assertEquals(await tiers(), before);
  });

  await t.step("a mixed audit draws 8 cause claims and 2 text facts, and reports them apart", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const tiers = () => must(db.from("blocks").select("id, tier").order("id"));
    // Tiers 2 and 3 can only come in as cause claims. The last one has tier 1.
    const causes: string[] = [];
    for (let i = 0; i < 10; i++) {
      causes.push((await research(item(`Policy${i} raised price${i} by amount${i}.`, i === 9 ? 1 : 2 + i % 2, `https://c.gov/${i}`))).block_id as string);
    }
    for (let i = 0; i < 6; i++) await research(item(`Law${i} sets rate${i} at level${i}.`, 1, `https://l.gov/${i}`));
    const { candidates } = await auditCandidates(d);
    assertEquals(causes.every((id) => candidates.some((c: { id: string }) => c.id === id)), true);
    assertEquals(JSON.stringify(candidates).includes("tier"), false);
    const [other] = await like("%Ashford%");
    for (const id of causes) {
      await linkBlocks(d, { from_block_id: other.id, to_block_id: id, relation: "counters", note: "Another cause." });
    }

    const before = await tiers();
    await assertRejects(() => auditDraw(d, { size: 10, cause_ids: [crypto.randomUUID()] }), Error, "Every cause claim");
    const { audit_id, entries, mix } = await auditDraw(d, { size: 10, cause_ids: causes });
    assertEquals(mix, { cause: 8, text: 2, cause_wanted: 8, cause_short: 0, named_people: 0 });
    assertEquals(JSON.stringify(entries).includes("tier"), false);
    const key = await must(db.from("audit_entries").select("position, block_id, kind, ai_tier").eq("audit_id", audit_id).order("position"));
    assertEquals(key.every((e) => (e.kind === "cause") === causes.includes(e.block_id)), true);
    // deno-lint-ignore no-explicit-any
    const drawn = entries.filter((e) => e.kind === "cause") as any[];
    // Each has the counterpoint proposed above, from either side of the link.
    assertEquals(drawn.every((e) => e.linked.some((l: { relation: string }) => l.relation === "counters")), true);

    const cause = key.filter((e) => e.kind === "cause");
    const text = key.filter((e) => e.kind === "text");
    const two = cause.find((e) => e.ai_tier === 2)!;
    const three = cause.find((e) => e.ai_tier === 3)!;
    await assertRejects(() => auditChain(d, { audit_id, chains: [{ position: text[0].position, links: ["x"] }] }), Error, "isn't a cause claim");
    await assertRejects(() => auditChain(d, { audit_id, chains: [{ position: two.position, links: [] }] }), Error, "at least one link");
    await auditChain(d, { audit_id, chains: [{ position: two.position, links: ["old wording"] }] });
    await auditChain(d, { audit_id, chains: cause.map((e) => ({ position: e.position, links: ["A changed B.", "B raised C."] })) });

    // deno-lint-ignore no-explicit-any
    const say = async (answers: any[]) => (await auditAnswer(d, { audit_id, answers })).logged as any[];
    await assertRejects(() => say([{ position: two.position, answer: "proves" }]), Error, "link by link");
    await assertRejects(() => say([{ position: text[0].position, link: 1, supports: "weakly" }]), Error, "text fact");
    await assertRejects(() => say([{ position: two.position, link: 1, supports: "sort of" }]), Error, "strongly, weakly");
    await assertRejects(() => say([{ position: two.position, supports: "weakly" }]), Error, "go together");

    const reviews = async () => (await must(db.from("review_items").select("id").eq("kind", "audit_mismatch"))).length;
    const reviewsBefore = await reviews();
    // The tier shows only once every link is answered.
    assertEquals(await say([{ position: two.position, link: 1, supports: "strongly", matters: true }]),
      [{ position: two.position, link: 1, logged: true, links_left: 1, matters_logged: true }]);
    assertEquals((await say([{ position: two.position, link: 1, supports: "weakly" }]))[0].logged, false);
    await assertRejects(() => auditChain(d, { audit_id, chains: [{ position: two.position, links: ["new"] }] }), Error, "already has an answer");
    const [done] = await say([{ position: two.position, link: 2, supports: "weakly" }]);
    assertEquals([done.weakest_link, done.ai_tier, done.agrees], ["weakly", 2, true]);
    const clash = await say([1, 2].map((link) => ({ position: three.position, link, supports: "strongly" })));
    assertEquals([clash[1].weakest_link, clash[1].ai_tier, clash[1].agrees], ["strongly", 3, false]);
    assertEquals(await reviews(), reviewsBefore + 1);
    await say([{ position: text[0].position, answer: text[0].ai_tier === 1 ? "proves" : "disproves" }]);

    const report = await auditReport(d, { audit_id });
    assertEquals([report.total, report.text_facts, report.unanswered], [10, 2, 1]);
    assertEquals(report.random.all, { answered: 1, errors: 0, error_rate: 0 });
    assertEquals(report.mismatches, []);
    assertEquals([report.cause_claims.wanted, report.cause_claims.short], [8, 0]);
    assertEquals(report.cause_claims.random,
      { claims: 8, finished: 2, conflicts: 1, links_answered: 4, strongly: 3, weakly: 1, not_at_all: 0 });
    assertEquals(report.cause_claims.claims.filter((c) => !c.finished).some((c) => "ai_tier" in c), false);
    assertEquals(report.relevance.random, { answered: 1, matters: 1 });

    // Too few cause claims: text facts fill the rest and the shortfall is stated.
    const left = causes.filter((id) => !key.some((e) => e.block_id === id));
    const second = await auditDraw(d, { size: 5, cause_ids: left });
    assertEquals(second.mix, { cause: 2, text: 3, cause_wanted: 4, cause_short: 2, named_people: 0 });
    assertEquals((await auditReport(d, { audit_id: second.audit_id })).cause_claims.short, 2);
    await assertRejects(() => auditDraw(d, { size: 500, cause_ids: [] }), Error, "Only 0 cause claims");

    // A claim about a named person comes on top of the ten and never takes a random place.
    const named = (await research(item("Mayor Quill banned every bicycle downtown.", 4, "https://q.gov/1"))).block_id as string;
    for (let i = 0; i < 2; i++) await research(item(`Rule${i} covers zone${i} fully${i}.`, 1, `https://r.gov/${i}`));
    const third = await auditDraw(d, { size: 1, cause_ids: [], required_ids: [named] });
    assertEquals(third.mix, { cause: 0, text: 1, cause_wanted: 1, cause_short: 1, named_people: 1 });
    assertEquals((await tiers()).filter((b) => before.some((x) => x.id === b.id)), before);
  });

  await t.step("blind review hides names and tiers, logs both picks, and changes no tier", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const cap = { daily_cap_usd: 5 };
    // Everything stored so far is about other things, so it's confirmed directly.
    const [bridge] = await like("Ashford built a bridge%");
    assertEquals(await confirmBlock(d, { block_id: bridge.id, ...cap }), { status: "reviewed" });

    const save = async (text: string, tier: number) => (await research(item(text, tier, "https://rolls.gov/vale"))).block_id as string;
    const voted = await save("Senator Vale voted against the harbor bill in 2025.", 1);
    const missed = await save("Senator Vale missed forty hearings during 2024.", 4);
    const said = await save("Senator Vale said ferries cost too much money.", 1);
    const leaky = await save("Leaky Senator Vale owns several warehouses downtown.", 3);
    await assertRejects(() => confirmBlock(d, { block_id: missed, daily_cap_usd: 0 }), Error, "spending cap");

    // Confirm on a card sends a political claim to blind review, ahead of older ones.
    assertEquals(await confirmBlock(d, { block_id: missed, ...cap }), { status: "ai_draft", blind_review: true });
    // deno-lint-ignore no-explicit-any
    const first = await blindNext(d, cap) as any;
    assertEquals([first.stage, first.block_id, first.claim, first.blinded], ["pick", missed, "Politician A missed forty hearings during 2024.", true]);
    for (const secret of ["Vale", "rolls.gov", "tier"]) assertEquals(JSON.stringify(first).includes(secret), false, secret);

    const shown = await blindPick(d, { block_id: missed, tier: 3 });
    assertEquals([shown.review.ai_tier, shown.review.first_tier, shown.exhibits[0].url], [4, 3, "https://rolls.gov/vale"]);
    await assertRejects(() => blindPick(d, { block_id: missed, tier: 4 }));
    // Left half done, it comes back at the same point.
    // deno-lint-ignore no-explicit-any
    assertEquals((await blindNext(d, cap) as any).review.id, shown.review.id);
    await assertRejects(() => blindFinal(d, { review_id: shown.review.id, tier: 4, reason: " " }), Error, "Say why");
    assertEquals(await blindFinal(d, { review_id: shown.review.id, tier: 4, reason: "The attendance log settles it." }), { outcome: "reviewed" });
    await assertRejects(() => blindFinal(d, { review_id: shown.review.id, tier: 4 }));

    // Disagreeing keeps the tier and lists the claim for review.
    // deno-lint-ignore no-explicit-any
    let second = await blindNext(d, cap) as any;
    while (second.stage === "keep_looking") second = await blindNext(d, cap);
    assertEquals([second.block_id, second.claim], [voted, "Politician A voted against the harbor bill in 2025."]);
    const vote = await blindPick(d, { block_id: voted, tier: 2 });
    assertEquals(await blindFinal(d, { review_id: vote.review.id, tier: 2 }), { outcome: "disagrees" });
    const rows = await must(db.from("blocks").select("id, tier, status").in("id", [voted, missed]));
    const state = Object.fromEntries(rows.map((r) => [r.id, [r.tier, r.status]]));
    assertEquals(state, { [voted]: [1, "ai_draft"], [missed]: [4, "reviewed"] });
    assertEquals((await must(db.from("review_items").select("block_id").eq("kind", "blind_mismatch"))), [{ block_id: voted }]);

    // What can't be blinded says so, including a name that slipped through.
    assertEquals(await confirmBlock(d, { block_id: said, ...cap }), { status: "reviewed" });
    // deno-lint-ignore no-explicit-any
    const slipped = await blindNext(d, cap) as any;
    assertEquals([slipped.block_id, slipped.blinded, slipped.why_not], [leaky, false, "The names couldn't be hidden without leaving a clue."]);
    const seen = await blindPick(d, { block_id: leaky, tier: null });
    assertEquals([seen.review.blinded, seen.review.first_tier], [false, null]);
    assertEquals(await blindFinal(d, { review_id: seen.review.id, tier: 3 }), { outcome: "reviewed" });

    const report = await blindReport(d);
    assertEquals([report.blinded, report.not_blinded, report.changed_after_reveal], [2, 2, 1]);
    assertEquals(report.changes[0].change_reason, "The attendance log settles it.");

    // An imported fact-check has no evidence yet, so it waits unless Becket asks for it.
    const [seed] = await must(db.from("blocks").insert({ claim_text: "Senator Vale sold the old lighthouse.", tier: 2 }).select("id"));
    await must(db.from("tier_history").insert({ block_id: seed.id, new_tier: 2, actor: "seed_import" }).select());
    while ((await blindPrepare(d, cap)).prepared);
    assertEquals(await must(db.from("blind_versions").select("block_id").eq("block_id", seed.id)), []);
    let last;
    do last = await blindNext(d, cap); while (last.stage === "keep_looking");
    assertEquals(last.stage, "empty");
    assertEquals((await confirmBlock(d, { block_id: seed.id, ...cap })).blind_review, true);
    // deno-lint-ignore no-explicit-any
    assertEquals((await blindNext(d, cap) as any).block_id, seed.id);
    // Recognizing who it was keeps the pick, but it isn't counted as blind.
    const knew = await blindPick(d, { block_id: seed.id, tier: 2, recognized: true });
    assertEquals([knew.review.blinded, knew.review.first_tier, knew.review.not_blinded_reason], [false, 2, "Becket knew who it was about."]);
    assertEquals(await blindFinal(d, { review_id: knew.review.id, tier: 2 }), { outcome: "reviewed" });
    const later = await blindReport(d);
    assertEquals([later.blinded, later.not_blinded], [2, 3]);
  });

  await t.step("a new fact is linked to related facts, with the reason on record", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const first = await research(item("Larkspur turnout reached sixty percent in the 2024 mayoral election.", 1, "https://v.gov/1"));
    const second = await research(item("Larkspur turnout reached sixty percent in the 2020 mayoral election.", 1, "https://v.gov/2"));
    const pair = [first.block_id, second.block_id].sort();
    const [link] = await must(db.from("block_links").select("from_block_id, to_block_id, relation, status, note, decision_id")
      .in("from_block_id", pair).in("to_block_id", pair));
    assertEquals([link.relation, link.status, link.from_block_id], ["context", "proposed", pair[1]]);
    const { lines } = await linkLog(d, { block_id: pair[0] as string });
    const line = lines.find((l) => l.id === link.decision_id)!;
    assertEquals([line.reason, line.judge_model, line.actor, line.from_tier, line.to_tier], [link.note, "claude-haiku-5-5", "model", 1, 1]);
    assertEquals([line.from_text, line.to_text].sort(), [first.text, second.text].sort());
    assertEquals(line.similarity > 0.85, true);
    assertEquals(linkRequests.some((r) => /tier/i.test(r)), false);

    // Context is shown on the fact it explains, not the other way round.
    assertEquals((await blockDetail(d, { block_id: pair[0] as string })).related.map((r) => [r.related_id, r.relation]), [[pair[1], "context"]]);
    assertEquals((await blockDetail(d, { block_id: pair[1] as string })).related, []);

    // Compared once. A new wording brings the pair back, and the old line stays in the log.
    while ((await linkFacts(d, { limit: 40 })).compared);
    const before = calls;
    assertEquals(await linkFacts(d, {}), { compared: 0, made: {} });
    assertEquals(calls, before);
    await must(db.from("blocks").update({ claim_text: `${first.text} So said the clerk.` }).eq("id", first.block_id).select("id"));
    assertEquals((await linkFacts(d, { daily_cap_usd: 0 })).stopped, "Today's spending cap is reached.");
    assertEquals((await linkFacts(d, {})).compared >= 1, true);
    assertEquals((await linkLog(d, { block_id: pair[0] as string })).lines.filter((l) => l.from_block_id === pair[1]).length, 2);
  });

  await t.step("no stored tier changed", async () => {
    const moves = await must(db.from("tier_history").select("old_tier, new_tier").not("old_tier", "is", null));
    assertEquals(moves.filter((m) => m.old_tier !== m.new_tier), []);
  });

  // Last, because these move a stored tier.
  await t.step("research can't save a Tier 1 fact with no source, or with only an encyclopedia", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    await must(db.from("sentence_memory").insert({ sentence_hash: "bare", sentence_text: "bare", kind: "claim", outcome: [] }).select());
    const [q] = await must(db.from("claim_queue").insert({ sentence_hash: "bare", sentence_text: "bare", page_url: "https://p.com" }).select("id"));
    for (const exhibits of [[], [{ url: "https://en.wikipedia.org/wiki/X", location: "", source_type: "secondary" }]]) {
      const { saved } = await submitResults(d, embed, { results: [{ queue_id: q.id, items: [
        item("Fairmont has a port.", 2, "https://f.gov/1"), item("Fairmont has a lighthouse.", 1, "", { exhibits }),
        // deno-lint-ignore no-explicit-any
      ] as any }] });
      assertEquals(saved[0].ok, false);
      assertEquals(JSON.stringify(saved[0]).includes("needs at least one source"), true);
    }
    assertEquals((await like("Fairmont%")).length, 0);
  });

  await t.step("a claim nobody looked into gets no tier and stays queued", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const sentence = "Glenmoor has a tram and a canal.";
    const check = async (canalTier: number | null) => {
      recheck = { results: [{ index: 0, items: [
        item("Glenmoor runs a tram.", 3, "https://g.gov/1"), { ...item("Glenmoor dug a canal.", 3, "https://g.gov/2"), tier: canalTier },
      ] }] };
      const { results } = await checkSentences(d, embed, { url: "https://p.com", sentences: [sentence], daily_cap_usd: 5 }).finally(() => recheck = null);
      const [memory] = await must(db.from("sentence_memory").select("sentence_hash, pending").eq("sentence_text", sentence));
      const queue = await must(db.from("claim_queue").select("id, status").eq("sentence_hash", memory.sentence_hash));
      return { result: results[0], pending: memory.pending, queue };
    };
    const first = await check(null);
    assertEquals(first.result.status, "queued");
    assertEquals(first.result.items.map((i) => i.tier), [3, null]);
    assertEquals([first.pending, first.queue.map((q) => q.status)], [true, ["queued"]]);
    assertEquals((await like("Glenmoor%")).map((b) => b.claim_text), ["Glenmoor runs a tram."]);

    // A research session can't submit one either.
    const { saved } = await submitResults(d, embed, { results: [{ queue_id: first.queue[0].id, items: [
      { ...item("Glenmoor dug a canal.", 3, "https://g.gov/2"), tier: null },
      // deno-lint-ignore no-explicit-any
    ] as any }] });
    assertEquals([saved[0].ok, saved[0].error?.includes("needs a tier")], [false, true]);
  });

  await t.step("a live check with no source becomes Tier 3 and says why", () => {
    assertEquals(sourcedTier(1, "Widely known.", []), { tier: 3, reason: "Not verified: no source was attached. Widely known." });
    assertEquals(sourcedTier(4, "r", []).tier, 4);
  });

  await t.step("a challenge swaps sources and moves tiers, but never to an unsourced Tier 1", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const { block_id } = await research(item("Hartwell owns a ferry.", 1, "https://h.gov/old"));
    const challenge = (tier: number, urls: string[]) => {
      recheck = { outcome: "upheld", response: "r", text: "Hartwell owns a ferry.", tier, reason: "r", scope: null, as_of: null,
        exhibits: urls.map((url) => ({ url, location: "p. 1", source_type: "primary" })) };
      return challengeBlock(d, embed, { block_id, reason_type: "reasoning", note: "n", daily_cap_usd: 5 }).finally(() => recheck = null);
    };
    const now = async () => {
      const [b] = await like("Hartwell%");
      // deno-lint-ignore no-explicit-any
      return [b.tier, ...(b.block_exhibits as any[]).map((e) => e.exhibits.source_url)];
    };
    await challenge(1, ["https://h.gov/new"]);
    assertEquals(await now(), [1, "https://h.gov/new"]);
    await assertRejects(() => challenge(1, []), Error, "needs at least one source");
    assertEquals(await now(), [1, "https://h.gov/new"]);
    await challenge(3, []);
    assertEquals(await now(), [3]);
    await challenge(1, ["https://h.gov/back"]);
    assertEquals(await now(), [1, "https://h.gov/back"]);
  });

  await t.step("a claim whose only source was involved is flagged, never Tier 1, until independent evidence turns up", async () => {
    // deno-lint-ignore no-explicit-any
    const d = db as any;
    const police = { kind: "involved", name: "Rivertown police.", role: "policed the march" };
    const flag = { kind: "involved", name: "Rivertown police", role: "policed the march" };
    const none = { kind: "none", name: "", role: "" };
    const text = "At Rivertown 29 officers were hurt.";
    const stored = async (id: string) => (await must(db.from("blocks").select("tier, context").eq("id", id)))[0];
    const log = async (id: string) => (await must(db.from("tier_history").select("reason").eq("block_id", id).like("reason", "Flag%").order("created_at"))).map((h) => h.reason);

    // A live check that says Tier 1 anyway is saved as Tier 3, with the flag.
    recheck = { results: [{ index: 0, items: [item(text, 1, "https://police.gov/1", { only_source: police })] }] };
    const { results } = await checkSentences(d, embed, { url: "https://p.com", sentences: [text], daily_cap_usd: 5 }).finally(() => recheck = null);
    const saved = results[0].items[0];
    assertEquals([saved.tier, saved.reason, saved.only_source], [3, "Not independently confirmed. r", flag]);
    const id = saved.block_id!;
    assertEquals(await stored(id), { tier: 3, context: { only_source: flag } });

    // A research session is told to fix it instead.
    await must(db.from("sentence_memory").insert({ sentence_hash: "only", sentence_text: "only", kind: "claim", outcome: [] }).select());
    const [q] = await must(db.from("claim_queue").insert({ sentence_hash: "only", sentence_text: "only", page_url: "https://p.com" }).select("id"));
    // deno-lint-ignore no-explicit-any
    const refused = await submitResults(d, embed, { results: [{ queue_id: q.id, items: [item("Rivertown police hurt 40 marchers.", 1, "https://m.org", { only_source: police })] as any }] });
    assertEquals([refused.saved[0].ok, refused.saved[0].error?.includes("can't be Tier 1")], [false, true]);

    // The same source again leaves the flag on. A new one that wasn't involved takes it off.
    await research(item(text, 3, "https://police.gov/1", { only_source: none }));
    assertEquals((await stored(id)).context, { only_source: flag });
    const seen = await research(item(text, 1, "https://hospital.org/1", { only_source: none }));
    assertEquals([seen.tier, seen.only_source ?? null], [3, null]);
    assertEquals(await stored(id), { tier: 3, context: null });
    assertEquals(await log(id), ["Flag removed: independent evidence found (only source was Rivertown police)"]);

    // A challenge can put it on, but not on a Tier 1, and can take it off while raising the tier.
    const challenge = (tier: number, only_source: unknown) => {
      recheck = { outcome: "upheld", response: "r", text, tier, reason: "r", scope: null, as_of: null, only_source,
        exhibits: [{ url: "https://hospital.org/1", location: "p. 1", source_type: "primary" }] };
      return challengeBlock(d, embed, { block_id: id, reason_type: "reasoning", note: "n", daily_cap_usd: 5 }).finally(() => recheck = null);
    };
    await assertRejects(() => challenge(1, police), Error, "can't be Tier 1");
    assertEquals(await stored(id), { tier: 3, context: null });
    await challenge(3, { kind: "own_account", name: "", role: "" });
    assertEquals((await stored(id)).context, { only_source: { kind: "own_account", name: "", role: "" } });
    await challenge(1, none);
    assertEquals(await stored(id), { tier: 1, context: null });
    assertEquals((await log(id)).length, 3);
  });

  await t.step("the database refuses it even if the server's own check is skipped", async () => {
    const { error } = await db.rpc("save_block", { new_block: { claim_text: "Skipped check.", tier: 1 }, sources: [] });
    assertEquals(error?.message.startsWith("tier 1 needs a source"), true);
    assertEquals((await like("Skipped check.")).length, 0);
  });
});

Deno.test({ name: "member votes", sanitizeResources: false, sanitizeOps: false }, async (t) => {
  const { memberVotes, votesFor, voteRecords } = await import("../functions/verify-api/votes.ts");
  // deno-lint-ignore no-explicit-any
  const sb = db as any;
  const person = (person_id: string, lis_id: string | null, first_names: string[], last_name: string) =>
    ({ person_id, lis_id, full_name: `${first_names.at(-1)} ${last_name}`, first_names, last_name, source_url: "https://m.gov" });
  await must(db.from("congress_members").insert([
    person("A1", "S1", ["Joana"], "Alder"), person("B1", null, ["Robert", "Bobby"], "Birch"), person("B2", null, ["Dana"], "Birch"),
    person("R1", null, ["Pat"], "Rowan"), person("C1", null, ["Inés"], "Cedró"), person("Y1", null, ["Sam"], "Young"),
  ]).select());
  const roll = (chamber: string, bill: string, bill_names: string[], vote_date: string) => ({
    chamber, congress: 2, session: 1, roll_number: vote_date === "2001-01-01" ? 1 : 2, vote_date, bill, bill_names, question: "On Passage",
    result: "Passed", yeas: 0, nays: 0, present: 0, not_voting: 0, source_url: `https://${chamber}.gov/${bill}`, source_sha256: "x",
  });
  const rolls = await must(db.from("roll_calls").insert([
    roll("house", "S 5", ["Kit Rowan Act"], "2001-01-01"), roll("senate", "S. 5", ["Kit Rowan Act"], "2001-01-01"),
    roll("house", "H R 7", ["Harbor Act"], "2001-02-01"),
  ]).select("id, chamber, bill"));
  const vote = (roll: number, member_id: string, vote: string) =>
    ({ roll_call_id: rolls[roll].id, member_id, member_name: member_id, party: "X", state: member_id === "B2" ? "BB" : "AA", vote });
  await must(db.from("roll_call_votes").insert([
    vote(1, "S1", "yea"), vote(0, "B1", "nay"), vote(0, "B2", "yea"), vote(0, "R1", "nay"), vote(0, "C1", "present"),
    vote(0, "Y1", "not_voting"), vote(2, "B1", "yea"),
  ]).select());
  const evidence = async (sentence: string) =>
    (await votesFor(sb, [sentence]))[0].map((v) => `${v.name} ${v.chamber} ${v.bill} ${v.vote}`);

  await t.step("a sentence naming a member and a bill gets that vote, and only that bill's", async () => {
    assertEquals(await evidence("Sen. Joana Alder voted against the Kit Rowan Act."), ["Joana Alder senate S. 5 yea"]);
    assertEquals(await evidence("Alder voted against the Kit Rowan Act."), ["Joana Alder senate S. 5 yea"]);
    assertEquals(await evidence("Bobby Birch’s vote on the Harbor Act"), ["Bobby Birch house H R 7 yea"]);
    assertEquals(await evidence("Ines Cedro skipped S. 5."), ["Inés Cedró house S 5 present"]);
  });
  await t.step("the person a bill is named after isn't the member with that name", async () => {
    assertEquals(await evidence("The Kit Rowan Act passed."), []);
    assertEquals(await evidence("Pat Rowan opposed the Kit Rowan Act."), ["Pat Rowan house S 5 nay"]);
  });
  await t.step("shared, borrowed and everyday names give nothing", async () => {
    assertEquals(await evidence("Birch voted against the Kit Rowan Act."), []);
    assertEquals(await evidence("Morgan Alder voted against the Kit Rowan Act."), []);
    assertEquals(await evidence("Alder Jones voted against the Kit Rowan Act."), []);
    assertEquals(await evidence("Many young voters liked the Kit Rowan Act."), []);
    assertEquals(await evidence("Rep. Alder voted against the Kit Rowan Act."), []);
  });
  await t.step("no bill held, or no member named, gives nothing", async () => {
    assertEquals(await evidence("Joana Alder voted against the Meadow Act."), []);
    assertEquals(await voteRecords(sb, ["Joana Alder voted against the Meadow Act."]), "");
  });
  await t.step("the check's text numbers each sentence and links the record", async () => {
    const text = await voteRecords(sb, ["Nothing here.", "Joana Alder opposed the Kit Rowan Act."]);
    assertEquals(/\n1\. \[/.test(text) && !/\n0\. /.test(text) && text.includes("https://senate.gov/S. 5"), true);
  });
  await t.step("the action answers for one person, and says when a name fits two", async () => {
    const one = await memberVotes(sb, { member: "sen. joana alder", bill: "kit rowan act" });
    assertEquals([one.ambiguous, one.bill_held, one.people.map((p) => p.votes.map((v) => v.vote))], [false, true, [["yea"]]]);
    const two = await memberVotes(sb, { member: "Birch" });
    assertEquals([two.ambiguous, two.people.map((p) => [p.name, p.votes.length])], [true, [["Bobby Birch", 2], ["Dana Birch", 1]]]);
    assertEquals((await memberVotes(sb, { member: "Birch", state: "bb" })).people.map((p) => p.person_id), ["B2"]);
    assertEquals((await memberVotes(sb, { member: "B1" })).people[0].votes.length, 2);
    for (const bill of ["S 5", "S. 5", "s5"]) {
      assertEquals((await memberVotes(sb, { member: "Joana Alder", bill })).people[0].votes.length, 1);
    }
    const none = await memberVotes(sb, { member: "Joana Alder", bill: "Meadow Act" });
    assertEquals([none.bill_held, none.people[0].votes], [false, []]);
    assertEquals((await memberVotes(sb, { member: "Nobody Here" })).people, []);
    await assertRejects(() => memberVotes(sb, { member: " " }));
  });
  await t.step("a waiting claim comes with the record", async () => {
    const { queueNext } = await import("../functions/verify-api/check.ts");
    await must(db.from("sentence_memory").insert({ sentence_hash: "votes", sentence_text: "x", kind: "claim", outcome: [] }).select());
    await must(db.from("claim_queue").insert({ sentence_hash: "votes", sentence_text: "Joana Alder opposed the Kit Rowan Act.", page_url: "https://p.com", picked_at: "2001-01-01" }).select());
    const { items } = await queueNext(sb, { limit: 50 });
    // deno-lint-ignore no-explicit-any
    const withVotes = (items as any[]).filter((i) => i.roll_call_votes);
    assertEquals(withVotes.map((i) => [i.sentence_text, i.roll_call_votes[0].vote]), [["Joana Alder opposed the Kit Rowan Act.", "yea"]]);
    await must(db.from("claim_queue").delete().eq("sentence_hash", "votes").select());
  });
});

Deno.test("finding members stays far inside the server's 2 seconds of computing time", async () => {
  const { findMembers } = await import("../functions/verify-api/votes.ts");
  const letters = (n: number) => String.fromCharCode(97 + Math.floor(n / 26), 97 + (n % 26));
  const members = Array.from({ length: 600 }, (_, i) => ({
    person_id: `P${i}`, full_name: `Ann Mem${letters(i)}`, first_names: ["Ann"], last_name: `Mem${letters(i)}`,
  }));
  const chambers = new Map(members.map((m) => [m.person_id, new Set(["house"])]));
  const start = performance.now();
  for (let i = 0; i < 6; i++) {
    const found = findMembers(`Ann Mem${letters(i)} and Rep. Mem${letters(i + 9)} voted against it.`, members, chambers);
    assertEquals(found.flat().map((m) => m.member.person_id), [`P${i}`, `P${i + 9}`]);
  }
  const ms = performance.now() - start;
  assertEquals(ms < 300, true, `took ${Math.round(ms)} ms`);
});

Deno.test("ping answers only with the token, and uses no database or Claude", async () => {
  // Loads the real index.ts, catching its request handler instead of opening a port. The database
  // address goes nowhere, so a ping that read or wrote anything would fail.
  Deno.env.set("SUPABASE_URL", "http://localhost:1");
  Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", "x");
  Deno.env.set("TEEMVERIFY_TOKEN", "test-token");
  // deno-lint-ignore no-explicit-any
  const g = globalThis as any;
  g.Supabase = { ai: { Session: class {} } };
  let handler!: (req: Request) => Promise<Response>;
  const serve = Deno.serve;
  g.Deno.serve = (h: typeof handler) => { handler = h; };
  try {
    await import("../functions/verify-api/index.ts");
  } finally {
    g.Deno.serve = serve;
  }
  const ping = async (headers: Record<string, string>) => {
    const res = await handler(new Request("http://localhost/", { method: "POST", headers, body: '{"action":"ping"}' }));
    return [res.status, await res.json()];
  };
  const before = calls;
  assertEquals(await ping({ "x-teemverify-token": "test-token" }), [200, { ok: true }]);
  assertEquals(await ping({}), [401, { error: "Not allowed" }]);
  assertEquals(await ping({ "x-teemverify-token": "wrong" }), [401, { error: "Not allowed" }]);
  assertEquals(calls, before);
});

Deno.test("the check's schema goes out without text-or-null fields, and empty answers come back as null", async () => {
  const { CHECK_SCHEMA } = await import("../functions/verify-api/prompts.ts");
  const { restoreNulls, withoutNullText } = await import("../functions/verify-api/schema.ts");
  const mixed = (schema: unknown) => JSON.stringify(schema).match(/"type":\[/g)?.length ?? 0;
  // Claude's API refused the full schema as too large on Dec 27, 2026. Only the two numbers stay mixed.
  assertEquals(mixed(withoutNullText(CHECK_SCHEMA)), 2);
  const item = {
    text: "", tier: null, scope: "", as_of: "2026-12-27", resolve_by: "null",
    base_rate: { applies: false, examples_shown: null, rate: "" }, views: [{ position: "For", url: "" }],
  };
  assertEquals(restoreNulls(CHECK_SCHEMA, { results: [{ index: 0, items: [item] }] }), {
    results: [{ index: 0, items: [{
      text: "", tier: null, scope: null, as_of: "2026-12-27", resolve_by: null,
      base_rate: { applies: false, examples_shown: null, rate: null }, views: [{ position: "For", url: null }],
    }] }],
  });
});
