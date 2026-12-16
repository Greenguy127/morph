/**
 * Render's free web services spin down after about 15 minutes with no
 * inbound request. A self-request to localhost does not count, so while a
 * job is running — and for a while after, so the finished file is still
 * there — this pings the service's public URL.
 */

const PING_EVERY_MS = 4 * 60 * 1000;
export const STAY_AWAKE_AFTER_MS = 2 * 60 * 60 * 1000;

let running = 0;
let holdUntil = 0;
let timer: ReturnType<typeof setInterval> | undefined;
let fetchImpl: typeof fetch = fetch;

/** Tests inject this so a keep-awake pulse never leaves the machine. */
export function setStayAwakeFetch(next: typeof fetch) {
  fetchImpl = next;
}

export function publicOrigin(
  env: Record<string, string | undefined> = process.env,
): string | null {
  const raw =
    env.MORPH_PUBLIC_URL?.trim() || env.RENDER_EXTERNAL_URL?.trim() || "";
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") return null;
  const host = url.hostname.toLowerCase();
  if (
    host === "localhost" ||
    host === "127.0.0.1" ||
    host === "0.0.0.0" ||
    host === "::1"
  ) {
    return null;
  }
  return url.origin;
}

export function shouldStayAwake(now = Date.now()): boolean {
  return running > 0 || now < holdUntil;
}

export function noteJobStarted(now = Date.now()): void {
  running += 1;
  holdUntil = Math.max(holdUntil, now + STAY_AWAKE_AFTER_MS);
  ensureTimer();
  void pulseStayAwake();
}

export function noteJobFinished(now = Date.now()): void {
  running = Math.max(0, running - 1);
  holdUntil = Math.max(holdUntil, now + STAY_AWAKE_AFTER_MS);
  ensureTimer();
  void pulseStayAwake();
}

export async function pulseStayAwake(): Promise<void> {
  if (!shouldStayAwake()) {
    stopTimer();
    return;
  }
  const origin = publicOrigin();
  if (!origin) return;
  try {
    await fetchImpl(`${origin}/api/health`, {
      method: "GET",
      cache: "no-store",
    });
  } catch {
    /* The next pulse tries again. A failed ping must not fail the job. */
  }
}

function ensureTimer() {
  if (timer) return;
  timer = setInterval(() => {
    void pulseStayAwake();
  }, PING_EVERY_MS);
  timer.unref?.();
}

function stopTimer() {
  if (!timer) return;
  clearInterval(timer);
  timer = undefined;
}

/** Test helper. Drops the in-process keep-awake clock. */
export function resetStayAwakeForTests() {
  running = 0;
  holdUntil = 0;
  fetchImpl = fetch;
  stopTimer();
}
