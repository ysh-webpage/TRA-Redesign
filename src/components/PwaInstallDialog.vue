<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import {
  isIosDevice,
  isPwaPromptDismissed,
  isStandalonePwa,
  recordPwaPromptDismissed,
  shouldAutoShowPwaDialog,
  type BeforeInstallPromptEvent,
} from "@/lib/pwa";

const props = defineProps<{
  modelValue: boolean;
}>();

const emit = defineEmits<{
  (e: "update:modelValue", value: boolean): void;
}>();

const deferredPrompt = ref<BeforeInstallPromptEvent | null>(null);
const installing = ref(false);
const installFeedback = ref("");

const userAgent = typeof navigator !== "undefined" ? navigator.userAgent : "";
const touchPoints = typeof navigator !== "undefined" ? navigator.maxTouchPoints || 0 : 0;
const isIos = computed(() => isIosDevice(userAgent, touchPoints));
const isStandalone = ref(isStandalonePwa());

const dialogOpen = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit("update:modelValue", v),
});

function handleBeforeInstallPrompt(e: Event) {
  e.preventDefault();
  deferredPrompt.value = e as BeforeInstallPromptEvent;
  const dismissed = isPwaPromptDismissed(typeof localStorage !== "undefined" ? localStorage : null);
  if (
    !isStandalone.value &&
    !dismissed &&
    shouldAutoShowPwaDialog({
      userAgent,
      maxTouchPoints: touchPoints,
      viewportWidth: typeof window !== "undefined" ? window.innerWidth : undefined,
      standalone: isStandalone.value,
      dismissed,
    })
  ) {
    dialogOpen.value = true;
  }
}

function handleAppInstalled() {
  deferredPrompt.value = null;
  isStandalone.value = true;
  dialogOpen.value = false;
}

onMounted(() => {
  if (typeof window === "undefined") return;
  window.addEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
  window.addEventListener("appinstalled", handleAppInstalled);

  const dismissed = isPwaPromptDismissed(typeof localStorage !== "undefined" ? localStorage : null);
  const autoOpen = shouldAutoShowPwaDialog({
    userAgent,
    maxTouchPoints: touchPoints,
    viewportWidth: window.innerWidth,
    standalone: isStandalone.value,
    dismissed,
  });

  if (autoOpen) {
    // Small delay so mobile browser finishes initial paint cleanly
    setTimeout(() => {
      if (!isStandalone.value && !dialogOpen.value) {
        dialogOpen.value = true;
      }
    }, 800);
  }
});

onUnmounted(() => {
  if (typeof window === "undefined") return;
  window.removeEventListener("beforeinstallprompt", handleBeforeInstallPrompt);
  window.removeEventListener("appinstalled", handleAppInstalled);
});

async function handleInstallClick() {
  if (!deferredPrompt.value) return;
  installing.value = true;
  installFeedback.value = "";
  try {
    await deferredPrompt.value.prompt();
    const choice = await deferredPrompt.value.userChoice;
    if (choice.outcome === "accepted") {
      deferredPrompt.value = null;
      dialogOpen.value = false;
    } else {
      installFeedback.value = "您已取消安裝，隨時可透過右上角「安裝 App」再次開啟。";
    }
  } catch {
    installFeedback.value = "無法自動觸發安裝提示，請使用瀏覽器選單「加入主畫面」。";
  } finally {
    installing.value = false;
  }
}

function dismissForWeek() {
  recordPwaPromptDismissed(typeof localStorage !== "undefined" ? localStorage : null);
  dialogOpen.value = false;
}
</script>

