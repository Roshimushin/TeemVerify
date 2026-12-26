// The demo page's comment box: checks facts as you type, then adds the comment to the thread.
(() => {
  const form = document.getElementById("composer");
  const textarea = document.getElementById("comment-text");
  const comments = document.getElementById("comments");
  const seeBlock = (fact, anchor) => window.__teemverify.openBlock(fact.id, anchor);
  const check = attachFactCheck(textarea, { facts: FACTS, onSeeBlock: seeBlock });

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const text = textarea.value.trim();
    if (!text) return;
    const citations = check.citations();

    const comment = document.createElement("div");
    comment.className = "comment";
    const name = document.createElement("b");
    name.textContent = "You";
    const body = document.createElement("p");
    body.textContent = text;
    comment.append(name, body);
    for (const fact of citations) {
      const chip = document.createElement("button");
      chip.type = "button";
      chip.className = "fc-source";
      chip.textContent = fact.source;
      chip.addEventListener("click", () => seeBlock(fact, chip.getBoundingClientRect()));
      comment.append(chip);
    }
    comments.append(comment);
    label(text, citations);

    textarea.value = "";
    check.reset();
    drawLabels();
  });

  // Labels for the posted words: a cited amount is the same fact as the article's, and a value
  // gets its chip. An amount without a source gets no label: nudges are only for the writer.
  function label(text, citations) {
    for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(text)) {
      const sentence = segment.trim();
      const items = [];
      for (const fact of citations) {
        if (!sentence.includes(fact.short)) continue;
        const known = RESULTS.flatMap((r) => r.items).find((i) => i.block_id === fact.id);
        items.push({ ...known, quote: fact.short });
      }
      const value = sentence.match(VALUE_WORDS);
      if (value) items.push(nonFact("value", sentence, { quote: value[0] }));
      if (items.length) RESULTS.push({ index: RESULTS.length, sentence, items, status: "from_library" });
    }
  }
})();
