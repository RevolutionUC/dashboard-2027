import { Resend, type CreateBatchOptions } from "resend";

const DEFAULT_FROM_EMAIL = "RevolutionUC <info@revolutionuc.com>";

// Retries per batch after a temporary error. Retrying is safe because every
// attempt reuses the batch's idempotency key, so Resend delivers each email at
// most once even if an earlier attempt was accepted but its response was lost.
const MAX_BATCH_RETRIES = 2;
// Upper bound for one retry wait, including a server-provided retry-after.
const MAX_RETRY_DELAY_MS = 5000;
// Abort one attempt if Resend hasn't answered by then (the SDK has no timeout).
const DEFAULT_ATTEMPT_TIMEOUT_MS = 15_000;
// Don't start an attempt with less than this much time left before the deadline.
const MIN_ATTEMPT_MS = 2000;

// Errors that may succeed on a later attempt: rate limits, Resend 5xx, network
// failures (the SDK reports those as application_error), and an earlier attempt
// with the same idempotency key that is still being processed.
const RETRYABLE_ERRORS = new Set<string>([
    "rate_limit_exceeded",
    "application_error",
    "internal_server_error",
    "concurrent_idempotent_requests",
]);

// Account- or sender-level errors that would fail every remaining batch the same way.
const STOP_ERRORS = new Set<string>([
    "daily_quota_exceeded",
    "monthly_quota_exceeded",
    "missing_api_key",
    "invalid_api_key",
    "restricted_api_key",
    "invalid_from_address",
]);
// Bad API key (401), unverified domain or sandbox restriction (403)
const STOP_STATUS_CODES = new Set<number>([401, 403]);

export type BatchSendOutcome =
    | { ok: true; messageIds: string[]; rejected: { index: number; message: string }[] }
    | {
          ok: false;
          error: string;
          stop: boolean;
          /** The key was already used with a different body; nothing was sent. */
          keyReused?: boolean;
      };

export interface BatchSendLimits {
    /** Abort one attempt after this many ms without a response. */
    attemptTimeoutMs?: number;
    /** Epoch ms. No attempt runs past it, and no retry starts that can't finish before it. */
    deadline?: number;
}

let client: Resend | null = null;

export function getResend(): Resend | null {
    if (client) return client;
    const apiKey = process.env.RESEND_API_KEY;
    if (!apiKey) return null;
    client = new Resend(apiKey);
    return client;
}

export function getFromAddress(): string {
    return process.env.RESEND_FROM_EMAIL || DEFAULT_FROM_EMAIL;
}

function wait(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function getRetryDelayMs(attempt: number, headers: Record<string, string> | null): number {
    const retryAfterSeconds = Number(headers?.["retry-after"]);
    const delayMs =
        Number.isFinite(retryAfterSeconds) && retryAfterSeconds > 0
            ? retryAfterSeconds * 1000
            : 1000 * 2 ** attempt;
    return Math.min(delayMs, MAX_RETRY_DELAY_MS);
}

export interface PublishedTemplate {
    alias: string;
    name: string;
    subject: string | null;
    variables: { key: string; fallback: string | number | null }[];
}

export type TemplateListResult =
    | { ok: true; templates: PublishedTemplate[] }
    | { ok: false; error: string };

export type TemplateHtmlResult =
    | { ok: true; html: string }
    | { ok: false; error: string; notFound?: boolean };

const TEMPLATE_CACHE_TTL_MS = 60_000;
// Retries of one template API call after a rate limit.
const MAX_TEMPLATE_RETRIES = 2;

let templateCache: { at: number; templates: PublishedTemplate[] } | null = null;

const MISSING_KEY_ERROR = "missing_api_key: RESEND_API_KEY is not set";

function formatError(error: { name: string; message: string }): string {
    return `${error.name}: ${error.message}`;
}

/**
 * Run one Resend call, retrying it if Resend answers rate_limit_exceeded.
 * Listing templates makes one call per template, which can exceed the
 * per-second limit.
 */
async function withRateLimitRetry<T extends { error: { name: string } | null; headers: Record<string, string> | null }>(
    call: () => Promise<T>,
): Promise<T> {
    for (let attempt = 0; ; attempt++) {
        const result = await call();
        if (result.error?.name !== "rate_limit_exceeded" || attempt >= MAX_TEMPLATE_RETRIES) {
            return result;
        }
        await wait(getRetryDelayMs(attempt, result.headers));
    }
}

/**
 * List the templates that are published in Resend and have an alias, with
 * their variables. Successful results are cached for 60 seconds; errors are
 * never cached. Returns an error instead of throwing.
 */
export async function listPublishedTemplates(): Promise<TemplateListResult> {
    if (templateCache && Date.now() - templateCache.at < TEMPLATE_CACHE_TTL_MS) {
        return { ok: true, templates: templateCache.templates };
    }

    const resend = getResend();
    if (!resend) return { ok: false, error: MISSING_KEY_ERROR };

    try {
        const listed: { alias: string; name: string }[] = [];
        let after: string | undefined;
        while (true) {
            const { data, error } = await withRateLimitRetry(() =>
                resend.templates.list(after ? { limit: 100, after } : { limit: 100 }),
            );
            if (error) return { ok: false, error: formatError(error) };

            for (const t of data.data) {
                if (t.alias && t.published_at) listed.push({ alias: t.alias, name: t.name });
            }
            if (!data.has_more || data.data.length === 0) break;
            after = data.data[data.data.length - 1].id;
        }

        // One at a time, to stay under the rate limit.
        const templates: PublishedTemplate[] = [];
        for (const { alias, name } of listed) {
            const { data, error } = await withRateLimitRetry(() => resend.templates.get(alias));
            if (error) return { ok: false, error: `${alias}: ${formatError(error)}` };

            templates.push({
                alias,
                name,
                subject: data.subject,
                variables: (data.variables ?? []).map((v) => ({
                    key: v.key,
                    fallback: v.fallback_value,
                })),
            });
        }

        templateCache = { at: Date.now(), templates };
        return { ok: true, templates };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Unknown error" };
    }
}

/** Return a published template's HTML, or an error. Doesn't throw. */
export async function getTemplateHtml(alias: string): Promise<TemplateHtmlResult> {
    const resend = getResend();
    if (!resend) return { ok: false, error: MISSING_KEY_ERROR };

    try {
        const { data, error } = await withRateLimitRetry(() => resend.templates.get(alias));
        if (error) {
            return {
                ok: false,
                error: formatError(error),
                notFound: error.name === "not_found",
            };
        }
        if (!data.published_at) {
            return { ok: false, error: `Template "${alias}" is not published`, notFound: true };
        }
        return { ok: true, html: data.html };
    } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : "Unknown error" };
    }
}

