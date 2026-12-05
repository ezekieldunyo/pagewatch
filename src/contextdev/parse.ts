import { FetchFailed } from './errors.js';
import { ScrapeResponseSchema } from './types.js';

export type ParsedScrape = {
  markdown: string;
  creditsConsumed: number | null;
  creditsRemaining: number | null;
};

/**
 * Validate a 200 response from /v1/web/scrape and pull out the markdown.
 * Shared by the real client and the fixture-backed fake, so fixtures exercise
 * the same parsing path as production.
 */
export function parseScrapeResponse(body: unknown): ParsedScrape {
  const parsed = ScrapeResponseSchema.safeParse(body);
  if (!parsed.success) {
    throw new FetchFailed(
      `Unexpected Context.dev response shape: ${parsed.error.issues
        .map((i) => `${i.path.join('.')}: ${i.message}`)
        .join('; ')}`,
      200,
    );
  }
  const { markdown, request_id, key_metadata } = parsed.data;
  if (markdown.success !== true || markdown.data === null) {
    throw new FetchFailed(
      `Context.dev could not produce markdown: ${markdown.message ?? 'no message'}`,
      200,
      markdown.error_code,
      request_id,
    );
  }
  return {
    markdown: markdown.data,
    creditsConsumed: key_metadata?.credits_consumed ?? null,
    creditsRemaining: key_metadata?.credits_remaining ?? null,
  };
}
