"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Icon } from "@/components/icons";
import { Field } from "@/components/ui";
import type { LineKind } from "@/db/schema";
import type { ActionState } from "@/lib/action-state";
import { formatMoney, parseMoneyToCents } from "@/lib/domain/money";
import { LINE_KIND_LABEL, LINE_KINDS } from "@/lib/labels";

interface Line {
  key: number;
  description: string;
  kind: LineKind;
  quantity: string;
  amount: string;
}

let nextKey = 1;
const blankLine = (kind: LineKind = "part"): Line => ({ key: nextKey++, description: "", kind, quantity: "1", amount: "" });

export function RecordForm({
  action,
  initialKind,
  assets,
  vendors,
  defaultAssetId,
  today,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initialKind: "quote" | "invoice";
  assets: { id: string; label: string }[];
  vendors: string[];
  defaultAssetId: string;
  today: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const [kind, setKind] = useState(initialKind);
  const [lines, setLines] = useState<Line[]>(() => [blankLine("part"), blankLine("labor")]);
  const v = state?.values ?? {};
  const e = state?.fieldErrors ?? {};

  const filled = lines.filter((l) => l.description.trim() || l.amount.trim());
  const lineTotal = filled.reduce((s, l) => s + (parseMoneyToCents(l.amount) ?? 0), 0);
  const update = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));

  return (
    <form action={formAction} className="card max-w-4xl space-y-5">
      <FormMessage state={state} />
      <input
        type="hidden"
        name="lines"
        value={JSON.stringify(filled.map(({ description, kind: k, quantity, amount }) => ({ description, kind: k, quantity, amount })))}
      />

      <fieldset>
        <legend className="label">This is a</legend>
        <div className="flex gap-2">
          {(["quote", "invoice"] as const).map((k) => (
            <label key={k} className={`btn ${kind === k ? "btn-primary" : "btn-secondary"}`}>
              <input type="radio" name="kind" value={k} checked={kind === k} onChange={() => setKind(k)} className="sr-only" />
              {k === "quote" ? "Quote (needs a decision)" : "Invoice (work done)"}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Asset" htmlFor="assetId" errors={e.assetId} className="sm:col-span-2">
          <select id="assetId" name="assetId" className="input" defaultValue={v.assetId ?? defaultAssetId} required>
            <option value="">Choose an asset…</option>
            {assets.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Vendor" htmlFor="vendorName" errors={e.vendorName}>
          <input id="vendorName" name="vendorName" list="vendor-names" required className="input" defaultValue={v.vendorName} />
          <datalist id="vendor-names">
            {vendors.map((name) => (
              <option key={name} value={name} />
            ))}
          </datalist>
        </Field>
        <Field label={kind === "quote" ? "Quote number" : "Invoice number"} htmlFor="docNumber" hint="Prevents entering the same document twice." errors={e.docNumber}>
          <input id="docNumber" name="docNumber" className="input" defaultValue={v.docNumber} />
        </Field>
        <Field label="Date" htmlFor="issuedOn" errors={e.issuedOn}>
          <input id="issuedOn" name="issuedOn" type="date" required className="input" defaultValue={v.issuedOn ?? today} />
        </Field>
        {kind === "invoice" ? (
          <Field label="Status" htmlFor="invoiceStatus">
            <select id="invoiceStatus" name="invoiceStatus" className="input" defaultValue={v.invoiceStatus ?? "unpaid"}>
              <option value="unpaid">Unpaid</option>
              <option value="paid">Already paid</option>
            </select>
          </Field>
        ) : (
          <div />
        )}
        <Field label="Work description" htmlFor="description" errors={e.description} className="sm:col-span-2">
          <input id="description" name="description" className="input" defaultValue={v.description} placeholder="Blower motor and capacitor replacement" />
        </Field>
      </div>

      <div>
        <div className="mb-2 flex items-end justify-between">
          <div>
            <p className="label !mb-0">Line items</p>
            <p className="text-xs text-ink-soft">Lines are checked against your price book. For labor, put the hours in Qty.</p>
          </div>
        </div>
        <div className="space-y-2">
          <div className="hidden grid-cols-[1fr_120px_90px_120px_36px] gap-2 text-xs font-semibold text-ink-soft sm:grid">
            <span>Description</span>
            <span>Type</span>
            <span>Qty / hours</span>
            <span>Amount ($)</span>
            <span />
          </div>
          {lines.map((line) => (
            <div key={line.key} className="grid grid-cols-2 gap-2 rounded-md border border-line p-2 sm:grid-cols-[1fr_120px_90px_120px_36px] sm:border-0 sm:p-0">
              <input
                aria-label="Description"
                className="input col-span-2 sm:col-span-1"
                placeholder="Blower motor (OEM)"
                value={line.description}
                onChange={(ev) => update(line.key, { description: ev.target.value })}
              />
              <select aria-label="Type" className="input" value={line.kind} onChange={(ev) => update(line.key, { kind: ev.target.value as LineKind })}>
                {LINE_KINDS.map((k) => (
                  <option key={k} value={k}>
                    {LINE_KIND_LABEL[k]}
                  </option>
                ))}
              </select>
              <input aria-label="Quantity" inputMode="decimal" className="input" value={line.quantity} onChange={(ev) => update(line.key, { quantity: ev.target.value })} />
              <input aria-label="Amount" inputMode="decimal" className="input" placeholder="0.00" value={line.amount} onChange={(ev) => update(line.key, { amount: ev.target.value })} />
              <button
                type="button"
                aria-label="Remove line"
                className="btn btn-secondary !px-2"
                onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((l) => l.key !== line.key) : [blankLine()]))}
              >
                ×
              </button>
            </div>
          ))}
        </div>
        <button type="button" className="btn btn-secondary mt-2" onClick={() => setLines((ls) => [...ls, blankLine()])}>
          <Icon name="plus" size={14} /> Add line
        </button>
      </div>

      {filled.length > 0 ? (
        <p className="text-sm">
          Total: <strong>{formatMoney(lineTotal, { exact: true })}</strong> <span className="text-ink-soft">(sum of the lines)</span>
        </p>
      ) : (
        <Field label="Total ($)" htmlFor="total" hint="Only needed when there are no line items." errors={e.total}>
          <input id="total" name="total" inputMode="decimal" className="input max-w-xs" defaultValue={v.total} />
        </Field>
      )}

      <SubmitButton pendingText="Saving…">Save {kind}</SubmitButton>
    </form>
  );
}
