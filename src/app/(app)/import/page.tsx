import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { Card, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { formatTimestamp } from "@/lib/domain/dates";
import { IMPORT_SPECS, type ImportKind } from "@/lib/import/columns";
import { listImports } from "@/lib/queries";
import { runImport } from "./actions";
import { ImportForm } from "./import-form";

export const metadata: Metadata = { title: "Import data · Brazely" };

const ORDER: ImportKind[] = ["assets", "records", "price_book"];

export default async function ImportPage() {
  const ctx = await requireUser();
  if (!can(ctx, "admin")) notFound();
  const history = await listImports(await getDb(), ctx.orgId);

  return (
    <>
      <PageHeader
        title="Import data"
        subtitle="Bring in equipment, quotes, invoices, and fair prices from spreadsheets exported from ServiceTrade, NetSuite, QuickBooks, or anything else."
      />
      <div className="grid gap-4 lg:grid-cols-3">
        <Card title="Upload a file">
          <ImportForm action={runImport} kinds={ORDER.map((k) => ({ key: k, title: IMPORT_SPECS[k].title }))} />
          <p className="mt-4 text-xs text-ink-soft">Import assets first, then quotes and invoices (they&apos;re matched to assets), then your price book.</p>
        </Card>

        <div className="space-y-4 lg:col-span-2">
          {ORDER.map((k) => {
            const spec = IMPORT_SPECS[k];
            return (
              <Card
                key={k}
                title={spec.title}
                actions={
                  <a href={`/import/template/${k}`} className="link text-sm">
                    Download template
                  </a>
                }
              >
                <p className="mb-3 text-sm text-ink-soft">{spec.description}</p>
                <div className="flex flex-wrap gap-1.5">
                  {spec.columns.map((c) => (
                    <span
                      key={c.key}
                      title={[c.help, c.aliases.length ? `Also accepted: ${c.aliases.join(", ")}` : ""].filter(Boolean).join(". ")}
                      className={`rounded px-2 py-0.5 font-mono text-[11px] ${c.required ? "bg-brand-pale text-brand-deep" : "bg-paper text-ink-soft"}`}
                    >
                      {c.key}
                      {c.required && " *"}
                    </span>
                  ))}
                </div>
              </Card>
            );
          })}
        </div>
      </div>

      {history.length > 0 && (
        <>
          <h2 className="mb-2 mt-8 text-sm font-semibold">Recent imports</h2>
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>File</th>
                  <th>Type</th>
                  <th className="num">Rows</th>
                  <th className="num">Imported</th>
                  <th className="num">Problems</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {history.map(({ run, userName }) => (
                  <tr key={run.id}>
                    <td className="whitespace-nowrap text-ink-soft">{formatTimestamp(run.createdAt)}</td>
                    <td>{run.fileName}</td>
                    <td className="text-ink-soft">{IMPORT_SPECS[run.kind as ImportKind]?.title ?? run.kind}</td>
                    <td className="num">{run.rowsTotal}</td>
                    <td className="num">{run.rowsImported}</td>
                    <td className="num">{run.errors.length}</td>
                    <td className="text-ink-soft">{userName ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
