<script setup lang="ts">
import { computed, ref, toRefs } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import StationSelect from "@/components/StationSelect.vue";
import { useTraApp } from "@/composables/useTraApp";
import { extractDiscountMapTags, type FormattedDiscountTag } from "@/lib/discounts";
import {
  extractReservedSeatTargets,
  matchesTimetableTrainType,
  type ReservedSeatTarget,
} from "@/lib/seats";
import type { SaleDateCheckResult } from "@/lib/traClient";

const {
  sharedQuery,
  timetableDraft,
  swapStations,
  createClient,
  ensureBookableDate,
  prefillSeatsFromTimetable,
} = useTraApp();

const emit = defineEmits<{
  (e: "open-seats"): void;
}>();

const { startTime, endTime, dateType, trainType, strategy } = toRefs(timetableDraft);

const loading = ref(false);
const errorMsg = ref("");
const checkResult = ref<SaleDateCheckResult | null>(null);
const rawResp = ref<Record<string, unknown> | null>(null);
const queriedTrainType = ref<number>(trainType.value);

const dateTypeItems = [
  { title: "依出發時間", value: 0 },
  { title: "依抵達時間", value: 1 },
];

const trainTypeItems = [
  { title: "全部車種 (1)", value: 1 },
  { title: "對號列車 (2)", value: 2 },
  { title: "非對號列車 (3)", value: 3 },
];

const strategyItems = [
  { title: "僅直達車 (DIRECT_ONLY)", value: "DIRECT_ONLY" },
  { title: "直達 + 轉乘 (ALL)", value: "ALL" },
  { title: "僅轉乘車次 (TRANSFER_ONLY)", value: "TRANSFER_ONLY" },
];

interface TimetableRow {
  trainNo: string;
  dep: string;
  arr: string;
  runningTime: string;
  tktPrice: unknown;
  childPrice: unknown;
  allowBookDate: string;
  discountTags: FormattedDiscountTag[];
  note: string;
  reservedTargets: ReservedSeatTarget[];
}

const rows = computed<TimetableRow[]>(() => {
  const data = rawResp.value?.data;
  if (!Array.isArray(data)) return [];
  return data
    .filter((trip: Record<string, unknown>) =>
      matchesTimetableTrainType(trip, queriedTrainType.value),
    )
    .map((trip: Record<string, unknown>) => {
    const trains = Array.isArray(trip.ptrTrainResults)
      ? (trip.ptrTrainResults as Record<string, unknown>[])
      : [];
    const trainNo = trains.length
      ? trains.map((t) => String(t.trainNo ?? "")).join(" -> ")
      : String(trip.trainNo ?? "");

    const depRaw = String(trip.tripStartDepTime ?? "");
    const arrRaw = String(trip.tripEndArrTime ?? "");
    const dep = depRaw.length >= 16 ? depRaw.slice(-8, -3) : depRaw;
    const arr = arrRaw.length >= 16 ? arrRaw.slice(-8, -3) : arrRaw;

    const tags: FormattedDiscountTag[] = [];
    for (const tr of trains) {
      const price =
        trains.length > 1
          ? (typeof tr.tktPrice === "number" ? tr.tktPrice : null)
          : (typeof trip.tktPrice === "number" ? trip.tktPrice : null);
      for (const tag of extractDiscountMapTags(tr.discountInfoMap, price)) {
        if (!tags.some((t) => t.fullText === tag.fullText)) {
          tags.push(tag);
        }
      }
    }

    let delay = "";
    const firstInfo = trains[0]?.ptrDrivingInfo;
    if (firstInfo && typeof firstInfo === "object") {
      const lateMins = (firstInfo as Record<string, unknown>).lateMins;
      if (lateMins) delay = `晚 ${String(lateMins)} 分`;
    }
    const alert = String(trip.trnAlertMsg ?? "");
    const note = [delay, alert].filter(Boolean).join(" ");

    const reservedTargets = extractReservedSeatTargets(
      trip,
      sharedQuery.fromStation,
      sharedQuery.toStation,
    );

    return {
      trainNo,
      dep,
      arr,
      runningTime: String(trip.runningTime ?? ""),
      tktPrice: trip.tktPrice ?? "-",
      childPrice: trip.childPrice ?? "-",
      allowBookDate: String(trip.allowBookDate ?? ""),
      discountTags: tags,
      note,
      reservedTargets,
    };
  });
});

