// TeemVerify server function: the only door into the block store.
// Deployed with scripts/deploy.ps1, JWT verification turned off;
// callers prove themselves with the TEEMVERIFY_TOKEN secret instead.
//
// Actions (POST JSON with an "action" field):
//   match          { text, threshold?, count? } -> blocks whose meaning is close to text
//   embed_missing  { limit? }                   -> fills in embeddings for blocks that lack one
//   export         {}                           -> every row of every block store table, as JSON
//   lookup         { url, sentences, daily_cap_usd } -> cheap labelling of up to 20 sentences;
//                                                     claims go to the research queue (see check.ts)
//   check          { url, sentences, daily_cap_usd } -> researches up to 6 sentences now
//   queue_next     { limit?, stream? }          -> claims waiting for research, most-seen first
//   submit_results { results }                  -> research findings from Claude Code
//   queue_add      { entries }                  -> candidate claims from a fetcher (GDELT, ...), skipping
//                                                     ones already in the library (see batch.ts)
//   batch_stats    { since }                    -> what research produced since then (batch report)
//   batch_log      { started_at, block_target?, notion_url?, note? } -> logs a finished batch run
//   read_images    { images, daily_cap_usd }    -> text found in up to 4 post images (see images.ts)
//   block_detail   { block_id }                 -> a stored claim with its exhibits and tier history
//   confirm        { block_id, daily_cap_usd }  -> Becket marks a claim reviewed (see feedback.ts); one
//                                                     about politics goes to blind review instead
//   blind_next     { daily_cap_usd }            -> the next claim to judge, names hidden (see blind.ts)
//   blind_prepare  { daily_cap_usd }            -> hides the names in the next few claims ahead of time
//   blind_pick     { block_id, tier, recognized? } -> logs the first pick, then shows everything
//   blind_final    { review_id, tier, reason? } -> logs the final pick; a change needs a reason
//   blind_report   {}                           -> how often the reveal changed the pick
//   challenge      { block_id, reason_type, note?, link?, daily_cap_usd } -> saved, then re-checked
//   reword         { block_id, text, daily_cap_usd } -> new wording, kept only if it means the same
//   prioritize     { sentence, url? }           -> "Research this": front of the research queue
//   check_exhibit  { image_url, url, context?, daily_cap_usd } -> an exhibit's provenance, checked now
//   queue_exhibit  { image_url, url }           -> an exhibit to the front of the research queue
//   link_blocks    { from_block_id, to_block_id, relation?, note, model? } -> proposes a link between
//                                                     two blocks and logs why (see links.ts)
//   link_facts     { limit?, daily_cap_usd? }   -> compares up to 40 close pairs of facts and links the
//                                                     related ones; every decision is logged with its reason
//   link_log       { block_id?, since?, offset? } -> the log of link decisions, 200 a page
//   report_duplicates { limit? }                -> compares close pairs of blocks and lists likely
//                                                     duplicates for review; merges nothing (see library.ts)
//   add_say_do     { pair }                     -> a dated statement-action pair, entered by hand
//                                                     (see saydo.ts); shown on say-do cards
//   audit_pool     {}                           -> how many facts wait for audit (see audit.ts)
//   audit_candidates {}                         -> every researched claim waiting for audit, no tiers
//   audit_draw     { size?, cause_ids?, required_ids? } -> a new audit's entries, without the AI's
//                                                     tiers; with cause_ids, 8 in 10 are cause claims
//   audit_chain    { audit_id, chains }         -> the links each cause claim was split into
//   audit_answer   { audit_id, answers }        -> logs Becket's answers; mismatches go to review
//   audit_report   { audit_id, notion_url? }    -> error rate by tier for text facts; cause claims
//                                                     and relevance apart
//   audit_relevance {}                          -> claims Becket said would or wouldn't matter to voters
//   member_votes   { member, bill?, state?, chamber? } -> how a member of Congress voted, from the official
//                                                     roll calls held; free, no Claude call (see votes.ts)
//   ping           {}                           -> { ok: true } if the server is up; free, touches no data
//   spend          {}                           -> what Claude calls have cost so far today (UTC)

import { createClient } from "npm:@supabase/supabase-js@2";
import { blockDetail, checkSentences, linkBlocks, lookupSentences, queueNext, spentToday, submitResults } from "./check.ts";
import { checkExhibit, queueExhibit } from "./exhibits.ts";
import { auditAnswer, auditCandidates, auditChain, auditDraw, auditPool, auditRelevance, auditReport } from "./audit.ts";
import { blindFinal, blindNext, blindPick, blindPrepare, blindReport } from "./blind.ts";
import { batchLog, batchStats, queueAdd } from "./batch.ts";
import { challengeBlock, confirmBlock, prioritize, rewordBlock } from "./feedback.ts";
import { readImages } from "./images.ts";
import { EMBEDDING_MODEL, reportDuplicates, topMatches } from "./library.ts";
import { linkFacts, linkLog } from "./links.ts";
import { addSayDo } from "./saydo.ts";
import { memberVotes } from "./votes.ts";

const supabase = createClient(
  Deno.env.get("SUPABASE_URL")!,
  Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
);

// Supabase's built-in gte-small model: 384 numbers per sentence.
const model = new Supabase.ai.Session(EMBEDDING_MODEL);

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "content-type, x-teemverify-token",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

function reply(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...corsHeaders, "Content-Type": "application/json; charset=utf-8" },
  });
}

async function embed(text: string): Promise<string> {
  const vector = await model.run(text, { mean_pool: true, normalize: true });
  // pgvector reads vectors written as "[0.1,0.2,...]".
  return JSON.stringify(vector);
}

async function match(text: string, threshold = 0.85, count = 5) {
  return { matches: await topMatches(supabase, "match_blocks", await embed(text), threshold, count) };
}

