import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { STOCK_LOCATION_KIND_LABEL, valueOf } from "@/lib/domain/inventory";
import {
  getStockLocation,
  listStockAtLocation,
  listStockedItems,
  listStockLocations,
} from "@/lib/fsm/inventory";
import { listSiteOptions, listTechnicians } from "@/lib/fsm/queries";
import { isUuid } from "@/lib/validation";
import {
  recordMovementAtLocation,
  recordTransferFrom,
  saveStockLocation,
  setStockLocationActive,
} from "../../actions";

export const metadata: Metadata = { title: "Stock location · Brazely" };

export default async function StockLocationPage(props: PageProps<"/inventory/locations/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const db = await getDb();
  const place = await getStockLocation(db, ctx.orgId, id);
  if (!place) notFound();

  const [contents, stockedItems, places, technicians, sites] = await Promise.all([
    listStockAtLocation(db, ctx.orgId, id),
    listStockedItems(db, ctx.orgId),
    listStockLocations(db, ctx.orgId, true),
    listTechnicians(db, ctx.orgId),
    listSiteOptions(db, ctx.orgId),
  ]);

  const manager = can(ctx, "manager");
  const holding = contents.filter((row) => row.quantity !== 0);
  const itemOptions = stockedItems.map((item) => ({
    value: item.id,
    label: item.sku ? `${item.name} (${item.sku})` : item.name,
  }));
  const elsewhere = places.filter((p) => p.id !== id);

  return (
    <>
      <PageHeader
        title={place.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={place.kind === "van" ? "blue" : "gray"}>{STOCK_LOCATION_KIND_LABEL[place.kind]}</Badge>
            {!place.active && <Badge tone="amber">Retired</Badge>}
            <span className="text-ink-soft">
              {place.technicianName ?? place.locationName ?? "Unassigned"}
            </span>
          </span>
        }
        actions={
          manager ? (
            <form action={setStockLocationActive.bind(null, place.id, !place.active)}>
              <button type="submit" className="btn btn-secondary">
                {place.active ? "Retire" : "Reopen"}
              </button>
            </form>
          ) : undefined
        }
      />

      {place.kind === "van" && !place.technicianName && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          No technician on this van, so nothing comes off it when a part is logged on a job. Assign one below.
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Kpi label="Parts held" value={holding.length} />
        <Kpi label="Items on hand" value={holding.reduce((total, row) => total + row.quantity, 0)} />
        <Kpi label="At cost" value={formatMoney(valueOf(contents))} />
      </div>

      <Card title="What's here" className="mb-4">
        {contents.length === 0 ? (
          <EmptyState title="Nothing here yet">
            {manager ? "Add the first part below." : "Nobody has put anything here."}
          </EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Part</th>
                  <th className="num">On hand</th>
                  <th className="num">Value</th>
                </tr>
              </thead>
              <tbody>
                {contents.map((row) => (
                  <tr key={row.priceBookItemId}>
                    <td>
                      <Link href={`/inventory/${row.priceBookItemId}`} className="link">
                        {row.name}
                      </Link>
                      {row.sku && <div className="font-mono text-xs text-ink-soft">{row.sku}</div>}
                    </td>
                    <td className="num">
                      {row.quantity < 0 ? <Badge tone="red">{row.quantity}</Badge> : row.quantity}
                    </td>
                    <td className="num text-ink-soft">
                      {row.unitCostCents === null ? "—" : formatMoney(Math.round(row.quantity * row.unitCostCents))}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {manager && itemOptions.length === 0 && (
        <div className="mb-4 rounded-md bg-brand-pale px-3 py-2 text-sm text-brand-deep">
          No parts are marked as stocked yet, so there is nothing to put here. Open a part in the{" "}
          <Link href="/price-book" className="link">
            price book
          </Link>{" "}
          and tick “Keep stock of this”.
        </div>
      )}

      {manager && itemOptions.length > 0 && (
        <div className="mb-4 grid gap-4 lg:grid-cols-3">
          <Card title={`Add stock to ${place.name}`}>
            <SimpleForm
              action={recordMovementAtLocation.bind(null, "receipt", place.id)}
              submitLabel="Add stock"
              fields={[
                { name: "priceBookItemId", label: "Part", type: "select", options: itemOptions },
                { name: "quantity", label: "How many received", defaultValue: "1", inputMode: "decimal" },
                {
                  name: "unitCost",
                  label: "Cost each ($)",
                  inputMode: "decimal",
                  hint: "Leave blank to use the price book cost.",
                },
                { name: "note", label: "Reference", placeholder: "PO 4471" },
              ]}
            />
          </Card>

          <Card title="Send some elsewhere">
            {elsewhere.length === 0 ? (
              <p className="text-sm text-ink-soft">Nowhere else to send it. Add another van or warehouse first.</p>
            ) : (
              <SimpleForm
                action={recordTransferFrom.bind(null, place.id)}
                submitLabel="Transfer"
                fields={[
                  { name: "priceBookItemId", label: "Part to move", type: "select", options: itemOptions },
                  {
                    name: "toStockLocationId",
                    label: "Send to",
                    type: "select",
                    options: elsewhere.map((p) => ({ value: p.id, label: p.name })),
                  },
                  { name: "quantity", label: "How many to move", defaultValue: "1", inputMode: "decimal" },
                  { name: "note", label: "Transfer note" },
                ]}
              />
            )}
          </Card>

          <Card title="Correct a count">
            <SimpleForm
              action={recordMovementAtLocation.bind(null, "adjustment", place.id)}
              submitLabel="Adjust"
              fields={[
                { name: "priceBookItemId", label: "Part counted", type: "select", options: itemOptions },
                {
                  name: "quantity",
                  label: "Change by",
                  placeholder: "-2",
                  inputMode: "decimal",
                  hint: "What to add or take off, not the new total.",
                },
                { name: "note", label: "Why", placeholder: "Counted the van" },
              ]}
            />
          </Card>
        </div>
      )}

      {manager && (
        <Card title="This place" className="mb-4">
          <div className="max-w-md">
            <SimpleForm
              action={saveStockLocation.bind(null, place.id)}
              submitLabel="Save"
              fields={[
                { name: "name", label: "Name", required: true, defaultValue: place.name },
                {
                  name: "kind",
                  label: "Kind",
                  type: "select",
                  defaultValue: place.kind,
                  options: [
                    { value: "van", label: "Van" },
                    { value: "warehouse", label: "Warehouse" },
                  ],
                },
                {
                  name: "technicianId",
                  label: "Whose van",
                  type: "select",
                  defaultValue: place.technicianId ?? "",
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
                  defaultValue: place.locationId ?? "",
                  hint: "Warehouses only, for the address.",
                  options: [
                    { value: "", label: "No site" },
                    ...sites.map((s) => ({
                      value: s.id,
                      label: s.customerName ? `${s.customerName} — ${s.name}` : s.name,
                    })),
                  ],
                },
                { name: "notes", label: "Notes", defaultValue: place.notes },
              ]}
            />
          </div>
        </Card>
      )}

      <p>
        <Link href="/inventory/locations" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> Vans &amp; warehouses
        </Link>
      </p>
    </>
  );
}
