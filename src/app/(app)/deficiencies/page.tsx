import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatTimestamp } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import {
  DEFICIENCY_SEVERITY_LABEL,
  DEFICIENCY_SEVERITY_RANK,
  DEFICIENCY_SEVERITY_TONE,
  DEFICIENCY_STATUS_LABEL,
  isDeficiencyOpen,
} from "@/lib/domain/pricing";
import { describePart, minutesToHoursInput } from "@/lib/domain/deficiency-parts";
import { listDeficiencies } from "@/lib/fsm/queries";
import { quoteLinksByDeficiency } from "@/lib/fsm/quotes";
import { quoteFromDeficiency } from "../quotes/actions";
import { raiseWorkOrder, setDeficiencyStatus } from "./actions";

export const metadata: Metadata = { title: "Deficiencies · Brazely" };

const STATUS_TONE: Record<string, "gray" | "blue" | "amber" | "green" | "red"> = {
  open: "amber",
  quoted: "blue",
  approved: "green",
  declined: "gray",
  scheduled: "blue",
  resolved: "green",
  dismissed: "gray",
};

export default async function DeficienciesPage(props: PageProps<"/deficiencies">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const show = typeof sp.show === "string" ? sp.show : "open";

  const db = await getDb();
  const [all, quoteByDeficiency] = await Promise.all([
    listDeficiencies(db, ctx.orgId),
    quoteLinksByDeficiency(db, ctx.orgId),
  ]);
  const rows = (show === "all" ? all : all.filter((d) => isDeficiencyOpen(d.status))).sort(
    (a, b) =>
      DEFICIENCY_SEVERITY_RANK[a.severity] - DEFICIENCY_SEVERITY_RANK[b.severity] ||
      b.reportedAt.getTime() - a.reportedAt.getTime(),
  );
  const canAct = can(ctx, "manager");

  return (
    <>
      <PageHeader
        title="Deficiencies"
        subtitle="What technicians found but didn't fix. Quote it, book it in, or let it go — nothing happens on its own."
        actions={
          <Link href={show === "all" ? "/deficiencies" : "/deficiencies?show=all"} className="btn btn-secondary">
            {show === "all" ? "Open only" : "Show everything"}
          </Link>
        }
      />

      {rows.length === 0 ? (
        <EmptyState title={show === "all" ? "No deficiencies recorded" : "Nothing waiting on you"}>
          Technicians write these up from the job screen when they find something they aren&apos;t fixing that day.
        </EmptyState>
      ) : (
        <ul className="space-y-3">
          {rows.map((d) => (
            <li key={d.id}>
              <Card>
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <Badge tone={DEFICIENCY_SEVERITY_TONE[d.severity]}>{DEFICIENCY_SEVERITY_LABEL[d.severity]}</Badge>
                      <Badge tone={STATUS_TONE[d.status]}>{DEFICIENCY_STATUS_LABEL[d.status]}</Badge>
                      <h2 className="text-sm font-semibold text-ink">{d.title}</h2>
                    </div>
                    <p className="mt-1 text-xs text-ink-soft">
                      {d.customerName ?? "In-house"}
                      {d.siteName && ` · ${d.siteName}`}
                      {d.assetName && ` · ${d.assetName}`}
                    </p>
                    <p className="text-xs text-ink-faint">
                      {d.reportedByName ?? "A technician"} · {formatTimestamp(d.reportedAt)}
                      {d.workOrderNumber && (
                        <>
                          {" · "}
                          <Link href={`/work-orders/${d.workOrderId}`} className="link">
                            {d.workOrderNumber}
                          </Link>
                        </>
                      )}
                    </p>
                    {d.detail && <p className="mt-2 whitespace-pre-wrap text-sm text-ink-soft">{d.detail}</p>}
                    {d.partsNeeded && (
                      <p className="mt-1 text-xs text-ink-soft">
                        <span className="font-semibold text-ink">Parts needed: </span>
                        {d.partsNeeded}
                      </p>
                    )}
                  </div>
                  {d.estimateCents != null && (
                    <div className="shrink-0 text-right">
                      <div className="text-[11px] text-ink-soft">Rough cost</div>
                      <div className="font-mono text-lg tabular-nums text-ink">{formatMoney(d.estimateCents)}</div>
                    </div>
                  )}
                </div>

                {(d.proposedParts.length > 0 || d.estimatedLaborMinutes !== null) && (
                  <div className="mt-3 border-t border-line pt-3">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">
                      What the technician priced up
                    </p>
                    <ul className="mt-1 space-y-0.5">
                      {d.proposedParts.map((part, index) => (
                        <li key={index} className="text-sm text-ink-soft">
                          {part.quantity > 1 && `${part.quantity} x `}
                          {describePart(part)}
                          {part.unitCostCents > 0 && ` — ${formatMoney(part.unitCostCents, { exact: true })}`}
                        </li>
                      ))}
                      {d.estimatedLaborMinutes !== null && d.estimatedLaborMinutes > 0 && (
                        <li className="text-sm text-ink-soft">
                          About {minutesToHoursInput(d.estimatedLaborMinutes)} h of labour
                        </li>
                      )}
                    </ul>
                  </div>
                )}

                {quoteByDeficiency.get(d.id) && (
                  <p className="mt-3 border-t border-line pt-3 text-xs text-ink-soft">
                    Quoted as{" "}
                    <Link href={`/quotes/${quoteByDeficiency.get(d.id)!.id}`} className="link">
                      {quoteByDeficiency.get(d.id)!.number}
                    </Link>
                    .
                  </p>
                )}

                {canAct && isDeficiencyOpen(d.status) && (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
                    <form action={raiseWorkOrder.bind(null, d.id)}>
                      <SubmitButton>
                        <Icon name="plus" size={13} /> Raise work order
                      </SubmitButton>
                    </form>
                    {d.status === "open" && (
                      // Builds a real quote from what the technician wrote,
                      // rather than only moving a label: the estimate they put
                      // on it becomes the first line, ready to be repriced.
                      <form action={quoteFromDeficiency.bind(null, d.id)}>
                        <SubmitButton variant="secondary">
                          <Icon name="file" size={13} /> Quote this
                        </SubmitButton>
                      </form>
                    )}
                    {d.status === "quoted" && (
                      // Still here for work quoted over the phone, where there
                      // is no document in the app to record the answer against.
                      // A quote raised here syncs these two statuses itself.
                      <>
                        <form action={setDeficiencyStatus.bind(null, d.id, "approved")}>
                          <SubmitButton variant="secondary">Customer approved</SubmitButton>
                        </form>
                        <form action={setDeficiencyStatus.bind(null, d.id, "declined")}>
                          <SubmitButton variant="secondary">Customer declined</SubmitButton>
                        </form>
                      </>
                    )}
                    <form action={setDeficiencyStatus.bind(null, d.id, "dismissed")}>
                      <SubmitButton variant="danger" confirm={`Dismiss “${d.title}”?`}>
                        Dismiss
                      </SubmitButton>
                    </form>
                  </div>
                )}

                {d.resolvedWorkOrderId && (
                  <p className="mt-3 border-t border-line pt-3 text-xs text-ink-soft">
                    Booked in as{" "}
                    <Link href={`/work-orders/${d.resolvedWorkOrderId}`} className="link">
                      a work order
                    </Link>
                    .
                  </p>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {all.length}.
      </p>
    </>
  );
}
