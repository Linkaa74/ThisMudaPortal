// Cross-OS Supabase migration & RLS verifier (Windows, macOS, Linux).
// Usage: PGURL=postgres://postgres:<pw>@localhost:5432/postgres node scripts/verify-migrations.mjs
import { execFileSync } from 'node:child_process';
import { readdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const pgUrl = String(process.env.PGURL || '').trim();
if (!pgUrl) {
  console.error('Set PGURL to a disposable local Postgres, e.g. PGURL=postgres://postgres@localhost:5432/postgres');
  process.exit(1);
}

const dbName = `muda_verify_${process.pid}_${Date.now().toString(36)}`;
const targetUrl = `${pgUrl.replace(/\/[^/?]+(\?.*)?$/, '')}/${dbName}`;
const migDir = resolve(root, 'supabase/migrations');
const migrations = readdirSync(migDir).filter((f) => f.endsWith('.sql')).sort();

function psql(url, args) {
  execFileSync('psql', ['-v', 'ON_ERROR_STOP=1', '-q', url, ...args], {
    stdio: 'inherit',
    cwd: root,
  });
}

try {
  psql(pgUrl, ['-c', `create database ${dbName}`]);
  psql(targetUrl, ['-f', 'supabase/tests/stub_supabase.sql']);
  for (const pass of [1, 2]) {
    for (const file of migrations) {
      psql(targetUrl, ['-f', `supabase/migrations/${file}`]);
    }
    psql(targetUrl, ['-f', 'supabase/seed.sql']);
    console.log(`pass ${pass}: ${migrations.length} migrations + seed OK`);
  }
  psql(targetUrl, ['-f', 'supabase/tests/rls_checks.sql']);
  console.log('verify-migrations: all RLS & trigger checks passed.');
} finally {
  try {
    psql(pgUrl, ['-c', `drop database if exists ${dbName}`]);
  } catch {
    /* ignore cleanup error */
  }
}
