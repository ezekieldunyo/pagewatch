import { z } from 'zod';

export const CATEGORIES = ['docs', 'spa', 'ecommerce', 'news'] as const;
export type Category = (typeof CATEGORIES)[number];

export const SiteSchema = z.object({
  category: z.enum(CATEGORIES),
  url: z.url({ protocol: /^https$/ }),
  /** Must appear in the Markdown for the fetch to count as "main content present". */
  keyPhrase: z.string().min(3),
  /** Also fetched in the held-out corpus rounds. */
  heldOut: z.boolean().default(false),
});
export type Site = z.infer<typeof SiteSchema>;

export const SitesFileSchema = z.object({
  $comment: z.string().optional(),
  sites: z.array(SiteSchema).min(1),
});
