import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, PageHeader } from "@/components/ui";
import { can, requireUser, ROLE_DESCRIPTIONS, ROLE_LABELS, ROLE_ORDER } from "@/lib/dal";
import { centsToInput } from "@/lib/domain/money";
import { listSitesWithCustomer } from "@/lib/fsm/queries";
import { getOrganization, listAssetOptions, listTeam } from "@/lib/queries";
import {
  addLocation,
  addTeamMember,
  changePassword,
  changeRole,
  deleteLocation,
  loadSampleData,
  removeMember,
  updateOrganization,
} from "./actions";

export const metadata: Metadata = { title: "Settings · Brazely" };

export default async function SettingsPage() {
  const ctx = await requireUser();
  const db = await getDb();
  const [org, locations, team, assets] = await Promise.all([
    getOrganization(db, ctx.orgId),
    listSitesWithCustomer(db, ctx.orgId),
    listTeam(db, ctx.orgId),
    listAssetOptions(db, ctx.orgId),
  ]);
  const isAdmin = can(ctx, "admin");
  const assignable = ROLE_ORDER.filter((r) => ctx.role === "owner" || r !== "owner").map((r) => ({ value: r, label: ROLE_LABELS[r] }));

  return (
    <>
      <PageHeader title="Settings" subtitle={org?.name} />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Your account">
          <p className="mb-4 text-sm text-ink-soft">
            {ctx.userName} · {ctx.email} · <Badge tone="blue">{ROLE_LABELS[ctx.role]}</Badge>
          </p>
          <SimpleForm
            action={changePassword}
            submitLabel="Change password"
            fields={[
              { name: "current", label: "Current password", type: "password", required: true, autoComplete: "current-password" },
              { name: "next", label: "New password", type: "password", required: true, autoComplete: "new-password", hint: "At least 10 characters." },
              { name: "confirm", label: "Confirm new password", type: "password", required: true, autoComplete: "new-password" },
            ]}
          />
        </Card>

        {isAdmin && org && (
          <Card title="Company">
            <SimpleForm
              action={updateOrganization}
              submitLabel="Save"
              fields={[
                { name: "name", label: "Company name", required: true, defaultValue: org.name },
                {
                  name: "subscriptionCost",
                  label: "Annual Brazely subscription ($)",
                  inputMode: "decimal",
                  defaultValue: org.subscriptionCostCents ? centsToInput(org.subscriptionCostCents) : "",
                  hint: "Used to show return on investment on the dashboard and savings ledger.",
                },
              ]}
            />
          </Card>
        )}

        <Card title="Sites">
          {locations.length === 0 ? (
            <p className="text-sm text-ink-soft">No sites yet.</p>
          ) : (
            <ul className="mb-4 divide-y divide-line">
              {locations.map((l) => (
                <li key={l.id} className="flex items-center justify-between gap-3 py-2 text-sm">
                  <span>
                    {l.name}
                    <span className="block text-xs text-ink-soft">
                      {l.customerName ?? "In-house"}
                      {l.address && ` · ${l.address}`}
                    </span>
                  </span>
                  {isAdmin && (
                    <form action={deleteLocation.bind(null, l.id)}>
                      <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs" confirm={`Remove ${l.name}? Its assets will be kept without a location.`}>
                        Remove
                      </SubmitButton>
                    </form>
                  )}
                </li>
              ))}
            </ul>
          )}
          {isAdmin && (
            <SimpleForm
              action={addLocation}
              submitLabel="Add in-house site"
              columns={2}
              fields={[
                { name: "name", label: "Site name", required: true, placeholder: "Harbor Kitchen – Plano, TX", hint: "For a customer's site, add it on that customer instead." },
                { name: "address", label: "Address (optional)" },
              ]}
            />
          )}
        </Card>

        {isAdmin && (
          <Card title="Technicians">
            <p className="text-sm text-ink-soft">
              Who can be scheduled, when they work, and what they are qualified to do. A technician needs a linked
              account to use the field app.
            </p>
            <Link href="/settings/technicians" className="btn btn-secondary mt-3">
              Manage technicians and trades
            </Link>
          </Card>
        )}

        <Card title="Team">
          <ul className="divide-y divide-line">
            {team.map((m) => (
              <li key={m.membershipId} className="py-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="text-sm">
                    <div className="font-semibold">
                      {m.name}
                      {m.userId === ctx.userId && <span className="font-normal text-ink-soft"> (you)</span>}
                    </div>
                    <div className="text-xs text-ink-soft">{m.email}</div>
                  </div>
                  {!isAdmin || m.userId === ctx.userId || (m.role === "owner" && ctx.role !== "owner") ? (
                    <Badge tone="blue">{ROLE_LABELS[m.role]}</Badge>
                  ) : (
                    <form action={removeMember.bind(null, m.membershipId)}>
                      <SubmitButton variant="secondary" className="!px-2 !py-1 text-xs" confirm={`Remove ${m.name} from ${ctx.orgName}?`}>
                        Remove
                      </SubmitButton>
                    </form>
                  )}
                </div>
                {isAdmin && m.userId !== ctx.userId && (m.role !== "owner" || ctx.role === "owner") && (
                  <div className="mt-2">
                    <SimpleForm
                      inline
                      action={changeRole.bind(null, m.membershipId)}
                      submitLabel="Update role"
                      fields={[{ name: "role", label: "Role", type: "select", defaultValue: m.role, options: assignable }]}
                    />
                  </div>
                )}
              </li>
            ))}
          </ul>
        </Card>

        {isAdmin && (
          <Card title="Add a teammate">
            <SimpleForm
              action={addTeamMember}
              submitLabel="Add teammate"
              columns={2}
              fields={[
                { name: "name", label: "Name", required: true },
                { name: "email", label: "Work email", type: "email", required: true },
                { name: "role", label: "Role", type: "select", defaultValue: "manager", options: assignable },
                { name: "password", label: "Password (optional)", type: "password", hint: "Leave blank to generate a temporary one.", autoComplete: "new-password" },
              ]}
            />
            <dl className="mt-4 space-y-1 text-xs text-ink-soft">
              {ROLE_ORDER.map((r) => (
                <div key={r}>
                  <dt className="inline font-semibold text-ink">{ROLE_LABELS[r]}:</dt> <dd className="inline">{ROLE_DESCRIPTIONS[r]}</dd>
                </div>
              ))}
            </dl>
          </Card>
        )}

        {isAdmin && (
          <Card title="Sample data" className="scroll-mt-6">
            <div id="sample-data" />
            {assets.length === 0 ? (
              <>
                <p className="mb-3 text-sm text-ink-soft">
                  Load a sample portfolio (5 locations, 7 assets, quotes, invoices, a price book, and savings) to try every feature. Only available while you have no
                  assets.
                </p>
                <form action={loadSampleData}>
                  <SubmitButton variant="secondary" pendingText="Loading…">
                    Load sample data
                  </SubmitButton>
                </form>
              </>
            ) : (
              <p className="text-sm text-ink-soft">Sample data can only be loaded into an empty workspace. Create a new account to try it separately.</p>
            )}
          </Card>
        )}
      </div>
    </>
  );
}
