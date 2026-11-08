import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import type { SavingsType } from "@/db/schema";
import { can, requireUser } from "@/lib/dal";
import { formatDate, todayIso, yearOf } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { SAVINGS_TYPE_LABEL } from "@/lib/labels";
import { sumCents } from "@/lib/portfolio";
import { getOrganization, listAssetOptions, listSavings } from "@/lib/queries";
import { addSavingsEntry, deleteSavingsEntry } from "./actions";
import { SavingsForm } from "./savings-form";

export const metadata: Metadata = { title: "Savings ledger · Brazely" };

export default async function SavingsPage() {
  const ctx = await requireUser();
  const db = await getDb();
  const asOf = todayIso();
  const [entries, org, assets] = await Promise.all([listSavings(db, ctx.orgId), getOrganization(db, ctx.orgId), listAssetOptions(db, ctx.orgId)]);
  const year = yearOf(asOf);
  const ytd = entries.filter((e) => yearOf(e.entry.occurredOn) === year);
  const ytdTotal = sumCents(ytd, (e) => e.entry.amountCents);
  const cost = org?.subscriptionCostCents ?? 0;

  return (
    <>
      <PageHeader title="Savings ledger" subtitle="Every dollar Brazely has verifiably found, with who logged it and why." />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label={`Verified savings ${year}`} value={formatMoney(ytdTotal)} sub={`${ytd.length} entries`} tone="green" />
        <Kpi label="All-time savings" value={formatMoney(sumCents(entries, (e) => e.entry.amountCents))} sub={`${entries.length} entries`} />
        <Kpi label="Annual Brazely subscription" value={cost ? formatMoney(cost) : "Not set"} sub={cost ? "from Settings" : "Set it in Settings to see ROI"} />
        <Kpi label="Return on subscription" value={cost ? `${(ytdTotal / cost).toFixed(1)}×` : "—"} sub={`${year} savings ÷ subscription`} tone="blue" />
      </div>

      <div className="mb-6 grid grid-cols-2 gap-3 lg:grid-cols-5">
        {(Object.keys(SAVINGS_TYPE_LABEL) as SavingsType[]).map((t) => (
          <div key={t} className="card">
            <div className="text-xs text-ink-soft">{SAVINGS_TYPE_LABEL[t]}</div>
            <div className="mt-1 font-semibold">{formatMoney(sumCents(ytd.filter((e) => e.entry.type === t), (e) => e.entry.amountCents))}</div>
          </div>
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-3">
        <div className="lg:col-span-2">
          {entries.length === 0 ? (
            <EmptyState title="Nothing logged yet">
              Savings are added automatically when a challenged quote comes back lower or a warranty claim pays out. You can also log them by hand.
            </EmptyState>
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Type</th>
                    <th>Details</th>
                    <th className="num">Amount</th>
                    {can(ctx, "admin") && <th />}
                  </tr>
                </thead>
                <tbody>
                  {entries.map(({ entry, assetName, createdByName }) => (
                    <tr key={entry.id}>
                      <td className="whitespace-nowrap text-ink-soft">{formatDate(entry.occurredOn)}</td>
                      <td>
                        <Badge tone="green">{SAVINGS_TYPE_LABEL[entry.type]}</Badge>
                      </td>
                      <td className="text-sm">
                        {entry.note}
                        <div className="text-xs text-ink-soft">
                          {entry.recordId ? (
                            <Link href={`/records/${entry.recordId}`} className="link">
                              {assetName ?? "View record"}
                            </Link>
                          ) : (
                            assetName
                          )}
                          {createdByName && ` · logged by ${createdByName}`}
                        </div>
                      </td>
                      <td className="num font-semibold text-ok">+{formatMoney(entry.amountCents, { exact: true })}</td>
                      {can(ctx, "admin") && (
                        <td>
                          <form action={deleteSavingsEntry.bind(null, entry.id)}>
                            <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs" confirm="Remove this entry from the ledger?">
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
        {can(ctx, "manager") && (
          <Card title="Log savings by hand">
            <SavingsForm action={addSavingsEntry} assets={assets} today={asOf} />
          </Card>
        )}
      </div>
    </>
  );
}
