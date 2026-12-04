/** Base class for every error the Context.dev client throws. */
export class ContextDevError extends Error {
  constructor(
    message: string,
    /** Context.dev `error_code` when the API sent one (e.g. `USAGE_EXCEEDED`). */
    readonly errorCode?: string,
    /** Context.dev `request_id`, useful when reporting a problem to them. */
    readonly requestId?: string,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** 429: too many requests or concurrency limit reached. */
export class RateLimited extends ContextDevError {
  constructor(
    message: string,
    /** Seconds to wait, from the `Retry-After` header, if present. */
    readonly retryAfterSeconds: number | null,
    errorCode?: string,
    requestId?: string,
  ) {
    super(message, errorCode, requestId);
  }
}

/** 401/403: missing, invalid or under-privileged API key. */
export class AuthError extends ContextDevError {
  constructor(
    message: string,
    readonly status: number,
    errorCode?: string,
    requestId?: string,
  ) {
    super(message, errorCode, requestId);
  }
}

/** The request did not finish in time (our client timeout or Context.dev's 408). */
export class Timeout extends ContextDevError {}

/**
 * Anything else: 4xx/5xx responses, out of credits (402), network errors,
 * an unexpected response shape, or a 200 whose markdown output failed.
 */
export class FetchFailed extends ContextDevError {
  constructor(
    message: string,
    /** HTTP status, or null for network errors. */
    readonly status: number | null,
    errorCode?: string,
    requestId?: string,
    options?: ErrorOptions,
  ) {
    super(message, errorCode, requestId);
    if (options?.cause !== undefined) this.cause = options.cause;
  }
}
