import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { cx, TONE_CHIP } from "@/components/ui";
import { getFieldContext } from "@/lib/dal";
import { formatDate, isoDateOf } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { formatDuration, minutesToLabel } from "@/lib/domain/schedule";
import { VISIT_STATUS_LABEL, VISIT_STATUS_TONE } from "@/lib/domain/visits";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { EquipmentPicker } from "@/components/field/equipment-picker";
import {
  getFieldVisit,
  listFieldPriceBook,
  listSiteEquipment,
  loadVisitWork,
  recentAssetHistory,
} from "@/lib/fsm/field";
import { JobWorkspace } from "@/components/field/job-workspace";
import { loadWorkOrderTimeline } from "@/lib/fsm/timeline";
import { visibleTo } from "@/lib/domain/timeline";
import { isUuid } from "@/lib/validation";

export const metadata: Metadata = { title: "Job · Brazely Field" };

export default async function JobPage(props: PageProps<"/field/jobs/[visitId]">) {
  const { ctx, technician } = await getFieldContext();
  const { visitId } = await props.params;
  if (!technician || !isUuid(visitId)) notFound();

  const db = await getDb();
  const visit = await getFieldVisit(db, ctx.orgId, technician.id, visitId);
  if (!visit) notFound();

  // Parked by dispatch. It is hidden from the list, and a bookmark must not be
  // a way round that: nothing can be recorded against it until it is released.
  if (visit.heldAt) {
    return (
      <>
        <p className="mb-2">
          <Link href="/field" className="inline-flex items-center gap-1 text-sm text-ink-soft">
            <Icon name="back" size={14} /> Today
          </Link>
        </p>
        <div className="card mt-6 text-center">
          <h1 className="text-lg font-semibold tracking-tight text-ink">This job is on hold</h1>
          <p className="mt-2 text-sm text-ink-soft">
            Dispatch has taken it off your queue for now. It will come back when it is ready to go again.
          </p>
        </div>
      </>
    );
  }

  const [work, history, priceBook, fullTimeline, siteEquipment] = await Promise.all([
    loadVisitWork(db, ctx.orgId, visit.id),
    visit.assetId ? recentAssetHistory(db, ctx.orgId, visit.assetId, visit.id) : Promise.resolve([]),
    listFieldPriceBook(db, ctx.orgId),
    loadWorkOrderTimeline(db, ctx.orgId, visit.workOrderId),
    visit.locationId ? listSiteEquipment(db, ctx.orgId, visit.locationId) : Promise.resolve([]),
  ]);
  // Filtered on the server: a comment the office marked internal never reaches
  // the phone at all, rather than being sent and then hidden in the markup.
  // Notes are no longer a section of their own, so any that exist belong in the
  // thread with everything else rather than being hidden from the technician.
  const timeline = visibleTo(fullTimeline, "technician");

  return (
    <>
      <p className="mb-2">
        <Link href="/field" className="inline-flex items-center gap-1 text-sm text-ink-soft">
          <Icon name="back" size={14} /> Today
        </Link>
      </p>

      <header className="mb-4">
        <div className="flex items-start justify-between gap-2">
          <h1 className="text-xl font-semibold tracking-tight text-ink">{visit.customerName ?? "In-house"}</h1>
          <span className={cx("shrink-0 rounded px-2 py-0.5 text-[11px] font-medium", TONE_CHIP[VISIT_STATUS_TONE[visit.status]])}>
            {VISIT_STATUS_LABEL[visit.status]}
          </span>
        </div>
        <p className="text-sm text-ink-soft">{visit.siteName}</p>
        <p className="mt-1 text-xs text-ink-faint">
          {visit.number} · {visit.scheduledDate && formatDate(visit.scheduledDate)}
          {visit.startMinute !== null && ` at ${minutesToLabel(visit.startMinute)}`} · {formatDuration(visit.durationMinutes)}
        </p>
      </header>

      {/* One continuous scroll rather than tabs: tab state is one more thing to
          lose when the app is reopened on a cold start with no signal. */}
      <Section title="The job">
        <p className="text-sm font-medium text-ink">{visit.title}</p>
        {visit.reportedProblem && <p className="mt-1 whitespace-pre-wrap text-sm text-ink-soft">{visit.reportedProblem}</p>}
        <dl className="mt-3 space-y-1.5 text-sm">
          {visit.siteAddress && (
            <Row label="Address">
              <a href={`https://maps.google.com/?q=${encodeURIComponent(visit.siteAddress)}`} className="text-brand-deep underline">
                {visit.siteAddress}
              </a>
            </Row>
          )}
          {visit.siteContactPhone && (
            <Row label="Contact">
              <a href={`tel:${visit.siteContactPhone}`} className="text-brand-deep underline">
                {visit.siteContactName || visit.siteContactPhone}
              </a>
            </Row>
          )}
          {visit.poNumber && <Row label="PO">{visit.poNumber}</Row>}
          {visit.nteCents != null && <Row label="Not to exceed">{formatMoney(visit.nteCents)}</Row>}
        </dl>
        {visit.siteAccessNotes && (
          <p className="mt-3 rounded-md bg-warn-pale px-3 py-2 text-xs text-warn">
            <span className="font-semibold">Access: </span>
            {visit.siteAccessNotes}
          </p>
        )}
      </Section>

      {/* Always shown, even with nothing on it: a job with the wrong machine
          on it and a job with none both need the same fix. */}
      <Section title="Equipment">
        <EquipmentPicker
          visitId={visit.id}
          locationId={visit.locationId}
          current={
            visit.assetId
              ? {
                  id: visit.assetId,
                  name: visit.assetName ?? "",
                  category: visit.assetCategory,
                  manufacturer: visit.assetManufacturer,
                  model: visit.assetModel,
                  serial: visit.assetSerial,
                }
              : null
          }
          siteEquipment={siteEquipment}
          categories={CATEGORY_NAMES}
        />
          {history.length > 0 && (
            <>
              <p className="mt-3 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
                Last time we were here
              </p>
              <ul className="mt-1 space-y-1.5 text-xs text-ink-soft">
                {history.map((h) => (
                  <li key={h.id}>
                    {h.completedAt ? formatDate(isoDateOf(h.completedAt)) : "—"} · {h.number}
                    {h.technicianName && ` · ${h.technicianName}`}
                    <span className="block text-ink-faint">{h.workPerformed || h.title}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
      </Section>

      <JobWorkspace
        visitId={visit.id}
        status={visit.status}
        workPerformed={visit.workPerformed}
        work={{
          timeEntries: work.timeEntries,
          parts: work.parts,
          deficiencies: work.deficiencies,
        }}
        priceBook={priceBook}
        timeline={timeline}
      />

      {work.photos.length > 0 && (
        <Section title="Photos">
          <ul className="grid grid-cols-3 gap-2">
            {work.photos.map((p) => (
              <li key={p.id} className="overflow-hidden rounded-md border border-line bg-paper">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img src={`/api/files/${p.id}`} alt={p.label || "Job photo"} className="aspect-square w-full object-cover" />
              </li>
            ))}
          </ul>
        </Section>
      )}

    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="card mb-3">
      <h2 className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-ink-soft">{title}</h2>
      {children}
    </section>
  );
}

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-ink-soft">{label}</dt>
      <dd className="min-w-0 flex-1 text-right text-ink">{children}</dd>
    </div>
  );
}
