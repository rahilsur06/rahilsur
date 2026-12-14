import { redactSecrets } from "@/lib/secrets";

export type LogLevel = "INFO" | "WARN" | "ERROR";

export type LogContext = Record<string, unknown> & {
  requestId?: string;
  route?: string;
  actorId?: string;
  personaRole?: string;
};

export type StructuredLogEntry = {
  timestamp: string;
  level: LogLevel;
  service: string;
  message: string;
  requestId?: string;
  [key: string]: unknown;
};

const SERVICE_NAME = "info-cloud-control-plane";

const LOGGER_SENSITIVE_KEYS = [
  "email",
  "stewardemail",
  "useremail",
  "actoremail",
  "mail",
] as const;

const INLINE_EMAIL_REGEX =
  /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g;

function maskEmailsRecursive(value: unknown, seen: WeakSet<object>): unknown {
  if (value === null || value === undefined) return value;

  if (typeof value === "string") {
    return value.replace(INLINE_EMAIL_REGEX, "[REDACTED_EMAIL]");
  }

  if (typeof value !== "object") return value;

  if (seen.has(value)) return "[CIRCULAR_REF]";
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) => maskEmailsRecursive(item, seen));
  }

  const record = value as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(record)) {
    const lower = key.toLowerCase();
    if (
      (lower.includes("email") || lower === "mail") &&
      val !== null &&
      val !== undefined
    ) {
      out[key] = "[REDACTED_EMAIL]";
    } else {
      out[key] = maskEmailsRecursive(val, seen);
    }
  }
  return out;
}

/**
 * Recursively redacts tokens, secrets, passwords, cookies, and email addresses
 * from structured log payloads.
 */
export function redactLogData<T>(input: T): T {
  const secretsScrubbed = redactSecrets(input, LOGGER_SENSITIVE_KEYS);
  return maskEmailsRecursive(secretsScrubbed, new WeakSet<object>()) as T;
}

export function getRequestId(
  source?: Request | Headers | string | null
): string {
  if (typeof source === "string" && source.trim().length > 0) {
    return source.trim();
  }
  if (source && typeof source === "object") {
    const headers =
      source instanceof Headers
        ? source
        : "headers" in source
          ? source.headers
          : null;
    const fromHeader = headers?.get("x-request-id")?.trim();
    if (fromHeader) return fromHeader;
  }
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `req_${Date.now().toString(36)}`;
}

function formatErrorForLog(error: unknown): Record<string, unknown> {
  if (error instanceof Error) {
    return redactLogData({
      name: error.name,
      message: error.message,
      ...(error.stack ? { stack: error.stack } : {}),
    });
  }
  if (typeof error === "string") {
    return { message: redactLogData(error) };
  }
  return { detail: redactLogData(error) };
}

function emitLog(
  level: LogLevel,
  message: string,
  context?: LogContext
): StructuredLogEntry {
  const safeContext = context ? redactLogData(context) : {};
  const requestId =
    typeof safeContext.requestId === "string" && safeContext.requestId.length > 0
      ? safeContext.requestId
      : undefined;

  const entry: StructuredLogEntry = {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE_NAME,
    ...(requestId ? { requestId } : {}),
    message: redactLogData(message),
    ...safeContext,
  };

  const line = JSON.stringify(entry);
  if (level === "ERROR") {
    console.error(line);
  } else if (level === "WARN") {
    console.warn(line);
  } else {
    console.info(line);
  }

  return entry;
}

export function logInfo(
  message: string,
  context?: LogContext
): StructuredLogEntry {
  return emitLog("INFO", message, context);
}

export function logWarn(
  message: string,
  context?: LogContext
): StructuredLogEntry {
  return emitLog("WARN", message, context);
}

export function logError(
  message: string,
  errorOrContext?: unknown,
  context?: LogContext
): StructuredLogEntry {
  if (
    context === undefined &&
    errorOrContext !== undefined &&
    typeof errorOrContext === "object" &&
    errorOrContext !== null &&
    !(errorOrContext instanceof Error) &&
    !Array.isArray(errorOrContext)
  ) {
    const ctxObj = { ...(errorOrContext as LogContext) };
    if ("error" in ctxObj && ctxObj.error !== undefined) {
      ctxObj.error = formatErrorForLog(ctxObj.error);
    }
    return emitLog("ERROR", message, ctxObj);
  }

  const mergedContext: LogContext = {
    ...(context ?? {}),
    ...(errorOrContext !== undefined
      ? { error: formatErrorForLog(errorOrContext) }
      : {}),
  };
  return emitLog("ERROR", message, mergedContext);
}
