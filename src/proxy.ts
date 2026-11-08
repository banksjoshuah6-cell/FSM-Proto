import { NextResponse, type NextRequest } from "next/server";

// Quick cookie-only check so signed-out visitors land on the sign-in page.
// The real session check happens in src/lib/dal.ts on every page and action.

const PUBLIC_PATHS = ["/login", "/signup"];

export function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl;
  const isPublic = PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(p + "/"));
  const hasSession = request.cookies.has("aventra_session");

  if (!isPublic && !hasSession) {
    const url = new URL("/login", request.url);
    if (pathname !== "/") url.searchParams.set("next", pathname);
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

export const config = {
  // manifest.webmanifest and sw.js are excluded because an installed field app
  // that opens signed out still has to fetch them: redirecting the manifest to
  // the sign-in page breaks the install, and redirecting the service worker
  // stops it registering at all.
  //
  // /api/ is excluded because an API caller must get a JSON 401, never a 307 to
  // a sign-in page. The field app's sync client follows redirects, so a
  // redirected request comes back as a 200 full of HTML and is mistaken for a
  // successful upload. Every route handler under /api authenticates itself.
  matcher: ["/((?!_next/static|_next/image|favicon.ico|manifest.webmanifest|sw.js|api/|.*\\.(?:png|svg|jpg|ico)$).*)"],
};
