import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import licenses from "./tools/licenses.js";

// index.html interpolates %VITE_API_URL% into the CSP; keep it a valid (empty) value locally
process.env.VITE_API_URL ??= "";

export default defineConfig({
  plugins: [react(), tailwindcss(), licenses()],
  server: {
    proxy: {
      "/api": { target: "http://localhost:8001", changeOrigin: true },
    },
  },
});
