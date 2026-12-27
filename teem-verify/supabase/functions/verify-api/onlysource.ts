// The "who's saying it" flag (Becket, Dec 27, 2026). When every report of a claim traces back to
// someone involved in it, the card says so, in the same words for every side. It never hints that
// they're wrong: people who were involved are often right, and sometimes the only ones who know.
//
// Stored in blocks.context.only_source. A flagged claim can't be Tier 1 (024_only_source.sql). A
// record that is the event itself, like a court's own ruling, isn't flagged.

export type OnlySource = {
  // involved: a person, group or agency that took part. own_account: a person telling what was
  // done to them, whose card says "This is the person's own account."
  kind: "involved" | "own_account";
  name: string; // empty for own_account
  role: string; // what they had to do with it, e.g. "policed the march"
};

// Claude answers kind "none" when there's no flag; stored items use null.
export function tidyOnlySource(given: unknown): OnlySource | null {
  const g = given as { kind?: string; name?: string; role?: string } | null | undefined;
  const clean = (s: string | undefined) => (s ?? "").trim().replace(/[.\s]+$/, "");
  if (g?.kind === "own_account") return { kind: "own_account", name: "", role: "" };
  if (g?.kind === "involved") return { kind: "involved", name: clean(g.name) || "someone involved", role: clean(g.role) };
  return null;
}

export const INVOLVED_NOT_TIER_1 =
  "A claim whose only source was involved in it can't be Tier 1. Find independent evidence, or use Tier 2 or 3";

// A live check that gives a flagged claim Tier 1 anyway is saved as Tier 3, and says why.
export function independentTier(tier: number, reason: string, source: OnlySource | null) {
  if (tier !== 1 || !source) return { tier, reason };
  return { tier: 3, reason: `Not independently confirmed. ${reason ?? ""}`.trim() };
}

// A block's context with the flag set or taken off, keeping everything else in it.
export function withOnlySource(context: Record<string, unknown> | null, source: OnlySource | null) {
  const { only_source: _old, ...rest } = context ?? {};
  if (source) return { ...rest, only_source: source };
  return Object.keys(rest).length ? rest : null;
}

// What the claim's history says when the flag changes, or null if it didn't. The card shows these
// words, so they start with "Flag".
export function flagChange(before: OnlySource | null, after: OnlySource | null): string | null {
  const what = (s: OnlySource) => s.kind === "own_account" ? "the person's own account" : s.name;
  if (before && !after) return `Flag removed: independent evidence found (only source was ${what(before)})`;
  if (after && !before) return `Flag added: the only source is ${what(after)}`;
  if (before && after && what(before) !== what(after)) return `Flag changed: the only source is ${what(after)}`;
  return null;
}
