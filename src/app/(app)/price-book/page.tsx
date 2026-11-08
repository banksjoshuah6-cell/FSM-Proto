import type { Metadata } from "next";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { formatMoney } from "@/lib/domain/money";
import { matchPhrases } from "@/lib/domain/pricebook";
import { LINE_KIND_LABEL } from "@/lib/labels";
import { listPriceBook } from "@/lib/queries";
import { addPriceBookItem, deletePriceBookItem, recheckOpenQuotes } from "./actions";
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
        subtitle="Fair price ranges that quote lines are checked against. A line matches when its type fits and its description contains the name or a keyword."
        actions={
          isAdmin && (
            <form action={recheckOpenQuotes}>
              <SubmitButton variant="secondary" pendingText="Checking…">
                Re-check open quotes
              </SubmitButton>
            </form>
          )
        }
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {items.length === 0 ? (
            <EmptyState title="Your price book is empty">
              Add fair ranges for the parts, labor rates, and trip charges you see most often, or import them from a spreadsheet. Quote lines without a match
              aren&apos;t checked.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Part or service</th>
                    <th>Type</th>
                    <th>Category</th>
                    <th className="num">Fair range</th>
                    {isAdmin && <th />}
                  </tr>
                </thead>
                <tbody>
                  {items.map((i) => (
                    <tr key={i.id}>
                      <td>
                        <div className="font-medium">{i.name}</div>
                        <div className="text-xs text-ink-soft">Matches: {matchPhrases(i).join(", ")}</div>
                        {i.notes && <div className="text-xs text-ink-faint">{i.notes}</div>}
                      </td>
                      <td className="text-ink-soft">{LINE_KIND_LABEL[i.kind]}</td>
                      <td className="text-ink-soft">{i.category ?? "Any"}</td>
                      <td className="num">
                        {formatMoney(i.lowCents)}–{formatMoney(i.highCents)}
                        <div className="text-xs text-ink-soft">per {i.unit}</div>
                      </td>
                      {isAdmin && (
                        <td>
                          <form action={deletePriceBookItem.bind(null, i.id)}>
                            <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs" confirm={`Remove “${i.name}” from the price book?`}>
                              Remove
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
        </div>
        {isAdmin && (
          <Card title="Add a fair price">
            <PriceBookForm action={addPriceBookItem} categories={CATEGORY_NAMES} />
          </Card>
        )}
      </div>
    </>
  );
}
