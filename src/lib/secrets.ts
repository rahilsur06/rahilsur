export type SecretProvider =
  | "ENV"
  | "GCP_SECRET_MANAGER"
  | "AWS_SECRETS_MANAGER"
  | "HASHICORP_VAULT";

export type SecretResolutionSource = SecretProvider | "DEFAULT_FALLBACK";

export type ParsedSecretRef = {
  provider: SecretProvider;
  path: string;
  version?: string;
  envKey: string;
  rawRef: string;
};

export type ResolvedSecret = {
  key: string;
  value: string | undefined;
  provider: SecretResolutionSource;
  ref: string;
  isConfigured: boolean;
};

type CachedSecretEntry = {
  value: string;
  provider: SecretProvider;
  expiresAt: number;
};

const SECRET_CACHE_TTL_MS = 60_000;

const globalForSecrets = globalThis as unknown as {
  infoCloudSecretCache?: Map<string, CachedSecretEntry>;
};

const secretCache: Map<string, CachedSecretEntry> =
  globalForSecrets.infoCloudSecretCache ?? new Map<string, CachedSecretEntry>();

if (!globalForSecrets.infoCloudSecretCache) {
  globalForSecrets.infoCloudSecretCache = secretCache;
}

const DEFAULT_SENSITIVE_KEY_TOKENS = [
  "secret",
  "token",
  "password",
  "passwd",
  "pwd",
  "apikey",
  "api_key",
  "access_key",
  "private_key",
  "privatekey",
  "client_secret",
  "clientsecret",
  "authorization",
  "cookie",
  "set-cookie",
  "setcookie",
  "session",
  "bearer",
  "credential",
  "jwt",
  "signature",
  "signing_key",
  "signingkey",
  "vault_token",
  "dsn",
  "connection_string",
  "connectionstring",
] as const;

const SECRET_REF_SCHEME_PATTERN = /^(vault|gcp-sm|gcp|aws-sm|aws|env):\/\//i;

