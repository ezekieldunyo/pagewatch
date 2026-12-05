/**
 * `pnpm bench:robots`: check robots.txt for every page in bench/sites.json
 * (direct GET of /robots.txt, no Context.dev credits). Prints a table and
 * exits 1 if any page is not allowed.
 */
import { readFileSync } from 'node:fs';
import { checkRobots } from '../bench/robots.js';
import { SitesFileSchema } from '../bench/sites.js';

const sites = SitesFileSchema.parse(JSON.parse(readFileSync('bench/sites.json', 'utf8'))).sites;
let blocked = 0;
for (const site of sites) {
  const v = await checkRobots(site.url);
  if (!v.allowed) blocked++;
  const detail = 'detail' in v && v.detail ? ` (${v.detail})` : '';
  console.log(`${v.allowed ? 'ok     ' : 'BLOCKED'} ${v.reason.padEnd(18)} ${site.url}${detail}`);
}
console.log(`\n${sites.length - blocked}/${sites.length} allowed by robots.txt for User-agent: *`);
process.exitCode = blocked ? 1 : 0;
