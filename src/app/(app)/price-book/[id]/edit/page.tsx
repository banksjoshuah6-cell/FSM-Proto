import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, eq } from "drizzle-orm";
import { getDb, schema } from "@/db";
import { Icon } from "@/components/icons";
import { PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { CATEGORY_NAMES } from "@/lib/domain/categories";
import { centsToInput } from "@/lib/domain/money";
import { isUuid } from "@/lib/validation";
import { updatePriceBookItem } from "../../actions";
import { PriceBookForm, type PriceBookItemValues } from "../../price-book-form";

export const metadata: Metadata = { title: "Edit price · Brazely" };

/**
 * An existing row turned into form values.
 *
 * Here rather than beside the form, because the form is a Client Component and
 * every export of one becomes a client reference: calling this from a Server
 * Component would throw at render. The type is fine to import — types are
 * erased.
 */
function itemToValues(item: {
  name: string;
  kind: string;
  unit: string;
  category: string | null;
  sku: string | null;
  unitCostCents: number | null;
  stockTracked: boolean;
  lowCents: number;
  highCents: number;
  keywords: string;
  notes: string;
}): PriceBookItemValues {
  return {
    name: item.name,
    kind: item.kind,
    unit: item.unit,
    category: item.category ?? "",
    sku: item.sku ?? "",
    cost: item.unitCostCents === null ? "" : centsToInput(item.unitCostCents),
    stockTracked: item.stockTracked,
    low: centsToInput(item.lowCents),
    high: centsToInput(item.highCents),
    keywords: item.keywords,
    notes: item.notes,
  };
}

export default async function EditPriceBookItemPage(props: PageProps<"/price-book/[id]/edit">) {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "admin")) notFound();
  const { id } = await props.params;
  if (!isUuid(id)) notFound();

  const db = await getDb();
  const [item] = await db
    .select()
    .from(schema.priceBookItems)
    .where(and(eq(schema.priceBookItems.organizationId, ctx.orgId), eq(schema.priceBookItems.id, id)))
    .limit(1);
  if (!item) notFound();

  return (
    <>
      <PageHeader
        title={`Edit ${item.name}`}
        subtitle="Correcting it here keeps every job, quote and stock movement that already references it."
      />
      <div className="max-w-xl">
        <PriceBookForm
          action={updatePriceBookItem.bind(null, item.id)}
          categories={CATEGORY_NAMES}
          initial={itemToValues(item)}
          submitLabel="Save changes"
        />
        <p className="mt-4">
          <Link href="/price-book" className="link inline-flex items-center gap-1 text-sm">
            <Icon name="back" size={14} /> Price book
          </Link>
        </p>
      </div>
    </>
  );
}
