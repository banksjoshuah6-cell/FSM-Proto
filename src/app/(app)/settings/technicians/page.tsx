import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatDuration, minutesToLabel, minutesToTimeInput } from "@/lib/domain/schedule";
import { listLinkableUsers, listSitePickerOptions, listTechnicians, listTrades } from "@/lib/fsm/queries";
import { TECHNICIAN_LEVEL_LABEL } from "@/lib/labels";
import { isUuid } from "@/lib/validation";
import { addTrade, deleteTrade, saveTechnician, setTechnicianActive } from "./actions";
import { TechnicianForm } from "./technician-form";

export const metadata: Metadata = { title: "Technicians · Brazely" };

export default async function TechniciansPage(props: PageProps<"/settings/technicians">) {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "admin")) notFound();

  const sp = await props.searchParams;
  const editingId = typeof sp.edit === "string" && isUuid(sp.edit) ? sp.edit : null;
  const adding = sp.add === "1";

  const db = await getDb();
  const [technicians, trades, sites] = await Promise.all([
    listTechnicians(db, ctx.orgId),
    listTrades(db, ctx.orgId),
    listSitePickerOptions(db, ctx.orgId),
  ]);
  const editing = editingId ? technicians.find((t) => t.id === editingId) : null;
  const linkable = await listLinkableUsers(db, ctx.orgId, editing?.userId ?? null);
  const tradeOptions = trades.map((t) => ({ id: t.id, name: t.name, code: t.code }));

  return (
    <>
      <PageHeader
        title="Technicians"
        subtitle="Who can be scheduled, when they work, and what they are qualified to do."
        actions={
          !adding &&
          !editing && (
            <Link href="/settings/technicians?add=1" className="btn btn-primary">
              <Icon name="plus" size={14} /> Add technician
            </Link>
          )
        }
      />

      {(adding || editing) && (
        <Card title={editing ? `Edit ${editing.displayName}` : "Add technician"} className="mb-4">
          <TechnicianForm
            action={saveTechnician.bind(null, editing?.id ?? null)}
            submitLabel={editing ? "Save technician" : "Add technician"}
            trades={tradeOptions}
            users={linkable}
            sites={sites}
            initial={{
              displayName: editing?.displayName ?? "",
              userId: editing?.userId ?? "",
              phone: editing?.phone ?? "",
              employeeRef: editing?.employeeRef ?? "",
              homeBaseLocationId: editing?.homeBaseLocationId ?? "",
              shiftStart: minutesToTimeInput(editing?.shiftStartMinute ?? 420),
              shiftEnd: minutesToTimeInput(editing?.shiftEndMinute ?? 1020),
              capacityHours: String((editing?.capacityMinutesPerDay ?? 480) / 60),
              active: editing?.active ?? true,
              tradeIds: editing?.trades.map((t) => t.tradeId) ?? [],
              levels: Object.fromEntries(editing?.trades.map((t) => [t.tradeId, t.level]) ?? []),
            }}
          />
          <p className="mt-3 text-sm">
            <Link href="/settings/technicians" className="link">
              Done
            </Link>
          </p>
        </Card>
      )}

      {technicians.length === 0 ? (
        <EmptyState title="No technicians yet">
          Add the people you dispatch. A technician needs a linked account to use the field app.
        </EmptyState>
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Technician</th>
                <th>Signs in as</th>
                <th>Shift</th>
                <th className="num">Bookable</th>
                <th>Trades</th>
                <th>Home base</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {technicians.map((t) => (
                <tr key={t.id}>
                  <td>
                    <div className="font-medium text-ink">{t.displayName}</div>
                    <div className="text-xs text-ink-soft">
                      {t.phone || "No phone"}
                      {t.employeeRef && ` · ${t.employeeRef}`}
                    </div>
                    {!t.active && (
                      <div className="mt-1">
                        <Badge tone="gray">Not scheduled</Badge>
                      </div>
                    )}
                  </td>
                  <td className="text-ink-soft">
                    {t.userEmail ? (
                      <span title={t.userEmail}>{t.userName}</span>
                    ) : (
                      <Badge tone="amber">No account</Badge>
                    )}
                  </td>
                  <td className="whitespace-nowrap text-ink-soft">
                    {minutesToLabel(t.shiftStartMinute)} – {minutesToLabel(t.shiftEndMinute)}
                  </td>
                  <td className="num text-ink-soft">{formatDuration(t.capacityMinutesPerDay)}</td>
                  <td>
                    {t.trades.length === 0 ? (
                      <span className="text-xs text-ink-faint">None</span>
                    ) : (
                      <span className="flex flex-wrap gap-1">
                        {t.trades.map((tr) => (
                          <Badge key={tr.tradeId} tone="blue">
                            {tr.code || tr.name} · {TECHNICIAN_LEVEL_LABEL[tr.level] ?? tr.level}
                          </Badge>
                        ))}
                      </span>
                    )}
                  </td>
                  <td className="text-ink-soft">{t.homeBaseName ?? "—"}</td>
                  <td>
                    <div className="flex items-center gap-2">
                      <Link href={`/settings/technicians?edit=${t.id}`} className="link text-xs">
                        Edit
                      </Link>
                      <form action={setTechnicianActive.bind(null, t.id, !t.active)}>
                        <SubmitButton variant="secondary" className="!px-2 !py-1 !text-xs">
                          {t.active ? "Deactivate" : "Activate"}
                        </SubmitButton>
                      </form>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <Card title="Trades" className="mt-4 max-w-2xl">
        <p className="mb-3 text-sm text-ink-soft">
          The lines of work you dispatch. The short code is the chip shown on each card on the schedule board.
        </p>
        {trades.length > 0 && (
          <ul className="mb-4 divide-y divide-line text-sm">
            {trades.map((t) => (
              <li key={t.id} className="flex items-center justify-between gap-3 py-2 first:pt-0">
                <span>
                  {t.name} {t.code && <span className="text-xs text-ink-faint">{t.code}</span>}
                </span>
                <form action={deleteTrade.bind(null, t.id)}>
                  <SubmitButton
                    variant="danger"
                    className="!px-2 !py-1 !text-xs"
                    confirm={`Remove ${t.name}? Technicians keep their other trades, and work orders keep their history.`}
                  >
                    Remove
                  </SubmitButton>
                </form>
              </li>
            ))}
          </ul>
        )}
        <SimpleForm
          action={addTrade}
          submitLabel="Add trade"
          inline
          fields={[
            { name: "name", label: "Trade", required: true, placeholder: "Refrigeration" },
            { name: "code", label: "Code", placeholder: "REF" },
          ]}
        />
      </Card>

      <p className="mt-4">
        <Link href="/settings" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> Settings
        </Link>
      </p>
    </>
  );
}
