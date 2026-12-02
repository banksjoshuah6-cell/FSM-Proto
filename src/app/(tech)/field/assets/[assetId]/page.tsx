import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { AssetWriteUp } from "@/components/field/asset-writeup";
import { Icon } from "@/components/icons";
import { cx, TONE_CHIP } from "@/components/ui";
import { getFieldContext } from "@/lib/dal";
import { formatDate, isoDateOf } from "@/lib/domain/dates";
import {
  DEFICIENCY_SEVERITY_LABEL,
  DEFICIENCY_SEVERITY_TONE,
  DEFICIENCY_STATUS_LABEL,
  isDeficiencyOpen,
} from "@/lib/domain/pricing";
import type { DeficiencySeverity, DeficiencyStatus } from "@/db/schema";
import { getFieldAsset, recentAssetHistory } from "@/lib/fsm/field";
import { isUuid } from "@/lib/validation";

export const metadata: Metadata = { title: "Equipment · Brazely Field" };

export default async function FieldAssetPage(props: PageProps<"/field/assets/[assetId]">) {
  const { ctx, technician } = await getFieldContext();
  const { assetId } = await props.params;
  if (!technician || !isUuid(assetId)) notFound();
  const sp = await props.searchParams;
  // A write-up has to belong to a visit, so the form only appears when the
  // technician arrived here from one.
  const visitId = typeof sp.visit === "string" && isUuid(sp.visit) ? sp.visit : null;

  const db = await getDb();
  const asset = await getFieldAsset(db, ctx.orgId, assetId);
  if (!asset) notFound();
  const history = await recentAssetHistory(db, ctx.orgId, assetId, null, 5);

  const open = asset.deficiencies.filter((d) => isDeficiencyOpen(d.status as DeficiencyStatus));
  const closed = asset.deficiencies.filter((d) => !isDeficiencyOpen(d.status as DeficiencyStatus));

  return (
    <>
      <p className="mb-2">
        <Link
          href={asset.locationId ? `/field/sites/${asset.locationId}${visitId ? `?visit=${visitId}` : ""}` : "/field"}
          className="inline-flex items-center gap-1 text-sm text-ink-soft"
        >
          <Icon name="back" size={14} /> {asset.siteName ?? "Today"}
        </Link>
      </p>

      <h1 className="text-lg font-semibold tracking-tight text-ink">{asset.name}</h1>
      <p className="text-xs text-ink-soft">
        {[asset.category, asset.manufacturer, asset.model].filter(Boolean).join(" · ")}
      </p>
      {asset.serial && <p className="text-xs text-ink-faint">Serial {asset.serial}</p>}
      {asset.notes && <p className="mt-2 text-sm text-ink-soft">{asset.notes}</p>}

      <section className="card mb-3 mt-4">
        <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
          Written up {open.length > 0 && `· ${open.length} open`}
        </h2>
        {asset.deficiencies.length === 0 ? (
          <p className="text-sm text-ink-soft">Nothing has been written up against this one.</p>
        ) : (
          <ul className="space-y-2">
            {[...open, ...closed].map((d) => (
              <li key={d.id} className={cx("rounded-md border border-line p-2", !isDeficiencyOpen(d.status as DeficiencyStatus) && "opacity-60")}>
                <div className="flex items-start justify-between gap-2">
                  <span className="text-sm font-medium text-ink">{d.title}</span>
                  <span className={cx("chip shrink-0", TONE_CHIP[DEFICIENCY_SEVERITY_TONE[d.severity as DeficiencySeverity]])}>
                    {DEFICIENCY_SEVERITY_LABEL[d.severity as DeficiencySeverity]}
                  </span>
                </div>
                {d.detail && <p className="mt-1 text-xs text-ink-soft">{d.detail}</p>}
                <p className="mt-1 text-xs text-ink-faint">
                  {DEFICIENCY_STATUS_LABEL[d.status as DeficiencyStatus]} ·{" "}
                  {formatDate(isoDateOf(d.reportedAt))}
                  {d.reportedByName && ` · ${d.reportedByName}`}
                </p>
              </li>
            ))}
          </ul>
        )}
      </section>

      {visitId && (
        <section className="card mb-3">
          <AssetWriteUp visitId={visitId} assetId={asset.id} />
        </section>
      )}

      {history.length > 0 && (
        <section className="card mb-3">
          <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Been out to this before</h2>
          <ul className="space-y-1.5 text-xs text-ink-soft">
            {history.map((h) => (
              <li key={h.id}>
                {h.completedAt ? formatDate(isoDateOf(h.completedAt)) : "—"} · {h.number}
                {h.technicianName && ` · ${h.technicianName}`}
                {h.workPerformed && <span className="block text-ink-faint">{h.workPerformed}</span>}
              </li>
            ))}
          </ul>
        </section>
      )}
    </>
  );
}
