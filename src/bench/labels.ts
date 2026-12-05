/**
 * Human labels for the held-out pairs: `bench/labels/<run>.json`, saved after
 * every answer so labelling can stop and resume. Each label records the two
 * snapshot hashes it was given for, so a label can't silently apply to
 * different content.
 */
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { z } from 'zod';
import type { Pair } from './pairs.js';

export const LABELS = ['real', 'noise', 'unsure'] as const;
export type Label = (typeof LABELS)[number];

const LabelEntrySchema = z.object({
  label: z.enum(LABELS),
  fromHash: z.string(),
  toHash: z.string(),
  at: z.string(),
});
export type LabelEntry = z.infer<typeof LabelEntrySchema>;

export const LabelsFileSchema = z.object({
  runId: z.string(),
  question: z.string(),
  labels: z.record(z.string(), LabelEntrySchema),
});
export type LabelsFile = z.infer<typeof LabelsFileSchema>;

export const QUESTION = 'Would someone watching this page want an alert?';

export class LabelStore {
  private data: LabelsFile;

  constructor(
    private readonly path: string | null,
    runId: string,
  ) {
    this.data =
      path && existsSync(path)
        ? LabelsFileSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
        : { runId, question: QUESTION, labels: {} };
  }

  get(pair: Pair): LabelEntry | null {
    const entry = this.data.labels[pair.id];
    if (!entry) return null;
    // A label only counts for the exact content it was given for.
    if (entry.fromHash !== pair.from.hash || entry.toHash !== pair.to.hash) return null;
    return entry;
  }

  set(pair: Pair, label: Label, now = new Date()): void {
    this.data.labels[pair.id] = {
      label,
      fromHash: pair.from.hash,
      toHash: pair.to.hash,
      at: now.toISOString(),
    };
    if (!this.path) return;
    mkdirSync(dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(this.data, null, 2) + '\n');
    renameSync(tmp, this.path);
  }
}

/** Pairs that still need a human answer (byte-identical pairs never do). */
export function unlabelled(pairs: Pair[], store: LabelStore): Pair[] {
  return pairs.filter((p) => !p.identical && store.get(p) === null);
}
