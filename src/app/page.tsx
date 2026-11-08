import { redirect } from "next/navigation";
import { landingFor, requireUser } from "@/lib/dal";

export default async function Home() {
  // Technicians belong in the field app; everyone else in the office app.
  const ctx = await requireUser();
  redirect(landingFor(ctx.role));
}
