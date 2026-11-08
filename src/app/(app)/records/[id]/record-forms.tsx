"use client";

import { useActionState, useId, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

export function RevisedPriceForm({ action }: { action: Action }) {
  const [state, formAction] = useActionState(action, undefined);
  return (
    <form action={formAction} className="space-y-2">
      <FormMessage state={state} />
      <Field label="Vendor's revised total ($)" htmlFor="newTotal" errors={state?.fieldErrors?.newTotal}>
        <div className="flex gap-2">
          <input id="newTotal" name="newTotal" inputMode="decimal" required className="input" defaultValue={state?.values?.newTotal} />
          <SubmitButton variant="success" pendingText="Saving…">
            Log savings
          </SubmitButton>
        </div>
      </Field>
    </form>
  );
}

export function ClaimOutcomeForm({ action }: { action: Action }) {
  const [state, formAction] = useActionState(action, undefined);
  const [outcome, setOutcome] = useState<"recovered" | "denied">("recovered");
  return (
    <form action={formAction} className="space-y-2">
      <FormMessage state={state} />
      <div className="flex gap-3 text-sm">
        <label className="flex items-center gap-1.5">
          <input type="radio" name="outcome" value="recovered" checked={outcome === "recovered"} onChange={() => setOutcome("recovered")} />
          Covered
        </label>
        <label className="flex items-center gap-1.5">
          <input type="radio" name="outcome" value="denied" checked={outcome === "denied"} onChange={() => setOutcome("denied")} />
          Denied
        </label>
      </div>
      {outcome === "recovered" && (
        <Field label="Amount the warranty covered ($)" htmlFor="amount" errors={state?.fieldErrors?.amount}>
          <input id="amount" name="amount" inputMode="decimal" className="input" defaultValue={state?.values?.amount} />
        </Field>
      )}
      <SubmitButton variant="secondary" pendingText="Saving…">
        Save outcome
      </SubmitButton>
    </form>
  );
}

export function LineBenchmarkForm({ action, initialLow, initialHigh }: { action: Action; initialLow: string; initialHigh: string }) {
  const [state, formAction] = useActionState(action, undefined);
  const [open, setOpen] = useState(false);
  // One of these per line item, so IDs must be unique.
  const uid = useId();
  if (!open)
    return (
      <button type="button" className="text-xs text-brand-deep underline" onClick={() => setOpen(true)}>
        {initialLow ? "Edit range" : "Set range"}
      </button>
    );
  return (
    <form action={formAction} className="mt-2 space-y-2 text-left">
      <FormMessage state={state} />
      <div className="flex flex-wrap items-end gap-2">
        <Field label="Low ($)" htmlFor={`${uid}-low`} errors={state?.fieldErrors?.low}>
          <input id={`${uid}-low`} name="low" inputMode="decimal" required className="input w-24" defaultValue={state?.values?.low ?? initialLow} />
        </Field>
        <Field label="High ($)" htmlFor={`${uid}-high`} errors={state?.fieldErrors?.high}>
          <input id={`${uid}-high`} name="high" inputMode="decimal" required className="input w-24" defaultValue={state?.values?.high ?? initialHigh} />
        </Field>
        <SubmitButton variant="secondary" pendingText="…">
          Save
        </SubmitButton>
      </div>
      <label className="flex items-center gap-1.5 text-xs text-ink-soft">
        <input type="checkbox" name="addToPriceBook" /> Also add to the price book
      </label>
    </form>
  );
}
