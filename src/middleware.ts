import { NextRequest, NextResponse } from "next/server";
import {
  checkRateLimit,
  getClientIpFromHeaders,
  getRateLimitBucket,
} from "@/lib/rate-limit";

const MUTATING_METHODS = new Set(["POST", "PUT", "PATCH", "DELETE"]);

const SECURITY_HEADERS: Record<string, string> = {
  "X-Frame-Options": "DENY",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy":
    "camera=(), microphone=(), geolocation=(), interest-cohort=()",
  "X-DNS-Prefetch-Control": "off",
};

function applySecurityHeaders(
  response: NextResponse,
  requestId: string
): NextResponse {
  response.headers.set("x-request-id", requestId);
  for (const [header, value] of Object.entries(SECURITY_HEADERS)) {
    response.headers.set(header, value);
  }
  return response;
}

function getExpectedHosts(request: NextRequest): Set<string> {
  const hosts = new Set<string>();
  const hostHeader = request.headers.get("host")?.trim().toLowerCase();
  if (hostHeader) hosts.add(hostHeader);

  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwardedHost) hosts.add(forwardedHost);

  if (request.nextUrl.host) {
    hosts.add(request.nextUrl.host.toLowerCase());
  }
  return hosts;
}

function isSameOriginValid(request: NextRequest): boolean {
  const origin = request.headers.get("origin")?.trim();
  if (!origin) {
    return true;
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host.toLowerCase();
  } catch {
    return false;
  }

  if (!originHost) {
    return false;
  }

  const expectedHosts = getExpectedHosts(request);
  return expectedHosts.has(originHost);
}

export function middleware(request: NextRequest): NextResponse {
  const incomingRequestId = request.headers.get("x-request-id")?.trim();
  const requestId =
    incomingRequestId && incomingRequestId.length <= 128
      ? incomingRequestId
      : crypto.randomUUID();

  const { pathname } = request.nextUrl;
  const isApiRoute = pathname.startsWith("/api/");

  if (isApiRoute && MUTATING_METHODS.has(request.method.toUpperCase())) {
    if (!isSameOriginValid(request)) {
      const csrfBlocked = NextResponse.json(
        {
          error: "Cross-origin mutating API request blocked by CSRF policy.",
          requestId,
        },
        { status: 403 }
      );
      return applySecurityHeaders(csrfBlocked, requestId);
    }
  }

  if (isApiRoute) {
    const clientIp = getClientIpFromHeaders(request.headers);
    const { bucket, limit, windowMs } = getRateLimitBucket(pathname);
    const rate = checkRateLimit(`${bucket}:${clientIp}`, limit, windowMs);

    if (!rate.allowed) {
      const throttled = NextResponse.json(
        {
          error: "Rate limit exceeded. Please retry after the backoff window.",
          retryAfterSec: rate.retryAfterSec,
          requestId,
        },
        { status: 429 }
      );
      throttled.headers.set("Retry-After", String(rate.retryAfterSec));
      throttled.headers.set("X-RateLimit-Limit", String(rate.limit));
      throttled.headers.set("X-RateLimit-Remaining", "0");
      throttled.headers.set(
        "X-RateLimit-Reset",
        String(Math.ceil(rate.resetAt / 1000))
      );
      return applySecurityHeaders(throttled, requestId);
    }

    const requestHeaders = new Headers(request.headers);
    requestHeaders.set("x-request-id", requestId);

    const response = NextResponse.next({
      request: {
        headers: requestHeaders,
      },
    });
    response.headers.set("X-RateLimit-Limit", String(rate.limit));
    response.headers.set("X-RateLimit-Remaining", String(rate.remaining));
    response.headers.set(
      "X-RateLimit-Reset",
      String(Math.ceil(rate.resetAt / 1000))
    );
    return applySecurityHeaders(response, requestId);
  }

  const requestHeaders = new Headers(request.headers);
  requestHeaders.set("x-request-id", requestId);

  const response = NextResponse.next({
    request: {
      headers: requestHeaders,
    },
  });
  return applySecurityHeaders(response, requestId);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
