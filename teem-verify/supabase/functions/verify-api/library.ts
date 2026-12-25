// Keeps the fact map clean (Build Queue, Dec 24, 2026): one block per claim, one row per source,
// and points from different embedding models never compared. Nothing here changes a stored tier.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { compare, spentToday } from "./check.ts";

// The model behind every embedding. Changing it means re-embedding every block (embed_missing).
export const EMBEDDING_MODEL = "gte-small";

// Comparing costs a fraction of a cent. Callers that don't send Becket's daily cap get this one,
// the extension's default. Never raise it without his yes.
const DEFAULT_DAILY_CAP_USD = 5;

const CLAIM_MATCH_THRESHOLD = 0.8;
const CANDIDATES = 3;

type Embed = (text: string) => Promise<string>;
type Exhibit = { url: string; location: string; source_type: string };
export type StoredMatch = { id: string; claim_text: string; tier: number; status: string; reason: string | null };

export const LINK_RELATIONS = ["coi", "supports", "counters", "context", "same_event"];

export async function topMatches(supabase: SupabaseClient, fn: string, embedding: string, threshold: number, count: number) {
  const { data, error } = await supabase.rpc(fn, {
    query_embedding: embedding,
    match_threshold: threshold,
    match_count: count,
    query_model: EMBEDDING_MODEL,
  });
  if (error) throw error;
  return data;
}

// The stored claim that says the same thing, and any that say the opposite. A close point on the
// map isn't enough: opposites score as high as true matches, so Claude compares the wording.
export async function findStored(
  supabase: SupabaseClient,
  { text, embedding, layer = null, threshold = CLAIM_MATCH_THRESHOLD }:
    { text: string; embedding: string; layer?: string | null; threshold?: number },
): Promise<{ same: StoredMatch | null; opposites: StoredMatch[] }> {
  let near: StoredMatch[] = await topMatches(supabase, "match_blocks", embedding, threshold, CANDIDATES);
  if (near.length) {
    // What was said, what it's called and why are separate claims, however alike they read.
    const { data, error } = await supabase.from("blocks").select("id, layer").in("id", near.map((b) => b.id));
    if (error) throw error;
    const layers = new Map(data.map((b) => [b.id, b.layer]));
    near = near.filter((b) => (layers.get(b.id) ?? null) === layer);
  }
  if (!near.length) return { same: null, opposites: [] };
  if (await spentToday(supabase) >= DEFAULT_DAILY_CAP_USD) {
    throw new Error("Today's spending cap is reached, so this claim can't be compared with the library yet.");
  }
  const relations = new Map(await compare(supabase, near.map((b) => [text, b.claim_text])));
  return {
    same: near.find((_, i) => relations.get(i) === "same") ?? null,
    opposites: near.filter((_, i) => relations.get(i) === "opposite"),
  };
}

// The stored exhibit with this address and location, added if there isn't one.
export async function exhibitId(supabase: SupabaseClient, exhibit: Exhibit): Promise<string> {
  const find = async () => {
    const { data, error } = await supabase.from("exhibits").select("id, location").eq("source_url", exhibit.url);
    if (error) throw error;
    return data.find((row) => (row.location ?? "") === (exhibit.location ?? ""))?.id as string | undefined;
  };
  const stored = await find();
  if (stored) return stored;
  const { data, error } = await supabase.from("exhibits")
    .insert({ source_url: exhibit.url, location: exhibit.location, source_type: exhibit.source_type })
    .select("id").single();
  if (!error) return data.id;
  // Another request saved the same source a moment ago.
  const saved = error.code === "23505" ? await find() : undefined;
  if (!saved) throw error;
  return saved;
}

// Does it have what Tier 1 needs: a web link to a primary record or reporting? An encyclopedia or a
// fact-checker's verdict alone doesn't count. The database applies the same test (016).
export function hasSource(exhibits: { url: string; source_type?: string }[] | null | undefined): boolean {
  return (exhibits ?? []).some((e) => ["primary", "secondary"].includes(e.source_type ?? "") && /^https?:\/\/\S+$/i.test(e.url));
}

