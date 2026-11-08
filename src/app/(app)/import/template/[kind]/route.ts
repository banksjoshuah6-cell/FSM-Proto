import Papa from "papaparse";
import { requireSurface } from "@/lib/dal";
import { IMPORT_SPECS, type ImportKind } from "@/lib/import/columns";

export async function GET(_request: Request, context: RouteContext<"/import/template/[kind]">) {
  // Route Handlers do not run the (app) layout, so the office check has to be here.
  if (!(await requireSurface("office"))) return new Response("Sign in to download templates.", { status: 401 });
  const { kind } = await context.params;
  const spec = IMPORT_SPECS[kind as ImportKind];
  if (!spec) return new Response("Unknown template.", { status: 404 });

  const csv = Papa.unparse({ fields: spec.columns.map((c) => c.key), data: spec.example.map((row) => spec.columns.map((c) => row[c.key] ?? "")) });
  return new Response(csv, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="brazely-${kind.replace("_", "-")}-template.csv"`,
    },
  });
}
