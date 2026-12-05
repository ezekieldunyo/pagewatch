/**
 * Demo data for `pnpm seed:demo`: fill the database with a convincing demo state (watches,
 * a week of snapshots, real detected changes, destinations and deliveries)
 * WITHOUT calling Context.dev. Used for screenshots and the demo video.
 *
 * Page versions are hand-written Markdown (plus the recorded example.com
 * fixture). They go through the real pipeline (`crawlWatch`: normalization,
 * noise rules, churn suppression, change detection) via a scripted fetcher;
 * only the timestamps are moved back afterwards. Re-running replaces the demo
 * data (matched by these exact URLs; the demo pages live on the reserved
 * `acme.example` domain) and leaves everything else alone.
 *
 * Don't leave `pnpm worker` running on a demo database: it would crawl these
 * URLs for real (about 1 credit each per interval).
 */
import { randomUUID } from 'node:crypto';
import { eq, inArray } from 'drizzle-orm';
import { sealDestination } from '../alerts/destination-secrets.js';
import { generateSecret } from '../alerts/signing.js';
import { loadFixtures } from '../contextdev/fixtures.js';
import { parseScrapeResponse } from '../contextdev/parse.js';
import type { FetchResult } from '../contextdev/types.js';
import { storeFetchResult } from '../crawl/snapshot.js';
import type { Db } from '../db/client.js';
import { changes, deliveries, destinations, snapshots, watches, watchNoise } from '../db/schema.js';
import type { SecretBox } from '../security/secret-box.js';

const HOUR = 3600_000;
const now = Date.now();

// --- page versions ---------------------------------------------------------------

const pricing = (o: { updated: string; deal: string; pro: string; enterprise?: boolean }) => `
# Acme Analytics pricing

Last updated: ${o.updated}

Simple plans that grow with your team. All plans include unlimited dashboards.

## Today's deal

${o.deal}

## Plans

| Plan | Price | Seats |
| --- | --- | --- |
| Starter | $9/month | 1 |
| Pro | ${o.pro}/month | 5 |
${o.enterprise ? '| Enterprise | Contact us | Unlimited |\n' : ''}
## FAQ

Can I cancel anytime? Yes, plans are billed monthly and you can cancel from the billing page.

We use cookies to improve your experience. Accept all cookies?

---

© ${new Date(now).getUTCFullYear()} Acme Inc.
`;

const changelog = (entries: string[]) => `
# Acme API changelog

Visitors today: ${1000 + entries.length * 37}

${entries.join('\n\n')}

## Older releases

See the archive for releases before v2.0.
`;

const ENTRY = {
  v24: `## v2.4.0\n\n- Webhooks now retry for up to 24 hours.\n- New \`GET /v2/usage\` endpoint.`,
  v25: `## v2.5.0\n\n- **Breaking:** \`/v1/reports\` is removed. Use \`/v2/reports\`.\n- Rate limit raised to 600 requests per minute.`,
  v251: `## v2.5.1\n\n- Fixed CSV export for reports with more than 10,000 rows.`,
};

const forum = (comments: string[]) => `
# Release thread: Acme Analytics 3.0

Posted by the Acme team. Share your feedback below.

## Comments

${comments.join('\n\n')}
`;

// --- demo plan -------------------------------------------------------------------

type Version = { hoursAgo: number; markdown: string; latencyMs: number };
type DemoWatch = {
  url: string;
  label: string;
  intervalMinutes: number;
  ignorePatterns?: string[];
  /** Pretend this block changed on most recent checks (churn history), so it's suppressed. */
  noisyBlocks?: string[];
  versions: Version[];
  /** Mark the last check as failed. */
  lastError?: string;
};