function querySeatsForTrain(target: ReservedSeatTarget) {
  prefillSeatsFromTimetable({
    fromStation: target.fromStation,
    toStation: target.toStation,
    date: sharedQuery.date,
    trainNos: [target.trainNo],
    startTime: "00:00",
    endTime: "23:59",
  });
  emit("open-seats");
}

async function submit() {
  loading.value = true;
  errorMsg.value = "";
  checkResult.value = null;
  rawResp.value = null;
  try {
    if (!sharedQuery.fromStation || !sharedQuery.toStation) {
      throw new Error("請選擇起站與訖站");
    }
    const client = createClient();
    checkResult.value = await ensureBookableDate(client, sharedQuery.date);
    queriedTrainType.value = trainType.value;
    rawResp.value = await client.queryTimetable({
      startStation: sharedQuery.fromStation,
      endStation: sharedQuery.toStation,
      date: sharedQuery.date,
      startTime: startTime.value,
      endTime: endTime.value,
      dateType: dateType.value,
      trainType: trainType.value,
      strategy: strategy.value,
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
    <div class="text-h6 font-weight-bold mb-1">班次時刻、票價與優惠折數查詢</div>
    <div class="text-body-2 text-medium-emphasis mb-4">
      對應 <code>POST /pts133/queryByNomalNew</code>，執行前自動依 <code>/commons</code> 檢查日期是否開放購買，並解析各班次大學生／早鳥具體折數。
    </div>

    <v-row dense class="align-center">
      <v-col cols="12" sm="5">
        <StationSelect v-model="sharedQuery.fromStation" label="起站" prepend-icon="ua:mapPin" />
      </v-col>
      <v-col cols="12" sm="2" class="d-flex justify-center">
        <v-btn icon="ua:repeat" variant="tonal" color="secondary" title="起訖站對調" @click="swapStations" />
      </v-col>
      <v-col cols="12" sm="5">
        <StationSelect v-model="sharedQuery.toStation" label="訖站" prepend-icon="ua:flag" />
      </v-col>
    </v-row>

    <v-row dense class="mt-2 align-center">
      <v-col cols="12" sm="4">
        <v-text-field v-model="sharedQuery.date" label="乘車日期" type="date" />
      </v-col>
      <v-col cols="6" sm="4">
        <v-text-field v-model="startTime" label="起始時間" type="time" style="min-width: 140px;" />
      </v-col>
      <v-col cols="6" sm="4">
        <v-text-field v-model="endTime" label="結束時間" type="time" style="min-width: 140px;" />
      </v-col>
    </v-row>

    <v-row dense class="mt-2 align-center">
      <v-col cols="12" sm="4" md="3">
        <v-select v-model="dateType" :items="dateTypeItems" label="時間條件" />
      </v-col>
      <v-col cols="12" sm="4" md="3">
        <v-select v-model="trainType" :items="trainTypeItems" label="車種篩選" />
      </v-col>
      <v-col cols="12" sm="4" md="4">
        <v-select v-model="strategy" :items="strategyItems" label="轉乘策略" />
      </v-col>
      <v-col cols="12" md="2" class="d-flex justify-end">
        <v-btn color="primary" block size="large" prepend-icon="ua:searchToX" :loading="loading" @click="submit">
          查詢時刻
        </v-btn>
      </v-col>
    </v-row>

    <v-alert v-if="errorMsg" type="error" variant="tonal" class="mt-4" closable @click:close="errorMsg = ''">
      {{ errorMsg }}
    </v-alert>

    <v-alert v-if="checkResult" type="success" variant="tonal" class="mt-4" density="compact">
      購票日期前置檢查通過：{{ checkResult.reason }}
    </v-alert>

    <div v-if="rows.length > 0" class="mt-4">
      <v-table class="d-none d-md-block border rounded" hover>
        <thead>
          <tr>
            <th>車次</th>
            <th>出發</th>
            <th>抵達</th>
            <th>行車時間</th>
            <th>全票</th>
            <th>半票</th>
            <th>優惠 / 大學生折數</th>
            <th>誤點 / 備註</th>
            <th>剩餘座位</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, idx) in rows" :key="`${r.trainNo}-${idx}`">
            <td class="font-weight-bold text-primary">{{ r.trainNo }}</td>
            <td>{{ r.dep }}</td>
            <td>{{ r.arr }}</td>
            <td>{{ r.runningTime }}</td>
            <td>${{ r.tktPrice }}</td>
            <td>${{ r.childPrice }}</td>
            <td>
              <div class="d-flex flex-wrap ga-1 py-1">
                <v-chip
                  v-for="tag in r.discountTags"
                  :key="tag.fullText"
                  size="small"
                  :color="tag.color"
                  variant="tonal"
                  :prepend-icon="tag.icon"
                >
                  {{ tag.fullText }}
                </v-chip>
                <span v-if="r.discountTags.length === 0" class="text-medium-emphasis">-</span>
              </div>
            </td>
            <td>
              <v-chip v-if="r.note" size="small" color="error" variant="tonal">{{ r.note }}</v-chip>
              <span v-else class="text-medium-emphasis text-caption">
                {{ r.allowBookDate ? `可訂日 ${r.allowBookDate}` : "準點" }}
              </span>
            </td>
            <td>
              <div v-if="r.reservedTargets.length > 0" class="d-flex flex-wrap ga-1 py-1">
                <v-btn
                  v-for="target in r.reservedTargets"
                  :key="`${r.trainNo}-${target.trainNo}`"
                  size="small"
                  color="primary"
                  variant="tonal"
                  prepend-icon="ua:grid"
                  @click="querySeatsForTrain(target)"
                >
                  {{ r.reservedTargets.length > 1 ? `查 ${target.trainNo} 餘座` : "查詢剩餘座位" }}
                </v-btn>
              </div>
              <span v-else class="text-caption text-medium-emphasis">非對號列車</span>
            </td>
          </tr>
        </tbody>
      </v-table>

      <div class="d-md-none d-flex flex-column ga-3">
        <v-card v-for="(r, idx) in rows" :key="`mobile-${r.trainNo}-${idx}`" variant="outlined" class="pa-3">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-2">
            <span class="text-subtitle-1 font-weight-bold text-primary">車次 {{ r.trainNo }}</span>
            <v-chip v-if="r.note" size="small" color="error" variant="tonal">{{ r.note }}</v-chip>
            <span v-else class="text-caption text-medium-emphasis">
              {{ r.allowBookDate ? `可訂日 ${r.allowBookDate}` : "準點" }}
            </span>
          </div>

          <div class="d-flex align-center justify-space-between ga-2 mb-2">
            <div>
              <div class="text-caption text-medium-emphasis">出發</div>
              <div class="text-body-1 font-weight-medium">{{ r.dep }}</div>
            </div>
            <div class="text-center text-caption text-medium-emphasis">
              <div>→</div>
              <div>{{ r.runningTime }}</div>
            </div>
            <div class="text-end">
              <div class="text-caption text-medium-emphasis">抵達</div>
              <div class="text-body-1 font-weight-medium">{{ r.arr }}</div>
            </div>
          </div>

          <div class="d-flex flex-wrap align-center ga-4 text-body-2 mb-2">
            <span>全票 <strong class="text-high-emphasis">${{ r.tktPrice }}</strong></span>
            <span>半票 <strong class="text-high-emphasis">${{ r.childPrice }}</strong></span>
          </div>

          <div v-if="r.discountTags.length > 0" class="d-flex flex-wrap ga-1 mb-2">
            <v-chip
              v-for="tag in r.discountTags"
              :key="tag.fullText"
              size="small"
              :color="tag.color"
              variant="tonal"
              :prepend-icon="tag.icon"
            >
              {{ tag.fullText }}
            </v-chip>
          </div>

          <div v-if="r.reservedTargets.length > 0" class="d-flex flex-wrap ga-2 mt-2">
            <v-btn
              v-for="target in r.reservedTargets"
              :key="`mobile-${r.trainNo}-${target.trainNo}`"
              size="small"
              color="primary"
              variant="tonal"
              prepend-icon="ua:grid"
              :block="r.reservedTargets.length === 1"
              @click="querySeatsForTrain(target)"
            >
              {{ r.reservedTargets.length > 1 ? `查詢車次 ${target.trainNo} 剩餘座位` : "查詢該班剩餘座位" }}
            </v-btn>
          </div>
        </v-card>
      </div>
    </div>

    <v-alert
      v-else-if="rawResp && !rawResp.dry_run"
      type="info"
      variant="tonal"
      class="mt-4"
    >
      查無符合條件的車次資料。
    </v-alert>

    <PayloadInspector :payload="rawResp" title="時刻表 API 請求 / 回應" :default-open="Boolean(rawResp?.dry_run)" />
  </v-card>
</template>
