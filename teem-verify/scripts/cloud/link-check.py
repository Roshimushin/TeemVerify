"""The weekly check: a second AI model judges ten random links again, without seeing the first answer.

    python3 teem-verify/scripts/cloud/link-check.py draw <folder>
        Draws the links (and two pairs that were left unlinked) and writes <folder>/prompt.txt,
        <folder>/drawn.json. Exit codes:
          0  OpenAI's model answered, and the results are recorded
          3  there is no OpenAI key yet, so prompt.txt waits for a different Claude model
    python3 teem-verify/scripts/cloud/link-check.py save <folder> <answers.json> <model> <company>
        Records answers that came another way, such as a same-company check.
    python3 teem-verify/scripts/cloud/link-check.py draw-hard <folder>
        Draws up to eight links for Becket: the hardest ones, plus two both models were sure about.
    python3 teem-verify/scripts/cloud/link-check.py save-becket <folder> <answers.json>
        Records Becket's answers, then shows what the models said.
    python3 teem-verify/scripts/cloud/link-check.py report
        Every check so far, by checker.

The key is a network secret on the cloud environment, which adds it to requests to api.openai.com.
Nothing here ever sees it. Nothing here changes a link or a tier: results only go in link_checks.
"""
import json
import pathlib
import random
import re
import secrets
import subprocess
import sys

DB = "https://api.supabase.com/v1/projects/hfbmawmztowmjkphbqmg/database/query"
OPENAI = "https://api.openai.com/v1/chat/completions"
MODEL = "gpt-6.2-sol"
# US dollars per token, from developers.openai.com/api/docs/pricing on Dec 26, 2026.
PRICE_IN, PRICE_OUT = 2 / 1_000_000, 10 / 1_000_000
DAILY_CAP_USD = 5  # The cap everything else uses. Never raise it without Becket's yes.
RELATIONS = ["supports", "counters", "context", "same_event", "not_enough", "none"]
LINKS_TS = pathlib.Path(__file__).parents[2] / "supabase/functions/verify-api/links.ts"
ANSWER_SHAPE = {
    "type": "object", "required": ["results"], "additionalProperties": False,
    "properties": {"results": {"type": "array", "items": {
        "type": "object", "required": ["index", "relation", "related", "reason", "unsure"], "additionalProperties": False,
        "properties": {
            "index": {"type": "integer"}, "relation": {"type": "string", "enum": RELATIONS},
            "related": {"type": "string", "enum": ["A", "B"]}, "reason": {"type": "string"},
            "unsure": {"type": "boolean"},
        }}}},
}


def post(url, body, *headers):
    done = subprocess.run(
        ["curl", "-sS", "-m", "300", "-w", "\n%{http_code}", "-H", "Content-Type: application/json",
         *[x for h in headers for x in ("-H", h)], "--data-binary", "@-", url],
        input=json.dumps(body).encode(), capture_output=True)
    text, _, code = done.stdout.decode().rpartition("\n")
    return (int(code) if code.isdigit() else 0), text or done.stderr.decode()


def sql(query, write=False):
    code, text = post(DB if write else f"{DB}/read-only", {"query": query})
    if code not in (200, 201):
        sys.exit(f"Database error {code}: {text}")
    return json.loads(text)


def quoted(value):
    tag = f"$t{secrets.token_hex(8)}$"
    return f"{tag}{value}{tag}"


def draw(folder, source="draw_link_checks"):
    pairs = sql(f"select * from {source}()", write=True)  # Reads only, but the read-only login can't call it.
    if not pairs:
        sys.exit("There are no links to draw.")
    for p in pairs:
        # The related fact always comes first in the log, so the order is mixed to hide it.
        p["swapped"] = random.random() < 0.5
    system = re.search(r"export const LINK_SYSTEM = `(.*?)`;", LINKS_TS.read_text(encoding="utf-8"), re.S).group(1)
    lines = []
    for i, p in enumerate(pairs):
        a, b = (p["b_text"], p["a_text"]) if p["swapped"] else (p["a_text"], p["b_text"])
        lines.append(f"{i}. A: {a}\n   B: {b}")
    question = "\n".join(lines)
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "drawn.json").write_text(json.dumps(pairs, indent=1), encoding="utf-8")
    (folder / "prompt.txt").write_text(
        f"{system}\n\nAnswer with JSON only, in this shape:\n{json.dumps(ANSWER_SHAPE)}\n\nPairs:\n{question}\n", encoding="utf-8")
    return pairs, system, question


