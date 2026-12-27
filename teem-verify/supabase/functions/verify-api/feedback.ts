// Becket's feedback from the claim card (Part 4 of the build brief):
//   confirm     -> the claim is marked reviewed, logged in tier history. A claim about politics or a
//                  public figure goes to blind review first (see blind.ts).
//   challenge   -> saved with its reason, note and link; Claude re-checks the claim with that
//                  evidence (web search, about 2 cents) and the outcome is logged.
//   reword      -> new wording is saved if it says the same thing; if it changes the claim,
//                  nothing is saved and the card offers a re-check instead.
//   prioritize  -> "Research this": a sentence goes to the front of the research queue.
// Every change is also written into sentence memory, so pages show the new label.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { ask, compare, enqueue, exhibitsFor, hash, type Item, noEncyclopedias, remember, spentToday, today } from "./check.ts";
import { sendToBlindReview } from "./blind.ts";
import { factCheckLeads } from "./factcheck.ts";
import { EMBEDDING_MODEL, exhibitId, hasSource, NEEDS_SOURCE } from "./library.ts";
import { flagChange, INVOLVED_NOT_TIER_1, type OnlySource, tidyOnlySource, withOnlySource } from "./onlysource.ts";
import { RECHECK_SCHEMA, RECHECK_SYSTEM } from "./prompts.ts";

type Embed = (text: string) => Promise<string>;

const REASON_TYPES = ["new_evidence", "wording_or_scope", "reasoning", "outdated"];
const MAX_RECHECK_SEARCHES = 4;
const MAX_RECHECK_FETCHES = 2;

// ---------- confirm ----------

export async function confirmBlock(
  supabase: SupabaseClient,
  { block_id, daily_cap_usd }: { block_id: string; daily_cap_usd: number },
) {
  const block = await loadBlock(supabase, block_id);
  if (await sendToBlindReview(supabase, block_id, daily_cap_usd)) return { status: block.status, blind_review: true };
  const { error } = await supabase.from("blocks").update({ status: "reviewed" }).eq("id", block_id);
  if (error) throw error;
  await logTier(supabase, block_id, block.tier, block.tier, "Confirmed by Becket", "becket");
  return { status: "reviewed" };
}

// ---------- challenge ----------

