"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import type { ActionState } from "@/lib/action-state";
import { centsToInput, formatMoney } from "@/lib/domain/money";
import { LINE_KINDS, LINE_KIND_LABEL } from "@/lib/labels";

/**
 * One quote line, read-only until you tap Edit.
 *
 * Inline rather than in a dialog, for the same reason the sales order does it:
 * a price only means anything next to the lines above and below it.
 */
export function QuoteLineEditor({
  line,
  action,
  remove,
}: {
  line: { id: string; description: string; quantity: number; unitPriceCents: number; kind: string };
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  remove: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // Closing on the save that actually lands, rather than in an effect that
  // would run on every later render.
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await action(prev, formData);
    if (result?.ok) setOpen(false);
    return result;
  }, undefined);
  const total = Math.round(line.quantity * line.unitPriceCents);
  // React resets an uncontrolled form after its action runs, errors included,
  // so the action hands back what was typed and one field gets corrected
  // instead of the whole row being retyped.
  const typed = state?.values;

  if (!open) {
    return (
      <tr>
        <td>
          <div className="text-ink">{line.description}</div>
          <div className="text-xs text-ink-faint">{LINE_KIND_LABEL[line.kind as keyof typeof LINE_KIND_LABEL] ?? line.kind}</div>
        </td>
        <td className="num">{line.quantity}</td>
        <td className="num">{formatMoney(line.unitPriceCents, { exact: true })}</td>
        <td className="num">{formatMoney(total, { exact: true })}</td>
        <td>
          <button type="button" onClick={() => setOpen(true)} className="link text-xs">
            Edit
          </button>
        </td>
      </tr>
    );
  }

  return (
    <tr className="bg-paper">
      <td colSpan={5}>
        <form action={formAction} className="space-y-2">
          <FormMessage state={state} />
          <div className="grid gap-2 sm:grid-cols-[1fr_7rem_6rem_8rem_auto]">
            <input
              name="description"
              defaultValue={typed?.description ?? line.description}
              required
              className="input"
              aria-label="Description"
            />
            <select name="kind" defaultValue={typed?.kind ?? line.kind} className="input" aria-label="Kind">
              {LINE_KINDS.map((kind) => (
                <option key={kind} value={kind}>
                  {LINE_KIND_LABEL[kind]}
                </option>
              ))}
            </select>
            <input
              name="quantity"
              defaultValue={typed?.quantity ?? String(line.quantity)}
              inputMode="decimal"
              className="input"
              aria-label="Quantity"
            />
            <input
              name="unitPrice"
              defaultValue={typed?.unitPrice ?? centsToInput(line.unitPriceCents)}
              inputMode="decimal"
              className="input"
              aria-label="Unit price"
            />
            <div className="flex gap-2">
              <SubmitButton>Save</SubmitButton>
              <button type="button" onClick={() => setOpen(false)} className="btn btn-secondary">
                Cancel
              </button>
            </div>
          </div>
        </form>
        <form action={remove} className="mt-2">
          <SubmitButton variant="danger" className="!px-2 !py-1 !text-xs" confirm="Remove this line?">
            Remove line
          </SubmitButton>
        </form>
      </td>
    </tr>
  );
}
