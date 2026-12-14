import { defineConfig } from "vitest/config";
import path from "node:path";

// Isolado da configuração geral, que inclui testes de servidor/live DB.
export default defineConfig({
  root: path.resolve(import.meta.dirname, "../../../.."),
  resolve: {
    alias: {
      "@": path.resolve(import.meta.dirname, "../.."),
      "@shared": path.resolve(import.meta.dirname, "../../../../shared"),
    },
  },
  esbuild: { jsx: "automatic" },
  test: {
    environment: "node",
    include: ["client/src/pages/__tests__/ImportadorIfood.test.ts"],
  },
});
