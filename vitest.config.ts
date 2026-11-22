import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  // Until the tenant-isolation suite every test was pure domain logic reached by
  // a relative path. That one imports the Server Actions themselves, so the test
  // runner needs two things Next normally provides:
  resolve: {
    alias: {
      // the alias tsconfig.json declares, because the actions import "@/db", and
      "@": path.resolve(__dirname, "src"),
      // the marker import at the top of src/lib/dal.ts. Next resolves it through
      // the "react-server" export condition to an empty file; outside Next it
      // resolves to the build whose only job is to throw, so point it at the
      // empty one directly rather than relying on condition ordering.
      "server-only": path.resolve(__dirname, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
    environment: "node",
  },
});
