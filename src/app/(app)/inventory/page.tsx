import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Badge, ButtonLink, EmptyState, PageHeader } from "@/components/ui";
import { requireOfficeUser } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { listStockItems, listStockLocations, listStockOnHand } from "@/lib/fsm/inventory";
import { round } from "@/lib/domain/inventory";

export const metadata: Metadata = { title: "Inventory · Brazely" };

export default async function InventoryPage(props: PageProps<"/inventory">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const place = typeof sp.place === "string" ? sp.place : "";
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";

  const db = await getDb();
  const [items, balances, places] = await Promise.all([
    listStockItems(db, ctx.orgId),
    listStockOnHand(db, ctx.orgId),
    listStockLocations(db, ctx.orgId),
  ]);

  // The list is the catalogue of what you keep, not the ledger of what has
  // moved: a part marked as stocked this morning belongs here at zero, because
  // opening it is how you put the first of it anywhere.
  const relevant = place ? balances.filter((b) => b.stockLocationId === place) : balances;
  const rows = items
    .map((item) => ({
      ...item,
      quantity: round(
        relevant.filter((b) => b.priceBookItemId === item.id).reduce((total, b) => total + b.quantity, 0),
      ),
      places: relevant.filter((b) => b.priceBookItemId === item.id && b.quantity !== 0).length,
    }))
    .filter((row) => !q || [row.name, row.sku ?? ""].join(" ").toLowerCase().includes(q));

  const short = balances.filter((b) => b.quantity < 0);
  const value = rows.reduce(
    (total, row) => total + (row.unitCostCents === null ? 0 : Math.round(row.quantity * row.unitCostCents)),
    0,
  );
  const placeName = places.find((p) => p.id === place)?.name;

  return (
    <>
      <PageHeader
        title="Inventory"
        subtitle="What is on each van and in the warehouse, and where it went."
        actions={<ButtonLink href="/inventory/locations" variant="primary">Vans &amp; warehouses</ButtonLink>}
      />

      {places.length === 0 && (
        <div className="mb-4 rounded-md bg-brand-pale px-3 py-2 text-sm text-brand-deep">
          No vans or warehouses yet.{" "}
          <Link href="/inventory/locations" className="link">
            Add one
          </Link>{" "}
          before you can put stock anywhere.
        </div>
      )}

      {short.length > 0 && (
        <div className="mb-4 rounded-md bg-bad-pale px-3 py-2 text-sm text-bad">
          {short.length === 1 ? "1 line is" : `${short.length} lines are`} showing less than nothing — a part was used
          that the count did not know about. Open the part and correct the count.
        </div>
      )}

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search part or number"
          className="input sm:max-w-sm"
          aria-label="Search stock"
        />
        <select name="place" defaultValue={place} className="input sm:max-w-xs" aria-label="Place">
          <option value="">Everywhere</option>
          {places.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
              {p.active ? "" : " (retired)"}
            </option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {items.length === 0 ? (
        <EmptyState title="Nothing is marked as stocked yet">
          Open a part in the{" "}
          <Link href="/price-book" className="link">
            price book
          </Link>
          , edit it, and tick “Keep stock of this”. It will appear here straight away, at zero, ready to receive.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No parts match that search" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Part</th>
                <th className="num">{placeName ? `On ${placeName}` : "On hand"}</th>
                <th className="num">Places</th>
                <th className="num">Value</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <Link href={`/inventory/${row.id}`} className="link">
                      {row.name}
                    </Link>
                    {row.sku && <div className="font-mono text-xs text-ink-soft">{row.sku}</div>}
                    {!row.stockTracked && (
                      <div className="mt-1">
                        <Badge tone="amber">No longer stocked</Badge>
                      </div>
                    )}
                  </td>
                  <td className="num">
                    {row.quantity < 0 ? (
                      <Badge tone="red">{row.quantity}</Badge>
                    ) : (
                      <span className={row.quantity === 0 ? "text-ink-faint" : undefined}>{row.quantity}</span>
                    )}
                  </td>
                  <td className="num text-ink-soft">{row.places}</td>
                  <td className="num text-ink-soft">
                    {row.unitCostCents === null ? "—" : formatMoney(Math.round(row.quantity * row.unitCostCents))}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {rows.length > 0 && (
        <p className="mt-3 text-xs text-ink-soft">
          Showing {rows.length} of {items.length} · {formatMoney(value)} at cost.
        </p>
      )}
    </>
  );
}
