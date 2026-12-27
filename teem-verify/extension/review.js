// Blind review: pick a tier with the names hidden, then see everything and settle on a final pick.
// The names and the AI's tier aren't sent to this page until the first pick is saved.

const TIERS = {
  1: ["Tier 1 · Verified", "Established beyond reasonable doubt."],
  2: ["Tier 2 · Good-faith conclusion", "Reasonable, built on verified facts, but not settled."],
  3: ["Tier 3 · Unverified", "The evidence doesn't settle it either way."],
  4: ["Tier 4 · Refuted", "There is affirmative evidence that it's false."],
};
const SOURCE_TYPES = {
  primary: "Primary source", secondary: "Secondary source", fact_checker: "Fact-checker", encyclopedia: "Encyclopedia",
};
const OUTCOMES = {
  reviewed: "Saved. You agree with the stored tier, so the claim is marked reviewed.",
  disagrees: "Saved. You disagree with the stored tier, so it's listed for review. The tier hasn't changed: to change it, challenge the claim from its card.",
  changed: "Saved. The claim changed while you were reviewing it, so it will come up again.",
};

const panel = document.getElementById("panel");
const message = document.getElementById("message");
const report = document.getElementById("report");

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function api(action, payload = {}) {
  const { dailyCapUsd } = await chrome.storage.local.get({ dailyCapUsd: 5 });
  const reply = await chrome.runtime.sendMessage({ type: "api", action, payload: { ...payload, daily_cap_usd: dailyCapUsd } });
  if (!reply?.ok) throw new Error(reply?.error ?? "Something went wrong. Try again.");
  return reply.data;
}

function say(text, kind = "muted") {
  message.className = kind;
  message.textContent = text;
}

function button(label, onClick, secondary) {
  const node = el("button", secondary ? "secondary" : "", label);
  node.addEventListener("click", async () => {
    const buttons = [...panel.querySelectorAll("button")];
    for (const b of buttons) b.disabled = true;
    try {
      await onClick();
    } catch (err) {
      say(err.message, "error");
    }
    for (const b of buttons) b.disabled = false;
  });
  return node;
}

function tierChoice(legend, chosen) {
  const set = el("fieldset", "tiers");
  set.append(el("legend", "", legend));
  for (const [tier, [name, meaning]] of Object.entries(TIERS)) {
    const label = el("label");
    const input = el("input");
    Object.assign(input, { type: "radio", name: "tier", value: tier, checked: Number(tier) === chosen });
    const words = el("span");
    words.append(el("b", "", name), meaning);
    label.append(input, words);
    set.append(label);
  }
  return set;
}

const picked = () => Number(panel.querySelector("input[name=tier]:checked")?.value) || null;

function row(...buttons) {
  const node = el("div", "row");
  node.append(...buttons);
  return node;
}

function link(url) {
  let safe;
  try {
    safe = new URL(url);
  } catch {
    return el("span", "", url);
  }
  if (!/^https?:$/.test(safe.protocol)) return el("span", "", url);
  const node = el("a", "", safe.hostname.replace(/^www\./, ""));
  Object.assign(node, { href: safe.href, target: "_blank", rel: "noopener noreferrer" });
  return node;
}

function showPick(next) {
  const count = {};
  for (const type of next.source_types) count[type] = (count[type] ?? 0) + 1;
  const sources = Object.entries(count).map(([type, n]) => `${SOURCE_TYPES[type] ?? type}${n > 1 ? ` ×${n}` : ""}`);
  panel.replaceChildren(el("span", "tag", next.blinded ? "Names hidden" : "Not blinded"), el("p", "claim", next.claim));
  if (!next.blinded) panel.append(el("p", "muted", next.why_not));
  panel.append(el("h2", "", "What the evidence shows"), el("p", "", next.evidence),
    el("p", "muted", [sources.join(", ") || "No sources attached", next.as_of && `as of ${next.as_of}`].filter(Boolean).join(" · ")),
    tierChoice("Your pick"));
  const knew = el("input");
  Object.assign(knew, { type: "checkbox", id: "knew" });
  if (next.blinded) {
    const label = el("label", "check");
    label.append(knew, "I knew who this was");
    panel.append(label, el("p", "hint", "Your pick still counts as a review, but not as a blind one."));
  }
  const buttons = [button("Save pick and reveal", async () => {
    if (!picked()) throw new Error("Pick a tier first.");
    showFinal(await api("blind_pick", { block_id: next.block_id, tier: picked(), recognized: knew.checked }));
  })];
  if (next.blinded) {
    buttons.push(button("I can't judge it without the names", async () =>
      showFinal(await api("blind_pick", { block_id: next.block_id, tier: null })), true));
  }
  panel.append(row(...buttons));
  panel.hidden = false;
  say(`${next.waiting} prepared and waiting.`);
}

