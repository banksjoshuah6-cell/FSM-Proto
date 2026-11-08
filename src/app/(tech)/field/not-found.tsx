import Link from "next/link";

export default function FieldNotFound() {
  return (
    <div className="card mt-10 text-center">
      <h1 className="text-lg font-semibold tracking-tight">Job not found</h1>
      <p className="mt-2 text-sm text-ink-soft">It may have been reassigned or cancelled by dispatch.</p>
      <Link href="/field" className="btn btn-primary mt-4 min-h-[48px] w-full">
        Back to today
      </Link>
    </div>
  );
}
