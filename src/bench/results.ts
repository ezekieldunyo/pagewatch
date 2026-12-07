/**
 * Benchmark results file: `bench/results/<run date>.json`, rewritten
 * atomically after every fetch so a crash never loses or corrupts a record.
 * It holds measurements and hashes only, never page content (the pages
 * belong to their owners; the Markdown stays in git-ignored bench/snapshots/).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FetchRecord, PlanId } from './run.js';

export type ResultsFile = {
  runId: string;
  /** Which collection plan (rounds, cap). Missing in the day-6 run, which is 'day6'. */
  plan?: PlanId;
  creditCap: number;
  sitesFile: string;
  fetches: FetchRecord[];
};

export interface ResultsStore {
  records(): FetchRecord[];
  append(record: FetchRecord): Promise<void>;
}

export class MemoryResultsStore implements ResultsStore {
  constructor(private readonly list: FetchRecord[] = []) {}
  records() {
    return this.list;
  }
  async append(record: FetchRecord) {
    this.list.push(record);
  }
}

export class FileResultsStore implements ResultsStore {
  private data: ResultsFile;

  /** `init` is only needed when the file doesn't exist yet. */
  constructor(
    private readonly path: string,
    init?: Omit<ResultsFile, 'fetches'>,
  ) {
    if (existsSync(path)) {
      this.data = JSON.parse(readFileSync(path, 'utf8')) as ResultsFile;
    } else if (init) {
      this.data = { ...init, fetches: [] };
    } else {
      throw new Error(`${path} doesn't exist.`);
    }
  }

  records() {
    return this.data.fetches;
  }

  file(): ResultsFile {
    return this.data;
  }

  async append(record: FetchRecord) {
    this.data.fetches.push(record);
    await this.save();
  }

  /** Write the file atomically (temp file + rename). */
  async save() {
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n');
    renameSync(tmp, this.path);
  }
}
