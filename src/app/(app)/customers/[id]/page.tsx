import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { SimpleForm } from "@/components/simple-form";
import { Badge, Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { getCustomer, listCustomerSites, listSiteOptions } from "@/lib/fsm/queries";
import { CUSTOMER_STATUS_LABEL, CUSTOMER_STATUS_TONE } from "@/lib/labels";
import { isUuid } from "@/lib/validation";
import { addCustomerSite, assignSiteToCustomer, setCustomerArchived } from "../actions";

export const metadata: Metadata = { title: "Customer · Brazely" };

export default async function CustomerPage(props: PageProps<"/customers/[id]">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const db = await getDb();
  const customer = await getCustomer(db, ctx.orgId, id);
  if (!customer) notFound();

  const [sites, allSites] = await Promise.all([listCustomerSites(db, ctx.orgId, id), listSiteOptions(db, ctx.orgId)]);
  const isAdmin = can(ctx, "admin");
  const unassigned = allSites.filter((s) => s.customerId === null);
  const assetTotal = sites.reduce((sum, s) => sum + s.assetCount, 0);

  return (
    <>
      <PageHeader
        title={customer.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-2">
            <Badge tone={CUSTOMER_STATUS_TONE[customer.status]}>{CUSTOMER_STATUS_LABEL[customer.status]}</Badge>
            {customer.accountRef && <span>{customer.accountRef}</span>}
            {customer.poRequired && <Badge tone="amber">PO required</Badge>}
            {customer.archivedAt && <Badge tone="gray">Archived</Badge>}
          </span>
        }
        actions={
          isAdmin && (
            <>
              <Link href={`/customers/${customer.id}/edit`} className="btn btn-secondary">
                Edit
              </Link>
              <form action={setCustomerArchived.bind(null, customer.id, !customer.archivedAt)}>
                <SubmitButton
                  variant={customer.archivedAt ? "secondary" : "danger"}
                  confirm={
                    customer.archivedAt
                      ? undefined
                      : "Archive this customer? Their sites, equipment, and history are kept, but they stop appearing in pickers."
                  }
                >
                  {customer.archivedAt ? "Restore" : "Archive"}
                </SubmitButton>
              </form>
            </>
          )
        }
      />

      <div className="mb-4 grid gap-4 sm:grid-cols-3">
        <Kpi label="Sites" value={sites.length} />
        <Kpi label="Active equipment" value={assetTotal} />
        <Kpi
          label="Standard labor rate"
          value={customer.defaultLaborRateCents ? `${formatMoney(customer.defaultLaborRateCents, { exact: true })}/hr` : "Price book"}
          sub={customer.defaultLaborRateCents ? undefined : "No customer-specific rate set"}
        />
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <Card title="Sites">
          {sites.length === 0 ? (
            <EmptyState title="No sites yet">Add the addresses you send technicians to.</EmptyState>
          ) : (
            <ul className="divide-y divide-line text-sm">
              {sites.map((s) => (
                <li key={s.id} className="flex items-start justify-between gap-3 py-2.5 first:pt-0 last:pb-0">
                  <div className="min-w-0">
                    <div className="font-medium text-ink">{s.name}</div>
                    <div className="text-xs text-ink-soft">{s.address || "No address"}</div>
                    {s.contactName && (
                      <div className="text-xs text-ink-soft">
                        {s.contactName}
                        {s.contactPhone && ` · ${s.contactPhone}`}
                      </div>
                    )}
                    {s.accessNotes && <div className="mt-1 text-xs text-ink-faint">{s.accessNotes}</div>}
                  </div>
                  <Link href={`/assets?location=${s.id}`} className="link shrink-0 whitespace-nowrap text-xs">
                    {s.assetCount} {s.assetCount === 1 ? "asset" : "assets"}
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <div className="space-y-4">
          {isAdmin && (
            <Card title="Add a site">
              <SimpleForm
                action={addCustomerSite.bind(null, customer.id)}
                submitLabel="Add site"
                columns={2}
                fields={[
                  { name: "name", label: "Site name", required: true, placeholder: "Riverside Grill – Austin", wide: true },
                  { name: "address", label: "Address", wide: true },
                  { name: "contactName", label: "Site contact" },
                  { name: "contactPhone", label: "Contact phone" },
                  {
                    name: "accessNotes",
                    label: "Access notes",
                    hint: "Gate codes, roof access, who to ask for. Technicians read this offline.",
                    wide: true,
                  },
                ]}
              />
            </Card>
          )}

          {isAdmin && unassigned.length > 0 && (
            <Card title="Claim an existing site">
              <p className="mb-3 text-sm text-ink-soft">
                These sites belong to no customer yet. Moving one here keeps its equipment and history.
              </p>
              <form action={assignSiteToCustomer.bind(null, customer.id)} className="flex flex-wrap items-end gap-2">
                <select name="locationId" className="input sm:max-w-xs" aria-label="Site">
                  {unassigned.map((s) => (
                    <option key={s.id} value={s.id}>
                      {s.name}
                    </option>
                  ))}
                </select>
                <SubmitButton variant="secondary">Move here</SubmitButton>
              </form>
            </Card>
          )}

          <Card title="Details">
            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
              <dt className="text-ink-soft">Billing email</dt>
              <dd>{customer.billingEmail || "—"}</dd>
              <dt className="text-ink-soft">Phone</dt>
              <dd>{customer.phone || "—"}</dd>
              <dt className="text-ink-soft">Account reference</dt>
              <dd>{customer.accountRef ?? "—"}</dd>
            </dl>
            {customer.notes && <p className="mt-3 whitespace-pre-wrap text-sm text-ink-soft">{customer.notes}</p>}
          </Card>
        </div>
      </div>

      <p className="mt-4">
        <Link href="/customers" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All customers
        </Link>
      </p>
    </>
  );
}
