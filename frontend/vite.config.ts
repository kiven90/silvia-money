import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `vite build --mode artifact`: versione che gira dentro un artifact di Claude (backend in Pyodide).
export default defineConfig(({ mode }) => mode === "artifact"
  ? {
      plugins: [react()],
      base: "./",
      publicDir: false,
      define: { "import.meta.env.VITE_EMBEDDED": JSON.stringify("1") },
      build: { outDir: "../artifact/dist", emptyOutDir: true, sourcemap: false, rollupOptions: { input: "artifact.html" } },
    }
  : {
      plugins: [react()],
      server: { proxy: { "/api": "http://127.0.0.1:8000" } },
      build: { outDir: "dist", sourcemap: false },
    });
