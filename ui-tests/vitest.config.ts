import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const local = (name: string) => fileURLToPath(new URL(`./node_modules/${name}`, import.meta.url));
const appDep = (name: string) => fileURLToPath(new URL(`../executor-app/node_modules/${name}`, import.meta.url));

export default defineConfig({
  esbuild: { jsx: "automatic" },
  resolve: {
    alias: [
      { find: /^react$/, replacement: local("react") },
      { find: /^react\/(.*)$/, replacement: `${local("react")}/$1` },
      { find: /^react-dom$/, replacement: local("react-dom") },
      { find: /^react-dom\/(.*)$/, replacement: `${local("react-dom")}/$1` },
      { find: /^use-sync-external-store\/shim$/, replacement: local("react") },
      { find: /^motion\/react$/, replacement: appDep("motion/dist/es/react.mjs") },
    ],
  },
  test: {
    environment: "jsdom",
    setupFiles: ["./setup.ts"],
    include: ["**/*.test.{ts,tsx}"],
    exclude: ["node_modules/**"],
    server: {
      deps: {
        inline: [
          /@base-ui/,
          /@floating-ui/,
          /use-sync-external-store/,
          /motion/,
          /framer-motion/,
          /lucide-react/,
        ],
      },
    },
  },
});
