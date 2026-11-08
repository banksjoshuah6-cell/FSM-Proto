"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";

export interface AssetFormValues {
  name: string;
  category: string;
  locationId: string;
  manufacturer: string;
  model: string;
  serial: string;
  installDate: string;
  purchaseCost: string;
  replacementLow: string;
  replacementHigh: string;
  usefulLifeYears: string;
  notes: string;
}

export function AssetForm({
  action,
  initial,
  categories,
  locations,
  submitLabel,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: AssetFormValues;
  categories: string[];
  locations: { id: string; name: string }[];
  submitLabel: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = { ...initial, ...state?.values } as AssetFormValues & { newLocation?: string };
  const e = state?.fieldErrors ?? {};

  return (
    <form action={formAction} className="card max-w-3xl space-y-5">
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Asset name" htmlFor="name" errors={e.name} className="sm:col-span-2">
          <input id="name" name="name" required className="input" defaultValue={v.name} placeholder="Walk-in Cooler Compressor" />
        </Field>
        <Field label="Category" htmlFor="category" errors={e.category}>
          <select id="category" name="category" className="input" defaultValue={v.category}>
            {categories.map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </Field>
        <Field label="Location" htmlFor="locationId" hint="Or type a new location below." errors={e.locationId}>
          <select id="locationId" name="locationId" className="input" defaultValue={v.locationId}>
            <option value="">No location</option>
            {locations.map((l) => (
              <option key={l.id} value={l.id}>
                {l.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label="New location (optional)" htmlFor="newLocation" errors={e.newLocation} className="sm:col-span-2">
          <input id="newLocation" name="newLocation" className="input" defaultValue={v.newLocation} placeholder="Riverside Grill – Austin, TX" />
        </Field>
        <Field label="Manufacturer" htmlFor="manufacturer" errors={e.manufacturer}>
          <input id="manufacturer" name="manufacturer" className="input" defaultValue={v.manufacturer} />
        </Field>
        <Field label="Model" htmlFor="model" errors={e.model}>
          <input id="model" name="model" className="input" defaultValue={v.model} />
        </Field>
        <Field label="Serial number" htmlFor="serial" errors={e.serial}>
          <input id="serial" name="serial" className="input" defaultValue={v.serial} />
        </Field>
        <Field label="Install date" htmlFor="installDate" errors={e.installDate}>
          <input id="installDate" name="installDate" type="date" className="input" defaultValue={v.installDate} />
        </Field>
        <Field label="Purchase cost ($)" htmlFor="purchaseCost" errors={e.purchaseCost}>
          <input id="purchaseCost" name="purchaseCost" inputMode="decimal" className="input" defaultValue={v.purchaseCost} />
        </Field>
        <Field label="Useful life (years)" htmlFor="usefulLifeYears" hint="Leave blank to use the typical life for the category." errors={e.usefulLifeYears}>
          <input id="usefulLifeYears" name="usefulLifeYears" inputMode="numeric" className="input" defaultValue={v.usefulLifeYears} />
        </Field>
        <Field label="Replacement cost, low ($)" htmlFor="replacementLow" errors={e.replacementLow}>
          <input id="replacementLow" name="replacementLow" inputMode="decimal" className="input" defaultValue={v.replacementLow} />
        </Field>
        <Field label="Replacement cost, high ($)" htmlFor="replacementHigh" errors={e.replacementHigh}>
          <input id="replacementHigh" name="replacementHigh" inputMode="decimal" className="input" defaultValue={v.replacementHigh} />
        </Field>
        <Field label="Notes" htmlFor="notes" errors={e.notes} className="sm:col-span-2">
          <textarea id="notes" name="notes" rows={3} className="input" defaultValue={v.notes} />
        </Field>
      </div>
      <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
    </form>
  );
}
