import type { Metadata } from "next";
import { getDb } from "@/db";
import { PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { listSitePickerOptions } from "@/lib/fsm/queries";
import { notFound } from "next/navigation";
import { saveAsset } from "../actions";
import { AssetForm } from "../asset-form";

export const metadata: Metadata = { title: "Add asset · Brazely" };

export default async function NewAssetPage() {
  const ctx = await requireUser();
  if (!can(ctx, "manager")) notFound();
  const locations = await listSitePickerOptions(await getDb(), ctx.orgId);

  return (
    <>
      <PageHeader title="Add an asset" subtitle="Warranty coverage, quotes, and invoices can be added once it's saved." />
      <AssetForm
        action={saveAsset.bind(null, null)}
        categories={CATEGORY_NAMES}
        locations={locations}
        submitLabel="Save asset"
        initial={{
          name: "",
          category: "Refrigeration",
          locationId: locations[0]?.id ?? "",
          manufacturer: "",
          model: "",
          serial: "",
          installDate: "",
          purchaseCost: "",
          replacementLow: "",
          replacementHigh: "",
          usefulLifeYears: "",
          notes: "",
        }}
      />
    </>
  );
}
