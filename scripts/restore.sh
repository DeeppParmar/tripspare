#!/usr/bin/env bash
set -euo pipefail

IN_FILE="${1:?Usage: restore.sh <backup-file.sql>}"

if [ -z "${DATABASE_URL:-}" ]; then
  echo "ERROR: Set DATABASE_URL before running restore.sh" >&2
  exit 1
fi

psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f "$IN_FILE"
echo "Restored database from $IN_FILE"
