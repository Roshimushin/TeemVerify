#!/usr/bin/env python3
"""Turns the public list of members of Congress into SQL for congress_members (023_member_votes.sql).

Usage: python3 members-to-sql.py --since 2025-01-03 legislators-current.yaml legislators-historical.yaml > members.sql

Reads the files from github.com/unitedstates/congress-legislators (public domain, CC0), which link the
House's IDs to the Senate's. Takes everyone still serving after the --since date. Needs PyYAML.
"""
import argparse

import yaml

SOURCE = "https://github.com/unitedstates/congress-legislators"
LOADER = getattr(yaml, "CSafeLoader", yaml.SafeLoader)


def quote(value):
    return "null" if value is None else "'" + value.replace("'", "''") + "'"


def row(person):
    name = person["name"]
    full = name.get("official_full") or f"{name['first']} {name['last']}"
    # The everyday name is often only in the full one: Bernard Sanders is listed as "Bernie Sanders".
    firsts = dict.fromkeys(n for n in (name["first"], name.get("nickname"), full.split()[0]) if n and not n.endswith("."))
    names = "array[" + ", ".join(quote(n) for n in firsts or [name["first"]]) + "]"
    return f"({quote(person['id']['bioguide'])}, {quote(person['id'].get('lis'))}, {quote(full)}, {names}, {quote(name['last'])}, {quote(SOURCE)})"


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--since", required=True, help="YYYY-MM-DD: leave out anyone who left on or before this day")
    parser.add_argument("files", nargs="+")
    args = parser.parse_args()
    people = {}
    for path in args.files:
        with open(path, encoding="utf-8") as f:
            for person in yaml.load(f, LOADER):
                if any(str(term["end"]) > args.since for term in person["terms"]):
                    people[person["id"]["bioguide"]] = person
    rows = ",\n  ".join(row(people[key]) for key in sorted(people))
    print(f"""insert into congress_members (person_id, lis_id, full_name, first_names, last_name, source_url) values
  {rows}
on conflict (person_id) do update set lis_id = excluded.lis_id, full_name = excluded.full_name,
  first_names = excluded.first_names, last_name = excluded.last_name, source_url = excluded.source_url, imported_at = now();""")


if __name__ == "__main__":
    main()
