import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  assertDestinationsSealed,
  countUnsealedDestinations,
  encryptExistingDestinations,
  openDestination,
} from '../src/alerts/destination-secrets.js';
import type { Channel } from '../src/alerts/message.js';
import { buildApp } from '../src/api/app.js';
import { destinations } from '../src/db/schema.js';
import { createRedis } from '../src/redis.js';
import { SecretBox, SecretBoxError } from '../src/security/secret-box.js';
import { TEST_REDIS_URL } from './env.js';
import { authed, createTestDb, testAppDeps, testSecrets } from './helpers.js';

const { db, reset, close } = createTestDb();
const redis = createRedis(TEST_REDIS_URL);
const slackSend = vi.fn<Channel['send']>(async () => ({ ok: true, status: 200 }));
const resolve = vi.fn(async () => [{ address: '93.184.215.14', family: 4 }]);
const app = buildApp({
  db,
  ...testAppDeps(),
  redis,
  channels: { slack: { send: slackSend } },
  destinationUrlSafety: { resolve },
});
const api = authed(app);

const SLACK_URL = 'https://hooks.slack.com/services/T000/B000/SECRETTOKEN';

beforeEach(async () => {
  await reset();
  slackSend.mockClear();
});
afterAll(async () => {
  await app.close();
  redis.disconnect();
  await close();
});

const row = async (id: string) =>
  (await db.select().from(destinations).where(eq(destinations.id, id)))[0]!;

describe('destination credentials at rest', () => {
  it('stores webhook secrets and Slack URLs encrypted, never in plaintext', async () => {
    const hook = await api({
      method: 'POST',
      url: '/api/destinations',
      payload: { type: 'webhook', config: { url: 'https://hooks.example.com/x' } },
    });
    const slack = await api({
      method: 'POST',
      url: '/api/destinations',
      payload: { type: 'slack', config: { url: SLACK_URL } },
    });
    const { id: hookId, secret } = hook.json();
    const { id: slackId } = slack.json();

    const storedHook = await row(hookId);
    expect(storedHook.secret).toMatch(/^enc:v1:/);
    expect(storedHook.secret).not.toContain(secret);
    expect(openDestination(testSecrets, storedHook).secret).toBe(secret);

    const storedSlack = await row(slackId);
    expect(JSON.stringify(storedSlack)).not.toContain('SECRETTOKEN');
    expect(openDestination(testSecrets, storedSlack).config).toEqual({ url: SLACK_URL });

    // The test send decrypts before handing the destination to the channel.
    await api({ method: 'POST', url: `/api/destinations/${slackId}/test` });
    expect(slackSend.mock.calls[0]![0].config).toEqual({ url: SLACK_URL });
    expect(await countUnsealedDestinations(db)).toBe(0);
  });

  it('migrates plaintext rows once, and the result decrypts', async () => {
    const [hook, slack, email] = await db
      .insert(destinations)
      .values([
        { type: 'webhook', config: { url: 'https://h.example/' }, secret: 'whsec_old' },
        { type: 'slack', config: { url: SLACK_URL } },
        { type: 'email', config: { to: 'a@example.com' } },
      ])
      .returning();
    expect(await countUnsealedDestinations(db)).toBe(2);
    await expect(assertDestinationsSealed(db)).rejects.toThrow(/pnpm db:migrate/);

    expect(await encryptExistingDestinations(db, testSecrets)).toBe(2);
    expect(await encryptExistingDestinations(db, testSecrets)).toBe(0); // idempotent
    await expect(assertDestinationsSealed(db)).resolves.toBeUndefined();

    expect(openDestination(testSecrets, await row(hook!.id)).secret).toBe('whsec_old');
    expect(openDestination(testSecrets, await row(slack!.id)).config).toEqual({ url: SLACK_URL });
    expect(await row(email!.id)).toMatchObject({ config: { to: 'a@example.com' }, secret: null });
  });

  it("a different key can't open the rows", async () => {
    await db
      .insert(destinations)
      .values({ type: 'webhook', config: { url: 'https://h.example/' }, secret: 'whsec_x' });
    await encryptExistingDestinations(db, testSecrets);
    const [stored] = await db.select().from(destinations);
    const wrong = SecretBox.fromBase64(Buffer.alloc(32, 9).toString('base64'));
    expect(() => openDestination(wrong, stored!)).toThrow(SecretBoxError);
  });
});
