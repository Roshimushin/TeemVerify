"""Exports every table of the real database to one .json.gz file, then reads it back to check it.

    python3 teem-verify/scripts/cloud/export.py /mnt/project-files/verify-exports/<name>.json.gz

Keep exports out of the repository, which is public.
"""
import datetime
import gzip
import json
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor

URL = "https://api.supabase.com/v1/projects/hfbmawmztowmjkphbqmg/database/query/read-only"


def query(sql):
    done = subprocess.run(
        ["curl", "-sS", "--fail-with-body", "-m", "120", "-H", "Content-Type: application/json",
         "--data-binary", "@-", URL],
        input=json.dumps({"query": sql}).encode(), capture_output=True)
    if done.returncode:
        sys.exit((done.stdout + done.stderr).decode())
    return json.loads(done.stdout)


def read_table(table):
    count = query(f'select count(*)::int n from public."{table}"')[0]["n"]
    rows = []
    while len(rows) < count:
        page = query(f'select to_jsonb(x) j from public."{table}" x '
                     f'order by to_jsonb(x)::text limit 250 offset {len(rows)}')
        if not page:
            break
        rows += [r["j"] for r in page]
    if len(rows) != count:
        sys.exit(f"{table}: read {len(rows)} of {count} rows. Run it again.")
    return rows


path = sys.argv[1]
names = query("select table_name t from information_schema.tables "
              "where table_schema = 'public' and table_type = 'BASE TABLE' order by 1")
with ThreadPoolExecutor(6) as pool:
    tables = dict(zip([n["t"] for n in names], pool.map(read_table, [n["t"] for n in names])))
with gzip.open(path, "wt", encoding="utf-8") as f:
    json.dump({"exported_at": datetime.datetime.now(datetime.timezone.utc).isoformat(), "tables": tables}, f)
with gzip.open(path, "rt", encoding="utf-8") as f:
    saved = json.load(f)["tables"]
if saved != tables or not saved.get("blocks"):
    sys.exit("The saved file doesn't match the database. Don't go on.")
print(f"Saved {sum(map(len, saved.values()))} rows from {len(saved)} tables to {path}")
