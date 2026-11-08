"use client";

import type { ReactNode } from "react";
import { useFormStatus } from "react-dom";
import type { ActionState } from "@/lib/action-state";
import { cx } from "./ui";

type Variant = "primary" | "secondary" | "danger" | "accent" | "success";

const VARIANT: Record<Variant, string> = {
  primary: "btn-primary",
  secondary: "btn-secondary",
  danger: "btn-danger",
  accent: "btn-accent",
  success: "btn-success",
};

/** Submit button that disables itself while its form's Server Action runs. */
export function SubmitButton({
  children,
  variant = "primary",
  pendingText,
  confirm,
  className,
}: {
  children: ReactNode;
  variant?: Variant;
  pendingText?: string;
  /** Asks the user to confirm before submitting. */
  confirm?: string;
  className?: string;
}) {
  const { pending } = useFormStatus();
  return (
    <button
      type="submit"
      disabled={pending}
      className={cx("btn", VARIANT[variant], className)}
      onClick={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {pending ? (pendingText ?? "Working…") : children}
    </button>
  );
}

export function FormMessage({ state }: { state: ActionState }) {
  // A validation failure with no overall message still has to say something,
  // or the form looks like it silently ate the submission.
  const fieldProblem = Object.values(state?.fieldErrors ?? {})
    .flat()
    .find((m): m is string => typeof m === "string");
  const error = state?.error ?? fieldProblem;
  if (!error && !state?.ok) return null;
  return (
    <p
      role={error ? "alert" : "status"}
      className={cx("rounded-md px-3 py-2 text-sm", error ? "bg-bad-pale text-bad" : "bg-ok-pale text-ok")}
    >
      {error ?? state?.ok}
    </p>
  );
}