/**
 * Send one batch (up to 100 emails) in permissive mode, retrying temporary
 * errors with the same idempotency key. Each attempt is cut off after
 * `attemptTimeoutMs`, and nothing runs past `deadline`. `stop` is true when
 * later batches shouldn't be attempted: an account- or sender-level error
 * (quota, API key, from address, domain) or no time left.
 */
export async function sendBatchWithRetry(
    resend: Resend,
    emails: CreateBatchOptions,
    idempotencyKey: string,
    limits: BatchSendLimits = {},
): Promise<BatchSendOutcome> {
    const attemptTimeoutMs = limits.attemptTimeoutMs ?? DEFAULT_ATTEMPT_TIMEOUT_MS;
    const deadline = limits.deadline ?? Number.POSITIVE_INFINITY;

    for (let attempt = 0; ; attempt++) {
        const timeoutMs = Math.min(attemptTimeoutMs, deadline - Date.now());
        if (timeoutMs < MIN_ATTEMPT_MS) {
            return { ok: false, error: "Out of time before this batch could be sent", stop: true };
        }
        const signal = AbortSignal.timeout(timeoutMs);
        // A timed-out request may still have reached Resend; retrying with the
        // same idempotency key returns the original result instead of resending.
        const timeoutMessage = `timeout: Resend did not respond within ${Math.round(timeoutMs / 1000)}s (this batch may still have been delivered)`;

        let errorMessage: string;
        let retryable = true;
        let headers: Record<string, string> | null = null;

        try {
            // The SDK returns API and network errors (including an abort) instead of throwing them
            const {
                data,
                error,
                headers: responseHeaders,
            } = await resend.batch.send(emails, {
                idempotencyKey,
                batchValidation: "permissive",
                signal,
            });

            if (!error) {
                return {
                    ok: true,
                    messageIds: data.data.map((entry) => entry.id),
                    rejected: (data.errors ?? []).map(({ index, message }) => ({
                        index,
                        message,
                    })),
                };
            }

            if (signal.aborted) {
                errorMessage = timeoutMessage;
            } else {
                errorMessage = `${error.name}: ${error.message}`;
                if (
                    STOP_ERRORS.has(error.name) ||
                    STOP_STATUS_CODES.has(error.statusCode ?? 0)
                ) {
                    return { ok: false, error: errorMessage, stop: true };
                }
                // Retrying can't succeed, but later batches may be unsent
                if (error.name === "invalid_idempotent_request") {
                    return { ok: false, error: errorMessage, stop: false, keyReused: true };
                }
                retryable = RETRYABLE_ERRORS.has(error.name) || (error.statusCode ?? 0) >= 500;
                headers = responseHeaders;
            }
        } catch (error) {
            // Unexpected throw; retrying is still safe thanks to the idempotency key
            errorMessage = signal.aborted
                ? timeoutMessage
                : error instanceof Error
                  ? error.message
                  : "Unknown error";
        }

        if (!retryable || attempt >= MAX_BATCH_RETRIES) {
            return { ok: false, error: errorMessage, stop: false };
        }
        const delayMs = getRetryDelayMs(attempt, headers);
        if (Date.now() + delayMs + MIN_ATTEMPT_MS > deadline) {
            return { ok: false, error: `${errorMessage}; no time left to retry`, stop: true };
        }
        await wait(delayMs);
    }
}
