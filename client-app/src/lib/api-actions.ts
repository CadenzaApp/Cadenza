import { useEffect, useMemo, useRef, useState } from "react";
import useSWR, {
    mutate,
    unstable_serialize,
    useSWRConfig,
    type Key,
} from "swr";
import useSWRMutation from "swr/mutation";
import { useAccount } from "./account";
import { loadSavedRead, saveRead } from "./saved-reads-store";
import { BACKEND_URL } from "./backend";
import { getAccessToken } from "./supabase";
import { matchesEndpoint, type APIDataEndpoint } from "./api-endpoints";
import { logAPIFailure } from "./api-log";
import { backoffDelay, type RetryPolicy } from "./retry";

type BatchedReadCacheEntry = {
    accountId: string;
    path: string;
    items: readonly unknown[];
    response: Promise<unknown>;
};

// SWR caches the merged result for each caller. This smaller read-through
// cache keeps every transport batch, so when a caller's id list changes (a
// list pages in more, or a grouped list opens a group in the middle) only the
// ids no batch holds yet are asked for again.
const batchedReadCache = new Map<string, BatchedReadCacheEntry>();
// enough for a whole grouped list warmed ahead (40 batches of 25 for 1,000
// songs, for each kind of tag) alongside the screens under it
const MAX_BATCHED_READ_CACHE_ENTRIES = 512;

function queryParamsToStr(params?: Record<string, any>) {
    return !params || Object.keys(params).length === 0
        ? ""
        : "?" + new URLSearchParams(params).toString();
}

/** What every wrapper throws when the response body is not the backend's JSON. */
export type APIRequestError = {
    error_type: "Unauthorized" | "HttpError" | "MalformedResponse";
    status: number;
    message: string;
};

/**
 * One backend request. Attaches a fresh access token, tolerates an empty or
 * non-JSON body, and throws the error body on a non-2xx.
 *
 * The token comes from `getAccessToken()` per call rather than from the account
 * context, because the context holds whatever token sign in returned and that
 * one expires after about an hour.
 */
async function apiRequest<Output>(
    url: string,
    options: { method?: string; body?: unknown; signal?: AbortSignal } = {},
): Promise<Output> {
    const started = Date.now();
    try {
        return await sendAPIRequest<Output>(url, options);
    } catch (error) {
        // a request the caller called off did not fail
        if (options.signal?.aborted) throw error;
        // SWR keeps a failed read's error to itself, so without this a screen
        // that will not load leaves nothing in the Metro log
        logAPIFailure(
            options.method ?? "GET",
            url,
            error,
            Date.now() - started,
        );
        throw error;
    }
}

async function sendAPIRequest<Output>(
    url: string,
    {
        method,
        body,
        signal,
    }: { method?: string; body?: unknown; signal?: AbortSignal },
): Promise<Output> {
    const token = await getAccessToken();
    const headers: Record<string, string> = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    const resp = await fetch(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
    });

    const text = await resp.text();
    let data: unknown = {};
    let isJSON = true;
    if (text) {
        try {
            data = JSON.parse(text);
        } catch {
            isJSON = false;
        }
    }

    // a 401 from the auth layer is plain text ("Expired signature"), and so is
    // anything a proxy puts in front of us, so neither can be parsed as the
    // backend's { error_type, message }
    if (!isJSON) {
        const error: APIRequestError = {
            error_type: resp.ok
                ? "MalformedResponse"
                : resp.status === 401
                  ? "Unauthorized"
                  : "HttpError",
            status: resp.status,
            message: text,
        };
        throw error;
    }

    if (!resp.ok) {
        // the backend's body names the error but not the status, and a
        // RateLimited body leaves its wait to the Retry-After header
        const retryAfter = Number(resp.headers.get("Retry-After"));
        throw data && typeof data === "object"
            ? {
                  status: resp.status,
                  ...(retryAfter > 0 ? { retry_after_secs: retryAfter } : {}),
                  ...data,
              }
            : data;
    }

    return data as Output;
}

/** Reads mounted with `paused`, by serialized key, with how many mounts hold each. */
const pausedReads = new Map<string, number>();
/** Paused reads an invalidation skipped, refetched once they unpause. */
const heldReads = new Set<string>();

/** Marks `key` paused until the returned release. */
function pauseRead(key: string): () => void {
    pausedReads.set(key, (pausedReads.get(key) ?? 0) + 1);
    return () => {
        const count = (pausedReads.get(key) ?? 1) - 1;
        if (count > 0) {
            pausedReads.set(key, count);
            return;
        }
        // a held refetch stays held: this runs on unpause too, right before
        // the read takes it
        pausedReads.delete(key);
    };
}

