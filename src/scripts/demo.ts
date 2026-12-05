/**
 * `pnpm demo`: from a fresh clone to a running dashboard with demo data.
 * No Context.dev key needed and no credits used: the demo watches are seeded
 * from fixtures, are never crawled, and the worker is not started.
 *
 * 1. create .env from .env.example if missing; fill in SECRETS_ENCRYPTION_KEY
 *    and ADMIN_PASSWORD if they're empty (existing values are never changed)
 * 2. docker compose up -d --wait   (Postgres, Redis, Mailpit)
 * 3. pnpm db:migrate
 * 4. pnpm seed:demo
 * 5. pnpm build
 * 6. pnpm start                    (dashboard + API; Ctrl+C to stop)
 */
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { envValue, prepareDemoEnv } from '../demo/env.js';

function step(title: string, command: string, args: string[]): void {
  console.log(`\n▶ ${title}: ${command} ${args.join(' ')}`);
  // shell: on Windows `pnpm` and `docker` are .cmd/.exe shims. Arguments are constants.
  const res = spawnSync(command, args, { stdio: 'inherit', shell: process.platform === 'win32' });
  if (res.status !== 0) {
    console.error(`\n✖ ${title} failed (exit ${res.status ?? res.signal}).`);
    if (command === 'docker') {
      console.error(
        '  Is Docker running? Start Docker Desktop (or the docker service) and try again.',
      );
    }
    process.exit(res.status ?? 1);
  }
}

// 1. .env
if (!existsSync('.env')) {
  copyFileSync('.env.example', '.env');
  console.log('Created .env from .env.example.');
}
const before = readFileSync('.env', 'utf8');
if (envValue(before, 'NODE_ENV') === 'production') {
  console.error('.env has NODE_ENV=production. `pnpm demo` is for local demos only; refusing.');
  process.exit(1);
}
const { text, filled } = prepareDemoEnv(before);
if (filled.length) {
  writeFileSync('.env', text);
  console.log(`Generated ${filled.join(' and ')} in .env.`);
}
// process.env wins over .env (Node's loadEnvFile doesn't override), so a
// value exported in the shell is the one that's used.
const adminPassword = process.env.ADMIN_PASSWORD || envValue(text, 'ADMIN_PASSWORD');
const port = process.env.PORT || envValue(text, 'PORT') || '3000';

// 2-5.
step('Start Postgres, Redis and Mailpit', 'docker', ['compose', 'up', '-d', '--wait']);
step('Apply database migrations', 'pnpm', ['-s', 'db:migrate']);
step('Seed demo data (no API calls)', 'pnpm', ['-s', 'seed:demo']);
step('Build the server and dashboard', 'pnpm', ['-s', 'build']);

// 6.
console.log(`
✔ Demo ready. Starting Pagewatch on http://localhost:${port}
  Sign in with the ADMIN_PASSWORD from .env: ${adminPassword}
  No Context.dev key is needed for the demo. To watch real pages, set
  CONTEXTDEV_API_KEY in .env and run \`pnpm worker\` (uses credits).
  Press Ctrl+C to stop.
`);
step('Start the server', 'pnpm', ['-s', 'start']);
