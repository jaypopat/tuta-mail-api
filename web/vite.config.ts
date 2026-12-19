import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const webModules = path.resolve(import.meta.dirname, "node_modules");

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      react: path.join(webModules, "react"),
      "react-dom": path.join(webModules, "react-dom"),
      "@base-ui/react": path.join(webModules, "@base-ui/react"),
      "lucide-react": path.join(webModules, "lucide-react"),
      motion: path.join(webModules, "motion"),
      "class-variance-authority": path.join(webModules, "class-variance-authority"),
      clsx: path.join(webModules, "clsx"),
      "tailwind-merge": path.join(webModules, "tailwind-merge"),
    },
    dedupe: ["react", "react-dom", "@base-ui/react", "lucide-react", "motion"],
  },
  server: {
    port: 5173,
    fs: {
      allow: ["..", "."],
    },
    proxy: {
      "/v1": "http://127.0.0.1:8767",
      "/health": "http://127.0.0.1:8767",
    },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: false,
  },
});
