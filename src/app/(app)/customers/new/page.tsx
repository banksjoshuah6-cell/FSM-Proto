import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { saveCustomer } from "../actions";
import { CustomerForm } from "../customer-form";

export const metadata: Metadata = { title: "Add customer · Brazely" };

export default async function NewCustomerPage() {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "admin")) notFound();

  return (
    <>
      <PageHeader title="Add customer" subtitle="You can add their sites straight after saving." />
      <CustomerForm
        action={saveCustomer.bind(null, null)}
        submitLabel="Add customer"
        initial={{
          name: "",
          status: "active",
          accountRef: "",
          billingEmail: "",
          phone: "",
          poRequired: false,
          defaultLaborRate: "",
          notes: "",
        }}
      />
    </>
  );
}
