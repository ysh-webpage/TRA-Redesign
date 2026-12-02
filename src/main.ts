import "@mdi/font/css/materialdesignicons.css";
import { createApp } from "vue";
import App from "@/App.vue";
import vuetify from "@/plugins/vuetify";

if (typeof navigator !== "undefined" && "serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js", { scope: "/" }).catch(() => {
      // Ignore SW registration error on insecure/unsupported contexts
    });
  });
}

createApp(App).use(vuetify).mount("#app");
