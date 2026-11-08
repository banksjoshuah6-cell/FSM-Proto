"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { CUSTOMER_STATUS_LABEL } from "@/lib/labels";

export interface CustomerFormValues {
  name: string;
  status: string;
  accountRef: string;
  billingEmail: string;
  phone: string;
  poRequired: boolean;
  defaultLaborRate: string;
  notes: string;
}

export function CustomerForm({
  action,
  initial,
  submitLabel,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: CustomerFormValues;
  submitLabel: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  // A failed submit returns its raw strings, so the form refills exactly as typed.
  const v = { ...initial, ...state?.values } as CustomerFormValues;
  const e = state?.fieldErrors ?? {};
  const poRequired = state?.values ? state.values.poRequired === "on" : initial.poRequired;

  return (
    <form action={formAction} className="card max-w-3xl space-y-5">
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Customer name" htmlFor="name" errors={e.name} className="sm:col-span-2">
          <input id="name" name="name" required className="input" defaultValue={v.name} placeholder="Riverside Restaurant Group" />
        </Field>
        <Field label="Status" htmlFor="status" errors={e.status}>
          <select id="status" name="status" className="input" defaultValue={v.status}>
            {Object.entries(CUSTOMER_STATUS_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Account reference" htmlFor="accountRef" hint="Their ID in your accounting system, used when importing." errors={e.accountRef}>
          <input id="accountRef" name="accountRef" className="input" defaultValue={v.accountRef} placeholder="ACME-0421" />
        </Field>
        <Field label="Billing email" htmlFor="billingEmail" errors={e.billingEmail}>
          <input id="billingEmail" name="billingEmail" type="email" className="input" defaultValue={v.billingEmail} />
        </Field>
        <Field label="Phone" htmlFor="phone" errors={e.phone}>
          <input id="phone" name="phone" className="input" defaultValue={v.phone} />
        </Field>
        <Field label="Standard labor rate ($/hour)" htmlFor="defaultLaborRate" hint="Leave blank to use your price book." errors={e.defaultLaborRate}>
          <input id="defaultLaborRate" name="defaultLaborRate" inputMode="decimal" className="input" defaultValue={v.defaultLaborRate} />
        </Field>
        <div className="flex items-end">
          <label htmlFor="poRequired" className="flex cursor-pointer items-center gap-2 text-sm text-ink">
            <input id="poRequired" name="poRequired" type="checkbox" defaultChecked={poRequired} className="size-4 accent-brand" />
            A purchase order number is required
          </label>
        </div>
        <Field label="Notes" htmlFor="notes" errors={e.notes} className="sm:col-span-2">
          <textarea id="notes" name="notes" rows={3} className="input" defaultValue={v.notes} />
        </Field>
      </div>
      <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
    </form>
  );
}
