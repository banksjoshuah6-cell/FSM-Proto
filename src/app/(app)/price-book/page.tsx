import type { Metadata } from "next";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import Link from "next/link";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { formatMoney } from "@/lib/domain/money";
import { matchPhrases } from "@/lib/domain/pricebook";
import { LINE_KIND_LABEL } from "@/lib/labels";
import { listPriceBook } from "@/lib/queries";
import { addPriceBookItem, deletePriceBookItem } from "./actions";
import { PriceBookForm } from "./price-book-form";

export const metadata: Metadata = { title: "Price book · Brazely" };

export default async function PriceBookPage() {
  const ctx = await requireUser();
  const items = await listPriceBook(await getDb(), ctx.orgId);
  const isAdmin = can(ctx, "admin");

  return (
    <>
      <PageHeader
        title="Price book"
        subtitle="What you charge for the parts, labour and trips you do most often. A technician logs what they used; the price comes from here."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {items.length === 0 ? (
            <EmptyState title="Your price book is empty">
              Add the parts, labour rates and trip charges you bill most often, or import them from a spreadsheet.
              Anything a technician logs that is not in here reaches the office unpriced.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Part or service</th>
                    <th>Type</th>
                    <th>Category</th>
                    <th className="num">Cost</th>
                    <th className="num">Price</th>
                    {isAdmin && <th />}
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <div className="font-medium">
                          {i.name}
                          {i.stockTracked && (
                            <Link href={`/inventory/${i.id}`} className="ml-2 align-middle">
                              <Badge tone="blue">Stocked</Badge>
                            </Link>
                          )}
                        </div>
                        {i.sku && <div className="font-mono text-xs text-ink-soft">{i.sku}</div>}
                        <div className="text-xs text-ink-soft">Matches: {matchPhrases(i).join(", ")}</div>
                        {i.notes && <div className="text-xs text-ink-faint">{i.notes}</div>}
                      </td>
                      <td className="text-ink-soft">{LINE_KIND_LABEL[i.kind]}</td>
                      <td className="text-ink-soft">{i.category ?? "Any"}</td>
                      <td className="num text-ink-soft">
                        {i.unitCostCents === null ? "—" : formatMoney(i.unitCostCents, { exact: true })}
                      </td>
                      <td className="num">
                        {formatMoney(i.lowCents)}–{formatMoney(i.highCents)}
                        <div className="text-xs text-ink-soft">per {i.unit}</div>
                      </td>
                      {isAdmin && (
                        <td>
                          <div className="flex items-center gap-2">
                            <Link href={`/price-book/${i.id}/edit`} className="link text-xs">
                              Edit
                            </Link>
                            <form action={deletePriceBookItem.bind(null, i.id)}>
                              <SubmitButton
                                variant="secondary"
                                className="!px-2 !py-1 text-xs"
                                confirm={`Remove “${i.name}” from the price book? Anything already logged against it keeps the wording but loses the link.`}
                              >
                                Remove
                              </SubmitButton>
                            </form>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
        {isAdmin && (
          <Card title="Add a price">
            <PriceBookForm action={addPriceBookItem} categories={CATEGORY_NAMES} />
          </Card>
        )}
      </div>
    </>
  );
}
