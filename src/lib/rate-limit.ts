export type RateLimitResult = {
  allowed: boolean;
  limit: number;
  remaining: number;
  resetAt: number;
  retryAfterSec: number;
};

const MAX_TRACKED_KEYS = 10_000;

const globalForRateLimit = globalThis as unknown as {
  infoCloudRateLimitWindows?: Map<string, number[]>;
};

const windowStore: Map<string, number[]> =
  globalForRateLimit.infoCloudRateLimitWindows ?? new Map<string, number[]>();

if (!globalForRateLimit.infoCloudRateLimitWindows) {
  globalForRateLimit.infoCloudRateLimitWindows = windowStore;
}

function pruneOldKeys(cutoffMs: number): void {
  if (windowStore.size < MAX_TRACKED_KEYS) return;

  for (const [entryKey, timestamps] of windowStore.entries()) {
    const latest = timestamps[timestamps.length - 1];
    if (latest === undefined || latest <= cutoffMs) {
      windowStore.delete(entryKey);
    }
    if (windowStore.size < MAX_TRACKED_KEYS * 0.8) {
      break;
    }
  }

  // Hard cap safeguard if all keys are concurrently active
  while (windowStore.size >= MAX_TRACKED_KEYS) {
    const oldestKey = windowStore.keys().next().value;
    if (oldestKey === undefined) break;
    windowStore.delete(oldestKey);
  }
}

/**
 * Edge-compatible sliding-window rate limiter.
 * Tracks exact request timestamps inside `[now - windowMs, now]`.
 */
export function checkRateLimit(
  key: string,
  limit: number,
  windowMs: number,
  nowMs = Date.now()
): RateLimitResult {
  const safeLimit = Math.max(1, Math.floor(limit));
  const safeWindowMs = Math.max(100, Math.floor(windowMs));
  const cutoff = nowMs - safeWindowMs;

  const existing = windowStore.get(key);
  const active = existing
    ? existing.filter((timestamp) => timestamp > cutoff)
    : [];

  if (active.length >= safeLimit) {
    const oldestActive = active[0] ?? nowMs;
    const resetAt = oldestActive + safeWindowMs;
    const retryAfterSec = Math.max(1, Math.ceil((resetAt - nowMs) / 1000));
    windowStore.set(key, active);
    return {
      allowed: false,
      limit: safeLimit,
      remaining: 0,
      resetAt,
      retryAfterSec,
    };
  }

  active.push(nowMs);
  pruneOldKeys(cutoff);
  windowStore.set(key, active);

  const oldestActive = active[0] ?? nowMs;
  const resetAt = oldestActive + safeWindowMs;
  return {
    allowed: true,
    limit: safeLimit,
    remaining: Math.max(0, safeLimit - active.length),
    resetAt,
    retryAfterSec: 0,
  };
}

export function resetRateLimitStore(): void {
  windowStore.clear();
}

export function getClientIpFromHeaders(headers: Headers): string {
  const forwardedFor = headers.get("x-forwarded-for");
  if (forwardedFor) {
    const firstIp = forwardedFor.split(",")[0]?.trim();
    if (firstIp) return firstIp;
  }

  const realIp = headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;

  const cfConnectingIp = headers.get("cf-connecting-ip")?.trim();
  if (cfConnectingIp) return cfConnectingIp;

  return "127.0.0.1";
}

export function getRateLimitBucket(pathname: string): {
  bucket: string;
  limit: number;
  windowMs: number;
} {
  const parsedWindow = Number.parseInt(
    process.env.API_RATE_LIMIT_WINDOW_MS ?? "60000",
    10
  );
  const windowMs =
    Number.isFinite(parsedWindow) && parsedWindow >= 1000
      ? parsedWindow
      : 60_000;

  const parsedDefaultLimit = Number.parseInt(
    process.env.API_RATE_LIMIT_MAX ?? "120",
    10
  );
  const defaultLimit =
    Number.isFinite(parsedDefaultLimit) && parsedDefaultLimit > 0
      ? parsedDefaultLimit
      : 120;

  if (pathname.startsWith("/api/auth/login")) {
    return {
      bucket: "auth-login",
      limit: Math.min(defaultLimit, 40),
      windowMs,
    };
  }

  if (pathname.startsWith("/api/health")) {
    return {
      bucket: "health",
      limit: Math.max(defaultLimit, 300),
      windowMs,
    };
  }

  return {
    bucket: "api",
    limit: defaultLimit,
    windowMs,
  };
}
