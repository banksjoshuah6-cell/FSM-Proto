import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Badge, Card, HealthBadge, Kpi, PageHeader, type BadgeTone } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { buildCapitalPlan } from "@/lib/domain/capital";
import { daysBetween, formatDate, todayIso, yearOf } from "@/lib/domain/dates";
import { formatMoney } from "@/lib/domain/money";
import { sumCents, toCapitalAssets } from "@/lib/portfolio";
import { getOrganization, listSavings, loadPortfolio, loadRecords } from "@/lib/queries";

export const metadata: Metadata = { title: "Dashboard · Brazely" };

interface Attention {
  href: string;
  title: string;
  detail: string;
  badge: string;
  tone: BadgeTone;
}

function lastTwelveMonths(asOf: string): string[] {
  const [y, m] = asOf.split("-").map(Number);
  return Array.from({ length: 12 }, (_, i) => {
    const d = new Date(Date.UTC(y, m - 1 - (11 - i), 1));
    return d.toISOString().slice(0, 7);
  });
}

export default async function DashboardPage() {
  const ctx = await requireUser();
  const db = await getDb();
  const asOf = todayIso();
  const [portfolio, openQuotes, savings, org] = await Promise.all([
    loadPortfolio(db, ctx.orgId, asOf),
    loadRecords(db, ctx.orgId, { kind: "quote", statuses: ["pending"] }),
    listSavings(db, ctx.orgId),
    getOrganization(db, ctx.orgId),
  ]);

  if (portfolio.length === 0) {
    return (
      <>
        <PageHeader
          title={`Welcome to Brazely, ${ctx.userName.split(" ")[0]}`}
          subtitle="Add your equipment and Brazely starts scoring health, auditing quotes, and planning replacements."
        />
        <div className="grid gap-4 md:grid-cols-3">
          <Card title="1. Bring in your equipment">
            <p className="text-sm text-ink-soft">Upload a spreadsheet of assets, quotes, and invoices exported from any system.</p>
            {can(ctx, "admin") ? (
              <Link href="/import" className="btn btn-primary mt-4">Import data</Link>
            ) : (
              <p className="mt-3 text-xs text-ink-faint">Ask an admin to run the import.</p>
            )}
          </Card>
          <Card title="2. Or add assets one by one">
            <p className="text-sm text-ink-soft">Enter an asset with its install date, warranty, and replacement cost.</p>
            {can(ctx, "manager") && <Link href="/assets/new" className="btn btn-secondary mt-4">Add an asset</Link>}
          </Card>
          <Card title="3. Just looking around?">
            <p className="text-sm text-ink-soft">Load a sample restaurant portfolio to see every feature with realistic data.</p>
            {can(ctx, "admin") && <Link href="/settings#sample-data" className="btn btn-secondary mt-4">Load sample data</Link>}
          </Card>
        </div>
      </>
    );
  }

  const locationCount = new Set(portfolio.map((a) => a.locationName).filter(Boolean)).size;
  const avgHealth = Math.round(sumCents(portfolio, (a) => a.health.score) / portfolio.length);
  const flagged = openQuotes.filter((q) => q.audit.overCents > 0);
  const warrantyHolds = openQuotes.filter((q) => q.coveredBy.length > 0 && q.record.warrantyClaim === "none");
  const year = yearOf(asOf);
  const savingsYtd = sumCents(
    savings.filter((s) => yearOf(s.entry.occurredOn) === year),
    (s) => s.entry.amountCents,
  );
  const roi = org && org.subscriptionCostCents > 0 ? savingsYtd / org.subscriptionCostCents : null;
  const plan = buildCapitalPlan(toCapitalAssets(portfolio), asOf);
  const covered = portfolio.filter((a) => a.warranty.label === "Covered" || a.warranty.label === "Expiring soon").length;

  const attention: Attention[] = [
    ...warrantyHolds.map((q) => ({
      href: `/records/${q.record.id}`,
      title: q.asset.name,
      detail: `${q.record.vendorName} quote may be covered by the ${q.coveredBy[0].component} warranty`,
      badge: "Hold — warranty",
      tone: "amber" as const,
    })),
    ...flagged.map((q) => ({
      href: `/records/${q.record.id}`,
      title: q.asset.name,
      detail: `${q.record.vendorName} quote is ${formatMoney(q.audit.overCents)} above fair price`,
      badge: `${q.audit.overPct}% over`,
      tone: "red" as const,
    })),
    ...portfolio
      .filter((a) => a.warranty.label === "Expiring soon")
      .map((a) => ({
        href: `/assets/${a.id}`,
        title: a.name,
        detail: `Warranty ends ${formatDate(a.warranty.latestExpiry)} (${daysBetween(asOf, a.warranty.latestExpiry!)} days)`,
        badge: "Expiring",
        tone: "amber" as const,
      })),
    ...portfolio
      .filter((a) => a.health.label === "Replacement candidate")
      .map((a) => ({
        href: `/assets/${a.id}`,
        title: a.name,
        detail: a.health.reasons.join(" · "),
        badge: `Health ${a.health.score}`,
        tone: "red" as const,
      })),
  ].slice(0, 8);

  const months = lastTwelveMonths(asOf);
  const spend = new Map(months.map((m) => [m, 0]));
  for (const a of portfolio)
    for (const r of a.records) {
      const key = r.issuedOn.slice(0, 7);
      if (r.kind === "invoice" && spend.has(key)) spend.set(key, spend.get(key)! + r.totalCents);
    }
  const maxSpend = Math.max(...spend.values(), 1);

  return (
    <>
      <PageHeader title="Portfolio dashboard" subtitle={`${ctx.orgName} · as of ${formatDate(asOf)}`} />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Assets tracked" value={portfolio.length} sub={`across ${locationCount} location${locationCount === 1 ? "" : "s"}`} />
        <Kpi label="Portfolio health" value={`${avgHealth}/100`} sub="average asset health score" tone={avgHealth >= 70 ? "green" : avgHealth >= 40 ? "amber" : "red"} />
        <Kpi
          label="Open quotes"
          value={formatMoney(sumCents(openQuotes, (q) => q.record.totalCents))}
          sub={`${openQuotes.length} awaiting a decision · ${flagged.length} above fair price`}
          tone={flagged.length ? "red" : "gray"}
        />
        <Kpi label="Overcharge flagged" value={formatMoney(sumCents(flagged, (q) => q.audit.overCents))} sub="above fair price on open quotes" tone={flagged.length ? "red" : "green"} />
        <Kpi
          label={`Verified savings ${year}`}
          value={formatMoney(savingsYtd)}
          sub={roi !== null ? `${roi.toFixed(1)}× the Brazely subscription` : "Set your subscription cost in Settings to see ROI"}
          tone="green"
        />
        <Kpi label="Replacement exposure" value={formatMoney(plan.totals.critical + plan.totals.recommended)} sub={`${plan.counts.critical} critical · ${plan.counts.recommended} recommended`} tone="amber" />
        <Kpi label="Under warranty" value={`${Math.round((covered / portfolio.length) * 100)}%`} sub={`${covered} of ${portfolio.length} assets`} />
        <Kpi label="Warranty holds" value={warrantyHolds.length} sub="open quotes that may be covered" tone={warrantyHolds.length ? "amber" : "green"} />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <Card title="Needs attention" className="lg:col-span-2">
          {attention.length === 0 ? (
            <p className="text-sm text-ink-soft">Nothing needs attention right now.</p>
          ) : (
            <ul className="space-y-2">
              {attention.map((item, i) => (
                <li key={i}>
                  <Link href={item.href} className="flex items-start justify-between gap-3 rounded-md border border-line p-3 hover:bg-paper">
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold">{item.title}</span>
                      <span className="block text-xs text-ink-soft">{item.detail}</span>
                    </span>
                    <Badge tone={item.tone}>{item.badge}</Badge>
                  </Link>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="Invoiced repair spend, last 12 months" className="lg:col-span-3">
          <div className="flex h-48 items-end gap-2">
            {months.map((m) => {
              const cents = spend.get(m)!;
              return (
                <div key={m} className="flex h-full flex-1 flex-col items-center justify-end" title={`${m}: ${formatMoney(cents)}`}>
                  <div className="w-full max-w-8 rounded-t bg-brand" style={{ height: `${Math.max(cents ? 4 : 0, (cents / maxSpend) * 100)}%` }} />
                  <div className="mt-1.5 text-[10px] text-ink-soft">{m.slice(5)}</div>
                </div>
              );
            })}
          </div>
          <p className="mt-3 text-xs text-ink-soft">Total {formatMoney(sumCents([...spend.values()], (v) => v))}</p>
        </Card>
      </div>

      <Card title="Lowest health" className="mt-4" actions={<Link href="/assets" className="link text-sm">All assets</Link>}>
        <ul className="divide-y divide-line">
          {[...portfolio]
            .sort((a, b) => a.health.score - b.health.score)
            .slice(0, 5)
            .map((a) => (
              <li key={a.id} className="flex items-center justify-between gap-3 py-2">
                <Link href={`/assets/${a.id}`} className="link min-w-0 truncate">
                  {a.name}
                  <span className="ml-2 text-xs font-normal text-ink-soft">{a.locationName ?? "No location"}</span>
                </Link>
                <HealthBadge {...a.health} />
              </li>
            ))}
        </ul>
      </Card>
    </>
  );
}
