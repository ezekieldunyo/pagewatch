import { loadConfig } from '../config.js';
import { runMigrations } from './migrations.js';

const { DATABASE_URL } = loadConfig();
await runMigrations(DATABASE_URL);
console.log('Migrations applied.');
