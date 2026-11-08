import Papa from "papaparse";
import { getDb } from "@/db";
import { requireSurface } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { centsToInput } from "@/lib/domain/money";
import { loadPortfolio } from "@/lib/queries";

export async function GET() {
  // Route Handlers do not run the (app) layout, so the office check has to be here.
  const ctx = await requireSurface("office");
  if (!ctx) return new Response("Sign in to export assets.", { status: 401 });

  const asOf = todayIso();
  const portfolio = await loadPortfolio(await getDb(), ctx.orgId, asOf);
  const csv = Papa.unparse(
    portfolio.map((a) => ({
      external_id: a.externalRef ?? a.id,
      name: a.name,
      category: a.category,
      location: a.locationName ?? "",
      manufacturer: a.manufacturer,
      model: a.model,
      serial: a.serial,
      install_date: a.installDate ?? "",
      purchase_cost: centsToInput(a.purchaseCostCents),
      replacement_low: centsToInput(a.replacementLowCents),
      replacement_high: centsToInput(a.replacementHighCents),
      useful_life_years: a.usefulLifeYears ?? "",
      health_score: a.health.score,
      health: a.health.label,
      warranty: a.warranty.label,
      warranty_latest_expiry: a.warranty.latestExpiry ?? "",
      current_value: centsToInput(a.currentValueCents),
    })),
  );

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="brazely-assets-${asOf}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
