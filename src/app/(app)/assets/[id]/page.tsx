import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Badge, Card, HealthBadge, Notice, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { replacementEstimate } from "@/lib/domain/capital";
import { ageYears, formatDate, todayIso } from "@/lib/domain/dates";
import { usefulLife } from "@/lib/domain/health";
import { formatMoney } from "@/lib/domain/money";
import { isTermActive, termKeywords } from "@/lib/domain/warranty";
import { repairSpendCents, sumCents } from "@/lib/portfolio";
import { getAsset, loadRecords } from "@/lib/queries";
import { isUuid } from "@/lib/validation";
import { RecordStatusBadge } from "../../records/record-badges";
import { addWarrantyTerm, archiveAsset, deleteWarrantyTerm } from "../actions";
import { WarrantyTermForm } from "./warranty-form";

export const metadata: Metadata = { title: "Asset · Brazely" };

function Fact({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="card">
      <div className="text-xs text-ink-soft">{label}</div>
      <div className="mt-1 font-semibold">{value}</div>
    </div>
  );
}

export default async function AssetPage(props: PageProps<"/assets/[id]">) {
  const ctx = await requireUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();
  const db = await getDb();
  const asOf = todayIso();
  const [asset, records] = await Promise.all([getAsset(db, ctx.orgId, id, asOf), loadRecords(db, ctx.orgId, { assetId: id })]);
  if (!asset) notFound();

  const canEdit = can(ctx, "manager");
  const spend = repairSpendCents(asset);
  const replacement = replacementEstimate(asset);
  const openQuoteCents = sumCents(
    records.filter((r) => r.record.kind === "quote" && r.record.status === "pending"),
    (r) => r.record.totalCents,
  );
  const life = usefulLife(asset);

  // Repair-or-replace guidance: how much this asset has cost plus what's being asked for now,
  // against what a replacement would cost.
  let guidance: { tone: "green" | "amber" | "red"; text: string } | null = null;
  if (replacement && openQuoteCents > 0) {
    const ratio = (spend + openQuoteCents) / replacement;
    if (asset.health.label === "Replacement candidate" && ratio > 0.5)
      guidance = {
        tone: "red",
        text: `Replace rather than repair: repairs to date plus open quotes come to ${Math.round(ratio * 100)}% of a ${formatMoney(replacement)} replacement, and the asset scores ${asset.health.score}/100.`,
      };
    else if (ratio > 0.5)
      guidance = {
        tone: "amber",
        text: `Weigh replacement: repairs to date plus open quotes come to ${Math.round(ratio * 100)}% of a ${formatMoney(replacement)} replacement.`,
      };
    else
      guidance = {
        tone: "green",
        text: `Repair is reasonable: repairs to date plus open quotes are ${Math.round(ratio * 100)}% of replacement cost.`,
      };
  }

  return (
    <>
      <Link href="/assets" className="mb-4 inline-flex items-center gap-1.5 text-sm text-ink-soft hover:text-ink">
        <Icon name="back" size={14} /> All assets
      </Link>
      <PageHeader
        title={asset.name}
        subtitle={[asset.locationName, asset.category, [asset.manufacturer, asset.model].filter(Boolean).join(" "), asset.serial && `Serial ${asset.serial}`]
          .filter(Boolean)
          .join(" · ")}
        actions={
          canEdit && (
            <>
              <Link href={`/records/new?assetId=${asset.id}&kind=quote`} className="btn btn-primary">
                <Icon name="plus" size={14} /> Add quote
              </Link>
              <Link href={`/records/new?assetId=${asset.id}&kind=invoice`} className="btn btn-secondary">
                Add invoice
              </Link>
              <Link href={`/assets/${asset.id}/edit`} className="btn btn-secondary">
                Edit
              </Link>
            </>
          )
        }
      />

      <div className="mb-4 flex flex-wrap items-center gap-2">
        <HealthBadge {...asset.health} />
        <Badge tone={asset.warranty.tone}>
          Warranty: {asset.warranty.label}
          {asset.warranty.latestExpiry && ` · ${formatDate(asset.warranty.latestExpiry)}`}
        </Badge>
      </div>

      {guidance && (
        <div className="mb-4">
          <Notice tone={guidance.tone}>{guidance.text}</Notice>
        </div>
      )}

      <div className="mb-4 grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Fact
          label="Installed"
          value={asset.installDate ? `${formatDate(asset.installDate)} (${ageYears(asset.installDate, asOf).toFixed(1)} yrs of ~${life})` : "Unknown"}
        />
        <Fact label="Current value" value={formatMoney(asset.currentValueCents)} />
        <Fact
          label="Replacement estimate"
          value={
            asset.replacementLowCents || asset.replacementHighCents
              ? `${formatMoney(asset.replacementLowCents)} – ${formatMoney(asset.replacementHighCents)}`
              : "Not set"
          }
        />
        <Fact label="Repairs invoiced to date" value={`${formatMoney(spend)}${replacement ? ` (${Math.round((spend / replacement) * 100)}% of replacement)` : ""}`} />
      </div>

      {asset.health.reasons.length > 0 && (
        <Card title="What's affecting the health score" className="mb-4">
          <div className="flex flex-wrap gap-2">
            {asset.health.reasons.map((r) => (
              <Badge key={r} tone="amber">
                {r}
              </Badge>
            ))}
          </div>
        </Card>
      )}

      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="Quotes and invoices" className="lg:col-span-3">
          {records.length === 0 ? (
            <p className="text-sm text-ink-soft">No quotes or invoices recorded for this asset yet.</p>
          ) : (
            <ul className="divide-y divide-line">
              {records.map(({ record, audit, coveredBy }) => (
                <li key={record.id}>
                  <Link href={`/records/${record.id}`} className="-mx-2 flex items-start justify-between gap-3 rounded-md px-2 py-3 hover:bg-paper">
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-2">
                        <RecordStatusBadge kind={record.kind} status={record.status} />
                        <span className="font-semibold">{record.vendorName}</span>
                        {record.kind === "quote" && audit.overCents > 0 && <Badge tone="red">{audit.overPct}% above fair price</Badge>}
                        {coveredBy.length > 0 && record.warrantyClaim === "none" && <Badge tone="amber">Possible warranty</Badge>}
                      </span>
                      <span className="mt-1 block text-xs text-ink-soft">
                        {record.description || "No description"} · {formatDate(record.issuedOn)}
                      </span>
                    </span>
                    <span className="num font-semibold">{formatMoney(record.totalCents)}</span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Warranty coverage" className="lg:col-span-2">
          {asset.terms.length === 0 ? (
            <p className="text-sm text-ink-soft">No warranty terms on file.</p>
          ) : (
            <ul className="space-y-2">
              {asset.terms.map((t) => {
                const active = isTermActive(t, asOf);
                return (
                  <li key={t.id} className="rounded-md border border-line p-3">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-sm font-semibold">{t.component}</div>
                        <div className="text-xs text-ink-soft">
                          {t.coversAll ? "All parts & labor" : `Covers: ${termKeywords(t).join(", ")}`}
                        </div>
                      </div>
                      <Badge tone={active ? "green" : "red"}>{active ? "Active" : "Expired"}</Badge>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs text-ink-soft">
                      <span>
                        {t.startsOn ? `${formatDate(t.startsOn)} – ` : "Until "}
                        {formatDate(t.expiresOn)}
                      </span>
                      {canEdit && (
                        <form action={deleteWarrantyTerm.bind(null, t.id)}>
                          <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs" confirm={`Remove the ${t.component} warranty?`}>
                            Remove
                          </SubmitButton>
                        </form>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {canEdit && <WarrantyTermForm action={addWarrantyTerm.bind(null, asset.id)} />}
        </Card>
      </div>

      {asset.notes && (
        <Card title="Notes" className="mt-4">
          <p className="whitespace-pre-line text-sm">{asset.notes}</p>
        </Card>
      )}

      {canEdit && (
        <form action={archiveAsset.bind(null, asset.id)} className="mt-6">
          <SubmitButton variant="danger" confirm={`Archive ${asset.name}? It will be hidden from lists and totals.`}>
            Archive asset
          </SubmitButton>
        </form>
      )}
    </>
  );
}
