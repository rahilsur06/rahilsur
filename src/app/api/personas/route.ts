import { NextResponse } from "next/server";
import { jsonError } from "@/lib/api-response";
import { prisma } from "@/lib/prisma";

export async function GET() {
  try {
    const personas = await prisma.userPersona.findMany({
      orderBy: { role: "asc" },
    });
    return NextResponse.json({ personas });
  } catch (error) {
    console.error("GET /api/personas failed:", error);
    return jsonError("Failed to load user personas", 500);
  }
}
