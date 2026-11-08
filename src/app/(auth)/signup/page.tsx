import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Notice } from "@/components/ui";
import { getCurrentUser, landingFor } from "@/lib/dal";
import { signupAllowed } from "../actions";
import { SignupForm } from "./signup-form";

export const metadata: Metadata = { title: "Create your account · Brazely" };

export default async function SignupPage() {
  const signedIn = await getCurrentUser();
  if (signedIn) redirect(landingFor(signedIn.role));
  const allowed = await signupAllowed();

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight">Create your account</h2>
      <p className="mb-7 mt-1 text-sm text-ink-soft">Sets up a new company workspace. You&apos;ll be its owner.</p>
      {allowed ? (
        <SignupForm />
      ) : (
        <Notice tone="amber">Sign-up is closed. Ask your Brazely admin to add you to your company&apos;s workspace.</Notice>
      )}
      <p className="mt-6 text-center text-sm text-ink-soft">
        Already have an account?{" "}
        <Link href="/login" className="font-medium text-brand hover:underline">
          Sign in
        </Link>
      </p>
    </>
  );
}
