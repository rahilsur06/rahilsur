import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { verifyAuditChain } from "@/lib/audit";
import { getRequestId, logError, logWarn } from "@/lib/logger";
import { prisma } from "@/lib/prisma";

export async function GET(request: Request) {
  const requestId = getRequestId(request);

  try {
    const result = await verifyAuditChain(prisma);

    if (!result.intact) {
      logWarn("Audit hash-chain integrity verification detected tampered or broken links", {
        requestId,
        route: "/api/audit/verify",
        verifiedCount: result.verifiedCount,
        brokenCount: result.brokenEntryIds.length,
        brokenEntryIds: result.brokenEntryIds,
      });
    }

    const response = NextResponse.json(result, { status: 200 });
    response.headers.set("Cache-Control", "no-store, max-age=0");
    return response;
  } catch (error) {
    logError("GET /api/audit/verify failed", error, {
      requestId,
      route: "/api/audit/verify",
    });
    return jsonError("Failed to verify audit ledger integrity", 500);
  }
}
