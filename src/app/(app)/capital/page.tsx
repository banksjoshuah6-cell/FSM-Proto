import type { Metadata } from "next";
import Link from "next/link";
import { getDb } from "@/db";
import { Card, EmptyState, Kpi, PageHeader } from "@/components/ui";
import { requireUser } from "@/lib/dal";
import { buildCapitalPlan, planDeferral } from "@/lib/domain/capital";
import { todayIso } from "@/lib/domain/dates";
import { formatMoney, parseMoneyToCents } from "@/lib/domain/money";
import { sumCents, toCapitalAssets } from "@/lib/portfolio";
import { loadPortfolio } from "@/lib/queries";

export const metadata: Metadata = { title: "Capital planning · Brazely" };

export default async function CapitalPage(props: PageProps<"/capital">) {
  const ctx = await requireUser();
  const sp = await props.searchParams;
  const asOf = todayIso();
  const portfolio = await loadPortfolio(await getDb(), ctx.orgId, asOf);
  if (portfolio.length === 0)
    return (
      <>
        <PageHeader title="Capital planning" />
        <EmptyState title="Add assets to build a capital plan" />
      </>
    );

  const plan = buildCapitalPlan(toCapitalAssets(portfolio), asOf);
  const avgHealth = Math.round(sumCents(portfolio, (a) => a.health.score) / portfolio.length);
  const cutInput = typeof sp.cut === "string" ? sp.cut : "";
  const cutCents = parseMoneyToCents(cutInput);
  const deferral = cutCents && cutCents > 0 ? planDeferral(plan.items, cutCents) : null;
  const critical = plan.items.filter((i) => i.bucket === "critical").sort((a, b) => a.healthScore - b.healthScore);

  return (
    <>
      <PageHeader title="Capital planning" subtitle="Replacement exposure by urgency, a multi-year roadmap, and what to defer if the budget shrinks." />

      <div className="mb-6 grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <Kpi label="Portfolio health" value={`${avgHealth}/100`} tone={avgHealth >= 70 ? "green" : avgHealth >= 40 ? "amber" : "red"} />
        <Kpi label="Critical" value={formatMoney(plan.totals.critical)} sub={`${plan.counts.critical} assets scoring under 40`} tone="red" />
        <Kpi label="Recommended" value={formatMoney(plan.totals.recommended)} sub={`${plan.counts.recommended} assets scoring 40–69`} tone="amber" />
        <Kpi label="Safely deferrable" value={formatMoney(plan.totals.deferrable)} sub={`${plan.counts.deferrable} assets scoring 70+`} tone="green" />
      </div>

      {plan.missingEstimates > 0 && (
        <p className="mb-4 text-sm text-ink-soft">
          {plan.missingEstimates} asset{plan.missingEstimates === 1 ? " has" : "s have"} no replacement estimate and count as $0 here. Add estimates on each asset&apos;s edit page.
        </p>
      )}

      <div className="mb-4 grid gap-4 lg:grid-cols-5">
        <Card title="Critical: replacement candidates" className="lg:col-span-3">
          {critical.length === 0 ? (
            <p className="text-sm text-ink-soft">No critical assets.</p>
          ) : (
            <ul className="divide-y divide-line">
              {critical.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-3 py-2">
                  <span className="min-w-0">
                    <Link href={`/assets/${i.id}`} className="link">
                      {i.name}
                    </Link>
                    <span className="block text-xs text-ink-soft">
                      {i.locationName ?? "No location"} · health {i.healthScore}/100
                    </span>
                  </span>
                  <span className="num font-semibold">{i.hasEstimate ? formatMoney(i.estimateCents) : "No estimate"}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>

        <Card title="What if we need to cut capital spending?" className="lg:col-span-2">
          <p className="mb-3 text-xs text-ink-soft">Enter an amount to free up. Brazely picks the healthiest deferrable replacements to push out first.</p>
          <form className="flex gap-2">
            <input name="cut" defaultValue={cutInput} inputMode="decimal" placeholder="25,000" className="input" aria-label="Amount to cut" />
            <button className="btn btn-primary" type="submit">
              Calculate
            </button>
          </form>
          {deferral && (
            <div className="mt-4">
              {deferral.chosen.length === 0 ? (
                <p className="text-sm text-ink-soft">No deferrable replacements with estimates.</p>
              ) : (
                <>
                  <p className="text-sm font-semibold">
                    Defer {deferral.chosen.length} replacement{deferral.chosen.length === 1 ? "" : "s"} to free {formatMoney(deferral.freedCents)}:
                  </p>
                  <ul className="mt-2 divide-y divide-line text-sm">
                    {deferral.chosen.map((i) => (
                      <li key={i.id} className="flex justify-between gap-2 py-1.5">
                        <span>
                          {i.name} <span className="text-xs text-ink-soft">· health {i.healthScore}</span>
                        </span>
                        <span className="num">{formatMoney(i.estimateCents)}</span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
              {deferral.shortfallCents > 0 && (
                <p className="mt-2 text-xs text-bad">
                  {formatMoney(deferral.shortfallCents)} short: not enough safely deferrable replacements to reach the target.
                </p>
              )}
            </div>
          )}
        </Card>
      </div>

      <Card title="Replacement roadmap">
        <p className="mb-4 text-xs text-ink-soft">Projected replacement year from install date and useful life. Assets already past their life show in the current year.</p>
        <div className="overflow-x-auto">
          <div className="grid min-w-[640px] auto-cols-fr grid-flow-col gap-4">
            {plan.roadmap.slice(0, 8).map((year) => (
              <div key={year.year}>
                <div className="font-mono text-lg tabular-nums">{year.year}</div>
                <div className="mb-2 text-xs font-semibold text-ink-soft">
                  {formatMoney(year.totalCents)} · {year.items.length} asset{year.items.length === 1 ? "" : "s"}
                </div>
                <ul className="space-y-1.5">
                  {year.items.map((i) => (
                    <li key={i.id} className="border-t border-line pt-1.5 text-xs">
                      <Link href={`/assets/${i.id}`} className="link">
                        {i.name}
                      </Link>
                      <div className="text-ink-soft">
                        {i.overdue ? "Past useful life" : i.locationName ?? ""}
                      </div>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        </div>
        {plan.unknownYear.length > 0 && (
          <p className="mt-4 text-xs text-ink-soft">
            Not on the roadmap (no install date): {plan.unknownYear.map((i) => i.name).join(", ")}.
          </p>
        )}
      </Card>
    </>
  );
}