export async function challengeBlock(
  supabase: SupabaseClient,
  embed: Embed,
  { block_id, reason_type, note, link, daily_cap_usd }:
    { block_id: string; reason_type: string; note?: string; link?: string; daily_cap_usd: number },
) {
  if (!REASON_TYPES.includes(reason_type)) throw new Error("challenge needs a reason type");
  note = note?.trim() || undefined;
  link = link?.trim() || undefined;
  if (!note && !link) throw new Error("Add a note or a link");
  if (link && !/^https?:\/\/\S+$/.test(link)) throw new Error("The link should start with http:// or https://");
  if (!(Number(daily_cap_usd) >= 0)) throw new Error("needs daily_cap_usd");

  const block = await loadBlock(supabase, block_id);
  const exhibits = await exhibitsFor(supabase, block_id);
  // A copy of the claim before the re-check, so nothing it replaces is lost.
  const previous = {
    text: block.claim_text, tier: block.tier, status: block.status, reason: block.reason,
    scope: block.scope, as_of: block.as_of, exhibits, only_source: block.context?.only_source ?? null,
  };
  const { data: challenge, error } = await supabase.from("challenges")
    .insert({ block_id, reason_type, note, link, old_tier: block.tier, previous })
    .select("id").single();
  if (error) throw error;

  // The challenge is saved either way; the re-check waits if today's spending is used up.
  if (await spentToday(supabase) >= Number(daily_cap_usd)) {
    return { rechecked: false, response: "Saved. Today's spending cap is reached, so it hasn't been re-checked yet." };
  }

  try {
    const { data: sighting } = await supabase.from("sightings")
      .select("quoted_text").eq("block_id", block_id).order("seen_at", { ascending: false }).limit(1).maybeSingle();
    const leads = await factCheckLeads([block.claim_text]);
    const tools: unknown[] = [{ type: "web_search_20250305", name: "web_search", max_uses: MAX_RECHECK_SEARCHES }];
    if (link || leads) tools.push({ type: "web_fetch_20250910", name: "web_fetch", max_uses: MAX_RECHECK_FETCHES });

    const out = await ask(supabase, "recheck", {
      system: RECHECK_SYSTEM,
      messages: [{
        role: "user",
        content: JSON.stringify({
          today: today(),
          stored_claim: {
            text: block.claim_text, tier: block.tier, reason: block.reason,
            scope: block.scope, as_of: block.as_of, exhibits, only_source: block.context?.only_source ?? null,
          },
          seen_in_sentence: sighting?.quoted_text ?? null,
          challenge: { reason_type, note: note ?? null, link: link ?? null },
        }, null, 2) + leads,
      }],
      // deno-lint-ignore no-explicit-any
      tools: tools as any,
      output_config: { effort: "medium", format: { type: "json_schema", schema: RECHECK_SCHEMA } },
    });

    const found = noEncyclopedias(out.exhibits);
    // The stored label stands: the re-check didn't show what Tier 1 needs.
    if (out.tier === 1 && !hasSource(found)) throw new Error(NEEDS_SOURCE);
    const onlySource = tidyOnlySource(out.only_source);
    if (out.tier === 1 && onlySource) throw new Error(INVOLVED_NOT_TIER_1);
    const changedFlag = flagChange(block.context?.only_source ?? null, onlySource);

    const changedTier = out.tier !== block.tier;
    const changedText = out.text.trim() !== block.claim_text;
    const changed = changedTier || changedText || changedFlag !== null || out.scope !== block.scope || out.as_of !== block.as_of;
    const why = `Re-checked after a challenge (${reason_type.replaceAll("_", " ")}): ${out.response}`;

    const update: Record<string, unknown> = { tier: out.tier, reason: out.reason, scope: out.scope, as_of: out.as_of };
    update.context = withOnlySource(block.context, onlySource);
    // Any change is a fresh AI draft again; an unchanged label keeps Becket's review.
    if (changed) update.status = "ai_draft";
    if (changedText) {
      update.claim_text = out.text.trim();
      update.embedding = await embed(out.text.trim());
      await logWording(supabase, block_id, block.claim_text, out.text.trim(), "model", why);
    }
    // New sources go on before the label changes and old ones come off after, so a Tier 1 fact always has one.
    const { linkExhibit, drop } = await linkExhibits(supabase, block_id, found, link);
    const { error: updateError } = await supabase.from("blocks").update(update).eq("id", block_id);
    if (updateError) throw updateError;
    await unlinkExhibits(supabase, block_id, drop);
    if (changedTier) await logTier(supabase, block_id, block.tier, out.tier, why, "model");
    if (changedFlag) await logTier(supabase, block_id, out.tier, out.tier, changedFlag, "model");

    await supabase.from("challenges").update({
      status: "resolved",
      resolution: `${out.outcome === "upheld" ? "Upheld" : "Not upheld"}: ${out.response}`,
      new_tier: out.tier,
      exhibit_id: linkExhibit,
      resolved_at: new Date().toISOString(),
    }).eq("id", challenge.id);

    const patch = {
      text: out.text.trim(), tier: out.tier, reason: out.reason, scope: out.scope, as_of: out.as_of,
      exhibits: await exhibitsFor(supabase, block_id), only_source: onlySource,
    };
    await patchMemory(supabase, block_id, patch);
    return { rechecked: true, outcome: out.outcome, response: out.response, patch, status: changed ? "ai_draft" : block.status };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await supabase.from("challenges").update({ resolution: `Re-check failed: ${message}` }).eq("id", challenge.id);
    throw err;
  }
}

// ---------- research on a stored claim ----------

