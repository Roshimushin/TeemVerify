#!/bin/sh
# Runs a .sql file on the real database and prints the rows as JSON.
#   sh teem-verify/scripts/cloud/db.sh ro file.sql    read only
#   sh teem-verify/scripts/cloud/db.sh rw file.sql    can change data: export first
# The cloud environment's network secret adds the key, so none is needed here.
set -eu
case "$1" in ro) ep=database/query/read-only ;; rw) ep=database/query ;; *) echo "use ro or rw" >&2; exit 2 ;; esac
python3 -c 'import json,sys; print(json.dumps({"query": open(sys.argv[1], encoding="utf-8").read()}))' "$2" |
  curl -sS --fail-with-body -m 120 -H 'Content-Type: application/json' --data-binary @- \
    "https://api.supabase.com/v1/projects/hfbmawmztowmjkphbqmg/$ep"
echo
