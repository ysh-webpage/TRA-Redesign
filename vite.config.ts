import { fileURLToPath, URL } from "node:url";
import { defineConfig } from "vite";
import vue from "@vitejs/plugin-vue";
import vuetify from "vite-plugin-vuetify";

export default defineConfig({
  plugins: [
    vue(),
    vuetify({ autoImport: true }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    proxy: {
      "/api/tra": {
        target: "https://www.trc.com.tw/tra-tip-web/ptr",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/tra/, ""),
      },
    },
  },
  preview: {
    proxy: {
      "/api/tra": {
        target: "https://www.trc.com.tw/tra-tip-web/ptr",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/tra/, ""),
      },
    },
  },
});
