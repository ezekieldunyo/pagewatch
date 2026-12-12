/**
 * Typed API client. Every response is parsed with the zod schema the server
 * types its DTOs against (src/shared/api.ts), so a shape mismatch fails
 * loudly here instead of rendering `undefined`.
 */
import type { z } from 'zod';
import {
  API_PREFIX,
  ApiErrorSchema,
  ChangeDetailSchema,
  ChangePageSchema,
  CheckNowSchema,
  CreatedDestinationSchema,
  CSRF_HEADER,
  DeliveryListSchema,
  DeliverySchema,
  DestinationListSchema,
  HealthSchema,
  SessionSchema,
  SnapshotPageSchema,
  TestSendSchema,
  WatchListSchema,
  WatchSchema,
  type ApiError,
} from '../../src/shared/api';

export class ApiRequestError extends Error {
  constructor(
    readonly status: number,
    readonly body: ApiError,
  ) {
    super(body.message);
  }
}

let csrfToken: string | null = null;
/** Called when any request comes back 401 (session expired or logged out elsewhere). */
let onUnauthorized: () => void = () => {};

export function setCsrfToken(token: string | null) {
  csrfToken = token;
}
export function setUnauthorizedHandler(fn: () => void) {
  onUnauthorized = fn;
}

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

async function request<T extends z.ZodType>(
  schema: T | null,
  method: Method,
  path: string,
  body?: unknown,
): Promise<z.infer<T>> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers[CSRF_HEADER] = csrfToken;

  const res = await fetch(path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: 'same-origin',
  });
  if (res.status === 401 && !path.endsWith('/auth/login')) onUnauthorized();
  if (!res.ok) {
    const parsed = ApiErrorSchema.safeParse(await res.json().catch(() => null));
    throw new ApiRequestError(
      res.status,
      parsed.success ? parsed.data : { error: 'http_error', message: `HTTP ${res.status}` },
    );
  }
  if (schema === null || res.status === 204) return undefined as z.infer<T>;
  return schema.parse(await res.json());
}

const api = (path: string) => `${API_PREFIX}${path}`;

export const client = {
  login: (password: string) => request(SessionSchema, 'POST', api('/auth/login'), { password }),
  session: () => request(SessionSchema, 'GET', api('/auth/session')),
  logout: () => request(null, 'POST', api('/auth/logout')),

  health: () => request(HealthSchema, 'GET', '/health'),

  watches: () => request(WatchListSchema, 'GET', api('/watches')),
  watch: (id: string) => request(WatchSchema, 'GET', api(`/watches/${id}`)),
  createWatch: (input: { url: string; label?: string; intervalMinutes?: number }) =>
    request(WatchSchema, 'POST', api('/watches'), input),
  updateWatch: (
    id: string,
    input: Partial<{
      label: string | null;
      intervalMinutes: number;
      active: boolean;
      ignorePatterns: string[];
      maskCountdowns: boolean;
    }>,
  ) => request(WatchSchema, 'PATCH', api(`/watches/${id}`), input),
  deleteWatch: (id: string) => request(null, 'DELETE', api(`/watches/${id}`)),
  checkNow: (id: string) => request(CheckNowSchema, 'POST', api(`/watches/${id}/check`)),

  changes: (watchId: string, cursor?: string) =>
    request(
      ChangePageSchema,
      'GET',
      api(`/watches/${watchId}/changes?limit=20${cursor ? `&cursor=${cursor}` : ''}`),
    ),
  change: (id: string) => request(ChangeDetailSchema, 'GET', api(`/changes/${id}`)),
  snapshots: (watchId: string) =>
    request(SnapshotPageSchema, 'GET', api(`/watches/${watchId}/snapshots?limit=20`)),

  destinations: () => request(DestinationListSchema, 'GET', api('/destinations')),
  createDestination: (input: {
    type: 'webhook' | 'slack' | 'email';
    config: { url: string } | { to: string };
    watchId?: string | null;
  }) => request(CreatedDestinationSchema, 'POST', api('/destinations'), input),
  deleteDestination: (id: string) => request(null, 'DELETE', api(`/destinations/${id}`)),
  testDestination: (id: string) => request(TestSendSchema, 'POST', api(`/destinations/${id}/test`)),

  deliveries: (status?: 'pending' | 'delivered' | 'failed') =>
    request(
      DeliveryListSchema,
      'GET',
      api(`/deliveries?limit=50${status ? `&status=${status}` : ''}`),
    ),
  retryDelivery: (id: string) => request(DeliverySchema, 'POST', api(`/deliveries/${id}/retry`)),
};
