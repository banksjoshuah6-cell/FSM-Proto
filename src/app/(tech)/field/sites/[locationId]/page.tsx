import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { Icon } from "@/components/icons";
import { getFieldContext } from "@/lib/dal";
import { listSiteEquipment } from "@/lib/fsm/field";
import { isUuid } from "@/lib/validation";

export const metadata: Metadata = { title: "Site equipment · Brazely Field" };

export default async function SiteEquipmentPage(props: PageProps<"/field/sites/[locationId]">) {
  const { ctx, technician } = await getFieldContext();
  const { locationId } = await props.params;
  if (!technician || !isUuid(locationId)) notFound();
  const sp = await props.searchParams;
  // Carried through so a write-up made from here still records which visit the
  // technician was on when they saw it.
  const visitId = typeof sp.visit === "string" && isUuid(sp.visit) ? sp.visit : null;

  const db = await getDb();
  const [site] = await db
    .select({ id: schema.locations.id, name: schema.locations.name, address: schema.locations.address })
    .from(schema.locations)
    .where(and(eq(schema.locations.organizationId, ctx.orgId), eq(schema.locations.id, locationId)))
    .limit(1);
  if (!site) notFound();

  const equipment = await listSiteEquipment(db, ctx.orgId, locationId);

  // Grouped by type, which is how a technician looks for a machine: they are
  // standing in front of the coolers, not scanning an alphabetical list.
  const byCategory = new Map<string, typeof equipment>();
  for (const asset of equipment) {
    const list = byCategory.get(asset.category);
    if (list) list.push(asset);
    else byCategory.set(asset.category, [asset]);
  }

  return (
    <>
      <p className="mb-2">
        <Link
          href={visitId ? `/field/jobs/${visitId}` : "/field"}
          className="inline-flex items-center gap-1 text-sm text-ink-soft"
        >
          <Icon name="back" size={14} /> {visitId ? "Back to the job" : "Today"}
        </Link>
      </p>

      <h1 className="text-lg font-semibold tracking-tight text-ink">{site.name}</h1>
      {site.address && <p className="text-xs text-ink-soft">{site.address}</p>}
      <p className="mt-1 text-xs text-ink-faint">
        {equipment.length} piece{equipment.length === 1 ? "" : "s"} of equipment on the register here
      </p>

      {equipment.length === 0 ? (
        <div className="card mt-4 text-center">
          <p className="text-sm text-ink-soft">
            Nothing is registered at this site yet. Add the first from the Equipment section of a job.
          </p>
        </div>
      ) : (
        [...byCategory.entries()].map(([category, assets]) => (
          <section key={category} className="card mb-3 mt-3">
            <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
              {category} · {assets.length}
            </h2>
            <ul className="space-y-1.5">
              {assets.map((asset) => (
                <li key={asset.id}>
                  <Link
                    href={`/field/assets/${asset.id}${visitId ? `?visit=${visitId}` : ""}`}
                    className="flex min-h-[48px] items-center justify-between gap-2 rounded-md border border-line px-3 py-2"
                  >
                    <span>
                      <span className="block text-sm font-medium text-ink">{asset.name}</span>
                      <span className="block text-xs text-ink-soft">
                        {[asset.manufacturer, asset.model, asset.serial && `Serial ${asset.serial}`]
                          .filter(Boolean)
                          .join(" · ") || "No nameplate details"}
                      </span>
                    </span>
                    {asset.openDeficiencies > 0 && (
                      <span className="chip shrink-0 bg-warn-pale text-warn">
                        {asset.openDeficiencies} open
                      </span>
                    )}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
