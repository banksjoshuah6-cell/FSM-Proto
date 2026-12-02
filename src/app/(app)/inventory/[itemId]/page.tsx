import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDate } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { STOCK_LOCATION_KIND_LABEL, STOCK_MOVE_REASON_LABEL, totalForItem } from "@/lib/domain/inventory";
import { getItemStock, listMovements, listStockLocations } from "@/lib/fsm/inventory";
import { isUuid } from "@/lib/validation";
import { recordMovement, recordTransfer } from "../actions";

export const metadata: Metadata = { title: "Stock · Brazely" };

export default async function ItemStockPage(props: PageProps<"/inventory/[itemId]">) {
  const ctx = await requireOfficeUser();
  const { itemId } = await props.params;
  if (!isUuid(itemId)) notFound();

  const db = await getDb();
  const item = await getItemStock(db, ctx.orgId, itemId);
  if (!item) notFound();
  const [movements, places] = await Promise.all([
    listMovements(db, ctx.orgId, itemId),
    listStockLocations(db, ctx.orgId),
  ]);

  const manager = can(ctx, "manager");
  const open = places.filter((p) => p.active);
  const balances = item.balances.map((b) => ({
    stockLocationId: b.stockLocationId,
    priceBookItemId: item.id,
    quantity: b.quantity,
  }));
  const total = totalForItem(balances, item.id);
  const placeOptions = open.map((p) => ({ value: p.id, label: p.name }));

  return (
    <>
      <PageHeader
        title={item.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            {item.sku && <span className="font-mono text-ink-soft">{item.sku}</span>}
            {item.stockTracked ? <Badge tone="blue">Stocked</Badge> : <Badge tone="gray">Not stocked</Badge>}
            {item.unitCostCents !== null && (
              <span className="text-ink-soft">{formatMoney(item.unitCostCents, { exact: true })} cost</span>
            )}
          </span>
        }
      />

      {!item.stockTracked && (
        <div className="mb-4 rounded-md bg-warn-pale px-3 py-2 text-sm text-warn">
          This part is not marked as stocked, so nothing comes off a van when it is used. Turn it on in the{" "}
          <Link href={`/price-book/${item.id}/edit`} className="link">
            price book
          </Link>
          .
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-3">
        <Kpi label="On hand, everywhere" value={total} tone={total < 0 ? "red" : "gray"} />
        <Kpi
          label="At cost"
          value={item.unitCostCents === null ? "—" : formatMoney(Math.round(total * item.unitCostCents))}
        />
        <Kpi label="Places holding it" value={item.balances.filter((b) => b.quantity !== 0).length} />
      </div>

      <Card title="Where it is" className="mb-4">
        {item.balances.length === 0 ? (
          <EmptyState title="None recorded anywhere yet">Receive some into a warehouse below.</EmptyState>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>Place</th>
                  <th>Kind</th>
                  <th className="num">On hand</th>
                </tr>
              </thead>
              <tbody>
                {item.balances.map((b) => (
                  <tr key={b.stockLocationId}>
                    <td className="text-ink">{b.stockLocationName}</td>
                    <td className="text-ink-soft">{STOCK_LOCATION_KIND_LABEL[b.kind]}</td>
                    <td className="num">
                      {b.quantity < 0 ? <Badge tone="red">{b.quantity}</Badge> : b.quantity}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      {manager && open.length === 0 && (
        <div className="mb-4 rounded-md bg-brand-pale px-3 py-2 text-sm text-brand-deep">
          There is nowhere to put stock yet.{" "}
          <Link href="/inventory/locations" className="link">
            Add a van or warehouse
          </Link>{" "}
          first.
        </div>
      )}

      {/* A form that can only fail is worse than no form: receiving against a
          part nobody keeps stock of is refused on submit, so do not offer it. */}
      {manager && item.stockTracked && open.length > 0 && (
        <div className="mb-4 grid gap-4 lg:grid-cols-3">
          <Card title="Receive stock">
            <SimpleForm
              action={recordMovement.bind(null, "receipt", item.id)}
              submitLabel="Receive"
              fields={[
                { name: "stockLocationId", label: "Into", type: "select", options: placeOptions },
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

          <Card title="Move it">
            <SimpleForm
              action={recordTransfer.bind(null, item.id)}
              submitLabel="Transfer"
              fields={[
                { name: "fromStockLocationId", label: "From", type: "select", options: placeOptions },
                { name: "toStockLocationId", label: "To", type: "select", options: placeOptions },
                { name: "quantity", label: "How many to move", defaultValue: "1", inputMode: "decimal" },
                { name: "note", label: "Transfer note" },
              ]}
            />
          </Card>

          <Card title="Correct a count">
            <SimpleForm
              action={recordMovement.bind(null, "adjustment", item.id)}
              submitLabel="Adjust"
              fields={[
                { name: "stockLocationId", label: "Where", type: "select", options: placeOptions },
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

      <Card title="History" className="mb-4">
        {movements.length === 0 ? (
          <EmptyState title="Nothing has moved yet" />
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>What happened</th>
                  <th>Place</th>
                  <th className="num">Change</th>
                  <th>Who</th>
                </tr>
              </thead>
              <tbody>
                {movements.map((m) => (
                  <tr key={m.id}>
                    <td className="whitespace-nowrap text-ink-soft">
                      {formatDate(m.createdAt.toISOString().slice(0, 10))}
                    </td>
                    <td>
                      <div className="text-ink">{STOCK_MOVE_REASON_LABEL[m.reason]}</div>
                      {m.note && <div className="text-xs text-ink-faint">{m.note}</div>}
                    </td>
                    <td className="text-ink-soft">{m.stockLocationName}</td>
                    <td className="num">
                      <span className={m.quantity < 0 ? "text-bad" : "text-ok"}>
                        {m.quantity > 0 ? `+${m.quantity}` : m.quantity}
                      </span>
                    </td>
                    <td className="text-ink-soft">{m.byName ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>

      <p>
        <Link href="/inventory" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All stock
        </Link>
      </p>
    </>
  );
}
