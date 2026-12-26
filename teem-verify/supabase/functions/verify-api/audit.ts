// Becket's audit of researched Tier 1 and Tier 4 facts (see .claude/skills/audit). He says what the
// source shows before he sees the AI's tier. Nothing here changes a tier: mismatches go to review.
// He also says whether the fact would matter to a lot of voters. That's stored and reported apart
// from accuracy, and only helps choose what gets researched next.
// Most entries are cause claims ("kind": "cause"). Those are split into links, and he says how well
// the evidence supports each one. They're reported apart from the text facts and have no error rate.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { exhibitsFor } from "./check.ts";

const ANSWERS = { proves: 1, disproves: 4, neither: null } as const;
type Answer = keyof typeof ANSWERS;

// From weakest to strongest. A chain is only as strong as its weakest link, so that link is compared
// with the AI's tier. Only a clear conflict counts: a Tier 2 conclusion may rest on weak or strong
// evidence, and Tier 3 (unverified) may rest on weak evidence or none.
const SUPPORT = ["not_at_all", "weakly", "strongly"] as const;
type Support = typeof SUPPORT[number];
const FITS_TIER: Record<number, Support[]> = {
  1: ["strongly"], 2: ["strongly", "weakly"], 3: ["weakly", "not_at_all"], 4: ["not_at_all"],
};

// How many facts are waiting, and the refuted claims, so the ones about named people can be picked.
export async function auditPool(supabase: SupabaseClient) {
  const { data: tier4, error } = await supabase.from("audit_pool").select("id, claim_text").eq("tier", 4).limit(1000);
  if (error) throw error;
  const { count, error: countError } = await supabase.from("audit_pool").select("id", { count: "exact", head: true });
  if (countError) throw countError;
  return { waiting: count ?? 0, tier4 };
}

// Every researched claim waiting for audit, without tiers, so the cause claims can be picked out.
export async function auditCandidates(supabase: SupabaseClient) {
  const { data, error } = await supabase.from("audit_candidates").select("id, claim_text").order("id").limit(1000);
  if (error) throw error;
  return { candidates: data };
}

// Draws the audit. The tiers stay out of the answer, so they can't slip onto the page. With cause_ids
// (every waiting cause claim) it draws eight cause claims in ten; without, text facts only.
export async function auditDraw(
  supabase: SupabaseClient,
  { size = 10, required_ids = [], cause_ids }: { size?: number; required_ids?: string[]; cause_ids?: string[] },
) {
  const { data: auditId, error } = cause_ids
    ? await supabase.rpc("draw_mixed_audit", { audit_size: Number(size), cause_ids, required_ids })
    : await supabase.rpc("draw_audit", { audit_size: Number(size), required_ids });
  if (error) throw new Error(error.message);
  const { data, error: readError } = await supabase.from("audit_entries")
    .select("position, block_id, kind, required, claim_text, block: blocks(scope, as_of)")
    .eq("audit_id", auditId).order("position");
  if (readError) throw readError;
  const entries = [];
  // deno-lint-ignore no-explicit-any
  for (const row of data as any[]) {
    entries.push({
      position: row.position, kind: row.kind, claim: row.claim_text, scope: row.block.scope, as_of: row.block.as_of,
      exhibits: await exhibitsFor(supabase, row.block_id),
      ...(row.kind === "cause" ? { linked: await linkedClaims(supabase, row.block_id) } : {}),
    });
  }
  if (!cause_ids) return { audit_id: auditId, entries };
  // deno-lint-ignore no-explicit-any
  const random = (data as any[]).filter((row) => !row.required);
  const cause = random.filter((row) => row.kind === "cause").length;
  const wanted = Math.round(Number(size) * 0.8);
  return {
    audit_id: auditId,
    mix: { cause, text: random.length - cause, cause_wanted: wanted, cause_short: wanted - cause, named_people: data.length - random.length },
    entries,
  };
}

