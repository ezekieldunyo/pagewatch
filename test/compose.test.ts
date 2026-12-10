import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/** Guards for docker-compose.yml, so a later edit can't quietly undo them. */
const compose = readFileSync('docker-compose.yml', 'utf8');
const values = (key: string) =>
  [...compose.matchAll(new RegExp(`^\\s*${key}:\\s*(.+)$`, 'gm'))].map((m) => m[1]!.trim());
const listItems = (key: string) => {
  const items: string[] = [];
  for (const block of compose.matchAll(
    new RegExp(`^(\\s*)${key}:\\n((?:\\1\\s+- .+\\n)+)`, 'gm'),
  )) {
    for (const line of block[2]!.split('\n')) {
      const m = /^\s+- '?([^']+)'?$/.exec(line);
      if (m) items.push(m[1]!);
    }
  }
  return items;
};

describe('docker-compose.yml', () => {
  it('pins every image to a version, never latest', () => {
    const images = values('image');
    expect(images.length).toBeGreaterThanOrEqual(3);
    for (const image of images) {
      expect(image, image).toMatch(/:[\w.-]+/);
      expect(image, image).not.toMatch(/:latest\b/);
    }
  });

  it('pins Mailpit by digest as well as tag', () => {
    expect(values('image').find((i) => i.includes('mailpit'))).toMatch(
      /^axllent\/mailpit:v\d+\.\d+\.\d+@sha256:[0-9a-f]{64}$/,
    );
  });

  it('publishes every port on 127.0.0.1 only', () => {
    const ports = listItems('ports');
    expect(ports.length).toBe(4);
    for (const port of ports) expect(port, port).toMatch(/^127\.0\.0\.1:/);
  });

  it('requires a Redis password', () => {
    expect(compose).toMatch(/redis-server', '--requirepass', '\$\{REDIS_PASSWORD:-pagewatch\}'/);
  });
});
