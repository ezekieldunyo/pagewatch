import { z } from 'zod';

/** What the rest of Pagewatch knows about fetching a page. Nothing outside src/contextdev depends on Context.dev's response shape. */
export interface PageFetcher {
  fetchPage(url: string): Promise<FetchResult>;
}

export type FetchResult = {
  markdown: string;
  /** The full provider response, stored on the snapshot for debugging. */
  raw: unknown;
  latencyMs: number;
  creditsUsed: number | null;
  /** Account balance after this request, when the API reports it. */
  creditsRemaining?: number | null;
};

// --- Context.dev wire format (POST /v1/web/scrape). See docs/contextdev-notes.md. ---

const OutputSchema = z.object({
  requested: z.boolean(),
  success: z.boolean().nullable(),
  data: z.unknown(),
  error_code: z.string().optional(),
  message: z.string().optional(),
});

export const ScrapeResponseSchema = z.object({
  url: z.string(),
  markdown: OutputSchema.extend({ data: z.string().nullable() }),
  request_id: z.string(),
  isPartial: z.boolean().optional(),
  key_metadata: z
    .object({
      credits_consumed: z.number().nullable().optional(),
      credits_remaining: z.number().nullable().optional(),
    })
    .nullable()
    .optional(),
});

export type ScrapeResponse = z.infer<typeof ScrapeResponseSchema>;

export const ErrorResponseSchema = z.object({
  error_code: z.string().optional(),
  // A string, or an array of {code, path, message} for validation errors.
  message: z.unknown().optional(),
  request_id: z.string().optional(),
});
