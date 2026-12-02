"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { LINE_KIND_LABEL, LINE_KINDS } from "@/lib/labels";

export interface PriceBookItemValues {
  name: string;
  kind: string;
  unit: string;
  category: string;
  sku: string;
  cost: string;
  stockTracked: boolean;
  low: string;
  high: string;
  keywords: string;
  notes: string;
}

const BLANK: PriceBookItemValues = {
  name: "",
  kind: "part",
  unit: "each",
  category: "",
  sku: "",
  cost: "",
  stockTracked: false,
  low: "",
  high: "",
  keywords: "",
  notes: "",
};

export function PriceBookForm({
  action,
  categories,
  initial,
  submitLabel = "Add to price book",
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  categories: string[];
  initial?: PriceBookItemValues;
  submitLabel?: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const base = initial ?? BLANK;
  const v = { ...base, ...state?.values } as PriceBookItemValues;
  const e = state?.fieldErrors ?? {};

  // Only a part can be stocked, so the stock fields follow the type rather than
  // sitting there inviting somebody to put a balance against an hour of labour.
  const [kind, setKind] = useState(String(v.kind));
  const stockable = kind === "part";

  return (
    <form action={formAction} className="space-y-3">
      <FormMessage state={state} />
      <Field label="Part or service" htmlFor="name" errors={e.name}>
        <input id="name" name="name" required className="input" defaultValue={v.name} placeholder="Blower motor" />
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Type" htmlFor="kind">
          <select
            id="kind"
            name="kind"
            className="input"
            value={kind}
            onChange={(event) => setKind(event.target.value)}
          >
            {LINE_KINDS.map((k) => (
              <option key={k} value={k}>
                {LINE_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Priced per" htmlFor="unit">
          <select id="unit" name="unit" className="input" defaultValue={v.unit}>
            <option value="each">Each</option>
            <option value="hour">Hour</option>
            <option value="trip">Trip</option>
            <option value="job">Job (flat, any hours)</option>
          </select>
        </Field>
      </div>
      <Field label="Equipment category" htmlFor="category" hint="Leave on “Any” unless the price differs by category.">
        <select id="category" name="category" className="input" defaultValue={v.category}>
          <option value="">Any category</option>
          {categories.map((c) => (
            <option key={c}>{c}</option>
          ))}
        </select>
      </Field>

      {stockable && (
        <div className="rounded-md border border-line p-3">
          <div className="grid grid-cols-2 gap-3">
            <Field label="Part number" htmlFor="sku" errors={e.sku} hint="What you order it by.">
              <input id="sku" name="sku" className="input" defaultValue={v.sku} placeholder="CC-4471" />
            </Field>
            <Field label="Cost ($)" htmlFor="cost" errors={e.cost} hint="What you pay, not what you charge.">
              <input id="cost" name="cost" inputMode="decimal" className="input" defaultValue={v.cost} />
            </Field>
          </div>
          <label className="mt-2 flex items-start gap-2 text-sm text-ink">
            <input
              type="checkbox"
              name="stockTracked"
              defaultChecked={v.stockTracked}
              className="mt-0.5 h-4 w-4 accent-[var(--color-brand-deep)]"
            />
            <span>
              Keep stock of this
              <span className="block text-xs text-ink-soft">
                Counts it on the vans and in the warehouse, and takes one off when a technician logs it on a job.
              </span>
            </span>
          </label>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3">
        <Field label="From ($)" htmlFor="low" errors={e.low}>
          <input id="low" name="low" inputMode="decimal" required className="input" defaultValue={v.low} />
        </Field>
        <Field label="To ($)" htmlFor="high" errors={e.high}>
          <input id="high" name="high" inputMode="decimal" required className="input" defaultValue={v.high} />
        </Field>
      </div>
      <p className="text-xs text-ink-soft">
        For typical labor on a specific repair, choose Labor priced per <strong>Job</strong> and name the repair (e.g. “Blower motor replacement”). Bare
        “Labor — 3.5 hrs” lines are then checked against it.
      </p>
      <Field label="Also matches (keywords)" htmlFor="keywords" hint="Comma-separated other ways it gets written, e.g. fan motor, ECM motor." errors={e.keywords}>
        <input id="keywords" name="keywords" className="input" defaultValue={v.keywords} />
      </Field>
      <Field label="Source or notes" htmlFor="notes" errors={e.notes}>
        <input id="notes" name="notes" className="input" defaultValue={v.notes} placeholder="Grainger list price, Q3 2026" />
      </Field>
      <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
    </form>
  );
}
