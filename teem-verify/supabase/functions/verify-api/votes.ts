// How one member of Congress voted, from the official roll calls (018, 023). Free: no Claude call.
// Three ways in, one matcher:
//   memberVotes  the member_votes action: a name in, that person's recorded votes out (Vote can use it);
//   voteRecords  a check: sentences naming a member and a bill get the official record as evidence;
//   votesFor     the research queue: the same records on each waiting claim.
// It reports the record only. Grading stays with the check, and a vote never says why it was cast.

import type { SupabaseClient } from "npm:@supabase/supabase-js@2";

export type Member = { person_id: string; full_name: string; first_names: string[]; last_name: string };
export type RollCall = { id: string; chamber: string; bill: string; bill_names: string[]; vote_date: string };
export type MemberVote = {
  person_id: string; name: string; party: string; state: string; chamber: "house" | "senate";
  vote: "yea" | "nay" | "present" | "not_voting";
  vote_date: string; bill: string; bill_names: string[]; question: string; result: string; law: string | null;
  source_url: string; roll_call_id: string;
};

const VOTE_COLUMNS = "person_id, name, party, state, chamber, vote, vote_date, bill, bill_names, question, result, law, source_url, roll_call_id";
const PAGE = 1000;

// Accents and curly quotes vary between a page and the record; capitals are kept, because they tell
// "Rep. Young" from "young".
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[‘’]/g, "'").replace(/\s+/g, " ").trim();
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const START = "(?<![\\p{L}\\p{N}'-])";
const END = "(?![\\p{L}\\p{N}]|[-'](?!s\\b)\\p{L})";
const TITLE = /^(?:(sen|senator|senators)|(rep|reps|representative|congressman|congresswoman|congressmember)|speaker|leader|democrats?|democratic|republicans?|independent|mr|mrs|ms|dr)\.?$/i;
// Capitalized words that can come before a last name without being a first name.
const OPENER = /^(did|does|has|had|was|when|while|if|but|and|or|yes|no|that|how|why|both|also|then|because|after|before|even|only|not)$/i;

// ---------- finding names in text ----------

const billNumber = (bill: string) => bill.replace(/[\s.]/g, "").toUpperCase();

export function findBills(text: string, rolls: RollCall[]): RollCall[] {
  const plain = fold(text);
  // "H.R. 1", "HR 1" and "S. 5", but not the "S 5" inside other words.
  const numbers = new Set([...plain.matchAll(/(?<![\p{L}\p{N}.])(H\.? ?R\.?|S\.) ?(\d+)(?!\p{N})/gu)].map((m) => billNumber(m[1] + m[2])));
  return rolls.filter((r) => numbers.has(billNumber(r.bill)) || r.bill_names.some((name) => namePattern(name, "iu").test(plain)));
}

const namePattern = (name: string, flags: string) => new RegExp(START + escape(fold(name)) + END, flags);

export type Mention = { member: Member; by: "full name" | "last name" };

