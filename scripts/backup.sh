#!/usr/bin/env bash
set -euo pipefail

OUT_FILE="${1:-backups/tripsphere_backup.sql}"
mkdir -p "$(dirname "$OUT_FILE")"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: Set DATABASE_URL before running backup.sh" >&2
  exit 1
fi

pg_dump "$DATABASE_URL" --no-owner --no-acl --file="$OUT_FILE"
echo "Backup written to $OUT_FILE"
