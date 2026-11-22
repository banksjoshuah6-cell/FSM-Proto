import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { listAssetChoices, listSiteOptions } from "@/lib/fsm/queries";
import { createQuote } from "../actions";
import { QuoteForm } from "../quote-form";

export const metadata: Metadata = { title: "New quote · Brazely" };

export default async function NewQuotePage(props: PageProps<"/quotes/new">) {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "manager")) notFound();

  const sp = await props.searchParams;
  const db = await getDb();
  const [sites, assets] = await Promise.all([listSiteOptions(db, ctx.orgId), listAssetChoices(db, ctx.orgId)]);

  return (
    <>
      <PageHeader
        title="New quote"
        subtitle="Price it up, then send it from your own email. Record what the customer says when they reply."
      />
      <QuoteForm
        action={createQuote}
        submitLabel="Start quote"
        sites={sites}
        assets={assets}
        initial={{
          title: "",
          // Pre-filled when this page is opened from a site or an asset.
          locationId: typeof sp.site === "string" ? sp.site : "",
          assetId: typeof sp.asset === "string" ? sp.asset : "",
          summary: "",
          validUntil: "",
        }}
      />
    </>
  );
}
