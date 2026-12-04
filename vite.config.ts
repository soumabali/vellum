import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";

export default defineConfig({
  plugins: [react(), cloudflare()],
  server: { port: 8787, host: "127.0.0.1" },
  preview: { port: 8787, host: "127.0.0.1" },
});
