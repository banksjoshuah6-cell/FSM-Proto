"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";

export function WarrantyTermForm({ action }: { action: (prev: ActionState, formData: FormData) => Promise<ActionState> }) {
  const [state, formAction] = useActionState(action, undefined);
  const [coversAll, setCoversAll] = useState(false);
  const e = state?.fieldErrors ?? {};

  return (
    <form action={formAction} className="mt-4 space-y-3 border-t border-line pt-4">
      <p className="text-sm font-semibold">Add coverage</p>
      <FormMessage state={state} />
      <div className="grid gap-3 sm:grid-cols-3">
        <Field label="Component" htmlFor="component" errors={e.component}>
          <input
            id="component"
            name="component"
            required
            className="input"
            placeholder="Compressor"
            onChange={(ev) => setCoversAll(/parts\s*(&|and)\s*labor/i.test(ev.target.value))}
          />
        </Field>
        <Field label="Starts" htmlFor="startsOn" errors={e.startsOn}>
          <input id="startsOn" name="startsOn" type="date" className="input" />
        </Field>
        <Field label="Expires" htmlFor="expiresOn" errors={e.expiresOn}>
          <input id="expiresOn" name="expiresOn" type="date" required className="input" />
        </Field>
      </div>
      <label className="flex items-center gap-2 text-sm">
        <input type="checkbox" name="coversAll" checked={coversAll} onChange={(ev) => setCoversAll(ev.target.checked)} />
        Covers all parts &amp; labor (any repair on this asset)
      </label>
      {!coversAll && (
        <Field
          label="Work this covers (keywords)"
          htmlFor="keywords"
          hint="Comma-separated words that appear in quotes for covered work. Defaults to the component name."
          errors={e.keywords}
        >
          <input id="keywords" name="keywords" className="input" placeholder="compressor, condensing unit" />
        </Field>
      )}
      <SubmitButton variant="secondary" pendingText="Adding…">
        Add coverage
      </SubmitButton>
    </form>
  );
}
