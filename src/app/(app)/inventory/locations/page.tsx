import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { STOCK_LOCATION_KIND_LABEL } from "@/lib/domain/inventory";
import { listStockLocations } from "@/lib/fsm/inventory";
import { listSiteOptions, listTechnicians } from "@/lib/fsm/queries";
import { saveStockLocation, setStockLocationActive } from "../actions";

export const metadata: Metadata = { title: "Vans & warehouses · Brazely" };

export default async function StockLocationsPage() {
  const ctx = await requireOfficeUser();
  const db = await getDb();
  const [places, technicians, sites] = await Promise.all([
    listStockLocations(db, ctx.orgId),
    listTechnicians(db, ctx.orgId),
    listSiteOptions(db, ctx.orgId),
  ]);
  // Whoever can move stock can make somewhere to move it to.
  const manager = can(ctx, "manager");

  return (
    <>
      <PageHeader
        title="Vans & warehouses"
        subtitle="Everywhere stock sits. Open one to see what is on it and put more there."
      />

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {places.length === 0 ? (
            <EmptyState title="Nowhere to put stock yet">
              Add your warehouse first, then a van for each technician who carries parts.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Kind</th>
                    <th>Whose / where</th>
                    {manager && <th />}
                  </tr>
                </thead>
                <tbody>
                  {places.map((p) => (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/inventory/locations/${p.id}`} className="link font-medium">
                          {p.name}
                        </Link>
                        {!p.active && (
                          <div className="mt-1">
                            <Badge tone="gray">Retired</Badge>
                          </div>
                        )}
                        {p.notes && <div className="text-xs text-ink-faint">{p.notes}</div>}
                      </td>
                      <td className="text-ink-soft">{STOCK_LOCATION_KIND_LABEL[p.kind]}</td>
                      <td className="text-ink-soft">
                        {p.technicianName ?? p.locationName ?? <span className="text-ink-faint">Unassigned</span>}
                        {p.kind === "van" && !p.technicianName && (
                          <div className="text-xs text-warn">No technician — nothing will come off it automatically</div>
                        )}
                      </td>
                      {manager && (
                        <td>
                          <form action={setStockLocationActive.bind(null, p.id, !p.active)}>
                            <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs">
                              {p.active ? "Retire" : "Reopen"}
                            </SubmitButton>
                          </form>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="mt-4">
            <Link href="/inventory" className="link inline-flex items-center gap-1 text-sm">
              <Icon name="back" size={14} /> Inventory
            </Link>
          </p>
        </div>

        {manager && (
          <Card title="Add a place">
            <SimpleForm
              action={saveStockLocation.bind(null, null)}
              submitLabel="Add"
              fields={[
                { name: "name", label: "Name", required: true, placeholder: "J. Rivera's van" },
                {
                  name: "kind",
                  label: "Kind",
                  type: "select",
                  defaultValue: "van",
                  options: [
                    { value: "van", label: "Van" },
                    { value: "warehouse", label: "Warehouse" },
                  ],
                },
                {
                  name: "technicianId",
                  label: "Whose van",
                  type: "select",
                  hint: "Vans only. This is how a part logged on a job knows which count to come off.",
                  options: [
                    { value: "", label: "Nobody yet" },
                    ...technicians.map((t) => ({ value: t.id, label: t.displayName })),
                  ],
                },
                {
                  name: "locationId",
                  label: "Site",
                  type: "select",
                  hint: "Warehouses only, for the address.",
                  options: [
                    { value: "", label: "No site" },
                    ...sites.map((s) => ({
                      value: s.id,
                      label: s.customerName ? `${s.customerName} — ${s.name}` : s.name,
                    })),
                  ],
                },
                { name: "notes", label: "Notes" },
              ]}
            />
          </Card>
        )}
      </div>
    </>
  );
}
