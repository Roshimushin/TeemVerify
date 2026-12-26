// Fact check as you type: spell check for facts, for any <textarea>.
//
//   const check = attachFactCheck(textarea, { facts, onSeeBlock });
//   check.citations() -> the facts whose source is attached
//   check.reset()     -> forget everything, after posting
//
// Each fact is { id, amount, short, reported, source, about }: the number, how Fix writes it, the
// popover's line, the source chip's words, and a pattern the sentence must match, so an unrelated
// amount is left alone. Only amounts of money are compared, so opinions and values never are.
//
// The underline is drawn on a copy of the text behind the textarea. The textarea's own text is
// only changed by Fix, so the cursor never moves while typing.

function attachFactCheck(textarea, { facts, onSeeBlock }) {
  const NEAR = 0.25; // how far off a number can be and still look like a slip
  const AMOUNT = /\$\s?(\d[\d,]*(?:\.\d+)?)(?:\s?(k|thousand|m|mm|million|b|bn|billion))?\b/gi;
  const UNITS = { k: 1e3, t: 1e3, m: 1e6, b: 1e9 };
  const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

  const kept = new Set(); // amounts the writer chose to keep, as typed
  const cited = new Set();
  let near = []; // { start, end, text, fact, mark }

  const make = (tag, className, text) => {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  };
  const button = (className, text, onClick) => {
    const node = make("button", className, text);
    node.type = "button";
    node.addEventListener("click", onClick);
    return node;
  };

  const box = make("div", "fc-box");
  const copy = make("div", "fc-copy");
  copy.setAttribute("aria-hidden", "true");
  const popover = make("div", "fc-popover");
  popover.hidden = true;
  const chips = make("div", "fc-chips");
  textarea.classList.add("fc-text");
  textarea.replaceWith(box);
  box.append(copy, textarea, popover);
  box.after(chips);

  // Every amount in the text that is about a known fact.
  function findAmounts() {
    const found = [];
    for (const { segment, index } of sentences.segment(textarea.value)) {
      for (const match of segment.matchAll(AMOUNT)) {
        const value = Number(match[1].replaceAll(",", "")) * (UNITS[match[2]?.[0].toLowerCase()] ?? 1);
        const fact = facts.find((f) => f.about.test(segment) && Math.abs(value - f.amount) <= f.amount * NEAR);
        if (!fact) continue;
        const start = index + match.index;
        found.push({ start, end: start + match[0].length, text: match[0], fact, correct: value === fact.amount });
      }
    }
    return found;
  }

  function update() {
    popover.hidden = true;
    const amounts = findAmounts();
    const correct = new Set(amounts.filter((a) => a.correct).map((a) => a.fact));
    near = amounts.filter((a) => !a.correct && !kept.has(a.text));
    // A source stays only while the text still says what it supports.
    for (const fact of cited) if (!correct.has(fact)) cited.delete(fact);

    copy.replaceChildren();
    let at = 0;
    for (const entry of near) {
      entry.mark = make("span", "fc-near", entry.text);
      copy.append(textarea.value.slice(at, entry.start), entry.mark);
      at = entry.end;
    }
    // The extra character gives a last empty line its height.
    copy.append(`${textarea.value.slice(at)}\u200b`);

    chips.replaceChildren(...[...correct].map((fact) => cited.has(fact) ? sourceChip(fact) : citeChip(fact)));
  }

  function citeChip(fact) {
    const chip = button("fc-cite", `Cite ${fact.short}`, () => {
      cited.add(fact);
      update();
    });
    chip.title = `Attach the source: ${fact.source}`;
    return chip;
  }

  function sourceChip(fact) {
    const chip = make("span", "fc-source", fact.source);
    const remove = button("fc-remove", "×", () => {
      cited.delete(fact);
      update();
    });
    remove.setAttribute("aria-label", `Remove source: ${fact.source}`);
    chip.append(remove);
    return chip;
  }

  function fix(entry) {
    const { fact, start, end } = entry;
    const caret = textarea.selectionStart;
    const moved = fact.short.length - (end - start);
    cited.add(fact);
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(start, end);
    // Typed in as the writer would, so Undo brings the old number back.
    if (!document.execCommand("insertText", false, fact.short)) {
      textarea.setRangeText(fact.short, start, end);
    }
    const next = caret <= start ? caret : Math.max(start + fact.short.length, caret + moved);
    textarea.setSelectionRange(next, next);
    update();
  }

  // On a phone the keyboard would cover the card, so it's closed first.
  function seeBlock(entry) {
    popover.hidden = true;
    const keyboardOpen = window.visualViewport && visualViewport.height < innerHeight * 0.85;
    textarea.blur();
    setTimeout(() => onSeeBlock(entry.fact, box.getBoundingClientRect()), keyboardOpen ? 400 : 0);
  }

  function openPopover(entry) {
    const buttons = make("div", "fc-buttons");
    buttons.append(
      button("fc-fix", "Fix", () => fix(entry)),
      button("", "Keep mine", () => {
        kept.add(entry.text);
        update();
        textarea.focus({ preventScroll: true });
      }),
      button("", "See block", () => seeBlock(entry)),
    );
    popover.replaceChildren(make("p", "", entry.fact.reported), buttons);
    popover.hidden = false;
    const mark = entry.mark.getBoundingClientRect();
    const area = box.getBoundingClientRect();
    popover.style.top = `${mark.bottom - area.top + 6}px`;
    popover.style.left = `${Math.max(0, Math.min(mark.left - area.left, area.width - popover.offsetWidth))}px`;
  }

  textarea.addEventListener("input", update);
  textarea.addEventListener("click", (event) => {
    const hit = near.find(({ mark }) => [...mark.getClientRects()].some((r) =>
      event.clientX >= r.left - 4 && event.clientX <= r.right + 4 && event.clientY >= r.top - 4 && event.clientY <= r.bottom + 4));
    if (hit) openPopover(hit);
    else popover.hidden = true;
  });
  // Buttons keep the textarea's cursor where it was.
  for (const area of [popover, chips]) area.addEventListener("mousedown", (event) => event.preventDefault());
  document.addEventListener("click", (event) => {
    if (!box.contains(event.target)) popover.hidden = true;
  });
  textarea.addEventListener("keydown", (event) => {
    if (event.key === "Escape") popover.hidden = true;
  });

  update();
  return {
    citations: () => [...cited],
    reset() {
      kept.clear();
      cited.clear();
      update();
    },
  };
}