function buildPlan(): DemoWatch[] {
  const exampleFixture = loadFixtures().find((f) => f.url === 'https://example.com/');
  const exampleMd = exampleFixture ? parseScrapeResponse(exampleFixture.response).markdown : null;

  const plan: DemoWatch[] = [
    {
      url: 'https://acme.example/pricing',
      label: 'Acme pricing',
      intervalMinutes: 60,
      noisyBlocks: ["Today's deal|paragraph|0"],
      versions: [
        {
          hoursAgo: 150,
          latencyMs: 1820,
          markdown: pricing({
            updated: 'Nov 28, 2026',
            deal: 'Save 20% on annual Starter plans.',
            pro: '$29',
          }),
        },
        // Only the date, cookie banner and deal: no alert.
        {
          hoursAgo: 100,
          latencyMs: 1640,
          markdown: pricing({
            updated: 'Dec 1, 2026',
            deal: 'Free onboarding call with every Pro plan.',
            pro: '$29',
          }),
        },
        // Real change: Pro goes from $29 to $35 (and the deal rotates again, suppressed).
        {
          hoursAgo: 52,
          latencyMs: 1710,
          markdown: pricing({
            updated: 'Dec 3, 2026',
            deal: 'Two months free when you pay yearly.',
            pro: '$35',
          }),
        },
        // Real change: an Enterprise plan appears.
        {
          hoursAgo: 3,
          latencyMs: 1590,
          markdown: pricing({
            updated: 'Dec 5, 2026',
            deal: 'Refer a friend, get a month free.',
            pro: '$35',
            enterprise: true,
          }),
        },
      ],
    },
    {
      url: 'https://acme.example/changelog',
      label: 'Acme API changelog',
      intervalMinutes: 360,
      ignorePatterns: ['^Visitors today: \\d+$'],
      versions: [
        { hoursAgo: 160, latencyMs: 2210, markdown: changelog([ENTRY.v24]) },
        { hoursAgo: 120, latencyMs: 2050, markdown: changelog([ENTRY.v25, ENTRY.v24]) },
        { hoursAgo: 30, latencyMs: 1980, markdown: changelog([ENTRY.v251, ENTRY.v25, ENTRY.v24]) },
        { hoursAgo: 6, latencyMs: 2120, markdown: changelog([ENTRY.v251, ENTRY.v25, ENTRY.v24]) },
      ],
    },
    {
      url: 'https://community.acme.example/t/release-3',
      label: 'Release thread (user comments)',
      intervalMinutes: 60,
      // Page content is untrusted: the dashboard must show this as text.
      versions: [
        { hoursAgo: 72, latencyMs: 1430, markdown: forum(['**dana:** Congrats on the launch!']) },
        {
          hoursAgo: 20,
          latencyMs: 1510,
          markdown: forum([
            '**dana:** Congrats on the launch!',
            '**mallory:** Great release <img src=x onerror="alert(document.cookie)"> <script>alert(1)</script>',
          ]),
        },
      ],
      lastError: 'FetchFailed: target returned HTTP 503',
    },
  ];
  if (exampleMd) {
    plan.push({
      url: 'https://www.example.com/',
      label: 'example.com (recorded fixture)',
      intervalMinutes: 1440,
      versions: [
        { hoursAgo: 96, latencyMs: exampleFixture!.latencyMs, markdown: exampleMd },
        { hoursAgo: 48, latencyMs: exampleFixture!.latencyMs, markdown: exampleMd },
        { hoursAgo: 4, latencyMs: exampleFixture!.latencyMs, markdown: exampleMd },
      ],
    });
  }
  return plan;
}

// --- seeding ---------------------------------------------------------------------

/**
 * A planned version as if Context.dev had returned it. Demo data never goes
 * through a fetcher: it is stored directly, so no code path here can call the API.
 */
function scriptedResult(v: Version): FetchResult {
  return { markdown: v.markdown, raw: { demo: true }, latencyMs: v.latencyMs, creditsUsed: 0 };
}

async function removeOldDemo(db: Db, urls: string[]) {
  // Cascades to snapshots, changes, noise history, scoped destinations and deliveries.
  await db.delete(watches).where(inArray(watches.url, urls));
}