// The stored claims linked to a cause claim: raw material for its chain, the other possible causes
// and the strongest counterpoint. Links are AI proposals until Becket confirms them.
async function linkedClaims(supabase: SupabaseClient, blockId: string) {
  const { data, error } = await supabase.from("block_links")
    .select("from_block_id, to_block_id, relation, from: blocks!from_block_id(claim_text), to: blocks!to_block_id(claim_text)")
    .or(`from_block_id.eq.${blockId},to_block_id.eq.${blockId}`);
  if (error) throw error;
  const linked = [];
  // deno-lint-ignore no-explicit-any
  for (const row of data as any[]) {
    const incoming = row.to_block_id === blockId;
    linked.push({
      relation: incoming ? row.relation : `this claim ${row.relation} it`,
      claim: (incoming ? row.from : row.to).claim_text,
      exhibits: await exhibitsFor(supabase, incoming ? row.from_block_id : row.to_block_id),
    });
  }
  return linked;
}

// Saves the links each cause claim was split into, so the answers have something fixed to attach to.
// They can be replaced until one of them is answered.
export async function auditChain(
  supabase: SupabaseClient,
  { audit_id, chains }: { audit_id: string; chains: { position: number; links: string[] }[] },
) {
  if (!audit_id || !Array.isArray(chains)) throw new Error("audit_chain needs audit_id and chains");
  const kinds = await entryKinds(supabase, audit_id);
  const { data: old, error } = await supabase.from("audit_links").select("position, supports").eq("audit_id", audit_id);
  if (error) throw error;
  for (const { position, links } of chains) {
    if (kinds.get(position) !== "cause") throw new Error(`Entry ${position}: isn't a cause claim in this audit`);
    if (!Array.isArray(links) || !links.length || links.some((l) => typeof l !== "string" || !l.trim())) {
      throw new Error(`Entry ${position}: needs at least one link, in words`);
    }
    if (old.some((l) => l.position === position && l.supports)) throw new Error(`Entry ${position}: already has an answer`);
  }
  if (new Set(chains.map((c) => c.position)).size !== chains.length) throw new Error("Each entry can be given only once");
  for (const { position, links } of chains) {
    const { error: clearError } = await supabase.from("audit_links").delete().eq("audit_id", audit_id).eq("position", position);
    if (clearError) throw clearError;
    const { error: saveError } = await supabase.from("audit_links")
      .insert(links.map((text, i) => ({ audit_id, position, link: i + 1, link_text: text.trim() })));
    if (saveError) throw saveError;
  }
  return { saved: chains.map(({ position, links }) => ({ position, links: links.length })) };
}

async function entryKinds(supabase: SupabaseClient, auditId: string) {
  const { data, error } = await supabase.from("audit_entries").select("position, kind").eq("audit_id", auditId);
  if (error) throw error;
  return new Map<number, string>(data.map((e) => [e.position, e.kind]));
}

// A text fact takes "answer". A cause claim takes "link" and "supports", one link at a time.
type AuditAnswer = { position: number; answer?: Answer; link?: number; supports?: Support; matters?: boolean; note?: string };

// Logs answers. The two questions can be answered together or apart, and each answer is final: a
// second answer to the same question is refused.
export async function auditAnswer(
  supabase: SupabaseClient,
  { audit_id, answers }: { audit_id: string; answers: AuditAnswer[] },
) {
  if (!audit_id || !Array.isArray(answers)) throw new Error("audit_answer needs audit_id and answers");
  // Everything is checked before anything is saved.
  const kinds = await entryKinds(supabase, audit_id);
  for (const { position, answer, matters, link, supports } of answers) {
    if (answer === undefined && matters === undefined && supports === undefined) {
      throw new Error(`Entry ${position}: needs answer, supports or matters`);
    }
    if (supports !== undefined && !SUPPORT.includes(supports)) {
      throw new Error(`Entry ${position}: supports must be strongly, weakly or not_at_all`);
    }
    if ((supports === undefined) !== (link === undefined)) throw new Error(`Entry ${position}: link and supports go together`);
    if (kinds.get(position) === "cause" && answer !== undefined) {
      throw new Error(`Entry ${position}: is a cause claim, answered link by link`);
    }
    if (kinds.get(position) === "text" && supports !== undefined) throw new Error(`Entry ${position}: is a text fact, not a cause claim`);
    if (answer !== undefined && !Object.hasOwn(ANSWERS, answer)) {
      throw new Error(`Entry ${position}: answer must be proves, disproves or neither`);
    }
    if (matters !== undefined && typeof matters !== "boolean") throw new Error(`Entry ${position}: matters must be true or false`);
  }
  const logged = [];
  for (const { position, answer, matters, note, link, supports } of answers) {
    const mattersLogged = matters === undefined ? {} : { matters_logged: await logMatters(supabase, audit_id, position, matters) };
    if (supports !== undefined) {
      logged.push({ position, link, ...await logLink(supabase, audit_id, position, link!, supports, note), ...mattersLogged });
      continue;
    }
    if (answer === undefined) {
      // No tier here: the accuracy question may still be open.
      logged.push({ position, ...mattersLogged });
      continue;
    }
    const { data: entry, error } = await supabase.from("audit_entries")
      .update({ answer, note: note ?? null, answered_at: new Date().toISOString() })
      .eq("audit_id", audit_id).eq("position", position).is("answer", null)
      .select("block_id, claim_text, ai_tier").maybeSingle();
    if (error) throw error;
    if (!entry) {
      logged.push({ position, logged: false, reason: "No such entry, or it was already answered", ...mattersLogged });
      continue;
    }
    const agrees = ANSWERS[answer] === entry.ai_tier;
    if (!agrees) {
      const { error: reviewError } = await supabase.from("review_items").insert({
        kind: "audit_mismatch", block_id: entry.block_id,
        detail: { audit_id, position, answer, ai_tier: entry.ai_tier, claim: entry.claim_text, note: note ?? null },
      });
      if (reviewError) throw reviewError;
    }
    logged.push({ position, logged: true, ai_tier: entry.ai_tier, agrees, ...mattersLogged });
  }
  return { logged };
}

