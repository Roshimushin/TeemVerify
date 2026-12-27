#!/usr/bin/env python3
"""Turns official roll call files into SQL for the roll_calls tables (018_roll_calls.sql).

Usage: python3 roll-calls-to-sql.py --law "Public Law 119-21" --name "One Big Beautiful Bill Act" vote.xml=https://source/vote.xml ... > votes.sql

Reads the XML the House Clerk (clerk.house.gov/evs) and the Senate (senate.gov/legislative/LIS)
publish for each vote. Stops if the members listed don't add up to the record's own totals.
"""
import argparse
import hashlib
import xml.etree.ElementTree as ET
from collections import Counter
from datetime import datetime

VOTES = {"Yea": "yea", "Aye": "yea", "Nay": "nay", "No": "nay", "Present": "present", "Not Voting": "not_voting"}
SESSIONS = {"1st": 1, "2nd": 2, "1": 1, "2": 2}


def text(node, path):
    return " ".join((node.findtext(path) or "").split())


def house(root):
    meta = root.find("vote-metadata")
    total = lambda name: int(text(meta, f"vote-totals/totals-by-vote/{name}-total"))
    record = {
        "chamber": "house", "congress": int(text(meta, "congress")), "session": SESSIONS[text(meta, "session")],
        "roll_number": int(text(meta, "rollcall-num")),
        "vote_date": datetime.strptime(text(meta, "action-date"), "%d-%b-%Y").date().isoformat(),
        "bill": text(meta, "legis-num"), "question": text(meta, "vote-question"), "result": text(meta, "vote-result"),
        "yeas": total("yea"), "nays": total("nay"), "present": total("present"), "not_voting": total("not-voting"),
        "tie_breaker": None,
    }
    members = []
    for row in root.iter("recorded-vote"):
        who = row.find("legislator")
        members.append((who.get("name-id"), who.text.strip(), who.get("party"), who.get("state"), VOTES[text(row, "vote")]))
    return record, members


def senate(root):
    count = lambda name: int(text(root, f"count/{name}") or 0)
    breaker = text(root, "tie_breaker/by_whom")
    record = {
        "chamber": "senate", "congress": int(text(root, "congress")), "session": SESSIONS[text(root, "session")],
        "roll_number": int(text(root, "vote_number")),
        "vote_date": datetime.strptime(" ".join(text(root, "vote_date").split(",")[:2]), "%B %d %Y").date().isoformat(),
        "bill": text(root, "document/document_name"), "question": text(root, "question"), "result": text(root, "vote_result"),
        "yeas": count("yeas"), "nays": count("nays"), "present": count("present"), "not_voting": count("absent"),
        "tie_breaker": f"{breaker}: {text(root, 'tie_breaker/tie_breaker_vote')}" if breaker else None,
    }
    members = [
        (text(m, "lis_member_id"), f"{text(m, 'first_name')} {text(m, 'last_name')}", text(m, "party"), text(m, "state"),
         VOTES[text(m, "vote_cast")])
        for m in root.iter("member")
    ]
    return record, members


def quote(value):
    if value is None:
        return "null"
    if isinstance(value, list):
        return "array[" + ", ".join(quote(v) for v in value) + "]::text[]"
    return str(value) if isinstance(value, int) else "'" + str(value).replace("'", "''") + "'"


def to_sql(record, members):
    counts = Counter(vote for *_, vote in members)
    expected = {"yea": record["yeas"], "nay": record["nays"], "present": record["present"], "not_voting": record["not_voting"]}
    if any(counts[vote] != n for vote, n in expected.items()) or len({m[0] for m in members}) != len(members):
        raise SystemExit(f"{record['chamber']} {record['roll_number']}: members don't add up, {dict(counts)} against {expected}")
    columns = ", ".join(record)
    updates = ", ".join(f"{c} = excluded.{c}" for c in record)
    rows = ",\n  ".join("(" + ", ".join(quote(v) for v in m) + ")" for m in members)
    return f"""with saved as (
  insert into roll_calls ({columns}) values ({", ".join(quote(v) for v in record.values())})
  on conflict (chamber, congress, session, roll_number) do update set {updates}, imported_at = now()
  returning id
)
insert into roll_call_votes (roll_call_id, member_id, member_name, party, state, vote)
select saved.id, m.* from saved, (values
  {rows}
) m
on conflict (roll_call_id, member_id) do update
  set member_name = excluded.member_name, party = excluded.party, state = excluded.state, vote = excluded.vote;
"""


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--law", help='the law the bill became, e.g. "Public Law 119-21"')
    parser.add_argument("--name", action="append", default=[], help='what people call the bill, e.g. "Laken Riley Act"; repeat for more')
    parser.add_argument("files", nargs="+", metavar="FILE=URL", help="a downloaded vote file and the address it came from")
    args = parser.parse_args()
    for pair in args.files:
        path, _, url = pair.partition("=")
        if not url.startswith("https://"):
            raise SystemExit(f"{pair}: give the file and its address as FILE=URL")
        with open(path, "rb") as f:
            data = f.read()
        root = ET.fromstring(data)
        record, members = house(root) if root.tag == "rollcall-vote" else senate(root)
        record |= {"law": args.law, "source_url": url, "source_sha256": hashlib.sha256(data).hexdigest()}
        # Without --name, a re-import leaves the stored names alone.
        if args.name:
            record["bill_names"] = args.name
        print(to_sql(record, members))


if __name__ == "__main__":
    main()
