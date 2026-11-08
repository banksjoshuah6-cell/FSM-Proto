"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { SavingsType } from "@/db/schema";
import type { ActionState } from "@/lib/action-state";
import { SAVINGS_TYPE_LABEL } from "@/lib/labels";

export function SavingsForm({
  action,
  assets,
  today,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  assets: { id: string; label: string }[];
  today: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = state?.values ?? {};
  const e = state?.fieldErrors ?? {};

  return (
    <form action={formAction} className="space-y-3">
      <FormMessage state={state} />
      <Field label="Type" htmlFor="type">
        <select id="type" name="type" className="input" defaultValue={v.type ?? "repair_avoided"}>
          {(Object.keys(SAVINGS_TYPE_LABEL) as SavingsType[]).map((t) => (
            <option key={t} value={t}>
              {SAVINGS_TYPE_LABEL[t]}
            </option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Amount ($)" htmlFor="amount" errors={e.amount}>
          <input id="amount" name="amount" inputMode="decimal" required className="input" defaultValue={v.amount} />
        </Field>
        <Field label="Date" htmlFor="occurredOn" errors={e.occurredOn}>
          <input id="occurredOn" name="occurredOn" type="date" required className="input" defaultValue={v.occurredOn ?? today} />
        </Field>
      </div>
      <Field label="Asset (optional)" htmlFor="assetId">
        <select id="assetId" name="assetId" className="input" defaultValue={v.assetId ?? ""}>
          <option value="">Not tied to one asset</option>
          {assets.map((a) => (
            <option key={a.id} value={a.id}>
              {a.label}
            </option>
          ))}
        </select>
      </Field>
      <Field label="What happened" htmlFor="note" errors={e.note}>
        <textarea id="note" name="note" rows={3} required className="input" defaultValue={v.note} placeholder="Second vendor call for the same issue cancelled before dispatch." />
      </Field>
      <SubmitButton pendingText="Saving…">Add to ledger</SubmitButton>
    </form>
  );
}
