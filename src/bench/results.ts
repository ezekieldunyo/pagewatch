/**
 * Benchmark results file: `bench/results/<run date>.json`, rewritten
 * atomically after every fetch so a crash never loses or corrupts a record.
 * It holds measurements and hashes only, never page content (the pages
 * belong to their owners; the Markdown stays in the local bench database).
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import type { FetchRecord } from './run.js';

export type ResultsFile = {
  runId: string;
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

  constructor(
    private readonly path: string,
    init: Omit<ResultsFile, 'fetches'>,
  ) {
    this.data = existsSync(path)
      ? (JSON.parse(readFileSync(path, 'utf8')) as ResultsFile)
      : { ...init, fetches: [] };
  }

  records() {
    return this.data.fetches;
  }

  async append(record: FetchRecord) {
    this.data.fetches.push(record);
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n');
    renameSync(tmp, this.path);
  }
}