const weakest = (answers: Support[]) => SUPPORT.find((s) => answers.includes(s))!;

// Logs one link's answer. The AI's tier stays hidden until every link of the claim is answered.
async function logLink(supabase: SupabaseClient, auditId: string, position: number, link: number, supports: Support, note?: string) {
  const { data: saved, error } = await supabase.from("audit_links")
    .update({ supports, note: note ?? null, answered_at: new Date().toISOString() })
    .eq("audit_id", auditId).eq("position", position).eq("link", link).is("supports", null)
    .select("link").maybeSingle();
  if (error) throw error;
  if (!saved) return { logged: false, reason: "No such link, or it was already answered" };
  const { data: links, error: linksError } = await supabase.from("audit_links")
    .select("link, link_text, supports, note").eq("audit_id", auditId).eq("position", position).order("link");
  if (linksError) throw linksError;
  const left = links.filter((l) => !l.supports).length;
  if (left) return { logged: true, links_left: left };
  const { data: entry, error: entryError } = await supabase.from("audit_entries")
    .select("block_id, claim_text, ai_tier").eq("audit_id", auditId).eq("position", position).single();
  if (entryError) throw entryError;
  const weakest_link = weakest(links.map((l) => l.supports));
  const agrees = FITS_TIER[entry.ai_tier].includes(weakest_link);
  if (!agrees) {
    const { error: reviewError } = await supabase.from("review_items").insert({
      kind: "audit_mismatch", block_id: entry.block_id,
      detail: { audit_id: auditId, position, kind: "cause", weakest_link, ai_tier: entry.ai_tier, claim: entry.claim_text, links },
    });
    if (reviewError) throw reviewError;
  }
  return { logged: true, links_left: 0, weakest_link, ai_tier: entry.ai_tier, agrees };
}

// False if there's no such entry, or the question was already answered.
async function logMatters(supabase: SupabaseClient, auditId: string, position: number, matters: boolean) {
  const { data, error } = await supabase.from("audit_entries")
    .update({ matters_to_voters: matters, matters_answered_at: new Date().toISOString() })
    .eq("audit_id", auditId).eq("position", position).is("matters_to_voters", null)
    .select("position").maybeSingle();
  if (error) throw error;
  return Boolean(data);
}