// Everyone the text could mean. Two people for one mention means the text doesn't say which.
export function findMembers(text: string, members: Member[], chambers: Map<string, Set<string>>, bills: RollCall[] = []): Mention[][] {
  let plain = fold(text);
  // The Laken Riley Act isn't a mention of a member called Riley.
  for (const name of bills.flatMap((b) => b.bill_names)) plain = plain.replace(namePattern(name, "giu"), " , ");
  // Both patterns below need the last name, and building them for all 557 members took more computing
  // time than the server allows one request (2 seconds). So only members it appears for go further.
  members = members.filter((m) => plain.includes(fold(m.last_name)));

  const found = new Map<string, Mention[]>();
  const add = (at: number, mention: Mention) => {
    const same = found.get(String(at)) ?? [];
    if (!same.some((m) => m.member.person_id === mention.member.person_id)) found.set(String(at), [...same, mention]);
  };
  const taken: [number, number][] = [];
  for (const member of members) {
    const firsts = member.first_names.map((n) => escape(fold(n))).join("|");
    // One middle name or initial may stand between: "Robert C. Scott".
    const full = new RegExp(`${START}(?:${firsts}) (?:\\p{Lu}[\\p{L}.]* )?${escape(fold(member.last_name))}${END}`, "gu");
    for (const m of plain.matchAll(full)) {
      add(m.index + m[0].length, { member, by: "full name" });
      taken.push([m.index, m.index + m[0].length]);
    }
  }
  for (const member of members) {
    const last = new RegExp(START + escape(fold(member.last_name)) + END, "gu");
    for (const m of plain.matchAll(last)) {
      const end = m.index + m[0].length;
      if (taken.some(([from, to]) => m.index < to && end > from)) continue;
      const before = plain.slice(0, m.index).match(/(\S+) $/)?.[1] ?? "";
      const title = before.match(TITLE);
      // Next to another capitalized word it's part of someone else's name: "Sherrod Brown", "Scott Perry".
      if (/^["'(]?\p{Lu}/u.test(before) && !title && !OPENER.test(before) && !/[.!?:;,]$/.test(before)) continue;
      if (/^ \p{Lu}\p{Ll}/u.test(plain.slice(end))) continue;
      const chamber = title?.[1] ? "senate" : title?.[2] ? "house" : null;
      if (chamber && !chambers.get(member.person_id)?.has(chamber)) continue;
      add(end, { member, by: "last name" });
    }
  }
  return [...found.values()];
}

// ---------- reading the records ----------

// Supabase returns at most 1000 rows per request.
// deno-lint-ignore no-explicit-any
async function all<T>(page: (from: number, to: number) => PromiseLike<{ data: any; error: unknown }>): Promise<T[]> {
  const rows: T[] = [];
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await page(from, from + PAGE - 1);
    if (error) throw error;
    rows.push(...data);
    if (data.length < PAGE) return rows;
  }
}

const rollCalls = (supabase: SupabaseClient) =>
  all<RollCall>((from, to) => supabase.from("roll_calls").select("id, chamber, bill, bill_names, vote_date").order("id").range(from, to));

const allMembers = (supabase: SupabaseClient) =>
  all<Member>((from, to) => supabase.from("congress_members").select("person_id, full_name, first_names, last_name").order("person_id").range(from, to));

async function votesOf(supabase: SupabaseClient, people: string[], rolls?: string[]): Promise<MemberVote[]> {
  if (!people.length || rolls?.length === 0) return [];
  return await all<MemberVote>((from, to) => {
    let query = supabase.from("member_votes").select(VOTE_COLUMNS).in("person_id", people);
    if (rolls) query = query.in("roll_call_id", rolls);
    return query.order("vote_date").order("roll_call_id").order("person_id").range(from, to);
  });
}

function chambersOf(votes: MemberVote[]) {
  const chambers = new Map<string, Set<string>>();
  for (const v of votes) chambers.set(v.person_id, (chambers.get(v.person_id) ?? new Set()).add(v.chamber));
  return chambers;
}

// ---------- the member_votes action ----------

const NOTE = "Only the roll calls held are searched. No vote listed means no record held, not that the member didn't vote.";

export async function memberVotes(
  supabase: SupabaseClient,
  { member, bill, state, chamber }: { member: string; bill?: string; state?: string; chamber?: string },
) {
  if (typeof member !== "string" || !member.trim()) throw new Error("member_votes needs member: a name or Bioguide ID");
  const [members, rolls] = await Promise.all([allMembers(supabase), rollCalls(supabase)]);
  const wanted = member.trim();
  let ids = members.filter((m) => m.person_id === wanted.toUpperCase()).map((m) => m.person_id);
  if (!ids.length) {
    // A name on its own: capitals don't matter, and titles are dropped.
    const words = fold(wanted).replace(/[,()]/g, " ").split(/\s+/).filter((w) => w && !TITLE.test(w));
    const name = words.join(" ").toLowerCase();
    const named = (m: Member) => {
      const last = fold(m.last_name).toLowerCase();
      if (name === last || name === fold(m.full_name).toLowerCase()) return true;
      if (!name.endsWith(` ${last}`)) return false;
      const first = name.slice(0, -last.length - 1).split(" ")[0];
      return m.first_names.some((n) => fold(n).toLowerCase().split(" ")[0] === first);
    };
    ids = members.filter(named).map((m) => m.person_id);
  }
  // The House writes "S 5" and the Senate "S. 5": a bill given exactly as either record has it finds both.
  const billRolls = bill ? rolls.filter((r) => billNumber(r.bill) === billNumber(bill) || findBills(bill, [r]).length) : rolls;
  let votes = await votesOf(supabase, ids);
  if (state) votes = votes.filter((v) => v.state === state.toUpperCase());
  if (chamber) votes = votes.filter((v) => v.chamber === chamber.toLowerCase());
  if (state || chamber) ids = ids.filter((id) => votes.some((v) => v.person_id === id));
  const held = new Set(billRolls.map((r) => r.id));
  const people = ids.map((id) => ({
    person_id: id,
    name: members.find((m) => m.person_id === id)!.full_name,
    votes: votes.filter((v) => v.person_id === id && held.has(v.roll_call_id)),
  }));
  return { people, ambiguous: people.length > 1, bill_held: billRolls.length > 0, note: NOTE };
}

// ---------- evidence for a check ----------

export type VoteRecord = MemberVote & { matched_on: Mention["by"] };

// For each sentence, the recorded votes of the members it names on the bills it names. A last name two
// members share is left out: the record can't say which one is meant.
export async function votesFor(supabase: SupabaseClient, sentences: string[]): Promise<VoteRecord[][]> {
  const none = sentences.map(() => [] as VoteRecord[]);
  const rolls = await rollCalls(supabase);
  const bills = sentences.map((s) => findBills(s, rolls));
  if (!bills.some((b) => b.length)) return none;
  const members = await allMembers(supabase);
  const rollIds = [...new Set(bills.flat().map((b) => b.id))];
  // Without titles first, to learn whose votes to read; then again, now knowing each one's chamber.
  const everyone = new Map(members.map((m) => [m.person_id, new Set(["house", "senate"])]));
  const maybe = new Set(sentences.flatMap((s, i) => bills[i].length ? findMembers(s, members, everyone, bills[i]).flat().map((m) => m.member.person_id) : []));
  const votes = await votesOf(supabase, [...maybe], rollIds);
  const chambers = chambersOf(votes);
  return sentences.map((s, i) => {
    if (!bills[i].length) return [];
    const ids = new Set(bills[i].map((b) => b.id));
    const sure = findMembers(s, members, chambers, bills[i]).filter((group) => group.length === 1).map(([m]) => m);
    const matched = new Map(sure.map((m) => [m.member.person_id, m.by]));
    return votes.filter((v) => matched.has(v.person_id) && ids.has(v.roll_call_id))
      .map((v) => ({ ...v, matched_on: matched.get(v.person_id)! }));
  });
}

// The same records as a block of text for Claude's request ("" when there are none). A failed lookup
// never stops a check.
export async function voteRecords(supabase: SupabaseClient, sentences: string[]): Promise<string> {
  try {
    const found = await votesFor(supabase, sentences);
    if (!found.some((records) => records.length)) return "";
    const lines = found.flatMap((records, i) => records.length
      ? [`${i}. ${JSON.stringify(records.map(({ person_id: _p, roll_call_id: _r, ...shown }) => shown))}`] : []);
    return "\n\nOfficial roll call records held for people and bills these sentences name, copied from the House Clerk's " +
      "and the Senate's own files (source_url is the primary record). A name match can be another person with the same " +
      "name, and a bill can have earlier versions or votes that aren't listed here:\n" + lines.join("\n");
  } catch (err) {
    console.error("Roll call lookup failed", err);
    return "";
  }
}