/** Revalidates every cached `api-data` read that matches one of the endpoints */
export function invalidateAPIData(endpoints: APIDataEndpoint[]) {
    for (const [key, entry] of batchedReadCache) {
        if (
            endpoints.some(
                (endpoint) =>
                    endpoint.path === entry.path &&
                    (endpoint.item === undefined ||
                        entry.items.some((item) =>
                            Object.is(item, endpoint.item),
                        )),
            )
        ) {
            batchedReadCache.delete(key);
        }
    }
    return mutate((key: unknown) => {
        const hit = endpoints.some((endpoint) =>
            matchesEndpoint(key, endpoint),
        );
        // SWR skips a paused read's refetch, so remember to run it on unpause
        if (hit && pausedReads.size > 0) {
            const serialized = unstable_serialize(key as Key);
            if (pausedReads.has(serialized)) heldReads.add(serialized);
        }
        return hit;
    });
}

/** When triggered, invalidates `useAPIData`s using the given endpoints */
export function useAPIMutation<RequestBody, Response>(
    method: string,
    path: string | ((body: RequestBody) => string),
    invalidatedEndpoints:
        | ((body: RequestBody, response: Response) => APIDataEndpoint[])
        | APIDataEndpoint[] = [],
    options?: {
        /**
         * Background is the responsive default. Use await only when the caller
         * cannot proceed until fresh reads arrive, or none when a coordinator
         * will invalidate once after several related writes.
         */
        invalidation?: "background" | "await" | "none";
        /** @deprecated Prefer `invalidation: "await"`. */
        awaitInvalidation?: boolean;
    },
) {
    const { account } = useAccount();

    const pathKey = typeof path === "string" ? path : path.name;
    return useSWRMutation(
        [method, pathKey, account?.id],
        async (_: any, { arg: body }: { arg: RequestBody }) => {
            const resolvedPath = typeof path === "string" ? path : path(body);
            const data = await apiRequest<Response>(
                BACKEND_URL + resolvedPath,
                {
                    method,
                    body,
                },
            );

            const invalidationMode =
                options?.invalidation ??
                (options?.awaitInvalidation ? "await" : "background");
            if (invalidationMode !== "none") {
                const invalidation = invalidateAPIData(
                    Array.isArray(invalidatedEndpoints)
                        ? invalidatedEndpoints
                        : invalidatedEndpoints(body, data),
                );
                if (invalidationMode === "await") {
                    await invalidation;
                } else {
                    void invalidation.catch((error) =>
                        console.error("API cache refresh failed", error),
                    );
                }
            }

            return data;
        },
    );
}

/**
 * A one-off POST the caller can call off with `signal`, outside SWR. For the
 * assistant, whose answer the user can stop; it invalidates nothing. A
 * cancelled request rejects and is not logged as a failure.
 */
export function postToAPI<Output>(
    path: string,
    body: unknown,
    signal?: AbortSignal,
): Promise<Output> {
    return apiRequest<Output>(BACKEND_URL + path, {
        method: "POST",
        body,
        signal,
    });
}

/**
 * Cached idempotent read.
 *
 * `keepPreviousData` keeps old results visible for a search-as-you-type key.
 * `enabled: false` leaves the SWR key dormant without changing hook order.
 */
