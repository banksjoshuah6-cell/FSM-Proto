"use client";

import { useActionState, useId } from "react";
import type { ActionState } from "@/lib/action-state";
import { FormMessage, SubmitButton } from "./forms";
import { Field, cx } from "./ui";

export interface FieldSpec {
  name: string;
  label: string;
  type?: "text" | "email" | "password" | "date" | "select";
  defaultValue?: string;
  options?: { value: string; label: string }[];
  hint?: string;
  required?: boolean;
  placeholder?: string;
  autoComplete?: string;
  inputMode?: "decimal" | "numeric" | "text";
  wide?: boolean;
}

/** A form made from a list of fields, wired to a Server Action with inline errors. */
export function SimpleForm({
  action,
  fields,
  submitLabel,
  columns = 1,
  inline = false,
}: {
  action: (prev: ActionState, formData: FormData) => Promise<ActionState>;
  fields: FieldSpec[];
  submitLabel: string;
  columns?: 1 | 2;
  inline?: boolean;
}) {
  const [state, formAction] = useActionState(action, undefined);
  // Several of these forms can share a page, so element IDs must be unique per form.
  const formId = useId();
  const errors = state?.fieldErrors ?? {};

  return (
    <form action={formAction} className={cx(inline ? "flex flex-wrap items-end gap-2" : "space-y-3")}>
      {!inline && <FormMessage state={state} />}
      <div className={cx(inline ? "contents" : columns === 2 ? "grid gap-3 sm:grid-cols-2" : "space-y-3")}>
        {fields.map((f) => {
          const id = `${formId}-${f.name}`;
          const value = state?.values?.[f.name] ?? f.defaultValue;
          return (
            <Field key={f.name} label={f.label} htmlFor={id} hint={f.hint} errors={errors[f.name]} className={cx(f.wide && "sm:col-span-2")}>
              {f.type === "select" ? (
                <select id={id} name={f.name} className="input" defaultValue={value}>
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  id={id}
                  name={f.name}
                  type={f.type ?? "text"}
                  required={f.required}
                  placeholder={f.placeholder}
                  autoComplete={f.autoComplete}
                  inputMode={f.inputMode}
                  className="input"
                  defaultValue={f.type === "password" ? undefined : value}
                />
              )}
            </Field>
          );
        })}
      </div>
      <SubmitButton variant={inline ? "secondary" : "primary"} pendingText="Saving…">
        {submitLabel}
      </SubmitButton>
      {inline && <FormMessage state={state} />}
    </form>
  );
}
