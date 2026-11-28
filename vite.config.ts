import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [react()],
  // Relative asset base: the apps hub serves this game under its own
  // domain path (/games/balance-the-books) via a rewrite, so asset
  // URLs must resolve relative to wherever the page is mounted.
  base: "./",
});