<template>
  <v-dialog v-model="dialogOpen" max-width="440">
    <v-card class="pa-5" rounded="xl">
      <div class="d-flex align-center ga-3 mb-3">
        <v-avatar size="52" rounded="lg">
          <v-img src="/icons/icon-192.png" alt="TRA Redesign App Icon" />
        </v-avatar>
        <div>
          <div class="text-h6 font-weight-bold">安裝 TRA Redesign 為手機 App</div>
          <div class="text-caption text-medium-emphasis">加到主畫面，開啟即時訂票與背景推播</div>
        </div>
      </div>

      <v-list density="compact" class="bg-transparent pa-0 mb-3">
        <v-list-item prepend-icon="mdi-bell-ring-outline" class="px-0">
          <v-list-item-title class="text-body-2 font-weight-medium">
            關掉網頁也能接收有票推播
          </v-list-item-title>
          <v-list-item-subtitle class="text-caption">
            特別是在 iOS (16.4+)，必須先加入主畫面才能接收網站 Web Push 通知。
          </v-list-item-subtitle>
        </v-list-item>
        <v-list-item prepend-icon="mdi-lightning-bolt-outline" class="px-0">
          <v-list-item-title class="text-body-2 font-weight-medium">
            全螢幕原生體驗、秒開 240 站離線查詢
          </v-list-item-title>
        </v-list-item>
      </v-list>

      <!-- Android / Chromium one-click native install prompt -->
      <v-alert v-if="deferredPrompt" type="success" variant="tonal" density="compact" class="mb-3 text-body-2">
        您的瀏覽器支援一鍵安裝，點選下方按鈕即可建立桌面圖示。
      </v-alert>

      <!-- iOS Safari instructions -->
      <v-card v-else-if="isIos" variant="tonal" color="primary" class="pa-3 mb-3">
        <div class="text-subtitle-2 font-weight-bold mb-2">iPhone / iPad 安裝步驟（Safari）：</div>
        <div class="d-flex align-center ga-2 text-body-2 mb-2">
          <v-icon size="small" color="primary">mdi-export-variant</v-icon>
          <span>1. 點擊瀏覽器下方工具列的「<strong>分享</strong>」按鈕</span>
        </div>
        <div class="d-flex align-center ga-2 text-body-2">
          <v-icon size="small" color="primary">mdi-plus-box-outline</v-icon>
          <span>2. 向下滑動並選擇「<strong>加入主畫面</strong>」→ 點「新增」</span>
        </div>
      </v-card>

      <!-- Android / Other browser fallback instructions -->
      <v-card v-else variant="tonal" color="secondary" class="pa-3 mb-3">
        <div class="text-subtitle-2 font-weight-bold mb-2">手動加入主畫面步驟：</div>
        <div class="d-flex align-center ga-2 text-body-2 mb-1">
          <v-icon size="small">mdi-dots-vertical</v-icon>
          <span>1. 點擊瀏覽器右上角選單（<strong>⋮</strong>）</span>
        </div>
        <div class="d-flex align-center ga-2 text-body-2">
          <v-icon size="small">mdi-cellphone-arrow-down</v-icon>
          <span>2. 選擇「<strong>安裝應用程式</strong>」或「<strong>加到主畫面</strong>」</span>
        </div>
        <div class="text-caption text-medium-emphasis mt-2">
          註：若以區網 HTTP 位址開啟，部分手機瀏覽器僅支援手動「加到主畫面」，HTTPS 或 localhost 才會出現一鍵安裝。
        </div>
      </v-card>

      <v-alert v-if="installFeedback" type="info" variant="tonal" density="compact" class="mb-3">
        {{ installFeedback }}
      </v-alert>

      <div class="d-flex flex-wrap justify-end ga-2 mt-2">
        <v-btn variant="text" color="medium-emphasis" @click="dismissForWeek">
          7 天內不再提示
        </v-btn>
        <v-btn variant="tonal" @click="dialogOpen = false">
          稍後
        </v-btn>
        <v-btn
          v-if="deferredPrompt"
          color="primary"
          variant="flat"
          prepend-icon="mdi-download"
          :loading="installing"
          @click="handleInstallClick"
        >
          立即安裝為 PWA
        </v-btn>
      </div>
    </v-card>
  </v-dialog>
</template>
