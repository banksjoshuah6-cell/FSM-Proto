import Papa from "papaparse";
import { getDb } from "@/db";
import { requireSurface } from "@/lib/dal";
import { isoDateOf, todayIso } from "@/lib/domain/dates";
import { centsToInput } from "@/lib/domain/money";
import { loadAssetRegister } from "@/lib/fsm/assets";

export async function GET() {
  // Route Handlers do not run the (app) layout, so the office check has to be here.
  const ctx = await requireSurface("office");
  if (!ctx) return new Response("Sign in to export equipment.", { status: 401 });

  const asOf = todayIso();
  const register = await loadAssetRegister(await getDb(), ctx.orgId, asOf);
  const csv = Papa.unparse(
    register.map((a) => ({
      external_id: a.externalRef ?? a.id,
      name: a.name,
      category: a.category,
      customer: a.customerName ?? "",
      site: a.locationName ?? "",
      manufacturer: a.manufacturer,
      model: a.model,
      serial: a.serial,
      install_date: a.installDate ?? "",
      useful_life_years: a.usefulLifeYears ?? "",
      replacement_low: centsToInput(a.replacementLowCents),
      replacement_high: centsToInput(a.replacementHighCents),
      condition_score: a.health.score,
      condition: a.health.label,
      warranty: a.warranty.label,
      warranty_latest_expiry: a.warranty.latestExpiry ?? "",
      last_serviced: a.lastServicedAt ? isoDateOf(a.lastServicedAt) : "",
      billed_to_date: centsToInput(a.billedCents),
    })),
  );

  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="brazely-equipment-${asOf}.csv"`,
      "Cache-Control": "no-store",
    },
  });
}
