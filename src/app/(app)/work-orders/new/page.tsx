import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { listAssetChoices, listSiteOptions, listTrades } from "@/lib/fsm/queries";
import { createWorkOrder } from "../actions";
import { WorkOrderForm } from "../work-order-form";

export const metadata: Metadata = { title: "New work order · Brazely" };

export default async function NewWorkOrderPage(props: PageProps<"/work-orders/new">) {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "manager")) notFound();

  const sp = await props.searchParams;
  const db = await getDb();
  const [sites, assets, trades] = await Promise.all([
    listSiteOptions(db, ctx.orgId),
    listAssetChoices(db, ctx.orgId),
    listTrades(db, ctx.orgId),
  ]);

  return (
    <>
      <PageHeader title="New work order" subtitle="It opens with one visit waiting in the dispatch backlog." />
      <WorkOrderForm
        action={createWorkOrder}
        submitLabel="Open work order"
        sites={sites}
        assets={assets}
        trades={trades}
        initial={{
          title: "",
          // Pre-filled when this page is opened from a site or an asset.
          locationId: typeof sp.site === "string" ? sp.site : "",
          assetId: typeof sp.asset === "string" ? sp.asset : "",
          tradeId: "",
          priority: "standard",
          reportedProblem: "",
          poNumber: "",
          nte: "",
          requestedByName: "",
          requestedByPhone: "",
          promisedBy: "",
        }}
      />
    </>
  );
}
