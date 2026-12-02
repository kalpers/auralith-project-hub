import { isDatabaseHealthy } from "@/infrastructure/health/check-health";

export const dynamic = "force-dynamic";

export async function GET() {
  const healthy = await isDatabaseHealthy();

  return Response.json(
    { status: healthy ? "ok" : "error", database: healthy ? "connected" : "unavailable" },
    { status: healthy ? 200 : 503 },
  );
}
