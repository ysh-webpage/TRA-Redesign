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
      "/api/bg": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/admin": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/auth": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/tra": {
        target: "https://www.trc.com.tw/tra-tip-web/ptr",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/tra/, ""),
      },
    },
  },
  preview: {
    proxy: {
      "/api/bg": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/admin": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/auth": {
        target: "http://127.0.0.1:7241",
        changeOrigin: true,
        xfwd: true,
      },
      "/api/tra": {
        target: "https://www.trc.com.tw/tra-tip-web/ptr",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api\/tra/, ""),
      },
    },
  },
});