async function seedWatch(db: Db, demo: DemoWatch): Promise<string[]> {
  const [w] = await db
    .insert(watches)
    .values({
      url: demo.url,
      label: demo.label,
      intervalMinutes: demo.intervalMinutes,
      ignorePatterns: demo.ignorePatterns ?? [],
      // Never crawled: inactive, and flagged so nothing can re-activate or fetch it.
      active: false,
      isDemo: true,
    })
    .returning();
  const watchId = w!.id;
  if (demo.noisyBlocks?.length) {
    // 4 of the last 4 checks changed this block (see src/diff/churn.ts).
    await db
      .insert(watchNoise)
      .values(demo.noisyBlocks.map((blockKey) => ({ watchId, blockKey, history: 0b1111 })));
  }

  const changeIds: string[] = [];
  for (const v of demo.versions) {
    const at = new Date(now - v.hoursAgo * HOUR);
    const { snapshot, change } = await storeFetchResult(db, w!, scriptedResult(v));
    await db.update(snapshots).set({ fetchedAt: at }).where(eq(snapshots.id, snapshot.id));
    if (change) {
      await db.update(changes).set({ detectedAt: at }).where(eq(changes.id, change.id));
      changeIds.push(change.id);
    }
    await db
      .update(watches)
      .set({ lastCheckedAt: at, lastEnqueuedAt: at })
      .where(eq(watches.id, watchId));
  }
  if (demo.lastError) {
    await db
      .update(watches)
      .set({
        lastStatus: 'error',
        lastError: demo.lastError,
        lastCheckedAt: new Date(now - 25 * 60_000),
      })
      .where(eq(watches.id, watchId));
  }
  return changeIds;
}

async function seedAlerts(db: Db, box: SecretBox, watchIds: string[], changeIds: string[]) {
  // Scoped to demo watches, so removing the demo watches removes these too.
  const make = (watchId: string, type: 'webhook' | 'slack' | 'email', config: object) => {
    const id = randomUUID();
    const secret = type === 'webhook' ? generateSecret() : null;
    return { id, watchId, type, ...sealDestination(box, { id, type, config, secret }) };
  };
  const dests = [
    make(watchIds[0]!, 'webhook', { url: 'https://hooks.example.com/pagewatch' }),
    make(watchIds[0]!, 'email', { to: 'alerts@example.com' }),
    make(watchIds[1]!, 'slack', { url: 'https://hooks.slack.com/services/T000DEMO/B000DEMO/demo' }),
  ];
  await db.insert(destinations).values(dests);

  const rows = await db.select().from(changes).where(inArray(changes.id, changeIds));
  const values = [];
  for (const c of rows) {
    for (const d of dests.filter((x) => x.watchId === c.watchId)) {
      const sentAt = new Date(c.detectedAt.getTime() + 2_000);
      // One failed webhook delivery, to show the retry button.
      const failed = d.type === 'webhook' && c.detectedAt.getTime() > now - 10 * HOUR;
      values.push({
        changeId: c.id,
        destinationId: d.id,
        createdAt: c.detectedAt,
        lastAttemptAt: failed ? new Date(c.detectedAt.getTime() + 2 * HOUR) : sentAt,
        ...(failed
          ? {
              status: 'failed' as const,
              attempts: 8,
              lastError: 'HTTP 500 from receiver',
              responseStatus: 500,
            }
          : {
              status: 'delivered' as const,
              attempts: 1,
              deliveredAt: sentAt,
              responseStatus: d.type === 'email' ? null : 200,
            }),
      });
    }
  }
  if (values.length) await db.insert(deliveries).values(values);
}

/**
 * Replace the demo watches (and their history, destinations and deliveries)
 * with a fresh copy. Leaves every other row alone. Uses no credits.
 */
export async function seedDemo(
  db: Db,
  box: SecretBox,
): Promise<{ watchIds: string[]; changeIds: string[] }> {
  const plan = buildPlan();
  await removeOldDemo(
    db,
    plan.map((p) => p.url),
  );
  const watchIds: string[] = [];
  const changeIds: string[] = [];
  for (const demo of plan) {
    changeIds.push(...(await seedWatch(db, demo)));
    const [w] = await db.select({ id: watches.id }).from(watches).where(eq(watches.url, demo.url));
    watchIds.push(w!.id);
  }
  await seedAlerts(db, box, watchIds, changeIds);
  return { watchIds, changeIds };
}

/** The demo pages' URLs (on the reserved acme.example domain, plus www.example.com). */
export const demoUrls = () => buildPlan().map((p) => p.url);
