<script setup lang="ts">
import { computed, ref, watch } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import { useTraApp } from "@/composables/useTraApp";
import { STATIONS, searchStations, type Station } from "@/lib/stations";

const { sharedQuery, createClient } = useTraApp();

const emit = defineEmits<{
  (e: "navigate-query"): void;
}>();

const keyword = ref("");
const cityFilter = ref("全部縣市");
const bikeOnly = ref(false);
const mobilePage = ref(1);
const MOBILE_PAGE_SIZE = 12;

const remoteLoading = ref(false);
const remoteError = ref("");
const remoteResp = ref<Record<string, unknown> | null>(null);

const cities = computed(() => {
  const unique = Array.from(new Set(STATIONS.map((s) => s.city_zh))).filter(Boolean);
  return ["全部縣市", ...unique];
});

const filteredStations = computed<Station[]>(() => {
  const base = searchStations(keyword.value);
  return base.filter((s) => {
    if (cityFilter.value !== "全部縣市" && s.city_zh !== cityFilter.value) {
      return false;
    }
    if (bikeOnly.value && !s.bike) {
      return false;
    }
    return true;
  });
});

watch([keyword, cityFilter, bikeOnly], () => {
  mobilePage.value = 1;
});

const mobilePageCount = computed(() =>
  Math.max(1, Math.ceil(filteredStations.value.length / MOBILE_PAGE_SIZE)),
);

const mobilePagedStations = computed(() => {
  const start = (mobilePage.value - 1) * MOBILE_PAGE_SIZE;
  return filteredStations.value.slice(start, start + MOBILE_PAGE_SIZE);
});

function setFrom(code: string) {
  sharedQuery.fromStation = code;
}

function setTo(code: string) {
  sharedQuery.toStation = code;
  emit("navigate-query");
}

async function fetchRemoteStations() {
  remoteLoading.value = true;
  remoteError.value = "";
  remoteResp.value = null;
  try {
    remoteResp.value = await createClient().allStations();
  } catch (err) {
    remoteError.value = err instanceof Error ? err.message : String(err);
  } finally {
    remoteLoading.value = false;
  }
}

const headers = [
  { title: "代碼", key: "code", width: "90px" },
  { title: "中文站名", key: "name_zh" },
  { title: "英文站名", key: "name_en" },
  { title: "縣市", key: "city_zh" },
  { title: "等級", key: "level", width: "90px" },
  { title: "兩鐵", key: "bike", width: "90px" },
  { title: "快速帶入查詢", key: "actions", sortable: false, width: "180px" },
];
</script>

<template>
  <v-card class="pa-4">
    <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-4">
      <div>
        <div class="text-h6 font-weight-bold">台鐵車站代碼總覽（離線內建 {{ STATIONS.length }} 站）</div>
        <div class="text-body-2 text-medium-emphasis">
          支援「台／臺」正規化與中英文／縣市搜尋，亦可點選「更新線上清單」向 <code>POST /allStation</code> 驗證最新資料。
        </div>
      </div>
      <v-btn
        variant="tonal"
        color="secondary"
        prepend-icon="mdi-cloud-sync"
        :loading="remoteLoading"
        @click="fetchRemoteStations"
      >
        呼叫 /allStation
      </v-btn>
    </div>

    <v-row dense class="align-center mb-3">
      <v-col cols="12" sm="5" md="5">
        <v-text-field
          v-model="keyword"
          label="搜尋站名 / 代碼 / 英文 / 縣市"
          prepend-inner-icon="mdi-magnify"
          clearable
        />
      </v-col>
      <v-col cols="12" sm="4" md="4">
        <v-select v-model="cityFilter" :items="cities" label="縣市篩選" />
      </v-col>
      <v-col cols="12" sm="3" md="3">
        <v-switch v-model="bikeOnly" color="teal" label="僅看可兩鐵車站" hide-details />
      </v-col>
    </v-row>

    <v-alert v-if="remoteError" type="error" variant="tonal" class="mb-3" closable @click:close="remoteError = ''">
      {{ remoteError }}
    </v-alert>

    <v-data-table
      :headers="headers"
      :items="filteredStations"
      :items-per-page="15"
      class="d-none d-md-block border rounded"
      hover
    >
      <template #item.code="{ item }">
        <span class="font-weight-bold text-primary">{{ item.code }}</span>
      </template>
      <template #item.bike="{ item }">
        <v-icon v-if="item.bike" color="teal" size="small">mdi-bicycle</v-icon>
        <span v-else class="text-medium-emphasis">-</span>
      </template>
      <template #item.actions="{ item }">
        <div class="d-flex ga-1">
          <v-btn size="x-small" variant="tonal" color="primary" @click="setFrom(item.code)">設為起站</v-btn>
          <v-btn size="x-small" variant="tonal" color="secondary" @click="setTo(item.code)">設為訖站</v-btn>
        </div>
      </template>
    </v-data-table>

    <div class="d-md-none">
      <v-alert v-if="mobilePagedStations.length === 0" type="info" variant="tonal">
        查無符合條件的車站。
      </v-alert>
      <div v-else class="d-flex flex-column ga-2">
        <v-card v-for="item in mobilePagedStations" :key="item.code" variant="outlined" class="pa-3">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-1">
            <div class="d-flex align-center ga-2">
              <span class="font-weight-bold text-primary">{{ item.code }}</span>
              <span class="text-subtitle-1 font-weight-bold">{{ item.name_zh }}</span>
            </div>
            <div class="d-flex align-center ga-1">
              <v-chip v-if="item.bike" size="x-small" color="teal" variant="tonal" prepend-icon="mdi-bicycle">
                兩鐵
              </v-chip>
              <v-chip size="x-small" variant="tonal">{{ item.city_zh }} · 等級 {{ item.level }}</v-chip>
            </div>
          </div>
          <div class="text-caption text-medium-emphasis mb-2">{{ item.name_en }}</div>
          <div class="d-flex flex-wrap ga-2">
            <v-btn size="small" variant="tonal" color="primary" @click="setFrom(item.code)">設為起站</v-btn>
            <v-btn size="small" variant="tonal" color="secondary" @click="setTo(item.code)">設為訖站</v-btn>
          </div>
        </v-card>
        <v-pagination
          v-if="mobilePageCount > 1"
          v-model="mobilePage"
          :length="mobilePageCount"
          :total-visible="5"
          density="compact"
          class="mt-2"
        />
      </div>
    </div>

    <PayloadInspector :payload="remoteResp" title="/allStation API 回應" :default-open="Boolean(remoteResp?.dry_run)" />
  </v-card>
</template>
