"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import type { AssetChoice, SiteChoice } from "../work-orders/work-order-form";

export interface QuoteFormValues {
  title: string;
  locationId: string;
  assetId: string;
  summary: string;
  validUntil: string;
}

export function QuoteForm({
  action,
  initial,
  sites,
  assets,
  submitLabel,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: QuoteFormValues;
  sites: SiteChoice[];
  assets: AssetChoice[];
  submitLabel: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = { ...initial, ...state?.values } as QuoteFormValues;
  const e = state?.fieldErrors ?? {};

  // Same narrowing as the work order form: choosing a site cuts the equipment
  // list down to what is actually standing there.
  const [siteId, setSiteId] = useState(v.locationId);
  const assetsHere = siteId ? assets.filter((a) => a.locationId === siteId) : assets;

  return (
    <form action={formAction} className="card max-w-2xl">
      <FormMessage state={state} />

      <Field label="What are you quoting for?" htmlFor="title" errors={e.title}>
        <input id="title" name="title" defaultValue={v.title} className="input" required maxLength={160} />
      </Field>

      <Field
        label="Site"
        htmlFor="locationId"
        errors={e.locationId}
        hint="The site decides the customer, so the quote can never be addressed to someone who doesn't own the address."
      >
        <select
          id="locationId"
          name="locationId"
          value={siteId}
          onChange={(event) => setSiteId(event.target.value)}
          className="input"
        >
          <option value="">In-house — no customer</option>
          {sites.map((site) => (
            <option key={site.id} value={site.id}>
              {site.customerName ? `${site.customerName} — ${site.name}` : site.name}
            </option>
          ))}
        </select>
      </Field>

      <Field label="Equipment (optional)" htmlFor="assetId" errors={e.assetId}>
        <select id="assetId" name="assetId" defaultValue={v.assetId} className="input">
          <option value="">Not about one piece of equipment</option>
          {assetsHere.map((asset) => (
            <option key={asset.id} value={asset.id}>
              {asset.name} · {asset.category}
            </option>
          ))}
        </select>
      </Field>

      <Field
        label="Covering note"
        htmlFor="summary"
        errors={e.summary}
        hint="This is the part the customer actually reads. It goes at the top of the email."
      >
        <textarea id="summary" name="summary" defaultValue={v.summary} className="input min-h-28" maxLength={4000} />
      </Field>

      <Field label="Valid until (optional)" htmlFor="validUntil" errors={e.validUntil}>
        <input id="validUntil" name="validUntil" type="date" defaultValue={v.validUntil} className="input" />
      </Field>

      <SubmitButton>{submitLabel}</SubmitButton>
    </form>
  );
}
