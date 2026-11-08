"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { PRIORITY_LABEL } from "@/lib/domain/work-orders";

export interface WorkOrderFormValues {
  title: string;
  locationId: string;
  assetId: string;
  tradeId: string;
  priority: string;
  reportedProblem: string;
  poNumber: string;
  nte: string;
  requestedByName: string;
  requestedByPhone: string;
  promisedBy: string;
}

export interface SiteChoice {
  id: string;
  name: string;
  customerName: string | null;
}

export interface AssetChoice {
  id: string;
  name: string;
  locationId: string | null;
  category: string;
}

export function WorkOrderForm({
  action,
  initial,
  sites,
  assets,
  trades,
  submitLabel,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: WorkOrderFormValues;
  sites: SiteChoice[];
  assets: AssetChoice[];
  trades: { id: string; name: string }[];
  submitLabel: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = { ...initial, ...state?.values } as WorkOrderFormValues;
  const e = state?.fieldErrors ?? {};

  // Picking a site narrows the equipment list to what is actually there, which
  // is the difference between a 6-item list and a 400-item one.
  const [siteId, setSiteId] = useState(v.locationId);
  const assetsHere = siteId ? assets.filter((a) => a.locationId === siteId) : assets;

  return (
    <form action={formAction} className="card max-w-3xl space-y-5">
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="What needs doing" htmlFor="title" errors={e.title} className="sm:col-span-2">
          <input id="title" name="title" required className="input" defaultValue={v.title} placeholder="Walk-in cooler not holding temperature" />
        </Field>

        <Field label="Site" htmlFor="locationId" hint="The customer comes from the site." errors={e.locationId}>
          <select
            id="locationId"
            name="locationId"
            className="input"
            value={siteId}
            onChange={(event) => setSiteId(event.target.value)}
          >
            <option value="">No site</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.customerName ? `${s.customerName} — ${s.name}` : `${s.name} (in-house)`}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label="Equipment"
          htmlFor="assetId"
          hint={siteId ? "Equipment at the chosen site." : "Pick a site to narrow this down."}
          errors={e.assetId}
        >
          <select id="assetId" name="assetId" className="input" defaultValue={v.assetId} key={siteId}>
            <option value="">No specific equipment</option>
            {assetsHere.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name} · {a.category}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Trade" htmlFor="tradeId" errors={e.tradeId}>
          <select id="tradeId" name="tradeId" className="input" defaultValue={v.tradeId}>
            <option value="">Any trade</option>
            {trades.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </Field>

        <Field label="Priority" htmlFor="priority" errors={e.priority}>
          <select id="priority" name="priority" className="input" defaultValue={v.priority}>
            {Object.entries(PRIORITY_LABEL).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>

        <Field
          label="What the customer reported"
          htmlFor="reportedProblem"
          hint="In their words. The technician reads this on site."
          errors={e.reportedProblem}
          className="sm:col-span-2"
        >
          <textarea id="reportedProblem" name="reportedProblem" rows={3} className="input" defaultValue={v.reportedProblem} />
        </Field>

        <Field label="Reported by" htmlFor="requestedByName" errors={e.requestedByName}>
          <input id="requestedByName" name="requestedByName" className="input" defaultValue={v.requestedByName} />
        </Field>
        <Field label="Their phone" htmlFor="requestedByPhone" errors={e.requestedByPhone}>
          <input id="requestedByPhone" name="requestedByPhone" className="input" defaultValue={v.requestedByPhone} />
        </Field>
        <Field label="PO number" htmlFor="poNumber" errors={e.poNumber}>
          <input id="poNumber" name="poNumber" className="input" defaultValue={v.poNumber} />
        </Field>
        <Field label="Not to exceed ($)" htmlFor="nte" hint="The ceiling the customer authorised." errors={e.nte}>
          <input id="nte" name="nte" inputMode="decimal" className="input" defaultValue={v.nte} />
        </Field>
        <Field label="Promised by" htmlFor="promisedBy" errors={e.promisedBy} className="sm:col-span-2">
          <input id="promisedBy" name="promisedBy" type="datetime-local" className="input" defaultValue={v.promisedBy} />
        </Field>
      </div>
      <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
    </form>
  );
}