// Research by Claude Code on a claim already in the library (a fact-checker seed) revises that
// block rather than adding a second copy. Tier and wording changes are logged; exhibits it
// drops are unlinked but kept. A claim Becket reviewed is never overwritten: challenge it instead.
export async function reviseBlock(
  supabase: SupabaseClient,
  embed: Embed,
  blockId: string,
  item: Item,
  actor: string,
): Promise<Item> {
  const block = await loadBlock(supabase, blockId);
  if (block.status === "reviewed") throw new Error("This claim was reviewed by Becket; challenge it instead.");
  const tier = item.tier && item.tier >= 1 && item.tier <= 4 ? item.tier : 3;
  const exhibits = noEncyclopedias(item.exhibits);
  if (tier === 1 && !hasSource(exhibits)) throw new Error(NEEDS_SOURCE);
  const onlySource = tidyOnlySource(item.only_source);
  if (tier === 1 && onlySource) throw new Error(INVOLVED_NOT_TIER_1);
  const text = item.text.trim();
  const update: Record<string, unknown> = {
    tier, reason: item.reason, scope: item.scope, as_of: item.as_of, status: "ai_draft",
    context: withOnlySource(block.context, onlySource),
  };
  if (text !== block.claim_text) {
    update.claim_text = text;
    update.embedding = await embed(text);
    update.embedding_model = EMBEDDING_MODEL;
    await logWording(supabase, blockId, block.claim_text, text, actor, "Researched");
  }
  const { drop } = await linkExhibits(supabase, blockId, exhibits);
  const { error } = await supabase.from("blocks").update(update).eq("id", blockId);
  if (error) throw error;
  await unlinkExhibits(supabase, blockId, drop);
  if (tier !== block.tier) await logTier(supabase, blockId, block.tier, tier, item.reason, actor);
  const changedFlag = flagChange(block.context?.only_source ?? null, onlySource);
  if (changedFlag) await logTier(supabase, blockId, tier, tier, changedFlag, actor);

  const patch = {
    text, tier, reason: item.reason, scope: item.scope, as_of: item.as_of,
    exhibits: await exhibitsFor(supabase, blockId), only_source: onlySource,
  };
  await patchMemory(supabase, blockId, patch);
  return { ...item, ...patch, block_id: blockId };
}

// Sets or takes off a stored claim's "who's saying it" flag, and keeps the change in its history.
export async function setOnlySource(supabase: SupabaseClient, blockId: string, source: OnlySource | null, actor: string) {
  const block = await loadBlock(supabase, blockId);
  const change = flagChange(block.context?.only_source ?? null, source);
  if (!change) return;
  const { error } = await supabase.from("blocks")
    .update({ context: withOnlySource(block.context, source) }).eq("id", blockId);
  if (error) throw error;
  await logTier(supabase, blockId, block.tier, block.tier, change, actor);
  await patchMemory(supabase, blockId, { only_source: source });
}

// ---------- reword ----------

export async function rewordBlock(
  supabase: SupabaseClient,
  embed: Embed,
  { block_id, text, daily_cap_usd }: { block_id: string; text: string; daily_cap_usd: number },
) {
  text = text?.trim();
  if (!text) throw new Error("reword needs the new wording");
  const block = await loadBlock(supabase, block_id);
  if (text === block.claim_text) return { saved: false, relation: "same", unchanged: true };
  if (await spentToday(supabase) >= Number(daily_cap_usd)) {
    throw new Error("Today's spending cap is reached, so the new wording can't be compared yet.");
  }

  // The tier was earned by the old wording, so new wording keeps it only if it says the same thing.
  const [[, relation] = [0, "different"]] = await compare(supabase, [[text, block.claim_text]]);
  if (relation !== "same") return { saved: false, relation };

  const { error } = await supabase.from("blocks")
    .update({ claim_text: text, embedding: await embed(text), embedding_model: EMBEDDING_MODEL })
    .eq("id", block_id);
  if (error) throw error;
  await logWording(supabase, block_id, block.claim_text, text, "becket", "Reworded by Becket");
  await patchMemory(supabase, block_id, { text });
  return { saved: true, relation, patch: { text } };
}

// ---------- research this ----------

// Puts a sentence at the front of the research queue, even one first sorted as a non-claim:
// Becket picking it is reason enough to research it.
export async function prioritize(supabase: SupabaseClient, { sentence, url }: { sentence: string; url?: string }) {
  sentence = sentence?.trim();
  if (!sentence) throw new Error("prioritize needs a sentence");
  const sentenceHash = await hash(sentence);
  const { data: memory } = await supabase.from("sentence_memory")
    .select("outcome").eq("sentence_hash", sentenceHash).maybeSingle();
  const items: Item[] = memory?.outcome?.some((i: Item) => i.kind === "claim")
    ? memory.outcome
    : [{
      kind: "claim", text: sentence, tier: null, reason: "Waiting for research.", scope: null, as_of: null,
      resolve_by: null, exhibits: [], quote: null,
    }];
  await remember(supabase, sentenceHash, sentence, items, true);
  await enqueue(supabase, sentenceHash, sentence, url ?? "");
  const { error } = await supabase.from("claim_queue")
    .update({ status: "queued", picked_at: new Date().toISOString(), done_at: null })
    .eq("sentence_hash", sentenceHash);
  if (error) throw error;
  const { count } = await supabase.from("claim_queue")
    .select("id", { count: "exact", head: true }).eq("status", "queued").not("picked_at", "is", null);
  return { picked: true, picked_waiting: count ?? 1, items };
}

