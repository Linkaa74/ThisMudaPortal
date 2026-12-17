#!/usr/bin/env bash
# Applies supabase/migrations/*.sql + seed.sql to a THROWAWAY local Postgres (stubbed Supabase objects).
# Usage: PGURL=postgres://postgres@localhost:5432/postgres scripts/verify-migrations.sh
set -euo pipefail
cd "$(dirname "$0")/.."
URL="${PGURL:?Set PGURL to a disposable local Postgres, e.g. postgres://postgres@localhost/postgres}"
DB="muda_verify_$$"
ADMIN="psql -v ON_ERROR_STOP=1 -q $URL"
$ADMIN -c "create database $DB"
trap '$ADMIN -c "drop database if exists $DB" >/dev/null 2>&1 || true' EXIT
T="${URL%/*}/$DB"
P="psql -v ON_ERROR_STOP=1 -q $T"
$P -f supabase/tests/stub_supabase.sql >/dev/null
for pass in 1 2; do
  for f in supabase/migrations/*.sql; do $P -f "$f" >/dev/null 2>/tmp/mig.err || { echo "FAIL pass $pass: $f"; cat /tmp/mig.err; exit 1; }; done
  $P -f supabase/seed.sql >/dev/null 2>/tmp/mig.err || { echo "FAIL seed pass $pass"; cat /tmp/mig.err; exit 1; }
  echo "pass $pass: all migrations + seed OK"
done
$P -f supabase/tests/rls_checks.sql
