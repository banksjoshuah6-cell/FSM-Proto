"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { LINE_KIND_LABEL, LINE_KINDS } from "@/lib/labels";

export function PriceBookForm({
  action,
  categories,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  categories: string[];
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = state?.values ?? {};
  const e = state?.fieldErrors ?? {};

  return (
    <form action={formAction} className="space-y-3">
      <FormMessage state={state} />
      <Field label="Part or service" htmlFor="name" errors={e.name}>
        <input id="name" name="name" required className="input" defaultValue={v.name} placeholder="Blower motor" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type" htmlFor="kind">
          <select id="kind" name="kind" className="input" defaultValue={v.kind ?? "part"}>
            {LINE_KINDS.map((k) => (
              <option key={k} value={k}>
                {LINE_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priced per" htmlFor="unit">
          <select id="unit" name="unit" className="input" defaultValue={v.unit ?? "each"}>
            <option value="each">Each</option>
            <option value="hour">Hour</option>
            <option value="trip">Trip</option>
            <option value="job">Job (flat, any hours)</option>
          </select>
        </Field>
      </div>
      <Field label="Equipment category" htmlFor="category" hint="Leave on “Any” unless the price differs by category.">
        <select id="category" name="category" className="input" defaultValue={v.category ?? ""}>
          <option value="">Any category</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Fair low ($)" htmlFor="low" errors={e.low}>
          <input id="low" name="low" inputMode="decimal" required className="input" defaultValue={v.low} />
        </Field>
        <Field label="Fair high ($)" htmlFor="high" errors={e.high}>
          <input id="high" name="high" inputMode="decimal" required className="input" defaultValue={v.high} />
        </Field>
      </div>
      <p className="text-xs text-ink-soft">
        For typical labor on a specific repair, choose Labor priced per <strong>Job</strong> and name the repair (e.g. “Blower motor replacement”). Bare
        “Labor — 3.5 hrs” lines are then checked against it.
      </p>
      <Field label="Also matches (keywords)" htmlFor="keywords" hint="Comma-separated other ways vendors write it, e.g. fan motor, ECM motor." errors={e.keywords}>
        <input id="keywords" name="keywords" className="input" defaultValue={v.keywords} />
      </Field>
      <Field label="Source or notes" htmlFor="notes" errors={e.notes}>
        <input id="notes" name="notes" className="input" defaultValue={v.notes} placeholder="Grainger list price, Q3 2026" />
      </Field>
      <SubmitButton pendingText="Adding…">Add to price book</SubmitButton>
    </form>
  );
}
