import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, HealthBadge, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { formatDate, isoDateOf, todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { loadAssetRegister } from "@/lib/fsm/assets";
import { listSitePickerOptions } from "@/lib/fsm/queries";

export const metadata: Metadata = { title: "Equipment · Brazely" };

const HEALTH_FILTERS = ["Healthy", "Monitor", "Replacement candidate"];

export default async function AssetsPage(props: PageProps<"/assets">) {
  const ctx = await requireUser();
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const location = typeof sp.location === "string" ? sp.location : "";
  const health = typeof sp.health === "string" ? sp.health : "";

  const db = await getDb();
  const [register, locations] = await Promise.all([
    loadAssetRegister(db, ctx.orgId, todayIso()),
    listSitePickerOptions(db, ctx.orgId),
  ]);
  const rows = register.filter(
    (a) =>
      (!q ||
        [a.name, a.manufacturer, a.model, a.serial, a.category, a.customerName ?? ""]
          .join(" ")
          .toLowerCase()
          .includes(q)) &&
      (!location || a.locationId === location) &&
      (!health || a.health.label === health),
  );

  return (
    <>
      <PageHeader
        title="Equipment"
        subtitle="Every unit you service, whose it is, and when you were last there."
        actions={
          <>
            {/* A file download from a route handler, not a page, so a plain link is correct here. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/assets/export" className="btn btn-secondary">
              Export CSV
            </a>
            {can(ctx, "admin") && (
              <Link href="/import" className="btn btn-secondary">
                <Icon name="upload" size={14} /> Import
              </Link>
            )}
            {can(ctx, "manager") && (
              <Link href="/assets/new" className="btn btn-primary">
                <Icon name="plus" size={14} /> Add equipment
              </Link>
            )}
          </>
        }
      />

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input
          name="q"
          defaultValue={q}
          placeholder="Search name, customer, make, model, serial"
          className="input sm:max-w-sm"
          aria-label="Search equipment"
        />
        <select name="location" defaultValue={location} className="input sm:max-w-xs" aria-label="Site">
          <option value="">All sites</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <select name="health" defaultValue={health} className="input sm:max-w-xs" aria-label="Condition">
          <option value="">Any condition</option>
          {HEALTH_FILTERS.map((h) => (
            <option key={h}>{h}</option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {register.length === 0 ? (
        <EmptyState title="No equipment yet">
          Add the units you service one by one, or import a spreadsheet. Equipment belongs to a site, and the site
          belongs to a customer.
        </EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No equipment matches those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Equipment</th>
                <th>Customer</th>
                <th>Site</th>
                <th>Condition</th>
                <th>Warranty</th>
                <th>Last serviced</th>
                <th className="num">Billed</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => (
                <tr key={a.id}>
                  <td>
                    <Link href={`/assets/${a.id}`} className="link">
                      {a.name}
                    </Link>
                    <div className="text-xs text-ink-soft">
                      {[a.manufacturer, a.model].filter(Boolean).join(" ") || a.category}
                    </div>
                  </td>
                  <td className="text-ink-soft">{a.customerName ?? "In-house"}</td>
                  <td className="text-ink-soft">{a.locationName ?? "—"}</td>
                  <td>
                    <HealthBadge {...a.health} />
                  </td>
                  <td>
                    <Badge tone={a.warranty.tone}>{a.warranty.label}</Badge>
                  </td>
                  <td className="text-ink-soft">
                    {a.lastServicedAt ? formatDate(isoDateOf(a.lastServicedAt)) : "Never"}
                  </td>
                  <td className="num">{a.billedCents ? formatMoney(a.billedCents) : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {register.length} units.
      </p>
    </>
  );
}
