/**
 * Encrypting and decrypting the credentials stored on a destination:
 * - `secret` (the webhook HMAC key), and
 * - `config.url` for Slack (an incoming-webhook URL is itself a credential).
 *
 * Rows in the database always hold sealed values. Code that sends alerts or
 * reads configs calls `openDestination` first; nothing else should touch
 * `destinations.secret` or a Slack `config.url` directly.
 */
import { eq, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { destinations, type Destination } from '../db/schema.js';
import { SecretBox } from '../security/secret-box.js';

const secretContext = (id: string) => `destination:${id}:secret`;
const slackUrlContext = (id: string) => `destination:${id}:slack-url`;

type Sealable = Pick<Destination, 'id' | 'type' | 'config' | 'secret'>;

/** Values to store for a destination. `id` must be the row's id (it's bound into the ciphertext). */
export function sealDestination(
  box: SecretBox,
  d: Sealable,
): Pick<Destination, 'config' | 'secret'> {
  const secret =
    d.secret === null || SecretBox.isSealed(d.secret)
      ? d.secret
      : box.seal(d.secret, secretContext(d.id));
  let config = d.config;
  if (d.type === 'slack') {
    const { url } = d.config as { url: string };
    if (!SecretBox.isSealed(url)) {
      config = { ...(d.config as object), url: box.seal(url, slackUrlContext(d.id)) };
    }
  }
  return { config, secret };
}

/** The destination with its credentials decrypted. Throws SecretBoxError. */
export function openDestination(box: SecretBox, d: Destination): Destination {
  const secret = d.secret === null ? null : box.open(d.secret, secretContext(d.id));
  let config = d.config;
  if (d.type === 'slack') {
    const { url } = d.config as { url: string };
    config = { ...(d.config as object), url: box.open(url, slackUrlContext(d.id)) };
  }
  return { ...d, config, secret };
}

/** Rows with a plaintext webhook secret or Slack URL. */
const unsealed = or(
  sql`(${destinations.secret} is not null and ${destinations.secret} not like 'enc:v1:%')`,
  sql`(${destinations.type} = 'slack' and coalesce(${destinations.config}->>'url', '') not like 'enc:v1:%')`,
);

export async function countUnsealedDestinations(db: Db): Promise<number> {
  const [row] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(destinations)
    .where(unsealed);
  return row?.n ?? 0;
}

/**
 * Data migration: encrypt every plaintext secret and Slack URL in place.
 * Idempotent (sealed values are left alone) and runs in one transaction.
 * Called by `pnpm db:migrate`.
 */
export async function encryptExistingDestinations(db: Db, box: SecretBox): Promise<number> {
  return db.transaction(async (tx) => {
    const rows = await tx.select().from(destinations).where(unsealed).for('update');
    for (const row of rows) {
      const sealed = sealDestination(box, row);
      await tx.update(destinations).set(sealed).where(eq(destinations.id, row.id));
    }
    return rows.length;
  });
}

/**
 * Startup check for the server and worker: refuse to run with plaintext rows
 * left over (meaning `pnpm db:migrate` wasn't run after upgrading).
 */
export async function assertDestinationsSealed(db: Db): Promise<void> {
  const n = await countUnsealedDestinations(db);
  if (n > 0) {
    throw new Error(
      `${n} destination(s) still store secrets in plaintext. Run \`pnpm db:migrate\` to encrypt them.`,
    );
  }
}
