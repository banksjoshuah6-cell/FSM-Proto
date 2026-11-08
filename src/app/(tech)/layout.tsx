import type { Metadata, Viewport } from "next";
import type { ReactNode } from "react";
import { BottomNav } from "@/components/field/bottom-nav";
import { requireFieldUser } from "@/lib/dal";

export const metadata: Metadata = {
  title: "Brazely Field",
  appleWebApp: { capable: true, statusBarStyle: "black-translucent", title: "Brazely Field" },
};

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  // Let the layout run under the notch, and resize rather than pan when the
  // keyboard opens — otherwise it covers the signature pad.
  viewportFit: "cover",
  interactiveWidget: "resizes-content",
  themeColor: "#0e1e33",
};

/**
 * The technician app shell. Deliberately nothing like the office app: no
 * sidebar, no tables, one column, and a bottom bar you can reach with a thumb
 * while holding a torch.
 */
export default async function FieldLayout({ children }: { children: ReactNode }) {
  await requireFieldUser();

  return (
    <div className="min-h-screen bg-paper">
      <main className="mx-auto max-w-lg px-4 pb-24 pt-3">{children}</main>
      <BottomNav />
    </div>
  );
}
