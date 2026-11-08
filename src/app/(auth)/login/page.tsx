import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser, landingFor } from "@/lib/dal";
import { signupAllowed } from "../actions";
import { LoginForm } from "./login-form";

export const metadata: Metadata = { title: "Sign in · Brazely" };

export default async function LoginPage(props: PageProps<"/login">) {
  const signedIn = await getCurrentUser();
  if (signedIn) redirect(landingFor(signedIn.role));
  const { next } = await props.searchParams;
  const canSignUp = await signupAllowed();

  return (
    <>
      <h2 className="text-2xl font-semibold tracking-tight">Welcome back</h2>
      <p className="mb-7 mt-1 text-sm text-ink-soft">Sign in to your Brazely account</p>
      <LoginForm next={typeof next === "string" ? next : undefined} />
      {canSignUp && (
        <p className="mt-6 text-center text-sm text-ink-soft">
          New to Brazely?{" "}
          <Link href="/signup" className="font-medium text-brand hover:underline">
            Create an account
          </Link>
        </p>
      )}
    </>
  );
}
