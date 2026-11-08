"use client";

import { useActionState } from "react";
import { FormMessage, SubmitButton } from "@/components/forms";
import { Field } from "@/components/ui";
import type { ActionState } from "@/lib/action-state";
import { TECHNICIAN_LEVEL_LABEL, TECHNICIAN_LEVELS } from "@/lib/labels";

export interface TechnicianFormValues {
  displayName: string;
  userId: string;
  phone: string;
  employeeRef: string;
  homeBaseLocationId: string;
  shiftStart: string;
  shiftEnd: string;
  capacityHours: string;
  active: boolean;
  tradeIds: string[];
  levels: Record<string, number>;
}

export function TechnicianForm({
  action,
  initial,
  trades,
  users,
  sites,
  submitLabel,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  initial: TechnicianFormValues;
  trades: { id: string; name: string; code: string }[];
  users: { userId: string; name: string; email: string }[];
  sites: { id: string; name: string }[];
  submitLabel: string;
}) {
  const [state, formAction] = useActionState(action, undefined);
  const v = { ...initial, ...state?.values } as TechnicianFormValues & Record<string, string>;
  const e = state?.fieldErrors ?? {};
  // Checkbox groups do not survive in state.values, so after a failed submit the
  // trade selection falls back to what was saved.
  const checked = new Set(initial.tradeIds);

  return (
    <form action={formAction} className="space-y-5">
      <FormMessage state={state} />
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name on the board" htmlFor="displayName" hint="Keep it short: it labels their row." errors={e.displayName}>
          <input id="displayName" name="displayName" required className="input" defaultValue={v.displayName} placeholder="J. Rivera" />
        </Field>
        <Field
          label="Signs in as"
          htmlFor="userId"
          hint="Leave unlinked for a subcontractor you schedule but who never signs in."
          errors={e.userId}
        >
          <select id="userId" name="userId" className="input" defaultValue={v.userId}>
            <option value="">Not linked to an account</option>
            {users.map((u) => (
              <option key={u.userId} value={u.userId}>
                {u.name} ({u.email})
              </option>
            ))}
          </select>
        </Field>
        <Field label="Phone" htmlFor="phone" errors={e.phone}>
          <input id="phone" name="phone" className="input" defaultValue={v.phone} />
        </Field>
        <Field label="Employee reference" htmlFor="employeeRef" errors={e.employeeRef}>
          <input id="employeeRef" name="employeeRef" className="input" defaultValue={v.employeeRef} />
        </Field>
        <Field label="Shift starts" htmlFor="shiftStart" errors={e.shiftStart}>
          <input id="shiftStart" name="shiftStart" type="time" required className="input" defaultValue={v.shiftStart} />
        </Field>
        <Field label="Shift ends" htmlFor="shiftEnd" errors={e.shiftEnd}>
          <input id="shiftEnd" name="shiftEnd" type="time" required className="input" defaultValue={v.shiftEnd} />
        </Field>
        <Field
          label="Bookable hours a day"
          htmlFor="capacityHours"
          hint="Less than the shift, once breaks and paperwork are out. Drives the week view's load bar."
          errors={e.capacityHours}
        >
          <input id="capacityHours" name="capacityHours" inputMode="decimal" required className="input" defaultValue={v.capacityHours} />
        </Field>
        <Field label="Home base" htmlFor="homeBaseLocationId" errors={e.homeBaseLocationId}>
          <select id="homeBaseLocationId" name="homeBaseLocationId" className="input" defaultValue={v.homeBaseLocationId}>
            <option value="">No home base</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </Field>
      </div>

      <fieldset>
        <legend className="label">Trades</legend>
        {trades.length === 0 ? (
          <p className="text-sm text-ink-soft">Add a trade below first, then come back and tick it here.</p>
        ) : (
          <div className="grid gap-2 sm:grid-cols-2">
            {trades.map((t) => (
              <label key={t.id} className="flex items-center gap-2 rounded-md border border-line bg-surface px-3 py-2 text-sm">
                <input type="checkbox" name="tradeIds" value={t.id} defaultChecked={checked.has(t.id)} className="size-4 accent-brand" />
                <span className="flex-1">
                  {t.name} {t.code && <span className="text-xs text-ink-faint">{t.code}</span>}
                </span>
                <select
                  name={`level-${t.id}`}
                  defaultValue={String(initial.levels[t.id] ?? 2)}
                  aria-label={`${t.name} level`}
                  className="rounded border border-line bg-surface px-1.5 py-0.5 text-xs text-ink"
                >
                  {TECHNICIAN_LEVELS.map((level) => (
                    <option key={level} value={level}>
                      {TECHNICIAN_LEVEL_LABEL[level]}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </div>
        )}
      </fieldset>

      <label htmlFor="active" className="flex cursor-pointer items-center gap-2 text-sm text-ink">
        <input id="active" name="active" type="checkbox" defaultChecked={initial.active} className="size-4 accent-brand" />
        Available for scheduling
      </label>

      <SubmitButton pendingText="Saving…">{submitLabel}</SubmitButton>
    </form>
  );
}
