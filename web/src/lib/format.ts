import { ApiRequestError } from '../api';

/** "just now", "5 min ago", "3 h ago", "2 days ago". */
export function timeAgo(iso: string | null, now = Date.now()): string {
  if (!iso) return 'never';
  const seconds = Math.round((now - new Date(iso).getTime()) / 1000);
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? 'yesterday' : `${days} days ago`;
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });
}

/** 60 -> "every hour", 15 -> "every 15 min", 1440 -> "every day". */
export function formatInterval(minutes: number): string {
  if (minutes % 1440 === 0) return minutes === 1440 ? 'every day' : `every ${minutes / 1440} days`;
  if (minutes % 60 === 0) return minutes === 60 ? 'every hour' : `every ${minutes / 60} h`;
  return `every ${minutes} min`;
}

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Plain-language versions of the SSRF guard's reasons (src/security/url-safety.ts). */
const UNSAFE_URL_MESSAGES: Record<string, string> = {
  private_address: "Private network addresses aren't allowed.",
  blocked_hostname: "Local and internal hostnames (like localhost) aren't allowed.",
  bad_scheme: 'Only http:// and https:// URLs are allowed.',
  bad_port: 'Only the standard ports (80 and 443) are allowed.',
  credentials: "URLs with a username or password in them aren't allowed.",
  dns_failure: "That hostname doesn't resolve. Check the spelling.",
  invalid_url: "That doesn't look like a valid URL.",
};

/** One human sentence for an API error, for inline form messages. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiRequestError) {
    const { body } = err;
    if (body.error === 'unsafe_url') {
      return (body.reason && UNSAFE_URL_MESSAGES[body.reason]) ?? body.message;
    }
    if (body.error === 'validation_error' && body.issues?.length) {
      return body.issues.map((i) => (i.path ? `${i.path}: ${i.message}` : i.message)).join('; ');
    }
    if (body.error === 'rate_limited') return 'Too many requests. Wait a minute and try again.';
    return body.message;
  }
  return err instanceof Error ? err.message : 'Something went wrong';
}
