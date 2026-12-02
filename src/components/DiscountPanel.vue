<script setup lang="ts">
import { computed, ref } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import StationSelect from "@/components/StationSelect.vue";
import { useTraApp } from "@/composables/useTraApp";
import { getStationName } from "@/lib/stations";
import { formatDiscountZh, type SaleDateCheckResult } from "@/lib/traClient";

const { sharedQuery, swapStations, createClient, ensureBookableDate } = useTraApp();

const trainNo = ref("123");
const mile = ref(400);
const seatKindCode = ref(0);

const loading = ref(false);
const errorMsg = ref("");
const checkResult = ref<SaleDateCheckResult | null>(null);
const rawResp = ref<Record<string, unknown> | null>(null);

const discountData = computed(() => {
  const data = rawResp.value?.data;
  if (!data || typeof data !== "object") return null;
  return data as Record<string, unknown>;
});

const collegeRateText = computed(() => {
  const raw = discountData.value?.collegeStudentTktDis;
  return typeof raw === "number" ? formatDiscountZh(raw) : "";
});

const earlyBirdRateText = computed(() => {
  const raw = discountData.value?.earlyBirdTktDis;
  return typeof raw === "number" ? formatDiscountZh(raw) : "";
});

async function submit() {
  loading.value = true;
  errorMsg.value = "";
  checkResult.value = null;
  rawResp.value = null;
  try {
    if (!sharedQuery.fromStation || !sharedQuery.toStation) {
      throw new Error("請選擇起站與訖站");
    }
    if (!trainNo.value.trim()) {
      throw new Error("請輸入車次號碼");
    }
    const client = createClient();
    checkResult.value = await ensureBookableDate(client, sharedQuery.date);
    rawResp.value = await client.queryDiscountInfo({
      trainNo: trainNo.value.trim(),
      date: sharedQuery.date,
      startStation: sharedQuery.fromStation,
      endStation: sharedQuery.toStation,
      mile: Number(mile.value) || 400,
      seatKindCode: Number(seatKindCode.value) || 0,
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <v-card class="pa-4">
    <div class="text-h6 font-weight-bold mb-1">大學生 / 早鳥具體折數查詢</div>
    <div class="text-body-2 text-medium-emphasis mb-4">
      對應 <code>POST /queryDiscountInfo</code>（使用與 APK 相同的預設參數 <code>mile=400</code>、<code>seatKindCode=0</code>），直接取得特定班次與乘車日的大學生票具體折數。
    </div>

    <v-row dense class="align-center">
      <v-col cols="12" md="3">
        <StationSelect v-model="sharedQuery.fromStation" label="起站" prepend-icon="mdi-map-marker" />
      </v-col>
      <v-col cols="12" md="auto" class="d-flex justify-center">
        <v-btn icon="mdi-swap-horizontal" variant="tonal" color="secondary" title="起訖站對調" @click="swapStations" />
      </v-col>
      <v-col cols="12" md="3">
        <StationSelect v-model="sharedQuery.toStation" label="訖站" prepend-icon="mdi-flag-checkered" />
      </v-col>
      <v-col cols="12" sm="4" md="2">
        <v-text-field v-model="sharedQuery.date" label="乘車日期" type="date" />
      </v-col>
      <v-col cols="12" sm="4" md="2">
        <v-text-field v-model="trainNo" label="車次號碼" prepend-inner-icon="mdi-train" />
      </v-col>
    </v-row>

    <v-row dense class="mt-2 align-center">
      <v-col cols="6" sm="4" md="2">
        <v-text-field v-model.number="mile" type="number" label="里程參數 (mile)" />
      </v-col>
      <v-col cols="6" sm="4" md="2">
        <v-text-field v-model.number="seatKindCode" type="number" label="席位別代碼 (seatKindCode)" />
      </v-col>
      <v-col cols="12" sm="4" md="2" class="ml-auto">
        <v-btn color="primary" block size="large" prepend-icon="mdi-percent-box" :loading="loading" @click="submit">
          查詢折數
        </v-btn>
      </v-col>
    </v-row>

    <v-alert v-if="errorMsg" type="error" variant="tonal" class="mt-4" closable @click:close="errorMsg = ''">
      {{ errorMsg }}
    </v-alert>

    <v-alert v-if="checkResult" type="success" variant="tonal" class="mt-4" density="compact">
      購票日期前置檢查通過：{{ checkResult.reason }}
    </v-alert>

    <v-row v-if="discountData" class="mt-3">
      <v-col cols="12" class="pb-0">
        <div class="text-subtitle-2 text-medium-emphasis">
          車次 {{ trainNo }}｜{{ getStationName(sharedQuery.fromStation) }} → {{ getStationName(sharedQuery.toStation) }}｜{{ sharedQuery.date }}
        </div>
      </v-col>
      <v-col cols="12" md="6">
        <v-card :color="discountData.collegeStudentTKt ? 'info' : undefined" variant="tonal" class="pa-4 h-100">
          <div class="d-flex align-center ga-2 mb-1">
            <v-icon>mdi-school</v-icon>
            <span class="text-subtitle-1 font-weight-bold">大學生優惠</span>
          </div>
          <div v-if="discountData.collegeStudentTKt" class="text-h4 font-weight-bold text-info">
            {{ collegeRateText || "適用（未回傳具體折數）" }}
          </div>
          <div v-else class="text-h6 text-medium-emphasis">不適用（無大學生折扣）</div>
          <div v-if="discountData.collegeStudentTktDis !== undefined && discountData.collegeStudentTktDis !== null" class="text-caption mt-1">
            原始折扣倍率 (collegeStudentTktDis)：{{ discountData.collegeStudentTktDis }}
          </div>
        </v-card>
      </v-col>

      <v-col cols="12" md="6">
        <v-card :color="discountData.earlyBirdTkt ? 'warning' : undefined" variant="tonal" class="pa-4 h-100">
          <div class="d-flex align-center ga-2 mb-1">
            <v-icon>mdi-weather-sunset-up</v-icon>
            <span class="text-subtitle-1 font-weight-bold">早鳥優惠</span>
          </div>
          <div v-if="discountData.earlyBirdTkt" class="text-h4 font-weight-bold text-warning">
            {{ earlyBirdRateText || "適用（未回傳具體折數）" }}
          </div>
          <div v-else class="text-h6 text-medium-emphasis">不適用（無早鳥折扣）</div>
          <div v-if="discountData.earlyBirdTktDis !== undefined && discountData.earlyBirdTktDis !== null" class="text-caption mt-1">
            原始折扣倍率 (earlyBirdTktDis)：{{ discountData.earlyBirdTktDis }}
          </div>
        </v-card>
      </v-col>
    </v-row>

    <PayloadInspector :payload="rawResp" title="折扣查詢 API 請求 / 回應" :default-open="Boolean(rawResp?.dry_run)" />
  </v-card>
</template>
