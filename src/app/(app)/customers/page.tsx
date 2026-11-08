import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { formatMoney } from "@/lib/domain/money";
import { countInHouseSites, listCustomers, type CustomerSummary } from "@/lib/fsm/queries";
import { CUSTOMER_STATUS_LABEL, CUSTOMER_STATUS_TONE } from "@/lib/labels";

export const metadata: Metadata = { title: "Customers · Brazely" };

export default async function CustomersPage(props: PageProps<"/customers">) {
  const ctx = await requireOfficeUser();
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const status = typeof sp.status === "string" ? sp.status : "";
  const showArchived = sp.archived === "1";

  const db = await getDb();
  const [customers, inHouseSites] = await Promise.all([listCustomers(db, ctx.orgId), countInHouseSites(db, ctx.orgId)]);

  const visible = customers.filter((c) => Boolean(c.archivedAt) === showArchived);
  const rows = visible.filter(
    (c: CustomerSummary) =>
      (!q || [c.name, c.accountRef ?? "", c.billingEmail, c.phone].join(" ").toLowerCase().includes(q)) &&
      (!status || c.status === status),
  );

  return (
    <>
      <PageHeader
        title="Customers"
        subtitle="The companies you perform work for, and the sites and equipment behind each one."
        actions={
          can(ctx, "admin") && (
            <Link href="/customers/new" className="btn btn-primary">
              <Icon name="plus" size={14} /> Add customer
            </Link>
          )
        }
      />

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name, account reference, email, phone"
          className="input sm:max-w-sm"
          aria-label="Search customers"
        />
        <select name="status" defaultValue={status} className="input sm:max-w-xs" aria-label="Status">
          <option value="">Any status</option>
          {Object.entries(CUSTOMER_STATUS_LABEL).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        {showArchived && <input type="hidden" name="archived" value="1" />}
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {visible.length === 0 ? (
        <EmptyState title={showArchived ? "No archived customers" : "No customers yet"}>
          {showArchived ? (
            <Link href="/customers" className="link">
              Back to active customers
            </Link>
          ) : (
            "Add the companies you service. Their sites and equipment hang off each customer."
          )}
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No customers match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Status</th>
                <th className="num">Sites</th>
                <th className="num">Assets</th>
                <th>Labor rate</th>
                <th>Contact</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((c) => (
                <tr key={c.id}>
                  <td>
                    <Link href={`/customers/${c.id}`} className="link">
                      {c.name}
                    </Link>
                    <div className="text-xs text-ink-soft">
                      {c.accountRef ? `${c.accountRef}` : "No account reference"}
                      {c.poRequired && " · PO required"}
                    </div>
                  </td>
                  <td>
                    <Badge tone={CUSTOMER_STATUS_TONE[c.status]}>{CUSTOMER_STATUS_LABEL[c.status]}</Badge>
                  </td>
                  <td className="num">{c.siteCount}</td>
                  <td className="num">{c.assetCount}</td>
                  <td className="text-ink-soft">
                    {c.defaultLaborRateCents ? `${formatMoney(c.defaultLaborRateCents, { exact: true })}/hr` : "Price book"}
                  </td>
                  <td className="text-ink-soft">{c.billingEmail || c.phone || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <p className="mt-3 flex flex-wrap gap-x-3 text-xs text-ink-soft">
        <span>
          Showing {rows.length} of {visible.length} {showArchived ? "archived" : "active"} customers.
        </span>
        {inHouseSites > 0 && (
          <span>
            {inHouseSites} {inHouseSites === 1 ? "site belongs" : "sites belong"} to no customer — equipment you own yourself.
          </span>
        )}
        <Link href={showArchived ? "/customers" : "/customers?archived=1"} className="link">
          {showArchived ? "Show active" : "Show archived"}
        </Link>
      </p>
    </>
  );
}