export function useAPIData<Output>(
    path: string,
    params?: Record<string, any>,
    options?: {
        keepPreviousData?: boolean;
        enabled?: boolean;
        /** Called after each successful fetch, not on a cache hit. */
        onSuccess?: (data: Output) => void;
        /**
         * Keep the last good response on the device and show it while the
         * request fails or is in flight, even after a cold start. For reads a
         * screen should still show offline.
         */
        save?: boolean;
        /** Refetch this often while mounted, in ms. For reads that go stale on their own. */
        refreshInterval?: number;
        /**
         * Default true: a new mount refetches a cached read. False for a read
         * the realtime socket already keeps fresh, which would otherwise
         * refetch each time another component showing it mounts.
         */
        revalidateIfStale?: boolean;
        /**
         * While true, the read does not refetch, an invalidation included.
         * One that came in meanwhile refetches once it turns false. For a
         * read on a screen that stays mounted while hidden, like a tab.
         */
        paused?: boolean;
    },
) {
    // reads the SWR cache during render below. The React Compiler would cache
    // that read on `cache` and `savedKey`, which never change, so a saved read
    // would keep its first value until remount and never show a mutate
    "use no memo";
    const { account } = useAccount();
    const { cache } = useSWRConfig();

    // disable this query if any param value is null/undefined
    const enabled =
        (options?.enabled ?? true) &&
        Boolean(account) &&
        (!params || !Object.values(params).some((val) => val == null));
    const key = enabled
        ? { keyType: "api-data", path, params, accountId: account?.id }
        : null;
    const serializedKey = key ? unstable_serialize(key) : null;
    const savedKey = options?.save ? serializedKey : null;
    const saved = useSavedRead<Output>(savedKey);

    const paused = options?.paused ?? false;
    const pausedRef = useRef(paused);

    const swr = useSWR(
        key,
        () => apiRequest<Output>(BACKEND_URL + path + queryParamsToStr(params)),
        {
            isPaused: () => pausedRef.current,
            keepPreviousData: options?.keepPreviousData,
            refreshInterval: options?.refreshInterval,
            revalidateIfStale: options?.revalidateIfStale ?? true,
            // SWR merges config with a spread, so an explicit undefined would
            // replace its default no-op and every fetch would throw calling it
            ...(options?.onSuccess
                ? { onSuccess: (data: Output) => options.onSuccess?.(data) }
                : {}),
        },
    );

    // registers a paused read, and refetches it on unpause if an invalidation
    // was held. a mount that starts unpaused fetches through SWR on its own
    const swrMutate = swr.mutate;
    useEffect(() => {
        const unpaused = pausedRef.current && !paused;
        pausedRef.current = paused;
        if (!serializedKey) return;
        if (paused) return pauseRead(serializedKey);
        if (unpaused && (heldReads.delete(serializedKey) || !swr.data)) {
            void swrMutate();
        }
        // swr.data is read only on unpause, not a reason to rerun
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [paused, serializedKey, swrMutate]);

    // this key's own value, from a fetch or a mutate. saved whenever it
    // changes, so a mutate without a refetch still reaches the device
    const current = savedKey
        ? (cache.get(savedKey)?.data as Output | undefined)
        : undefined;
    useEffect(() => {
        if (savedKey && current !== undefined) void saveRead(savedKey, current);
    }, [savedKey, current]);
    if (!savedKey) return swr;

    // this key's own value first, then its saved one, and only then the last
    // key's response that keepPreviousData holds on to
    return { ...swr, data: current ?? saved ?? swr.data };
}

/**
 * The response saved on the device for a serialized key, once it has loaded.
 * Undefined while it loads, when there is none, or for a null key.
 */
function useSavedRead<T>(key: string | null): T | undefined {
    const [saved, setSaved] = useState<{ key: string; data: T } | null>(null);

    useEffect(() => {
        if (!key) return;
        let live = true;
        void (async () => {
            const data = await loadSavedRead<T>(key);
            if (live && data !== undefined) setSaved({ key, data });
        })();
        return () => {
            live = false;
        };
    }, [key]);

    return saved?.key === key ? saved.data : undefined;
}

/** Cached idempotent read that uses POST because its request body may be large. */
export function useAPIPostData<Body, Output>(path: string, body: Body | null) {
    const { account } = useAccount();

    return useSWR(
        account && body !== null
            ? {
                  keyType: "api-data",
                  method: "POST",
                  path,
                  body,
                  accountId: account.id,
              }
            : null,
        () =>
            apiRequest<Output>(BACKEND_URL + path, {
                method: "POST",
                body,
            }),
        { keepPreviousData: false },
    );
}

/** How long `useAPIPostSnapshot` waits before each retry of a failed read. */
const SNAPSHOT_RETRY_DELAYS_MS = [1000, 3000] as const;

/**
 * A POST read fetched once and then held for as long as the caller stays
 * mounted. It is never revalidated: not on focus, not on reconnect, and not when
 * a mutation invalidates its path. For a long list the user scrolls through,
 * where a refresh in the background would move rows out from under them. A new
 * `body` fetches again.
 *
 * Deliberately not SWR. Each mounted caller needs its own answer, and SWR's
 * shared cache would hand a newly opened screen the answer an earlier one got,
 * and keep every screen's answer after it closed.
 */
export function useAPIPostSnapshot<Body, Output>(
    path: string,
    body: Body | null,
    /**
     * Bumping this fetches the same body again, for a caller that knows the
     * answer changed, like after filling in what the last one was missing.
     */
    revision = 0,
) {
    const { account } = useAccount();
    const accountId = account?.id;
    // the body as a string, so an equal body in a new object does not refetch.
    // memoized, since a body can hold thousands of song ids
    const requestKey = useMemo(
        () =>
            accountId && body !== null
                ? JSON.stringify([accountId, path, body, revision])
                : null,
        [accountId, body, path, revision],
    );
    const [result, setResult] = useState<{
        requestKey: string;
        data?: Output;
        error?: unknown;
    } | null>(null);

    useEffect(() => {
        if (requestKey === null) return;
        let cancelled = false;
        const [, requestPath, requestBody] = JSON.parse(requestKey) as [
            string,
            string,
            Body,
            number,
        ];

        // SWR would retry a failed read, so this does too, a few times with
        // a growing wait, before it gives up and reports the error
        async function load(key: string) {
            for (let attempt = 0; ; attempt += 1) {
                try {
                    const data = await apiRequest<Output>(
                        BACKEND_URL + requestPath,
                        { method: "POST", body: requestBody },
                    );
                    if (!cancelled) setResult({ requestKey: key, data });
                    return;
                } catch (error) {
                    if (cancelled) return;
                    if (attempt >= SNAPSHOT_RETRY_DELAYS_MS.length) {
                        setResult({ requestKey: key, error });
                        return;
                    }
                    await new Promise((resolve) =>
                        setTimeout(resolve, SNAPSHOT_RETRY_DELAYS_MS[attempt]),
                    );
                    if (cancelled) return;
                }
            }
        }
        void load(requestKey);

        return () => {
            cancelled = true;
        };
    }, [requestKey]);

    // an answer to an earlier body is not an answer to this one
    const current = result?.requestKey === requestKey ? result : null;
    return {
        data: current?.data,
        error: current?.error,
        isLoading: requestKey !== null && current === null,
    };
}

/**
 * Cached idempotent read whose request payload is a list too long for a query
 * string. The list is split into batches that run in parallel and are merged
 * back together, but the whole read is one `api-data` key, so `useAPIMutation`
 * invalidates it like any other read.
 *
 * A batch that fails leaves the rest shown, and is asked for again after the
 * wait the server gave (`Retry-After`), else `BATCH_RETRY_MS`. Only when every
 * new batch fails is the read an error, and SWR's own retry also waits that
 * long for a rate limit.
 */
export function useAPIPostDataBatched<Item, Body, Output>(
    path: string,
    items: readonly Item[],
    {
        batchSize,
        toBody,
        merge,
    }: {
        batchSize: number;
        toBody: (batch: Item[]) => Body;
        merge: (responses: Output[]) => Output;
    },
) {
    const { account } = useAccount();
    // reads in a row that left a batch out, so a batch that keeps failing
    // is asked for less and less often
    const partialFailures = useRef(0);

    const swr = useSWR(
        account && items.length > 0
            ? { keyType: "api-data", path, items, accountId: account.id }
            : null,
        async () => {
            const { responses, failures } = await batchedResponses<
                Item,
                Body,
                Output
            >(account!.id, path, items, batchSize, toBody);
            if (responses.length === 0 && failures.length > 0) {
                throw failures[0];
            }
            const attempt = partialFailures.current;
            partialFailures.current = failures.length > 0 ? attempt + 1 : 0;
            return {
                merged: merge(responses),
                retryMs:
                    failures.length > 0 ? retryWaitMs(failures, attempt) : 0,
            };
        },
        {
            // the id list grows as a screen pages in, so hold the last result
            // rather than flashing empty on every new page
            keepPreviousData: true,
            // asks again for only the batches that failed, since the ones
            // that landed are cached
            refreshInterval: (latest) => latest?.retryMs ?? 0,
            onErrorRetry: (error, _key, config, revalidate, opts) => {
                const max = config.errorRetryCount;
                if (max !== undefined && opts.retryCount > max) return;
                const wait = retryWaitMs([error], opts.retryCount);
                setTimeout(() => void revalidate(opts), wait);
            },
        },
    );
    return { ...swr, data: swr.data?.merged };
}

/** Backoff for a batched read's failed batches. `retries` is unused: SWR counts. */
const BATCH_RETRY: RetryPolicy = {
    retries: 0,
    baseDelayMs: 5_000,
    maxDelayMs: 80_000,
};

/**
 * How long to wait before asking again after `errors`: the longest wait a
 * rate limited response asked for, else backoff for retry number `attempt`.
 */
function retryWaitMs(errors: unknown[], attempt: number): number {
    const asked = errors.map(retryAfterMs).filter((ms) => ms !== null);
    return asked.length > 0
        ? Math.max(...asked)
        : backoffDelay(attempt, BATCH_RETRY);
}

/** The wait a rate limited response asked for, in ms, or null when it gave none. */
export function retryAfterMs(error: unknown): number | null {
    const secs = (error as { retry_after_secs?: unknown } | null)
        ?.retry_after_secs;
    return typeof secs === "number" && secs > 0 ? secs * 1000 : null;
}

/**
 * Asks for `items` the way `useAPIPostDataBatched` would, ahead of any screen
 * reading them, so a later read of any of them is answered from the batches
 * this leaves behind. For warming a list's rows before they are shown. A
 * failure is dropped: the read itself asks again.
 */
export async function warmAPIDataBatched<Item, Body>(
    accountId: string,
    path: string,
    items: readonly Item[],
    batchSize: number,
    toBody: (batch: Item[]) => Body,
): Promise<void> {
    if (items.length === 0) return;
    // a failure is dropped: the read that needs these asks again
    await batchedResponses(accountId, path, items, batchSize, toBody);
}

/**
 * The responses for `items`: from any cached batch already holding an item,
 * and from new batches of the rest. The responses must be per-item maps, since
 * a reused batch can hold items this caller does not. A batch that failed is
 * left out of `responses` and its error put in `failures`, so one rate limited
 * batch does not cost the caller the others.
 */
async function batchedResponses<Item, Body, Output>(
    accountId: string,
    path: string,
    items: readonly Item[],
    batchSize: number,
    toBody: (batch: Item[]) => Body,
): Promise<{ responses: Output[]; failures: unknown[] }> {
    // batches that already hold some of these items answer for them,
    // the latest one for an item that more than one holds
    const holder = new Map<unknown, BatchedReadCacheEntry>();
    for (const entry of batchedReadCache.values()) {
        if (entry.accountId !== accountId || entry.path !== path) continue;
        for (const item of entry.items) holder.set(item, entry);
    }
    const reused = new Set<BatchedReadCacheEntry>();
    const missing: Item[] = [];
    for (const item of items) {
        const entry = holder.get(item);
        if (entry) reused.add(entry);
        else missing.push(item);
    }
    // in the order the cache holds them, oldest first, so a newer batch's
    // answer for an item is the one a merge keeps
    const reusedInOrder = [...batchedReadCache.values()].filter((entry) =>
        reused.has(entry),
    );

    const settled = await Promise.allSettled([
        ...reusedInOrder.map((entry) => entry.response as Promise<Output>),
        ...chunk(missing, batchSize).map((batch) => {
            const cacheKey = JSON.stringify([accountId, path, batch]);
            const cached = batchedReadCache.get(cacheKey);
            if (cached) return cached.response as Promise<Output>;

            const response = apiRequest<Output>(BACKEND_URL + path, {
                method: "POST",
                body: toBody(batch),
            }).catch((error) => {
                batchedReadCache.delete(cacheKey);
                throw error;
            });
            batchedReadCache.set(cacheKey, {
                accountId,
                path,
                items: batch,
                response,
            });
            while (batchedReadCache.size > MAX_BATCHED_READ_CACHE_ENTRIES) {
                const oldestKey = batchedReadCache.keys().next().value;
                if (oldestKey === undefined) break;
                batchedReadCache.delete(oldestKey);
            }
            return response;
        }),
    ]);
    const responses: Output[] = [];
    const failures: unknown[] = [];
    for (const result of settled) {
        if (result.status === "fulfilled") responses.push(result.value);
        else failures.push(result.reason);
    }
    return { responses, failures };
}

function chunk<T>(values: readonly T[], size: number): T[][] {
    const chunks: T[][] = [];
    for (let index = 0; index < values.length; index += size) {
        chunks.push(values.slice(index, index + size));
    }
    return chunks;
}

/** GET/POST requests that only run upon triggered */
export function useAPIFetch<Input extends Record<string, any>, Output>(
    path: string,
) {
    return useSWRMutation(path, (_: any, { arg: params }: { arg: Input }) =>
        apiRequest<Output>(BACKEND_URL + path + queryParamsToStr(params)),
    );
}

/** One GET against a backend path. Used by infinite readers that build their own SWR keys. */
export function fetchAPIData<Output>(
    path: string,
    params?: Record<string, any>,
) {
    return apiRequest<Output>(BACKEND_URL + path + queryParamsToStr(params));
}

export { matchesEndpoint, type APIDataEndpoint };
