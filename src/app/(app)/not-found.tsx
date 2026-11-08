import Link from "next/link";

export default function NotFound() {
  return (
    <div className="card mx-auto mt-10 max-w-lg text-center">
      <h1 className="text-xl font-semibold tracking-tight">Not found</h1>
      <p className="mt-2 text-sm text-ink-soft">That page doesn&apos;t exist, or it belongs to a different organization.</p>
      <Link href="/dashboard" className="btn btn-primary mt-5">
        Back to dashboard
      </Link>
    </div>
  );
}
