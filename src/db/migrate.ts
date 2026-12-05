import { encryptExistingDestinations } from '../alerts/destination-secrets.js';
import { loadConfig } from '../config.js';
import { SecretBox } from '../security/secret-box.js';
import { createDb } from './client.js';
import { runMigrations } from './migrations.js';

const { DATABASE_URL, SECRETS_ENCRYPTION_KEY } = loadConfig();
await runMigrations(DATABASE_URL);
console.log('Migrations applied.');

// Data migration: encrypt webhook secrets and Slack URLs stored before
// encryption at rest existed. Idempotent, so it's safe on every run.
const { db, close } = createDb(DATABASE_URL);
try {
  const n = await encryptExistingDestinations(db, SecretBox.fromBase64(SECRETS_ENCRYPTION_KEY));
  if (n > 0) console.log(`Encrypted credentials on ${n} destination(s).`);
} finally {
  await close();
}
