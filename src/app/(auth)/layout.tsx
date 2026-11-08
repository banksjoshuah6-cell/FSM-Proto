import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand";

export default function AuthLayout({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-h-screen md:grid-cols-[1.05fr_0.95fr]">
      <div className="relative flex flex-col justify-between gap-10 overflow-hidden bg-chrome px-6 py-8 text-chrome-text md:px-14 md:py-14">
        <Wordmark size="md" />
        <div className="max-w-md">
          <p className="mb-4 text-xs font-semibold uppercase tracking-[0.18em] text-brand">
            Dispatch, field service, and billing
          </p>
          <h1 className="text-3xl font-semibold leading-tight tracking-tight md:text-4xl">
            Run the day on one board. Your technicians carry the job in their pocket, and every minute and part comes back priced.
          </h1>
        </div>
        <p className="text-xs text-chrome-dim">Powered by Pro-Serv Facility Solutions</p>
      </div>
      <div className="flex items-center justify-center bg-paper px-4 py-10">
        <div className="w-full max-w-sm">{children}</div>
      </div>
    </div>
  );
}
