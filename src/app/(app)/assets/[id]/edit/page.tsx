import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { PageHeader } from "@/components/ui";
import { can, requireUser } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { todayIso } from "@/lib/domain/dates";
import { centsToInput } from "@/lib/domain/money";
import { listSitePickerOptions } from "@/lib/fsm/queries";
import { getAsset } from "@/lib/queries";
import { isUuid } from "@/lib/validation";
import { saveAsset } from "../../actions";
import { AssetForm } from "../../asset-form";

export const metadata: Metadata = { title: "Edit asset · Brazely" };

export default async function EditAssetPage(props: PageProps<"/assets/[id]/edit">) {
  const ctx = await requireUser();
  const { id } = await props.params;
  if (!can(ctx, "manager") || !isUuid(id)) notFound();
  const db = await getDb();
  const [asset, locations] = await Promise.all([getAsset(db, ctx.orgId, id, todayIso()), listSitePickerOptions(db, ctx.orgId)]);
  if (!asset) notFound();

  return (
    <>
      <PageHeader title={`Edit ${asset.name}`} />
      <AssetForm
        action={saveAsset.bind(null, asset.id)}
        categories={CATEGORY_NAMES}
        locations={locations}
        submitLabel="Save changes"
        initial={{
          name: asset.name,
          category: asset.category,
          locationId: asset.locationId ?? "",
          manufacturer: asset.manufacturer,
          model: asset.model,
          serial: asset.serial,
          installDate: asset.installDate ?? "",
          purchaseCost: centsToInput(asset.purchaseCostCents),
          replacementLow: centsToInput(asset.replacementLowCents),
          replacementHigh: centsToInput(asset.replacementHighCents),
          usefulLifeYears: asset.usefulLifeYears?.toString() ?? "",
          notes: asset.notes,
        }}
      />
    </>
  );
}
