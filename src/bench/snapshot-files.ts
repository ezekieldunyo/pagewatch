/**
 * Local copies of the fetched pages: `bench/snapshots/<run>/<page>/<round>.md`.
 * The folder is git-ignored: the pages belong to their owners and are never
 * committed. The results file refers to them by relative path and sha256.
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

export const SNAPSHOTS_DIR = 'bench/snapshots';

/** A readable, collision-free folder name for a page URL. */
export function pageSlug(url: string): string {
  const u = new URL(url);
  const readable = `${u.hostname}${u.pathname}${u.search}`
    .replace(/[^A-Za-z0-9.-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 80);
  const hash = createHash('sha256').update(url).digest('hex').slice(0, 8);
  return `${readable}-${hash}`;
}

export interface SnapshotStore {
  /** Saves the page text; returns its path relative to the store root. */
  write(url: string, round: string, markdown: string): string;
  read(relativePath: string): string;
}

export class FileSnapshotStore implements SnapshotStore {
  constructor(readonly root: string) {}

  write(url: string, round: string, markdown: string): string {
    const rel = `${pageSlug(url)}/${round}.md`;
    const full = join(this.root, rel);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(`${full}.tmp`, markdown, 'utf8');
    renameSync(`${full}.tmp`, full);
    return rel;
  }

  read(relativePath: string): string {
    return readFileSync(join(this.root, relativePath), 'utf8');
  }
}

export class MemorySnapshotStore implements SnapshotStore {
  readonly files = new Map<string, string>();
  write(url: string, round: string, markdown: string): string {
    const rel = `${pageSlug(url)}/${round}.md`;
    this.files.set(rel, markdown);
    return rel;
  }
  read(relativePath: string): string {
    const text = this.files.get(relativePath);
    if (text === undefined) throw new Error(`No snapshot ${relativePath}`);
    return text;
  }
}
