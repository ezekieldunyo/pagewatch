/** The alert every channel sends, and how channels report back. */
import type { Destination } from '../db/schema.js';

export type AlertMessage =
  | {
      event: 'page.changed';
      /** The delivery ID: receivers deduplicate on it. */
      id: string;
      watch: { id: string; url: string; label: string | null };
      change: { id: string; summary: string; detectedAt: string; diffUrl: string };
    }
  | {
      /** Sent by POST /destinations/:id/test. */
      event: 'test';
      id: string;
      watch: null;
      change: null;
    };

/**
 * How a send went.
 * - `retry: 'yes'`: temporary (5xx, 429, network error, timeout).
 * - `retry: 'once'`: probably permanent (other 4xx), but give it one more try.
 * - `retry: 'no'`: permanent (unsafe URL, bad config).
 */
export type SendResult =
  | { ok: true; status?: number }
  | { ok: false; status?: number; error: string; retry: 'yes' | 'once' | 'no' };

export interface Channel {
  send(destination: Destination, message: AlertMessage): Promise<SendResult>;
}

/** Errors are stored and logged; keep them short and free of response bodies. */
export const MAX_ERROR_LENGTH = 500;

export function truncateError(message: string): string {
  return message.length > MAX_ERROR_LENGTH ? `${message.slice(0, MAX_ERROR_LENGTH - 1)}…` : message;
}

/** Classify an HTTP status from a webhook-style receiver. */
export function resultForStatus(status: number): SendResult {
  if (status >= 200 && status < 300) return { ok: true, status };
  const error = `HTTP ${status}`;
  if (status >= 500 || status === 429 || status === 408)
    return { ok: false, status, error, retry: 'yes' };
  return { ok: false, status, error, retry: 'once' };
}