// ---------- helpers ----------

async function loadBlock(supabase: SupabaseClient, blockId: string) {
  if (!blockId) throw new Error("needs block_id");
  const { data, error } = await supabase.from("blocks")
    .select("id, claim_text, tier, status, scope, as_of, reason, context")
    .eq("id", blockId).single();
  if (error) throw error;
  return data;
}

async function logTier(supabase: SupabaseClient, blockId: string, oldTier: number, newTier: number, reason: string, actor: string) {
  const { error } = await supabase.from("tier_history")
    .insert({ block_id: blockId, old_tier: oldTier, new_tier: newTier, reason, actor });
  if (error) throw error;
}

async function logWording(supabase: SupabaseClient, blockId: string, oldText: string, newText: string, actor: string, note: string) {
  const { error } = await supabase.from("wording_history")
    .insert({ block_id: blockId, old_text: oldText, new_text: newText, actor, note });
  if (error) throw error;
}

// Links the re-check's exhibits to the block, reusing stored ones by address. Returns the challenge
// link's exhibit id, and the exhibits it dropped, for unlinkExhibits once the label is updated.
async function linkExhibits(
  supabase: SupabaseClient,
  blockId: string,
  exhibits: { url: string; location: string; source_type: string }[],
  link?: string,
): Promise<{ linkExhibit: string | null; drop: string[] }> {
  const { data: linked, error } = await supabase.from("block_exhibits")
    .select("exhibit_id, exhibits(source_url)").eq("block_id", blockId);
  if (error) throw error;
  // deno-lint-ignore no-explicit-any
  const byUrl = new Map(linked.map((row: any) => [row.exhibits.source_url, row.exhibit_id as string]));
  const keep = new Set<string>();
  let linkExhibit: string | null = null;
  for (const exhibit of exhibits) {
    let id = byUrl.get(exhibit.url);
    if (!id) {
      id = await exhibitId(supabase, exhibit);
      const { error: linkError } = await supabase.from("block_exhibits").insert({ block_id: blockId, exhibit_id: id });
      if (linkError) throw linkError;
    }
    keep.add(id);
    if (link && sameUrl(exhibit.url, link)) linkExhibit = id;
  }
  return { linkExhibit, drop: [...byUrl.values()].filter((id) => !keep.has(id)) };
}

// Dropped exhibits are only unlinked: they stay in the exhibits table (and in the challenge's copy
// of the claim before the re-check).
async function unlinkExhibits(supabase: SupabaseClient, blockId: string, drop: string[]) {
  if (!drop.length) return;
  const { error } = await supabase.from("block_exhibits").delete().eq("block_id", blockId).in("exhibit_id", drop);
  if (error) throw error;
}

function sameUrl(a: string, b: string) {
  const strip = (u: string) => u.replace(/^https?:\/\/(www\.)?/, "").replace(/[#?].*$/, "").replace(/\/$/, "");
  return strip(a) === strip(b);
}

// Rewrites every remembered sentence that holds this claim, so the next lookup shows the change.
async function patchMemory(supabase: SupabaseClient, blockId: string, patch: Partial<Item>) {
  const { data, error } = await supabase.from("sentence_memory")
    .select("sentence_hash, outcome")
    .filter("outcome", "cs", JSON.stringify([{ block_id: blockId }]));
  if (error) throw error;
  for (const row of data) {
    const outcome = row.outcome.map((i: Item) => i.block_id === blockId ? { ...i, ...patch } : i);
    await supabase.from("sentence_memory").update({ outcome }).eq("sentence_hash", row.sentence_hash);
  }
}
