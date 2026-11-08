import type { MetadataRoute } from "next";

/**
 * The installable technician app.
 *
 * `scope` is "/" rather than "/field" deliberately: when a session expires the
 * app has to be able to reach /login. With a narrower scope that navigation
 * leaves the installed window and dumps the technician into a browser tab,
 * which looks like the app crashing.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/field",
    name: "Brazely Field",
    short_name: "Brazely",
    description: "Your jobs for the day, on site and offline.",
    start_url: "/field",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f5f6f7",
    theme_color: "#0e1e33",
    categories: ["business", "productivity"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
    shortcuts: [{ name: "Today", short_name: "Today", url: "/field" }],
  };
}
