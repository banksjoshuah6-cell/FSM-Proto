"use client";

import { useActionState } from "react";
import { FormMessage } from "@/components/forms";
import { Field } from "@/components/ui";
import { signUp } from "../actions";

export function SignupForm() {
  const [state, action, pending] = useActionState(signUp, undefined);
  const v = state?.values;
  const e = state?.fieldErrors;

  return (
    <form action={action} className="space-y-4">
      <FormMessage state={state} />
      <Field label="Company name" htmlFor="company" errors={e?.company}>
        <input id="company" name="company" required className="input" autoComplete="organization" defaultValue={v?.company} />
      </Field>
      <Field label="Your name" htmlFor="name" errors={e?.name}>
        <input id="name" name="name" required className="input" autoComplete="name" defaultValue={v?.name} />
      </Field>
      <Field label="Work email" htmlFor="email" errors={e?.email}>
        <input id="email" name="email" type="email" required className="input" autoComplete="email" defaultValue={v?.email} />
      </Field>
      <Field label="Password" htmlFor="password" hint="At least 10 characters." errors={e?.password}>
        <input id="password" name="password" type="password" required minLength={10} className="input" autoComplete="new-password" />
      </Field>
      <button type="submit" disabled={pending} className="btn btn-primary w-full">
        {pending ? "Creating your workspace…" : "Create account"}
      </button>
    </form>
  );
}