// Also re-embeds blocks whose embedding came from another model, or from an unknown one.
const NEEDS_EMBEDDING = `embedding.is.null,embedding_model.is.null,embedding_model.neq.${EMBEDDING_MODEL}`;

// A few at a time: embedding is processor-heavy, and the free tier stops long requests.
async function embedMissing(limit = 8) {
  const { data: blocks, error } = await supabase
    .from("blocks")
    .select("id, claim_text")
    .or(NEEDS_EMBEDDING)
    .limit(Math.min(Number(limit) || 8, 100));
  if (error) throw error;

  for (const block of blocks) {
    const { error: updateError } = await supabase
      .from("blocks")
      .update({ embedding: await embed(block.claim_text), embedding_model: EMBEDDING_MODEL })
      .eq("id", block.id);
    if (updateError) throw updateError;
  }
  const { count } = await supabase.from("blocks").select("id", { count: "exact", head: true }).or(NEEDS_EMBEDDING);
  return { embedded: blocks.length, remaining: count ?? 0 };
}

const EXPORT_TABLES = [
  "blocks",
  "exhibits",
  "block_exhibits",
  "tier_history",
  "sightings",
  "challenges",
  "non_fact_tags",
  "api_spend",
  "sentence_memory",
  "claim_queue",
  "image_memory",
  "wording_history",
  "seed_reviews",
  "block_links",
  "link_decisions",
  "link_checks",
  "say_do_pairs",
  "research_batches",
  "tier_guard_log",
  "review_items",
  "audits",
  "audit_entries",
  "audit_links",
  "audit_skips",
  "blind_versions",
  "blind_reviews",
];
const PAGE_SIZE = 1000;

async function exportAll() {
  const tables: Record<string, unknown[]> = {};
  for (const table of EXPORT_TABLES) {
    const rows: unknown[] = [];
    // Supabase returns at most 1000 rows per request, so read in pages.
    for (let from = 0; ; from += PAGE_SIZE) {
      const { data, error } = await supabase
        .from(table)
        .select("*")
        .range(from, from + PAGE_SIZE - 1);
      if (error) throw error;
      rows.push(...data);
      if (data.length < PAGE_SIZE) break;
    }
    tables[table] = rows;
  }
  return { exported_at: new Date().toISOString(), tables };
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: corsHeaders });
  if (req.method !== "POST") return reply({ error: "Use POST" }, 405);

  if (req.headers.get("x-teemverify-token") !== Deno.env.get("TEEMVERIFY_TOKEN")) {
    return reply({ error: "Not allowed" }, 401);
  }

  try {
    const body = await req.json();
    switch (body.action) {
      case "ping":
        return reply({ ok: true });
      case "match":
        if (typeof body.text !== "string" || !body.text.trim()) {
          return reply({ error: "match needs text" }, 400);
        }
        return reply(await match(body.text, body.threshold, body.count));
      case "embed_missing":
        return reply(await embedMissing(body.limit));
      case "export":
        return reply(await exportAll());
      case "lookup":
        return reply(await lookupSentences(supabase, embed, body));
      case "check":
        return reply(await checkSentences(supabase, embed, body));
      case "block_detail":
        return reply(await blockDetail(supabase, body));
      case "read_images":
        return reply(await readImages(supabase, body));
      case "queue_next":
        return reply(await queueNext(supabase, body));
      case "submit_results":
        return reply(await submitResults(supabase, embed, body));
      case "confirm":
        return reply(await confirmBlock(supabase, body));
      case "challenge":
        return reply(await challengeBlock(supabase, embed, body));
      case "reword":
        return reply(await rewordBlock(supabase, embed, body));
      case "prioritize":
        return reply(await prioritize(supabase, body));
      case "check_exhibit":
        return reply(await checkExhibit(supabase, embed, body));
      case "queue_exhibit":
        return reply(await queueExhibit(supabase, body));
      case "link_blocks":
        return reply(await linkBlocks(supabase, body));
      case "link_facts":
        return reply(await linkFacts(supabase, body));
      case "link_log":
        return reply(await linkLog(supabase, body));
      case "report_duplicates":
        return reply(await reportDuplicates(supabase, body));
      case "queue_add":
        return reply(await queueAdd(supabase, embed, body));
      case "batch_stats":
        return reply(await batchStats(supabase, body));
      case "batch_log":
        return reply(await batchLog(supabase, body));
      case "audit_pool":
        return reply(await auditPool(supabase));
      case "audit_candidates":
        return reply(await auditCandidates(supabase));
      case "audit_chain":
        return reply(await auditChain(supabase, body));
      case "audit_draw":
        return reply(await auditDraw(supabase, body));
      case "audit_answer":
        return reply(await auditAnswer(supabase, body));
      case "audit_report":
        return reply(await auditReport(supabase, body));
      case "audit_relevance":
        return reply(await auditRelevance(supabase));
      case "blind_next":
        return reply(await blindNext(supabase, body));
      case "blind_prepare":
        return reply(await blindPrepare(supabase, body));
      case "blind_pick":
        return reply(await blindPick(supabase, body));
      case "blind_final":
        return reply(await blindFinal(supabase, body));
      case "blind_report":
        return reply(await blindReport(supabase));
      case "add_say_do":
        return reply(await addSayDo(supabase, body));
      case "member_votes":
        return reply(await memberVotes(supabase, body));
      case "spend":
        return reply({ spent_today_usd: await spentToday(supabase) });
      default:
        return reply({ error: `Unknown action: ${body.action}` }, 400);
    }
  } catch (err) {
    console.error(err);
    return reply({ error: err instanceof Error ? err.message : String(err) }, 500);
  }
});
