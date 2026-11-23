export const HEALTH_PATH = "/api/health";
export const WAKE_TIMEOUT_MS = 90_000;
export const HEALTH_PING_TIMEOUT_MS = 8_000;

const OFFLINE_MESSAGE = "You appear to be offline. Reconnect and try again.";
const UNREACHABLE_MESSAGE =
  "Couldn't reach the Morph server. Try again in a minute.";

export function reachServerMessage(
  online: boolean | undefined = globalThis.navigator?.onLine,
) {
  return online === false ? OFFLINE_MESSAGE : UNREACHABLE_MESSAGE;
}

export function isNoResponseNetworkError(error: unknown) {
  if (!(error instanceof Error)) return false;
  if (error.name === "AbortError") return false;
  return /failed to fetch|networkerror|network error|load failed|fetch failed/i.test(
    error.message,
  );
}

type FetchLike = (
  input: string,
  init?: { method?: string; cache?: RequestCache; signal?: AbortSignal },
) => Promise<Response>;

async function pingHealth(
  fetchImpl: FetchLike,
  timeoutMs: number,
): Promise<boolean> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(HEALTH_PATH, {
      method: "GET",
      cache: "no-store",
      signal: controller.signal,
    });
    return response.ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pings /api/health until it returns 200 or `timeoutMs` elapses, with
 * exponential backoff. Used to wake a sleeping Render instance.
 */
export async function waitForHealth(options: {
  fetchImpl?: FetchLike;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
  pingTimeoutMs?: number;
} = {}): Promise<boolean> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  const sleep =
    options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const timeoutMs = options.timeoutMs ?? WAKE_TIMEOUT_MS;
  const pingTimeoutMs = options.pingTimeoutMs ?? HEALTH_PING_TIMEOUT_MS;
  const started = now();
  let delay = 1_000;

  while (true) {
    const remaining = timeoutMs - (now() - started);
    if (remaining <= 0) return false;
    if (await pingHealth(fetchImpl, Math.min(pingTimeoutMs, remaining))) {
      return true;
    }
    const after = timeoutMs - (now() - started);
    if (after <= 0) return false;
    await sleep(Math.min(delay, after));
    delay = Math.min(delay * 2, 8_000);
  }
}
