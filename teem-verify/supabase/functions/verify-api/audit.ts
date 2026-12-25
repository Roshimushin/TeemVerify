// Becket's audit of researched Tier 1 and Tier 4 facts (see .claude/skills/audit). He says what the
// source shows before he sees the AI's tier. Nothing here changes a tier: mismatches go to review.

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

// Logs answers. Each is final: a second answer to the same entry is refused.
export async function auditAnswer(
  supabase: SupabaseClient,
  { audit_id, answers }: { audit_id: string; answers: { position: number; answer: Answer; note?: string }[] },
) {
  if (!audit_id || !Array.isArray(answers)) throw new Error("audit_answer needs audit_id and answers");
  const bad = answers.find((a) => !Object.hasOwn(ANSWERS, a.answer));
  if (bad) throw new Error(`Entry ${bad.position}: answer must be proves, disproves or neither`);
  const logged = [];
  for (const { position, answer, note } of answers) {
    const { data: entry, error } = await supabase.from("audit_entries")
      .update({ answer, note: note ?? null, answered_at: new Date().toISOString() })
      .eq("audit_id", audit_id).eq("position", position).is("answer", null)
      .select("block_id, claim_text, ai_tier").maybeSingle();
    if (error) throw error;
    if (!entry) {
      logged.push({ position, logged: false, reason: "No such entry, or it was already answered" });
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
    logged.push({ position, logged: true, ai_tier: entry.ai_tier, agrees });
  }
  return { logged };
}

// The error rate with its sample size, by tier. Required claims about named people are counted
// apart, because they weren't picked at random.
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
    .select("position, required, claim_text, ai_tier, answer, note").eq("audit_id", audit_id).order("position");
  if (error) throw error;
  const answered = data.filter((e) => e.answer);
  const wrong = (e: { answer: Answer; ai_tier: number }) => ANSWERS[e.answer] !== e.ai_tier;
  const rate = (entries: typeof answered) => {
    const errors = entries.filter(wrong).length;
    return { answered: entries.length, errors, error_rate: entries.length ? errors / entries.length : null };
  };
  const random = answered.filter((e) => !e.required);
  return {
    total: data.length,
    unanswered: data.length - answered.length,
    random: {
      all: rate(random),
      tier1: rate(random.filter((e) => e.ai_tier === 1)),
      tier4: rate(random.filter((e) => e.ai_tier === 4)),
    },
    required_named_people: rate(answered.filter((e) => e.required)),
    mismatches: answered.filter(wrong),
  };
}