function normalizeEnvKey(input: string): string {
  return input
    .trim()
    .replace(/[^a-zA-Z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toUpperCase();
}

export function parseSecretRef(secretRef: string): ParsedSecretRef {
  const trimmed = secretRef.trim();

  if (trimmed.startsWith("vault://")) {
    const withoutScheme = trimmed.slice("vault://".length);
    const [rawPath, version] = withoutScheme.split("#");
    const cleanPath = rawPath.replace(/^\/+/, "");
    return {
      provider: "HASHICORP_VAULT",
      path: cleanPath,
      ...(version ? { version } : {}),
      envKey: `INFOCLOUD_SECRET_${normalizeEnvKey(cleanPath)}`,
      rawRef: trimmed,
    };
  }

  if (
    trimmed.startsWith("gcp-sm://") ||
    trimmed.startsWith("gcp://") ||
    trimmed.startsWith("projects/")
  ) {
    const cleanPath = trimmed
      .replace(/^gcp-sm:\/\//, "")
      .replace(/^gcp:\/\//, "")
      .replace(/^\/+/, "");
    const [pathPart, version] = cleanPath.split("#");
    return {
      provider: "GCP_SECRET_MANAGER",
      path: pathPart,
      ...(version ? { version } : {}),
      envKey: `INFOCLOUD_SECRET_${normalizeEnvKey(pathPart)}`,
      rawRef: trimmed,
    };
  }

  if (
    trimmed.startsWith("aws-sm://") ||
    trimmed.startsWith("aws://") ||
    trimmed.startsWith("arn:aws:secretsmanager:")
  ) {
    const cleanPath = trimmed
      .replace(/^aws-sm:\/\//, "")
      .replace(/^aws:\/\//, "")
      .replace(/^\/+/, "");
    const [pathPart, version] = cleanPath.split("#");
    return {
      provider: "AWS_SECRETS_MANAGER",
      path: pathPart,
      ...(version ? { version } : {}),
      envKey: `INFOCLOUD_SECRET_${normalizeEnvKey(pathPart)}`,
      rawRef: trimmed,
    };
  }

  const envTarget = trimmed.startsWith("env://")
    ? trimmed.slice("env://".length).replace(/^\/+/, "")
    : trimmed;

  return {
    provider: "ENV",
    path: envTarget,
    envKey: envTarget,
    rawRef: trimmed,
  };
}

function readEnvSecret(envKey: string | undefined): string | undefined {
  if (!envKey) return undefined;
  const val = process.env[envKey];
  return typeof val === "string" && val.length > 0 ? val : undefined;
}

function readCachedSecret(ref: string): CachedSecretEntry | undefined {
  const cached = secretCache.get(ref);
  if (!cached) return undefined;
  if (Date.now() > cached.expiresAt) {
    secretCache.delete(ref);
    return undefined;
  }
  return cached;
}

function writeCachedSecret(
  ref: string,
  value: string,
  provider: SecretProvider
): void {
  secretCache.set(ref, {
    value,
    provider,
    expiresAt: Date.now() + SECRET_CACHE_TTL_MS,
  });
}

function decodeBase64Utf8(base64Value: string): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(base64Value, "base64").toString("utf8");
  }
  const binary = atob(base64Value);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new TextDecoder().decode(bytes);
}

async function fetchHashiCorpVaultSecret(
  parsed: ParsedSecretRef
): Promise<string | undefined> {
  const vaultAddr = readEnvSecret("VAULT_ADDR");
  const vaultToken = readEnvSecret("VAULT_TOKEN");
  if (!vaultAddr || !vaultToken || !parsed.path) {
    return undefined;
  }

  try {
    const base = vaultAddr.replace(/\/+$/, "");
    const versionParam = parsed.version
      ? `?version=${encodeURIComponent(parsed.version)}`
      : "";
    const url = `${base}/v1/${parsed.path}${versionParam}`;
    const headers: Record<string, string> = {
      "X-Vault-Token": vaultToken,
      Accept: "application/json",
    };
    const vaultNamespace = readEnvSecret("VAULT_NAMESPACE");
    if (vaultNamespace) {
      headers["X-Vault-Namespace"] = vaultNamespace;
    }

    const res = await fetch(url, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) return undefined;

    const json = (await res.json()) as {
      data?: {
        value?: unknown;
        secret?: unknown;
        data?: Record<string, unknown>;
      };
    };

    const nestedData = json.data?.data;
    const candidate =
      nestedData?.value ??
      nestedData?.secret ??
      nestedData?.api_key ??
      nestedData?.token ??
      json.data?.value ??
      json.data?.secret;

    if (typeof candidate === "string" && candidate.length > 0) {
      return candidate;
    }
    if (nestedData && typeof nestedData === "object") {
      const firstString = Object.values(nestedData).find(
        (v): v is string => typeof v === "string" && v.length > 0
      );
      if (firstString) return firstString;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function fetchGcpSecretManagerSecret(
  parsed: ParsedSecretRef
): Promise<string | undefined> {
  const token =
    readEnvSecret("GCP_SECRET_MANAGER_TOKEN") ??
    readEnvSecret("GOOGLE_OAUTH_ACCESS_TOKEN");
  if (!token || !parsed.path) {
    return undefined;
  }

  try {
    const resourceName = parsed.path.includes("/versions/")
      ? parsed.path
      : `${parsed.path}/versions/${parsed.version ?? "latest"}`;
    const url = `https://secretmanager.googleapis.com/v1/${resourceName}:access`;

    const res = await fetch(url, {
      method: "GET",
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) return undefined;

    const json = (await res.json()) as {
      payload?: { data?: string };
    };
    const encoded = json.payload?.data;
    if (typeof encoded === "string" && encoded.length > 0) {
      return decodeBase64Utf8(encoded);
    }
    return undefined;
  } catch {
    return undefined;
  }
}

async function fetchAwsSecretsManagerSecret(
  parsed: ParsedSecretRef
): Promise<string | undefined> {
  const proxyUrl = readEnvSecret("AWS_SECRETS_MANAGER_PROXY_URL");
  if (!proxyUrl || !parsed.path) {
    return undefined;
  }

  try {
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json",
    };
    const proxyToken = readEnvSecret("AWS_SECRETS_MANAGER_PROXY_TOKEN");
    if (proxyToken) {
      headers.Authorization = `Bearer ${proxyToken}`;
    }

    const res = await fetch(proxyUrl, {
      method: "POST",
      headers,
      body: JSON.stringify({
        secretId: parsed.path,
        versionId: parsed.version,
      }),
      signal: AbortSignal.timeout(3000),
      cache: "no-store",
    });
    if (!res.ok) return undefined;

    const json = (await res.json()) as {
      SecretString?: string;
      secretString?: string;
      value?: string;
    };
    const secretVal = json.SecretString ?? json.secretString ?? json.value;
    return typeof secretVal === "string" && secretVal.length > 0
      ? secretVal
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Resolves a secret reference URI (env://, vault://, gcp-sm://, aws-sm://) or
 * environment key against the configured Vault backend with safe ENV fallback.
 */
export async function resolveSecretRef(
  secretRef: string,
  fallbackEnvKey?: string
): Promise<ResolvedSecret> {
  const parsed = parseSecretRef(secretRef);
  const directEnv = readEnvSecret(fallbackEnvKey) ?? readEnvSecret(parsed.envKey);

  if (parsed.provider === "ENV") {
    return {
      key: fallbackEnvKey ?? parsed.envKey,
      value: directEnv,
      provider: "ENV",
      ref: parsed.rawRef,
      isConfigured: Boolean(directEnv),
    };
  }

  const cached = readCachedSecret(parsed.rawRef);
  if (cached) {
    return {
      key: fallbackEnvKey ?? parsed.envKey,
      value: cached.value,
      provider: cached.provider,
      ref: parsed.rawRef,
      isConfigured: true,
    };
  }

  let remoteValue: string | undefined;
  if (parsed.provider === "HASHICORP_VAULT") {
    remoteValue = await fetchHashiCorpVaultSecret(parsed);
  } else if (parsed.provider === "GCP_SECRET_MANAGER") {
    remoteValue = await fetchGcpSecretManagerSecret(parsed);
  } else if (parsed.provider === "AWS_SECRETS_MANAGER") {
    remoteValue = await fetchAwsSecretsManagerSecret(parsed);
  }

  if (remoteValue) {
    writeCachedSecret(parsed.rawRef, remoteValue, parsed.provider);
    if (fallbackEnvKey) {
      writeCachedSecret(fallbackEnvKey, remoteValue, parsed.provider);
    }
    return {
      key: fallbackEnvKey ?? parsed.envKey,
      value: remoteValue,
      provider: parsed.provider,
      ref: parsed.rawRef,
      isConfigured: true,
    };
  }

  return {
    key: fallbackEnvKey ?? parsed.envKey,
    value: directEnv,
    provider: directEnv ? "ENV" : parsed.provider,
    ref: parsed.rawRef,
    isConfigured: Boolean(directEnv),
  };
}

/**
 * Synchronous secret lookup checking process.env, optional <KEY>_REF cached
 * vault values, or an explicit fallback value.
 */
export function getSecret(keyOrRef: string): string | undefined;
export function getSecret(keyOrRef: string, fallback: string): string;
export function getSecret(
  keyOrRef: string,
  fallback?: string
): string | undefined {
  const direct = readEnvSecret(keyOrRef);
  if (direct) return direct;

  const refEnv = readEnvSecret(`${keyOrRef}_REF`);
  if (refEnv) {
    const cachedRef = readCachedSecret(refEnv);
    if (cachedRef) return cachedRef.value;
    const parsedRef = parseSecretRef(refEnv);
    const mappedEnv = readEnvSecret(parsedRef.envKey);
    if (mappedEnv) return mappedEnv;
  }

  const cachedKey = readCachedSecret(keyOrRef);
  if (cachedKey) return cachedKey.value;

  const parsed = parseSecretRef(keyOrRef);
  if (parsed.provider !== "ENV") {
    const mappedEnv = readEnvSecret(parsed.envKey);
    if (mappedEnv) return mappedEnv;
  }

  return fallback;
}

export function describeSecretRef(secretRef: string): {
  provider: SecretProvider;
  maskedRef: string;
  envFallbackKey: string;
  isRemoteConfigured: boolean;
} {
  const parsed = parseSecretRef(secretRef);
  const segments = parsed.path.split("/").filter(Boolean);
  const maskedPath =
    segments.length <= 1
      ? parsed.path
      : `${segments[0]}/.../${segments[segments.length - 1]}`;

  const isRemoteConfigured =
    parsed.provider === "HASHICORP_VAULT"
      ? Boolean(readEnvSecret("VAULT_ADDR") && readEnvSecret("VAULT_TOKEN"))
      : parsed.provider === "GCP_SECRET_MANAGER"
        ? Boolean(
            readEnvSecret("GCP_SECRET_MANAGER_TOKEN") ||
              readEnvSecret("GOOGLE_OAUTH_ACCESS_TOKEN")
          )
        : parsed.provider === "AWS_SECRETS_MANAGER"
          ? Boolean(readEnvSecret("AWS_SECRETS_MANAGER_PROXY_URL"))
          : Boolean(readEnvSecret(parsed.envKey));

  return {
    provider: parsed.provider,
    maskedRef:
      parsed.provider === "ENV"
        ? `env://${parsed.envKey}`
        : `${parsed.provider.toLowerCase()}://${maskedPath}`,
    envFallbackKey: parsed.envKey,
    isRemoteConfigured,
  };
}

export function redactSecretString(value: string): string {
  return value
    .replace(
      /([a-z][a-z0-9+.-]*:\/\/)([^/\s:@]+):([^/\s@]+)@/gi,
      "$1[REDACTED]:[REDACTED]@"
    )
    .replace(/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi, "$1 [REDACTED]")
    .replace(
      /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
      "[REDACTED_PRIVATE_KEY]"
    )
    .replace(/\bhvs\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_VAULT_TOKEN]")
    .replace(/\bAIza[0-9A-Za-z_-]{16,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, "[REDACTED_API_KEY]")
    .replace(/\bghp_[A-Za-z0-9]{16,}\b/g, "[REDACTED_TOKEN]")
    .replace(/\bAKIA[0-9A-Z]{16}\b/g, "[REDACTED_AWS_KEY]")
    .replace(/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g, "[REDACTED_TOKEN]");
}

function isSensitiveKey(
  key: string,
  extraSensitiveKeys: readonly string[]
): boolean {
  const lower = key.toLowerCase();
  if (
    (lower === "secretref" || lower === "secret_ref") &&
    !extraSensitiveKeys.includes(lower)
  ) {
    return false;
  }
  for (const token of DEFAULT_SENSITIVE_KEY_TOKENS) {
    if (lower.includes(token)) return true;
  }
  for (const extra of extraSensitiveKeys) {
    if (lower.includes(extra.toLowerCase())) return true;
  }
  return false;
}

function redactRecursive(
  value: unknown,
  extraSensitiveKeys: readonly string[],
  seen: WeakSet<object>
): unknown {
  if (value === null || value === undefined) {
    return value;
  }

  if (typeof value === "string") {
    return redactSecretString(value);
  }

  if (typeof value !== "object") {
    return value;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (value instanceof URL) {
    const clone = new URL(value.toString());
    if (clone.username || clone.password) {
      clone.username = "[REDACTED]";
      clone.password = "[REDACTED]";
    }
    return clone.toString();
  }

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactSecretString(value.message),
      ...(value.stack ? { stack: redactSecretString(value.stack) } : {}),
    };
  }

  if (typeof Headers !== "undefined" && value instanceof Headers) {
    const out: Record<string, string> = {};
    value.forEach((headerVal, headerKey) => {
      out[headerKey] = isSensitiveKey(headerKey, extraSensitiveKeys)
        ? "[REDACTED]"
        : redactSecretString(headerVal);
    });
    return out;
  }

  if (seen.has(value)) {
    return "[CIRCULAR_REF]";
  }
  seen.add(value);

  if (Array.isArray(value)) {
    return value.map((item) =>
      redactRecursive(item, extraSensitiveKeys, seen)
    );
  }

  const record = value as Record<string, unknown>;
  const output: Record<string, unknown> = {};
  for (const [key, entryVal] of Object.entries(record)) {
    if (
      (key.toLowerCase() === "secretref" || key.toLowerCase() === "secret_ref") &&
      typeof entryVal === "string" &&
      SECRET_REF_SCHEME_PATTERN.test(entryVal)
    ) {
      output[key] = redactSecretString(entryVal);
      continue;
    }

    if (isSensitiveKey(key, extraSensitiveKeys)) {
      output[key] =
        entryVal === undefined || entryVal === null ? entryVal : "[REDACTED]";
      continue;
    }

    output[key] = redactRecursive(entryVal, extraSensitiveKeys, seen);
  }

  return output;
}

/**
 * Recursively scrubs tokens, passwords, private keys, cookies, and API secrets
 * from arbitrary objects, errors, headers, or strings.
 */
export function redactSecrets<T>(
  input: T,
  extraSensitiveKeys: readonly string[] = []
): T {
  return redactRecursive(input, extraSensitiveKeys, new WeakSet<object>()) as T;
}