function showFinal({ review, seen, exhibits }) {
  panel.replaceChildren(el("span", "tag", review.blinded ? "Revealed" : "Not blinded"), el("p", "claim", review.claim_text));
  if (!review.blinded) panel.append(el("p", "muted", review.not_blinded_reason));
  panel.append(el("h2", "", "The two picks"),
    el("p", "", `Yours: ${review.first_tier ? TIERS[review.first_tier][0] : "none yet"}`),
    el("p", "", `The AI's: ${TIERS[review.ai_tier][0]}`));
  if (review.block.reason) panel.append(el("h2", "", "The AI's reason"), el("p", "", review.block.reason));
  const only = review.block.context?.only_source;
  if (only) {
    panel.append(el("p", "muted", only.kind === "own_account"
      ? "This is the person's own account. No other evidence has been made public."
      : `Only source: ${only.name}. They were involved${only.role ? ` (${only.role})` : ""}. No independent confirmation found.`));
  }
  if (review.block.scope) panel.append(el("p", "muted", `Scope: ${review.block.scope}`));

  panel.append(el("h2", "", "Seen on"));
  const places = el("ul");
  for (const s of seen) {
    const li = el("li");
    li.append(link(s.page_url), `: “${s.quoted_text}”`);
    places.append(li);
  }
  panel.append(seen.length ? places : el("p", "muted", "Not seen on a page yet."), el("h2", "", "Sources"));
  const sources = el("ul");
  for (const e of exhibits) {
    const li = el("li");
    li.append(link(e.url), ` · ${[SOURCE_TYPES[e.source_type], e.location].filter(Boolean).join(" · ")}`);
    sources.append(li);
  }
  panel.append(exhibits.length ? sources : el("p", "muted", "No sources attached."),
    tierChoice("Your final pick", review.first_tier));

  const why = el("div");
  const label = el("label", "", "What changed your mind?");
  const text = el("textarea");
  text.id = "why";
  label.htmlFor = "why";
  why.append(label, text);
  const changed = () => review.first_tier !== null && picked() !== review.first_tier;
  why.hidden = true;
  panel.onchange = () => { why.hidden = !changed(); };
  panel.append(why, row(button("Save final pick", async () => {
    if (!picked()) throw new Error("Pick a tier first.");
    if (changed() && !text.value.trim()) throw new Error("Say what changed your mind, so the log shows it.");
    const { outcome } = await api("blind_final", {
      review_id: review.id, tier: picked(), reason: changed() ? text.value : undefined,
    });
    panel.replaceChildren(row(button("Next claim", next)));
    say(OUTCOMES[outcome], "ok");
    showReport();
  })));
  panel.hidden = false;
  say("Now that you can see everything, does your pick stand?");
  scrollTo(0, 0);
}

async function next() {
  say("Finding a claim…");
  const found = await api("blind_next");
  if (found.stage === "pick") return showPick(found);
  if (found.stage === "final") return showFinal(found);
  panel.replaceChildren(row(button(found.stage === "empty" ? "Look again" : "Keep looking", next)));
  panel.hidden = false;
  say(found.stage === "empty"
    ? "Nothing is waiting. Every researched draft about politics or a public figure has been reviewed."
    : "None of the claims looked at so far are about politics or a public figure. There are more to look through.");
}

async function showReport() {
  try {
    const r = await api("blind_report");
    if (!r.blinded && !r.not_blinded) return;
    report.textContent = `So far: ${r.blinded} judged blind, ${r.changed_after_reveal} changed after the reveal, ${r.not_blinded} not blinded.`;
    report.hidden = false;
  } catch {
    // The count is a convenience; the review works without it.
  }
}

showReport();
next().catch((err) => {
  say(err.message, "error");
  panel.replaceChildren(row(button("Try again", next)));
  panel.hidden = false;
});
