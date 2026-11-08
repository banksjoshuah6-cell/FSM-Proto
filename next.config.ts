import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The embedded database ships WebAssembly and data files that must be loaded
  // from node_modules at runtime rather than bundled.
  serverExternalPackages: ["@electric-sql/pglite", "pg"],
  experimental: {
    serverActions: {
      // Room for spreadsheet imports (the default is 1 MB).
      bodySizeLimit: "10mb",
    },
  },
};

export default nextConfig;
