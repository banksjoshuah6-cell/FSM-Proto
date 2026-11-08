import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { EmptyState, PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { todayIso } from "@/lib/domain/dates";
import { listAssetOptions, listVendorNames } from "@/lib/queries";
import { isUuid } from "@/lib/validation";
import { createRecord } from "../actions";
import { RecordForm } from "./record-form";

export const metadata: Metadata = { title: "Add quote or invoice · Brazely" };

export default async function NewRecordPage(props: PageProps<"/records/new">) {
  const ctx = await requireUser();
  if (!can(ctx, "manager")) notFound();
  const sp = await props.searchParams;
  const kind = sp.kind === "invoice" ? "invoice" : "quote";
  const assetId = typeof sp.assetId === "string" && isUuid(sp.assetId) ? sp.assetId : "";

  const db = await getDb();
  const [assets, vendors] = await Promise.all([listAssetOptions(db, ctx.orgId), listVendorNames(db, ctx.orgId)]);

  return (
    <>
      <PageHeader title={kind === "quote" ? "Add a quote" : "Add an invoice"} subtitle="Enter it line by line so Brazely can check each line against fair pricing." />
      {assets.length === 0 ? (
        <EmptyState title="Add an asset first">
          Quotes and invoices belong to a piece of equipment.{" "}
          <Link href="/assets/new" className="link">
            Add an asset
          </Link>
        </EmptyState>
      ) : (
        <RecordForm action={createRecord} initialKind={kind} assets={assets} vendors={vendors} defaultAssetId={assetId} today={todayIso()} />
      )}
    </>
  );
}
