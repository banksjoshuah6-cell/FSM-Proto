"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { formatMoney } from "@/lib/domain/money";
import { INVOICE_TERMS_LABEL } from "@/lib/domain/invoices";
import type { BillableJob } from "@/lib/fsm/invoices";

const TERMS = ["on_receipt", "net_7", "net_15", "net_30", "net_60"] as const;

/**
 * Picks a customer, then the finished jobs to put on one bill.
 *
 * Client-side because choosing a customer has to narrow the job list
 * immediately — an invoice covers one customer, and showing somebody else's
 * jobs as tickable is an invitation to bill the wrong person. Every job is
 * re-checked on the server anyway: still ready, still theirs, still unbilled.
 */
export function InvoiceBuilder({
  action,
  jobs,
  initialCustomerId,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  jobs: BillableJob[];
  initialCustomerId: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const e = state?.fieldErrors ?? {};

  const customers = [...new Map(jobs.map((job) => [job.customerId, job.customerName])).entries()]
    .map(([id, name]) => ({ id, name }))
    .sort((a, b) => a.name.localeCompare(b.name));

  const [customerId, setCustomerId] = useState(
    customers.some((c) => c.id === initialCustomerId) ? initialCustomerId : (customers[0]?.id ?? ""),
  );
  const theirs = jobs.filter((job) => job.customerId === customerId);

  // Ticked by default: the common case is billing everything outstanding for
  // this customer, and un-ticking the odd one is less work than ticking six.
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const isPicked = (id: string) => picked[id] ?? true;
  const chosen = theirs.filter((job) => isPicked(job.salesOrderId));
  const total = chosen.reduce((sum, job) => sum + job.totalCents, 0);

  return (
    <form action={formAction} className="card">
      <FormMessage state={state} />

      <Field label="Customer" htmlFor="customerId" errors={e.customerId}>
        <select
          id="customerId"
          name="customerId"
          className="input"
          value={customerId}
          onChange={(event) => setCustomerId(event.target.value)}
        >
          {customers.map((customer) => (
            <option key={customer.id} value={customer.id}>
              {customer.name}
            </option>
          ))}
        </select>
      </Field>

      <fieldset className="mt-4">
        <legend className="text-[11px] font-semibold uppercase tracking-wide text-ink-soft">Jobs to bill</legend>
        <div className="mt-2 space-y-2">
          {theirs.map((job) => (
            <label
              key={job.salesOrderId}
              className="flex items-start gap-3 rounded-md border border-line p-3 text-sm"
            >
              <input
                type="checkbox"
                name="salesOrderIds"
                value={job.salesOrderId}
                checked={isPicked(job.salesOrderId)}
                onChange={(event) =>
                  setPicked((current) => ({ ...current, [job.salesOrderId]: event.target.checked }))
                }
                className="mt-0.5 h-4 w-4 accent-[var(--color-brand-deep)]"
              />
              <span className="flex-1">
                <span className="font-medium text-ink">{job.workOrderTitle}</span>
                <span className="block text-xs text-ink-soft">
                  {job.workOrderNumber} · {job.salesOrderNumber} · {job.lineCount} line
                  {job.lineCount === 1 ? "" : "s"}
                </span>
              </span>
              <span className="num font-medium text-ink">{formatMoney(job.totalCents)}</span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mt-4 grid gap-3 sm:grid-cols-2">
        <Field label="Payment terms" htmlFor="terms" errors={e.terms}>
          <select id="terms" name="terms" className="input" defaultValue="net_30">
            {TERMS.map((term) => (
              <option key={term} value={term}>
                {INVOICE_TERMS_LABEL[term]}
              </option>
            ))}
          </select>
        </Field>
        <div className="flex items-end">
          <p className="text-sm text-ink-soft">
            {chosen.length} job{chosen.length === 1 ? "" : "s"} ·{" "}
            <span className="font-semibold text-ink">{formatMoney(total)}</span>
          </p>
        </div>
      </div>

      <Field label="Note on the invoice" htmlFor="notes" errors={e.notes} className="mt-3">
        <textarea id="notes" name="notes" className="input min-h-20" maxLength={2000} />
      </Field>

      <div className="mt-4">
        <SubmitButton pendingText="Raising…">Raise invoice</SubmitButton>
      </div>
    </form>
  );
}
