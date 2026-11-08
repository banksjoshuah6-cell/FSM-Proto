import type { ReactNode } from "react";
import { Wordmark } from "@/components/brand";
import { Icon } from "@/components/icons";
import { NavLinks, type NavItem } from "@/components/nav";
import { can, requireOfficeUser, ROLE_LABELS, type Ctx } from "@/lib/dal";
import { signOut } from "../(auth)/actions";

function navFor(ctx: Ctx): NavItem[] {
  const items: NavItem[] = [
    { href: "/dashboard", label: "Dashboard", icon: "dashboard" },
    { href: "/dispatch", label: "Dispatch", icon: "calendar" },
    { href: "/work-orders", label: "Work Orders", icon: "clipboard" },
    { href: "/deficiencies", label: "Deficiencies", icon: "alert" },
    { href: "/sales-orders", label: "Sales Orders", icon: "dollar" },
    { href: "/customers", label: "Customers", icon: "building" },
    { href: "/assets", label: "Assets", icon: "boxes" },
    { href: "/quotes", label: "Quote Audit", icon: "scale" },
    { href: "/invoices", label: "Invoices", icon: "file" },
    { href: "/savings", label: "Savings Ledger", icon: "dollar" },
    { href: "/capital", label: "Capital Planning", icon: "trending" },
    { href: "/price-book", label: "Price Book", icon: "tag" },
  ];
  if (can(ctx, "admin")) items.push({ href: "/import", label: "Import Data", icon: "upload" });
  items.push({ href: "/settings", label: "Settings", icon: "settings" });
  if (can(ctx, "admin")) items.push({ href: "/audit-log", label: "Audit Log", icon: "list" });
  return items;
}

function Brand() {
  return <Wordmark size="md" />;
}

export default async function AppLayout({ children }: { children: ReactNode }) {
  // The one gate for every page in this route group: technicians are sent to
  // their own app instead of seeing dispatch or any financial page.
  const ctx = await requireOfficeUser();
  const items = navFor(ctx);

  const account = (
    <div className="mt-6 rounded-md border border-chrome-line p-3 text-xs text-chrome-dim">
      <div className="font-semibold text-chrome-text">{ctx.userName}</div>
      <div className="mt-0.5">
        {ROLE_LABELS[ctx.role]} · {ctx.orgName}
      </div>
      <form action={signOut} className="mt-2">
        <button type="submit" className="inline-flex items-center gap-1.5 text-brand hover:text-chrome-text">
          <Icon name="logout" size={13} /> Sign out
        </button>
      </form>
    </div>
  );

  return (
    <div className="min-h-screen md:flex">
      <aside className="hidden bg-chrome px-3 py-5 md:sticky md:top-0 md:flex md:h-screen md:w-60 md:shrink-0 md:flex-col md:overflow-y-auto">
        <div className="mb-6 px-3">
          <Brand />
        </div>
        <NavLinks items={items} />
        <div className="mt-auto">{account}</div>
      </aside>

      <details className="sticky top-0 z-30 bg-chrome text-chrome-text md:hidden">
        <summary className="flex cursor-pointer list-none items-center justify-between px-4 py-3 [&::-webkit-details-marker]:hidden">
          <Brand />
          <span className="flex items-center gap-2 text-sm text-chrome-dim">
            Menu <Icon name="menu" size={20} />
          </span>
        </summary>
        <div className="max-h-[80vh] overflow-y-auto px-3 pb-4">
          <NavLinks items={items} />
          {account}
        </div>
      </details>

      <main className="min-w-0 flex-1 px-4 py-6 md:px-8 md:py-8">{children}</main>
    </div>
  );
}
