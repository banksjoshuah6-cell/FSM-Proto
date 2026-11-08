import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Badge, Card, EmptyState, HealthBadge, Notice, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { ageYears, formatDate, isoDateOf, todayIso } from "@/lib/domain/dates";
import { replacementEstimate, usefulLife } from "@/lib/domain/health";
import { formatMoney } from "@/lib/domain/money";
import { VISIT_OUTCOME_LABEL } from "@/lib/domain/visits";
import { isTermActive, termKeywords } from "@/lib/domain/warranty";
import { getAssetDetail } from "@/lib/fsm/assets";
import { isUuid } from "@/lib/validation";
import { addWarrantyTerm, archiveAsset, deleteWarrantyTerm } from "../actions";
import { WarrantyTermForm } from "./warranty-form";

export const metadata: Metadata = { title: "Equipment · Brazely" };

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
  const asset = await getAssetDetail(db, ctx.orgId, id, asOf);
  if (!asset) notFound();

  const canEdit = can(ctx, "manager");
  const replacement = replacementEstimate(asset);
  const life = usefulLife(asset);
  const age = asset.installDate ? ageYears(asset.installDate, asOf) : null;

  // The case for replacing rather than repairing, stated in the customer's
  // terms: what they have already spent against what a new one costs. This is
  // the argument a quote for a replacement is built on, so it is worded to be
  // repeated out loud rather than read off a dashboard.
  let guidance: { tone: "green" | "amber" | "red"; text: string } | null = null;
  if (replacement && asset.billedCents > 0) {
    const ratio = asset.billedCents / replacement;
    if (asset.health.label === "Replacement candidate" && ratio > 0.5) {
      guidance = {
        tone: "red",
        text: `Worth quoting a replacement. They have spent ${formatMoney(asset.billedCents)} with you on this unit — ${Math.round(ratio * 100)}% of the ${formatMoney(replacement)} a new one costs — and it scores ${asset.health.score}/100.`,
      };
    } else if (ratio > 0.5) {
      guidance = {
        tone: "amber",
        text: `Repairs are mounting: ${formatMoney(asset.billedCents)} spent against a ${formatMoney(replacement)} replacement. Worth raising with the customer before the next failure.`,
      };
    }
  }

  return (
    <>
      <PageHeader
        title={asset.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <HealthBadge {...asset.health} />
            <Badge tone={asset.warranty.tone}>{asset.warranty.label}</Badge>
            <span>
              {asset.customerName ?? "In-house"}
              {asset.locationName && ` · ${asset.locationName}`}
            </span>
          </span>
        }
        actions={
          canEdit && (
            <>
              <Link href={`/work-orders/new?assetId=${asset.id}`} className="btn btn-primary">
                <Icon name="plus" size={14} /> Raise a job
              </Link>
              <Link href={`/assets/${asset.id}/edit`} className="btn btn-secondary">
                Edit
              </Link>
            </>
          )
        }
      />

      {guidance && (
        <div className="mb-4">
          <Notice tone={guidance.tone}>{guidance.text}</Notice>
        </div>
      )}

      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Fact label="Make and model" value={[asset.manufacturer, asset.model].filter(Boolean).join(" ") || "—"} />
        <Fact label="Serial" value={asset.serial || "—"} />
        <Fact
          label="Age"
          value={age === null ? "Unknown" : `${age.toFixed(1)} of ~${life} years`}
        />
        <Fact label="Billed to date" value={asset.billedCents ? formatMoney(asset.billedCents) : "—"} />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Condition">
          <p className="text-sm text-ink-soft">
            {asset.health.score}/100. {asset.health.reasons.length === 0 && "Nothing against it."}
          </p>
          {asset.health.reasons.length > 0 && (
            <ul className="mt-2 space-y-1 text-sm">
              {asset.health.reasons.map((r) => (
                <li key={r} className="flex items-start gap-2">
                  <Icon name="alert" size={14} className="mt-0.5 shrink-0 text-warn" />
                  {r}
                </li>
              ))}
            </ul>
          )}
          {replacement && (
            <p className="mt-3 text-xs text-ink-soft">
              A like-for-like replacement is about {formatMoney(replacement)}.
            </p>
          )}
        </Card>

        <Card title="Warranty coverage">
          {asset.terms.length === 0 ? (
            <p className="text-sm text-ink-soft">
              Nothing on file. Worth checking before you quote a repair the manufacturer would cover.
            </p>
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
                          {t.coversAll ? "All parts and labour" : `Covers: ${termKeywords(t).join(", ")}`}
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
                          <SubmitButton
                            variant="secondary"
                            className="!px-2 !py-1 text-xs"
                            confirm={`Remove the ${t.component} warranty?`}
                          >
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

        <Card title="What we have done here" className="lg:col-span-2">
          {asset.history.length === 0 ? (
            <EmptyState title="No completed visits yet">
              Work shows up here once a technician finishes a job on this unit.
            </EmptyState>
          ) : (
            <ul className="divide-y divide-line">
              {asset.history.map((h) => (
                <li key={h.visitId} className="py-3 first:pt-0 last:pb-0">
                  <div className="flex flex-wrap items-baseline justify-between gap-2">
                    <Link href={`/work-orders/${h.workOrderId}`} className="link text-sm font-semibold">
                      {h.number} — {h.title}
                    </Link>
                    <span className="text-xs text-ink-soft">
                      {h.completedAt ? formatDate(isoDateOf(h.completedAt)) : "—"}
                      {h.technicianName && ` · ${h.technicianName}`}
                      {h.outcome && ` · ${VISIT_OUTCOME_LABEL[h.outcome as keyof typeof VISIT_OUTCOME_LABEL] ?? h.outcome}`}
                    </span>
                  </div>
                  {h.workPerformed && <p className="mt-1 whitespace-pre-wrap text-sm text-ink-soft">{h.workPerformed}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>

      {asset.notes && (
        <Card title="Notes" className="mt-4">
          <p className="whitespace-pre-line text-sm">{asset.notes}</p>
        </Card>
      )}

      {canEdit && (
        <form action={archiveAsset.bind(null, asset.id)} className="mt-6">
          <SubmitButton variant="danger" confirm={`Archive ${asset.name}? It will be hidden from lists.`}>
            Archive equipment
          </SubmitButton>
        </form>
      )}
    </>
  );
}
