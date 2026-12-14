import { createHash } from "crypto";
import type { AuditLog, Prisma, PrismaClient } from "@prisma/client";
import { prisma } from "./prisma";

export interface AuditLogInput {
  actorId?: string | null;
  actorName: string;
  personaRole: string;
  eventType: string;
  summary: string;
  cloudAdapter?: string | null;
  productSlug?: string | null;
  contractVersion?: string | null;
  policyOutcome: string;
  metadata?: Prisma.InputJsonValue | null;
  requestId?: string | null;
  timestamp?: Date;
}

export interface AuditChainVerificationResult {
  intact: boolean;
  verifiedCount: number;
  brokenEntryIds: string[];
  rootHash: string | null;
  latestHash: string | null;
}

/**
 * Recursively canonicalizes JSON values so object key order and undefined
 * properties produce identical SHA-256 digests across SQLite and PostgreSQL jsonb.
 */
function canonicalizeJson(value: unknown): unknown {
  if (value === null || value === undefined) {
    return null;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string" || typeof value === "boolean") {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      item === undefined ? null : canonicalizeJson(item)
    );
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(record).sort()) {
      const entry = record[key];
      if (entry !== undefined) {
        sorted[key] = canonicalizeJson(entry);
      }
    }
    return sorted;
  }
  return String(value);
}

/**
 * Computes the deterministic SHA-256 digest over canonical AuditLog fields.
 */
export function computeAuditEntryHash(payload: {
  seqNumber: number;
  previousHash: string | null;
  actorId: string | null;
  actorName: string;
  personaRole: string;
  eventType: string;
  summary: string;
  cloudAdapter: string | null;
  productSlug: string | null;
  contractVersion: string | null;
  policyOutcome: string;
  requestId: string | null;
  metadata: unknown;
  timestamp: Date;
}): string {
  const canonical = {
    seqNumber: payload.seqNumber,
    previousHash: payload.previousHash ?? null,
    actorId: payload.actorId ?? null,
    actorName: payload.actorName,
    personaRole: payload.personaRole,
    eventType: payload.eventType,
    summary: payload.summary,
    cloudAdapter: payload.cloudAdapter ?? null,
    productSlug: payload.productSlug ?? null,
    contractVersion: payload.contractVersion ?? null,
    policyOutcome: payload.policyOutcome,
    requestId: payload.requestId ?? null,
    metadata: canonicalizeJson(payload.metadata),
    timestamp: payload.timestamp.toISOString(),
  };

  return createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
}

/**
 * Appends a tamper-evident, hash-chained entry to the immutable AuditLog ledger
 * within the caller's Prisma transaction.
 */
export async function appendImmutableAuditLog(
  tx: Prisma.TransactionClient,
  input: AuditLogInput
): Promise<AuditLog> {
  const latest = await tx.auditLog.findFirst({
    where: {
      seqNumber: { gt: 0 },
      entryHash: { not: "" },
    },
    orderBy: [{ seqNumber: "desc" }, { timestamp: "desc" }],
    select: {
      seqNumber: true,
      entryHash: true,
    },
  });

  const seqNumber = latest ? latest.seqNumber + 1 : 1;
  const previousHash = latest ? latest.entryHash : null;
  const timestamp = input.timestamp ?? new Date();
  const actorId = input.actorId ?? null;
  const cloudAdapter = input.cloudAdapter ?? null;
  const productSlug = input.productSlug ?? null;
  const contractVersion = input.contractVersion ?? null;
  const requestId = input.requestId ?? null;

  const entryHash = computeAuditEntryHash({
    seqNumber,
    previousHash,
    actorId,
    actorName: input.actorName,
    personaRole: input.personaRole,
    eventType: input.eventType,
    summary: input.summary,
    cloudAdapter,
    productSlug,
    contractVersion,
    policyOutcome: input.policyOutcome,
    requestId,
    metadata: input.metadata ?? null,
    timestamp,
  });

  return tx.auditLog.create({
    data: {
      actorId: actorId ?? undefined,
      actorName: input.actorName,
      personaRole: input.personaRole,
      eventType: input.eventType,
      summary: input.summary,
      cloudAdapter: cloudAdapter ?? undefined,
      productSlug: productSlug ?? undefined,
      contractVersion: contractVersion ?? undefined,
      policyOutcome: input.policyOutcome,
      metadata: input.metadata ?? undefined,
      seqNumber,
      previousHash,
      entryHash,
      requestId,
      timestamp,
    },
  });
}

/**
 * Reads all AuditLog rows in chain order and verifies every previousHash/entryHash link.
 */
export async function verifyAuditChain(
  prismaClient: Pick<PrismaClient, "auditLog"> = prisma
): Promise<AuditChainVerificationResult> {
  const rows = await prismaClient.auditLog.findMany({
    orderBy: [{ seqNumber: "asc" }, { timestamp: "asc" }, { id: "asc" }],
  });

  if (rows.length === 0) {
    return {
      intact: true,
      verifiedCount: 0,
      brokenEntryIds: [],
      rootHash: null,
      latestHash: null,
    };
  }

  const brokenEntryIds: string[] = [];
  let verifiedCount = 0;
  let rootHash: string | null = null;
  let latestHash: string | null = null;
  let prevChained: AuditLog | null = null;

  for (const row of rows) {
    if (row.seqNumber <= 0 || !row.entryHash) {
      brokenEntryIds.push(row.id);
      continue;
    }

    const expectedSeqNumber = prevChained ? prevChained.seqNumber + 1 : 1;
    const expectedPreviousHash = prevChained ? prevChained.entryHash : null;

    const recomputedHash = computeAuditEntryHash({
      seqNumber: row.seqNumber,
      previousHash: row.previousHash,
      actorId: row.actorId,
      actorName: row.actorName,
      personaRole: row.personaRole,
      eventType: row.eventType,
      summary: row.summary,
      cloudAdapter: row.cloudAdapter,
      productSlug: row.productSlug,
      contractVersion: row.contractVersion,
      policyOutcome: row.policyOutcome,
      requestId: row.requestId,
      metadata: row.metadata,
      timestamp: row.timestamp,
    });

    const seqMatches = row.seqNumber === expectedSeqNumber;
    const prevHashMatches = row.previousHash === expectedPreviousHash;
    const entryHashMatches = row.entryHash === recomputedHash;

    if (rootHash === null) {
      rootHash = row.entryHash;
    }
    latestHash = row.entryHash;

    if (seqMatches && prevHashMatches && entryHashMatches) {
      verifiedCount += 1;
    } else {
      brokenEntryIds.push(row.id);
    }

    prevChained = row;
  }

  return {
    intact: brokenEntryIds.length === 0,
    verifiedCount,
    brokenEntryIds,
    rootHash,
    latestHash,
  };
}
