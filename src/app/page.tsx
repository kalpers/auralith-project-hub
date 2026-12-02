import { PRODUCT_NAME } from "@/config/product";
import { getDatabase } from "@/db";
import { isDatabaseHealthy } from "@/infrastructure/health/check-health";

export const dynamic = "force-dynamic";

export default async function StartPage() {
  const database = await isDatabaseHealthy(getDatabase);

  return (
    <main className="mx-auto max-w-xl p-8">
      <h1 className="text-2xl font-semibold">{PRODUCT_NAME}</h1>
      <p className="mt-2">Development environment</p>
      <ul className="mt-4">
        <li>Web and database: {database ? "healthy" : "unavailable"}</li>
      </ul>
    </main>
  );
}
