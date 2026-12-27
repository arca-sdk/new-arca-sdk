import { builtinModules } from "node:module";
import { defineConfig } from "vitest/config";

const external = [
  /^effect\//,
  "node-forge",
  "@xmldom/xmldom",
  ...builtinModules,
  ...builtinModules.map((moduleName) => `node:${moduleName}`),
];

export default defineConfig({
  build: {
    target: "node26",
    sourcemap: true,
    copyPublicDir: false,
    lib: {
      entry: {
        index: "src/index.ts",
        // Keep enrollment separate so browsers only load Forge on demand.
        certificate: "src/certificate.ts",
        // Browser-safe subpath (@arca-sdk/core/invoice): pure invoice-class,
        // discount and receptor logic with no Node-only imports.
        invoice: "src/invoice.ts",
        // Browser/Convex-safe subpath (@arca-sdk/core/format): money, voucher
        // and Buenos Aires date formatting shared by every app.
        format: "src/format.ts",
        // Browser/Convex-safe subpath (@arca-sdk/core/search): typo-tolerant
        // in-memory product search shared by the POS and the restaurant.
        search: "src/search.ts",
        // Browser/Convex-safe subpath (@arca-sdk/core/analytics): how a
        // ticket folds into the sales rollups and how reports read them.
        analytics: "src/analytics.ts",
      },
      formats: ["es"],
      fileName: (_format, entryName) => `${entryName}.js`,
    },
    rollupOptions: {
      external,
    },
  },
  test: {
    environment: "node",
  },
});
