import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { centsToInput } from "@/lib/domain/money";
import { getCustomer } from "@/lib/fsm/queries";
import { isUuid } from "@/lib/validation";
import { saveCustomer } from "../../actions";
import { CustomerForm } from "../../customer-form";

export const metadata: Metadata = { title: "Edit customer · Brazely" };

export default async function EditCustomerPage(props: PageProps<"/customers/[id]/edit">) {
  const ctx = await requireOfficeUser();
  const { id } = await props.params;
  if (!can(ctx, "admin") || !isUuid(id)) notFound();

  const customer = await getCustomer(await getDb(), ctx.orgId, id);
  if (!customer) notFound();

  return (
    <>
      <PageHeader title={`Edit ${customer.name}`} />
      <CustomerForm
        action={saveCustomer.bind(null, customer.id)}
        submitLabel="Save customer"
        initial={{
          name: customer.name,
          status: customer.status,
          accountRef: customer.accountRef ?? "",
          billingEmail: customer.billingEmail,
          phone: customer.phone,
          poRequired: customer.poRequired,
          defaultLaborRate: centsToInput(customer.defaultLaborRateCents),
          notes: customer.notes,
        }}
      />
    </>
  );
}
