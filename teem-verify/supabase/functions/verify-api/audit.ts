// Becket's audit of researched Tier 1 and Tier 4 facts (see .claude/skills/audit). He says what the
// source shows before he sees the AI's tier. Nothing here changes a tier: mismatches go to review.
// He also says whether the fact would matter to a lot of voters. That's stored and reported apart
// from accuracy, and only helps choose what gets researched next.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";
import { exhibitsFor } from "./check.ts";

const ANSWERS = { proves: 1, disproves: 4, neither: null } as const;
type Answer = keyof typeof ANSWERS;

// How many facts are waiting, and the refuted claims, so the ones about named people can be picked.
export async function auditPool(supabase: SupabaseClient) {
  const { data: tier4, error } = await supabase.from("audit_pool").select("id, claim_text").eq("tier", 4).limit(1000);
  if (error) throw error;
  const { count, error: countError } = await supabase.from("audit_pool").select("id", { count: "exact", head: true });
  if (countError) throw countError;
  return { waiting: count ?? 0, tier4 };
}

// Draws the audit. The tiers stay out of the answer, so they can't slip onto the page.
export async function auditDraw(
  supabase: SupabaseClient,
  { size = 60, required_ids = [] }: { size?: number; required_ids?: string[] },
) {
  const { data: auditId, error } = await supabase.rpc("draw_audit", { audit_size: Number(size), required_ids });
  if (error) throw new Error(error.message);
  const { data, error: readError } = await supabase.from("audit_entries")
    .select("position, block_id, claim_text, block: blocks(scope, as_of)")
    .eq("audit_id", auditId).order("position");
  if (readError) throw readError;
  const entries = [];
  // deno-lint-ignore no-explicit-any
  for (const row of data as any[]) {
    entries.push({
      position: row.position, claim: row.claim_text, scope: row.block.scope, as_of: row.block.as_of,
      exhibits: await exhibitsFor(supabase, row.block_id),
    });
  }
  return { audit_id: auditId, entries };
}

type AuditAnswer = { position: number; answer?: Answer; matters?: boolean; note?: string };

// Logs answers. The two questions can be answered together or apart, and each answer is final: a
// second answer to the same question is refused.
export async function auditAnswer(
  supabase: SupabaseClient,
  { audit_id, answers }: { audit_id: string; answers: AuditAnswer[] },
) {
  if (!audit_id || !Array.isArray(answers)) throw new Error("audit_answer needs audit_id and answers");
  // Everything is checked before anything is saved.
  for (const { position, answer, matters } of answers) {
    if (answer === undefined && matters === undefined) throw new Error(`Entry ${position}: needs answer, matters or both`);
    if (answer !== undefined && !Object.hasOwn(ANSWERS, answer)) {
      throw new Error(`Entry ${position}: answer must be proves, disproves or neither`);
    }
    if (matters !== undefined && typeof matters !== "boolean") throw new Error(`Entry ${position}: matters must be true or false`);
  }
  const logged = [];
  for (const { position, answer, matters, note } of answers) {
    const mattersLogged = matters === undefined ? {} : { matters_logged: await logMatters(supabase, audit_id, position, matters) };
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
// touches the error rate.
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
    .select("position, required, claim_text, ai_tier, answer, note, matters_to_voters").eq("audit_id", audit_id).order("position");
  if (error) throw error;
  const answered = data.filter((e) => e.answer);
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
    unanswered: data.length - answered.length,
    random: {
      all: rate(random),
      tier1: rate(random.filter((e) => e.ai_tier === 1)),
      tier4: rate(random.filter((e) => e.ai_tier === 4)),
    },
    required_named_people: rate(answered.filter((e) => e.required)),
    mismatches: answered.filter(wrong).map(({ matters_to_voters: _, ...entry }) => entry),
    relevance: {
      random: relevance(data.filter((e) => !e.required)),
      required_named_people: relevance(data.filter((e) => e.required)),
    },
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
