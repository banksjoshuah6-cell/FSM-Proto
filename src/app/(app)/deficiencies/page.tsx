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
import { listDeficiencies } from "@/lib/fsm/queries";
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

  const all = await listDeficiencies(await getDb(), ctx.orgId);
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

                {canAct && isDeficiencyOpen(d.status) && (
                  <div className="mt-3 flex flex-wrap gap-2 border-t border-line pt-3">
                    <form action={raiseWorkOrder.bind(null, d.id)}>
                      <SubmitButton>
                        <Icon name="plus" size={13} /> Raise work order
                      </SubmitButton>
                    </form>
                    {d.status === "open" && (
                      <form action={setDeficiencyStatus.bind(null, d.id, "quoted")}>
                        <SubmitButton variant="secondary">Mark quoted</SubmitButton>
                      </form>
                    )}
                    {d.status === "quoted" && (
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
