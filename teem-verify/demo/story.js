// The Measure 12 story: sample labels, and stand-ins for the browser-extension functions that
// marks.js uses, so it runs in a plain page. Everything is invented. Nothing is sent anywhere.

const source = (path, location) => ({ url: `https://example.org/${path}`, source_type: "primary", location });
const claim = (id, text, tier, reason, exhibits, extra = {}) =>
  ({ kind: "claim", block_id: id, text, tier, reason, scope: null, as_of: null, resolve_by: null, exhibits, ...extra });
const nonFact = (kind, text, extra = {}) =>
  ({ kind, text, tier: null, reason: "", scope: null, as_of: null, resolve_by: null, exhibits: [], ...extra });

const RESULTS = [
  { sentence: "The measure applies only to residents worth over $1B.", items: [
    claim("scope", "Measure 12 applies only to state residents worth over $1B.", 1,
      "Section 2 of the measure sets the threshold at a net worth of $1B.",
      [source("measure-12/text", "Measure text, Section 2")]) ] },
  { sentence: "Tech founder Dalton Reyes gave $100M to the No campaign and funded two countermeasures.", items: [
    claim("reyes", "Tech founder Dalton Reyes gave $100M to the No campaign and funded two countermeasures.", 1,
      "State campaign filings list the $100M and name Reyes as the main funder of both countermeasures.",
      [source("filings/no-on-12", "State filings, No on 12"), source("filings/countermeasures", "State filings, both countermeasures")],
      { as_of: "2026-12-01" }) ] },
  { sentence: "It could tax your retirement.", items: [
    claim("retirement", "Measure 12 could tax ordinary residents' retirement savings.", 4,
      "The measure's text rules it out: only residents worth over $1B pay the tax.",
      [source("measure-12/text", "Measure text, Section 2")]) ] },
  { sentence: "Measure 12 will fund every public school in the state for ten years.", items: [
    claim("schools", "Measure 12 will fund every public school in the state for ten years.", 4,
      "The measure's fiscal note rules it out: the one-time tax would cover about one year.",
      [source("measure-12/fiscal-note", "Fiscal note, page 3")]) ] },
  { sentence: "One person shouldn't be able to spend this much on a ballot measure.", items: [
    nonFact("value", "There should be a limit on what one person can spend on a ballot measure.") ] },
  { sentence: "The ads from both sides are unbearable.", items: [
    nonFact("opinion", "The Measure 12 ads are unpleasant to watch.") ] },
  { sentence: "Measure 12 will lose by ten points next November.", items: [
    nonFact("forecast", "Measure 12 will lose by ten points in November 2027.", { resolve_by: "2027-11-02" }) ] },
].map((result, index) => ({ ...result, index, status: "from_library" }));

// Facts the comment box can check amounts against (fact-check.js). "id" is the label's block_id.
const FACTS = [
  { id: "reyes", amount: 100e6, short: "$100M", source: "State filings",
    reported: "Reported: $100M by Dalton Reyes (state filings)",
    about: /\b(reyes|dalton|founder|guy|man|person|donor|billionaire|gave|give|giving|donat\w*|spen[dt]\w*|drop\w*|pour\w*|kill\w*|against|no campaign)\b/i },
];
// Words that make a posted comment's sentence a value, in this sample.
const VALUE_WORDS = /\b(anti-?democratic|undemocratic|unfair|wrong|shouldn['’]t|should)\b/i;

let sendToMarks;
function drawLabels() {
  sendToMarks({ type: "tv-render", results: RESULTS, status: "done" }, {}, () => {});
}

// ---------- stand-ins for the extension ----------

(() => {
  const labels = new Map(RESULTS.flatMap((r) => r.items).filter((i) => i.block_id).map((i) => [i.block_id, i]));
  const reviewed = new Set();
  const history = new Map([...labels].map(([id, item]) =>
    [id, [{ old_tier: null, new_tier: item.tier, actor: "model", created_at: "2026-12-02T15:00:00Z" }]]));
  const challenges = new Map();
  const wording = new Map();
  const add = (map, id, row) => map.set(id, [...(map.get(id) ?? []), { ...row, created_at: new Date().toISOString() }]);
  const wait = (ms) => new Promise((done) => setTimeout(done, ms));

  async function feedback(action, payload) {
    const id = payload.block_id;
    const item = labels.get(id);
    await wait(action === "challenge" ? 1200 : 300);
    if (action === "confirm") {
      reviewed.add(id);
      add(history, id, { old_tier: item.tier, new_tier: item.tier, actor: "becket" });
      return { status: "reviewed" };
    }
    if (action === "challenge") {
      const response = "The cited sources still say the same thing, so the label stands.";
      add(challenges, id, { reason_type: payload.reason_type, status: "resolved", resolution: `Not upheld: ${response}` });
      return { rechecked: true, outcome: "not_upheld", response };
    }
    if (action === "reword") {
      add(wording, id, { old_text: item.text, new_text: payload.text, actor: "becket" });
      for (const i of RESULTS.flatMap((r) => r.items)) if (i.block_id === id) i.text = payload.text;
      return { saved: true };
    }
    throw new Error("This demo page has no server, so nothing can be researched here.");
  }

  async function answer(message) {
    if (message.type === "api" && message.action === "block_detail") {
      const id = message.payload.block_id;
      return {
        block: { status: reviewed.has(id) ? "reviewed" : "ai_draft" },
        history: history.get(id), challenges: challenges.get(id) ?? [], wording: wording.get(id) ?? [],
        sightings: 1, context: [],
      };
    }
    if (message.type === "feedback") return feedback(message.action, message.payload);
    throw new Error("This demo page has no server, so nothing can be researched here.");
  }

  const stored = {}; // kept only until the page is reloaded, so a recording always starts in the default view
  window.chrome = {
    runtime: {
      getURL: (path) => `../extension/${path}`,
      onMessage: { addListener: (listener) => { sendToMarks = listener; } },
      sendMessage: (message) => answer(message)
        .then((data) => ({ ok: true, data }), (err) => ({ ok: false, error: err.message })),
    },
    storage: { local: {
      get: async (key) => ({ [key]: stored[key] }),
      set: async (values) => { Object.assign(stored, values); },
    } },
  };
})();