// The error rate with its sample size, by tier. Required claims about named people are counted
// apart, because they weren't picked at random. Relevance is a separate part of the report and never
// touches the error rate. The error rate covers text facts only: it says nothing about cause claims,
// which have their own part.
export async function auditReport(
  supabase: SupabaseClient,
  { audit_id, notion_url }: { audit_id: string; notion_url?: string },
) {
  if (!audit_id) throw new Error("audit_report needs audit_id");
  if (notion_url) {
    const { error } = await supabase.from("audits").update({ notion_url }).eq("id", audit_id);
    if (error) throw error;
  }
  const { data, error } = await supabase.from("audit_entries")
    .select("position, required, kind, claim_text, ai_tier, answer, note, matters_to_voters").eq("audit_id", audit_id).order("position");
  if (error) throw error;
  const text = data.filter((e) => e.kind === "text");
  const answered = text.filter((e) => e.answer);
  const wrong = (e: { answer: Answer; ai_tier: number }) => ANSWERS[e.answer] !== e.ai_tier;
  const rate = (entries: typeof answered) => {
    const errors = entries.filter(wrong).length;
    return { answered: entries.length, errors, error_rate: entries.length ? errors / entries.length : null };
  };
  const random = answered.filter((e) => !e.required);
  const relevance = (entries: typeof data) => {
    const rated = entries.filter((e) => e.matters_to_voters !== null);
    return { answered: rated.length, matters: rated.filter((e) => e.matters_to_voters).length };
  };
  return {
    total: data.length,
    text_facts: text.length,
    unanswered: text.length - answered.length,
    random: {
      all: rate(random),
      tier1: rate(random.filter((e) => e.ai_tier === 1)),
      tier4: rate(random.filter((e) => e.ai_tier === 4)),
    },
    required_named_people: rate(answered.filter((e) => e.required)),
    mismatches: answered.filter(wrong).map(({ matters_to_voters: _, kind: __, ...entry }) => entry),
    cause_claims: await causeReport(supabase, audit_id, data.filter((e) => e.kind === "cause")),
    relevance: {
      random: relevance(data.filter((e) => !e.required)),
      required_named_people: relevance(data.filter((e) => e.required)),
    },
  };
}

// Cause claims, apart from the text facts: how each link was answered, and where a finished chain
// clearly conflicts with the AI's tier. An unfinished claim is listed without its tier.
async function causeReport(
  supabase: SupabaseClient,
  auditId: string,
  entries: { position: number; required: boolean; claim_text: string; ai_tier: number }[],
) {
  const { data: audit, error: auditError } = await supabase.from("audits").select("cause_wanted").eq("id", auditId).single();
  if (auditError) throw auditError;
  const { data: rows, error } = await supabase.from("audit_links")
    .select("position, link, link_text, supports, note").eq("audit_id", auditId).order("position").order("link");
  if (error) throw error;
  const claims = entries.map((e) => {
    const links = rows.filter((l) => l.position === e.position).map(({ position: _, ...l }) => l);
    const base = { position: e.position, required: e.required, claim: e.claim_text, links };
    if (!links.length || links.some((l) => !l.supports)) return { ...base, finished: false as const };
    const weakest_link = weakest(links.map((l) => l.supports));
    return { ...base, finished: true as const, weakest_link, ai_tier: e.ai_tier, conflicts: !FITS_TIER[e.ai_tier].includes(weakest_link) };
  });
  const count = (some: typeof claims) => {
    const answers = some.flatMap((c) => c.links).filter((l) => l.supports);
    const finished = some.filter((c) => c.finished);
    return {
      claims: some.length,
      finished: finished.length,
      conflicts: finished.filter((c) => c.finished && c.conflicts).length,
      links_answered: answers.length,
      strongly: answers.filter((l) => l.supports === "strongly").length,
      weakly: answers.filter((l) => l.supports === "weakly").length,
      not_at_all: answers.filter((l) => l.supports === "not_at_all").length,
    };
  };
  const random = claims.filter((c) => !c.required);
  return {
    wanted: audit.cause_wanted,
    short: audit.cause_wanted === null ? null : audit.cause_wanted - random.length,
    random: count(random),
    required_named_people: count(claims.filter((c) => c.required)),
    claims,
  };
}

// Every claim rated for relevance in any audit, newest first: a signal for what to research next.
export async function auditRelevance(supabase: SupabaseClient) {
  const { data, error } = await supabase.from("audit_entries")
    .select("claim_text, matters_to_voters").not("matters_to_voters", "is", null)
    .order("matters_answered_at", { ascending: false }).limit(1000);
  if (error) throw error;
  const claims = (matters: boolean) => data.filter((e) => e.matters_to_voters === matters).map((e) => e.claim_text);
  return { matters: claims(true), does_not_matter: claims(false) };
}
