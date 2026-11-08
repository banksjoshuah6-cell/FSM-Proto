import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { Badge, EmptyState, HealthBadge, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { sumCents } from "@/lib/portfolio";
import { listSitePickerOptions } from "@/lib/fsm/queries";
import { loadPortfolio } from "@/lib/queries";

export const metadata: Metadata = { title: "Assets · Brazely" };

const HEALTH_FILTERS = ["Healthy", "Monitor", "Replacement candidate"];

export default async function AssetsPage(props: PageProps<"/assets">) {
  const ctx = await requireUser();
  const sp = await props.searchParams;
  const q = typeof sp.q === "string" ? sp.q.trim().toLowerCase() : "";
  const location = typeof sp.location === "string" ? sp.location : "";
  const health = typeof sp.health === "string" ? sp.health : "";

  const db = await getDb();
  const [portfolio, locations] = await Promise.all([loadPortfolio(db, ctx.orgId, todayIso()), listSitePickerOptions(db, ctx.orgId)]);
  const rows = portfolio.filter(
    (a) =>
      (!q || [a.name, a.manufacturer, a.model, a.serial, a.category].join(" ").toLowerCase().includes(q)) &&
      (!location || a.locationId === location) &&
      (!health || a.health.label === health),
  );

  return (
    <>
      <PageHeader
        title="Assets"
        subtitle="Every piece of equipment, with its health score, warranty, and open quotes."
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
                <Icon name="plus" size={14} /> Add asset
              </Link>
            )}
          </>
        }
      />

      <form className="mb-4 flex flex-col gap-2 sm:flex-row" role="search">
        <input name="q" defaultValue={q} placeholder="Search name, manufacturer, model, serial" className="input sm:max-w-sm" aria-label="Search assets" />
        <select name="location" defaultValue={location} className="input sm:max-w-xs" aria-label="Location">
          <option value="">All locations</option>
          {locations.map((l) => (
            <option key={l.id} value={l.id}>
              {l.name}
            </option>
          ))}
        </select>
        <select name="health" defaultValue={health} className="input sm:max-w-xs" aria-label="Health">
          <option value="">Any health</option>
          {HEALTH_FILTERS.map((h) => (
            <option key={h}>{h}</option>
          ))}
        </select>
        <button className="btn btn-secondary" type="submit">
          Filter
        </button>
      </form>

      {portfolio.length === 0 ? (
        <EmptyState title="No assets yet">Add assets one by one or import a spreadsheet.</EmptyState>
      ) : rows.length === 0 ? (
        <EmptyState title="No assets match those filters" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>Asset</th>
                <th>Location</th>
                <th>Category</th>
                <th>Health</th>
                <th>Warranty</th>
                <th className="num">Open quotes</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((a) => {
                const open = sumCents(
                  a.records.filter((r) => r.kind === "quote" && r.status === "pending"),
                  (r) => r.totalCents,
                );
                return (
                  <tr key={a.id}>
                    <td>
                      <Link href={`/assets/${a.id}`} className="link">
                        {a.name}
                      </Link>
                      <div className="text-xs text-ink-soft">{[a.manufacturer, a.model].filter(Boolean).join(" ") || "—"}</div>
                    </td>
                    <td className="text-ink-soft">{a.locationName ?? "—"}</td>
                    <td className="text-ink-soft">{a.category}</td>
                    <td>
                      <HealthBadge {...a.health} />
                    </td>
                    <td>
                      <Badge tone={a.warranty.tone}>{a.warranty.label}</Badge>
                    </td>
                    <td className="num">{open ? formatMoney(open) : "—"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      <p className="mt-3 text-xs text-ink-soft">
        Showing {rows.length} of {portfolio.length} assets.
      </p>
    </>
  );
}