def ask_openai(system, question):
    spent = float(sql("select coalesce(sum(cost_usd), 0) s from api_spend "
                      "where created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'")[0]["s"])
    if spent >= DAILY_CAP_USD:
        sys.exit("Today's spending cap is reached. Run it again tomorrow.")
    code, text = post(OPENAI, {
        "model": MODEL, "store": False,
        "messages": [{"role": "system", "content": system}, {"role": "user", "content": question}],
        "response_format": {"type": "json_schema",
                            "json_schema": {"name": "links", "strict": True, "schema": ANSWER_SHAPE}},
    }, "Authorization: Bearer replaced-by-the-network-secret")
    if code in (0, 401, 403):
        return None  # No key yet, or this environment can't reach OpenAI.
    if code != 200:
        sys.exit(f"OpenAI error {code}: {text[:500]}")
    reply = json.loads(text)
    tokens_in, tokens_out = reply["usage"]["prompt_tokens"], reply["usage"]["completion_tokens"]
    cost = tokens_in * PRICE_IN + tokens_out * PRICE_OUT
    sql(f"insert into api_spend (purpose, model, input_tokens, output_tokens, cost_usd) "
        f"values ('link_check', {quoted(MODEL)}, {tokens_in}, {tokens_out}, {cost:.5f})", write=True)
    print(f"OpenAI: {tokens_in} tokens in, {tokens_out} out, ${cost:.4f}")
    return json.loads(reply["choices"][0]["message"]["content"])["results"]


def save(pairs, results, kind, who, company=None):
    by_index = {r["index"]: r for r in results}
    if sorted(by_index) != list(range(len(pairs))) or len(results) != len(pairs):
        sys.exit(f"Expected one answer for each of the {len(pairs)} pairs. Nothing was saved.")
    checks = []
    for i, p in enumerate(pairs):
        r = by_index[i]
        if r["relation"] not in RELATIONS or r["related"] not in ("A", "B") or not str(r["reason"]).strip():
            sys.exit(f"Answer {i} isn't usable. Nothing was saved.")
        first_is_related = (r["related"] == "A") != p["swapped"]
        checks.append({"decision_id": p["decision_id"], "relation": r["relation"], "reason": r["reason"].strip(),
                       "unsure": r.get("unsure") is True, "direction": "a_to_b" if first_is_related else "b_to_a"})
    sql(f"select record_link_checks({quoted(json.dumps(checks))}::jsonb, {quoted(kind)}, {quoted(who)}, "
        f"{quoted(company) if company else 'null'})", write=True)
    ids = ",".join(f"'{c['decision_id']}'" for c in checks)
    rows = sql("select d.from_text related_fact, d.to_text shown_on, d.relation first_answer, d.reason first_reason, "
               "d.judge_model first_judge, d.unsure first_unsure, json_agg(json_build_object('who', k.checker, "
               "'answer', k.relation, 'agrees', k.agrees, 'unsure', k.unsure, 'reason', k.reason) order by k.checked_at) opinions "
               "from link_decisions d join link_checks k on k.decision_id = d.id "
               f"where d.id in ({ids}) group by d.id")
    mine = [next(o for o in r["opinions"] if o["who"] == who)["agrees"] for r in rows]
    label = "" if not company else " (same-company check)" if company.lower() == "anthropic" else f" (from {company})"
    print(f"{who}{label}: agreed with the first answer on {sum(mine)} of {len(rows)}")
    shown = rows if kind != "model" else [r for r, ok in zip(rows, mine) if not ok]
    print(json.dumps(shown, indent=1, ensure_ascii=False))


command = sys.argv[1] if len(sys.argv) > 1 else ""
if command == "draw" and len(sys.argv) == 3:
    drawn, rules, asked = draw(pathlib.Path(sys.argv[2]))
    answers = ask_openai(rules, asked)
    if answers is None:
        print("There is no working OpenAI key yet. Have a different Claude model answer prompt.txt, then use save.")
        sys.exit(3)
    save(drawn, answers, "model", MODEL, "OpenAI")
elif command == "draw-hard" and len(sys.argv) == 3:
    drawn, _, asked = draw(pathlib.Path(sys.argv[2]), "draw_hard_links")
    print(asked)
elif command in ("save", "save-becket") and len(sys.argv) == (6 if command == "save" else 4):
    drawn = json.loads((pathlib.Path(sys.argv[2]) / "drawn.json").read_text(encoding="utf-8"))
    given = json.loads(pathlib.Path(sys.argv[3]).read_text(encoding="utf-8"))["results"]
    save(drawn, given, *(("model", *sys.argv[4:]) if command == "save" else ("becket", "Becket")))
elif command == "report":
    print(json.dumps(sql(
        "select checker_kind, checker, checker_company, same_company, count(*) checked, "
        "count(*) filter (where agrees) agreed, min(checked_at)::date since from link_checks group by 1, 2, 3, 4 order by 1, 2"), indent=1))
else:
    sys.exit(__doc__)