export const NEEDS_SOURCE = "A Tier 1 fact needs at least one source: a link to a primary record or original reporting";

// A live check that claims Tier 1 with no source is saved as Tier 3, and says why.
export function sourcedTier(tier: number, reason: string, exhibits: { url: string; source_type?: string }[]) {
  if (tier !== 1 || hasSource(exhibits)) return { tier, reason };
  return { tier: 3, reason: `Not verified: no source was attached. ${reason ?? ""}`.trim() };
}

// Saves a block and its sources in one step, so neither is ever stored without the other.
export async function saveBlock(supabase: SupabaseClient, block: Record<string, unknown>, exhibits: { url: string; source_type?: string }[]): Promise<string> {
  const { data, error } = await supabase.rpc("save_block", { new_block: block, sources: exhibits });
  if (error) throw error;
  return data;
}

export async function addExhibits(supabase: SupabaseClient, blockId: string, exhibits: Exhibit[]) {
  const ids = new Set<string>();
  for (const exhibit of exhibits) ids.add(await exhibitId(supabase, exhibit));
  if (!ids.size) return;
  const { error } = await supabase.from("block_exhibits").upsert(
    [...ids].map((exhibit_id) => ({ block_id: blockId, exhibit_id })),
    { onConflict: "block_id,exhibit_id", ignoreDuplicates: true },
  );
  if (error) throw error;
}

// Research reached a different tier than the stored one: Becket's to settle, never overwritten.
export async function queueTierReview(
  supabase: SupabaseClient,
  block: StoredMatch,
  found: { text: string; tier: number; reason: string; actor: string },
) {
  const { error } = await supabase.from("review_items").insert({
    kind: "tier_mismatch",
    block_id: block.id,
    detail: { stored_tier: block.tier, found_tier: found.tier, found_text: found.text, found_reason: found.reason, actor: found.actor },
  });
  if (error) throw error;
}

// Suggests a link between two blocks. An existing link, confirmed or not, stays as it is.
export async function proposeLink(
  supabase: SupabaseClient,
  link: { from_block_id: string; to_block_id: string; relation: string; note?: string | null; actor: string },
) {
  if (!LINK_RELATIONS.includes(link.relation)) throw new Error(`relation must be one of ${LINK_RELATIONS.join(", ")}`);
  const { error } = await supabase.from("block_links").upsert(
    { ...link, note: link.note ?? null, status: "proposed" },
    { onConflict: "from_block_id,to_block_id,relation", ignoreDuplicates: true },
  );
  if (error) throw error;
}

// Compares the closest stored pairs and lists the ones that say the same thing. Merges nothing.
export async function reportDuplicates(supabase: SupabaseClient, { limit = 20 }: { limit?: number }) {
  const { data: pairs, error } = await supabase.rpc("likely_duplicates", { match_count: Math.min(Number(limit) || 20, 40) });
  if (error) throw error;
  if (pairs.length) {
    if (await spentToday(supabase) >= DEFAULT_DAILY_CAP_USD) throw new Error("Today's spending cap is reached.");
    // deno-lint-ignore no-explicit-any
    const relations = new Map(await compare(supabase, pairs.map((p: any) => [p.a_text, p.b_text])));
    // deno-lint-ignore no-explicit-any
    const rows = pairs.flatMap((p: any, i: number) => relations.has(i) ? [{
      kind: "possible_duplicate", block_id: p.a_id, other_block_id: p.b_id,
      detail: { relation: relations.get(i), similarity: p.similarity, tiers: [p.a_tier, p.b_tier] },
      status: relations.get(i) === "same" ? "open" : "not_duplicate",
    }] : []);
    const { error: saveError } = await supabase.from("review_items").insert(rows);
    if (saveError) throw saveError;
  }
  const { data: open, error: openError } = await supabase.from("review_items")
    .select("id, detail, a: blocks!review_items_block_id_fkey(id, claim_text, tier), b: blocks!review_items_other_block_id_fkey(id, claim_text, tier)")
    .eq("kind", "possible_duplicate").eq("status", "open").order("created_at");
  if (openError) throw openError;
  return { compared: pairs.length, duplicates: open };
}
