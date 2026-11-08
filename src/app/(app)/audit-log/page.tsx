import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { EmptyState, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { formatTimestamp } from "@/lib/domain/dates";
import { listAuditLog } from "@/lib/queries";

export const metadata: Metadata = { title: "Audit log · Brazely" };

const LINKS: Record<string, string> = { asset: "/assets/", record: "/records/" };

export default async function AuditLogPage() {
  const ctx = await requireUser();
  if (!can(ctx, "admin")) notFound();
  const entries = await listAuditLog(await getDb(), ctx.orgId, 300);

  return (
    <>
      <PageHeader title="Audit log" subtitle="Who approved, paid, changed, and imported what. The most recent 300 actions." />
      {entries.length === 0 ? (
        <EmptyState title="No activity yet" />
      ) : (
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th>When</th>
                <th>Who</th>
                <th>What</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(({ entry, userName }) => {
                const base = entry.entityType ? LINKS[entry.entityType] : undefined;
                return (
                  <tr key={entry.id}>
                    <td className="whitespace-nowrap text-ink-soft">{formatTimestamp(entry.createdAt)}</td>
                    <td className="whitespace-nowrap">{userName ?? "—"}</td>
                    <td>
                      {base && entry.entityId ? (
                        <Link href={base + entry.entityId} className="link font-normal">
                          {entry.action}
                        </Link>
                      ) : (
                        entry.action
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
