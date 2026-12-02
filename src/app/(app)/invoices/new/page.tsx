import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getDb } from "@/db";
import { Icon } from "@/components/icons";
import { EmptyState, PageHeader } from "@/components/ui";
import { can, requireOfficeUser } from "@/lib/dal";
import { listBillableJobs } from "@/lib/fsm/invoices";
import { raiseInvoice } from "../actions";
import { InvoiceBuilder } from "../invoice-builder";

export const metadata: Metadata = { title: "Raise an invoice · Brazely" };

export default async function NewInvoicePage(props: PageProps<"/invoices/new">) {
  const ctx = await requireOfficeUser();
  if (!can(ctx, "manager")) notFound();

  const sp = await props.searchParams;
  const jobs = await listBillableJobs(await getDb(), ctx.orgId);

  return (
    <>
      <PageHeader
        title="Raise an invoice"
        subtitle="Pick a customer and the finished jobs to put on one bill. Billing them freezes those jobs, so nothing can change under the customer afterwards."
      />

      {jobs.length === 0 ? (
        <EmptyState title="Nothing is waiting to be billed">
          A job appears here once its{" "}
          <Link href="/sales-orders" className="link">
            sales order
          </Link>{" "}
          is marked ready to charge and it belongs to a customer. In-house work on your own estate has nobody to bill.
        </EmptyState>
      ) : (
        <div className="max-w-2xl">
          <InvoiceBuilder
            action={raiseInvoice}
            jobs={jobs}
            initialCustomerId={typeof sp.customer === "string" ? sp.customer : ""}
          />
        </div>
      )}

      <p className="mt-4">
        <Link href="/invoices" className="link inline-flex items-center gap-1 text-sm">
          <Icon name="back" size={14} /> All invoices
        </Link>
      </p>
    </>
  );
}
