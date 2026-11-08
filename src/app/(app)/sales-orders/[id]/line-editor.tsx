"use client";

import { useActionState, useState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { cx } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { formatMoney } from "@/lib/domain/money";
import { centsToInput } from "@/lib/domain/money";

/**
 * One line, read-only until you tap Edit.
 *
 * Shown inline rather than in a dialog because the office is usually checking a
 * whole sales order at once, and a line only makes sense next to the ones above
 * and below it.
 */
export function LineEditor({
  line,
  action,
  remove,
}: {
  line: {
    id: string;
    description: string;
    quantity: number;
    unitPriceCents: number;
    kind: string;
    visitSeq: number | null;
    sourceType: string;
    overridden: boolean;
  };
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  remove: () => Promise<void>;
}) {
  const [open, setOpen] = useState(false);
  // Closing happens here rather than in an effect: this runs once, when the
  // save actually lands, instead of on every render that follows it.
  const [state, formAction] = useActionState(async (prev: ActionState, formData: FormData) => {
    const result = await action(prev, formData);
    if (result?.ok) setOpen(false);
    return result;
  }, undefined);
  const total = Math.round(line.quantity * line.unitPriceCents);
  const unpriced = line.unitPriceCents === 0;
  // React resets an uncontrolled form after its action runs, including when
  // the action came back with an error. The action returns what was typed for
  // exactly that case, so the person corrects one field instead of retyping.
  const typed = state?.values;

  if (!open) {
    return (
      <tr className={cx(unpriced && "bg-warn-pale/40")}>
        <td>
          <div className="text-ink">{line.description}</div>
          <div className="text-xs text-ink-faint">
            {line.kind}
            {line.visitSeq !== null && ` · visit ${line.visitSeq}`}
            {line.sourceType === "manual" && " · added by hand"}
            {line.overridden && line.sourceType !== "manual" && " · repriced"}
          </div>
        </td>
        <td className="num">{line.quantity}</td>
        <td className="num">
          {unpriced ? <span className="font-medium text-warn">needs a price</span> : formatMoney(line.unitPriceCents, { exact: true })}
        </td>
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
          <div className="grid gap-2 sm:grid-cols-[1fr_6rem_8rem_auto]">
            <input name="description" defaultValue={typed?.description ?? line.description} required className="input" aria-label="Description" />
            <input name="quantity" defaultValue={typed?.quantity ?? String(line.quantity)} inputMode="decimal" className="input" aria-label="Quantity" />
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
