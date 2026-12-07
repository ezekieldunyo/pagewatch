/**
 * Every number and chart in docs/REPORT.md must be what `pnpm analyze`
 * produces from the committed benchmark files. If this fails, run
 * `pnpm analyze` and commit the result.
 */
import { describe, expect, it } from 'vitest';
import { buildOutputs, loadAnalysisInput, staleOutputs } from '../src/bench/report-files.js';

describe('docs/REPORT.md', () => {
  it('is in sync with the committed benchmark data', async () => {
    const outputs = await buildOutputs(loadAnalysisInput());
    expect(staleOutputs(outputs)).toEqual([]);
  });
});
