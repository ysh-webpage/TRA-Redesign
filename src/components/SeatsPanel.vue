<script setup lang="ts">
import { computed, ref, toRefs, watch } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import StationSelect from "@/components/StationSelect.vue";
import { useTraApp } from "@/composables/useTraApp";
import {
  openTraBookingApp,
  type BookingLaunchResult,
} from "@/lib/appLinks";
import { extractSeatDiscountTags, type FormattedDiscountTag } from "@/lib/discounts";
import { resolvePreferredSeatInfo, type PreferredSeatInfo } from "@/lib/seats";
import type { SaleDateCheckResult } from "@/lib/traClient";

const {
  sharedQuery,
  seatsDraft,
  swapStations,
  createClient,
  ensureBookableDate,
  prefillWatcherFromSeats,
  seatsPrefill,
  consumeSeatsPrefill,
} = useTraApp();

const emit = defineEmits<{
  (e: "open-watcher"): void;
}>();

const {
  startTime,
  endTime,
  trainNosInput,
  ticketCount,
  bicycleCount,
  parentChildCount,
  wheelchairCount,
  trainType,
  favSeat,
  nonReservedSeat,
  orderEarlyBird,
} = toRefs(seatsDraft);
const customerId = ref("");

const loading = ref(false);
const errorMsg = ref("");
const queriedFavSeat = ref("NONE");
const checkResult = ref<SaleDateCheckResult | null>(null);
const rawResp = ref<Record<string, unknown> | null>(null);
const appLaunchHint = ref<BookingLaunchResult | null>(null);

const trainTypeItems = [
  { title: "一般車廂 (NORMAL)", value: "NORMAL" },
  { title: "商務車廂 / 騰雲座艙 (BUSINESS_CAR)", value: "BUSINESS_CAR" },
  { title: "兩鐵列車 (BICYCLE_TRAIN)", value: "BICYCLE_TRAIN" },
];

const favSeatItems = [
  { title: "無偏好 (NONE)", value: "NONE" },
  { title: "桌型座位 (TABLE)", value: "TABLE" },
  { title: "靠走道 (AISLE)", value: "AISLE" },
  { title: "靠窗 (WINDOW)", value: "WINDOW" },
];

interface SeatRow {
  trainNo: string;
  startTime: string;
  arriveTime: string;
  adultTktPrice: unknown;
  halfTktPrice: unknown;
  isHaveSeat: boolean;
  hasStand: boolean;
  preferredSeat: PreferredSeatInfo;
  discountTags: FormattedDiscountTag[];
}

const rows = computed<SeatRow[]>(() => {
  const data = rawResp.value?.data;
  if (!Array.isArray(data)) return [];
  return data.map((item: Record<string, unknown>) => ({
    trainNo: String(item.trainNo ?? ""),
    startTime: String(item.startTime ?? ""),
    arriveTime: String(item.arriveTime ?? ""),
    adultTktPrice: item.adultTktPrice ?? "-",
    halfTktPrice: item.halfTktPrice ?? "-",
    isHaveSeat: Boolean(item.isHaveSeat),
    hasStand: Boolean(item.hasStand),
    preferredSeat: resolvePreferredSeatInfo(item, queriedFavSeat.value),
    discountTags: extractSeatDiscountTags(item),
  }));
});

function parsedTrainNos(): string[] {
  return trainNosInput.value
    .split(/[\s,、]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function sendToWatcher() {
  prefillWatcherFromSeats({
    fromStation: sharedQuery.fromStation,
    toStation: sharedQuery.toStation,
    date: sharedQuery.date,
    startTime: startTime.value,
    endTime: endTime.value,
    trainNos: parsedTrainNos(),
    ticketCount: Number(ticketCount.value) || 1,
    bicycleCount: Number(bicycleCount.value) || 0,
    trainType: trainType.value,
    favSeat: favSeat.value,
  });
  emit("open-watcher");
}

async function launchBookingApp(trainNo: string) {
  appLaunchHint.value = await openTraBookingApp({
    date: sharedQuery.date,
    fromStation: sharedQuery.fromStation,
    toStation: sharedQuery.toStation,
    trainNo,
    ticketCount: Number(ticketCount.value) || 1,
  });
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
    queriedFavSeat.value = favSeat.value;
    rawResp.value = await client.querySeats({
      startStation: sharedQuery.fromStation,
      endStation: sharedQuery.toStation,
      date: sharedQuery.date,
      startTime: startTime.value,
      endTime: endTime.value,
      trainNos: parsedTrainNos(),
      ticketCount: Number(ticketCount.value) || 1,
      bicycleCount: Number(bicycleCount.value) || 0,
      parentChildCount: Number(parentChildCount.value) || 0,
      wheelchairCount: Number(wheelchairCount.value) || 0,
      trainType: trainType.value,
      favSeat: favSeat.value,
      nonReservedSeat: nonReservedSeat.value,
      orderEarlyBird: orderEarlyBird.value,
      customerId: customerId.value.trim(),
    });
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}

watch(
  seatsPrefill,
  (pending) => {
    if (!pending) return;
    const draft = consumeSeatsPrefill();
    if (!draft) return;
    startTime.value = draft.startTime;
    endTime.value = draft.endTime;
    trainNosInput.value = draft.trainNos.join(",");
    void submit();
  },
  { immediate: true },
);
</script>

<template>
  <v-card class="pa-4">
    <div class="text-h6 font-weight-bold mb-1">剩餘座位與可訂車次查詢</div>
    <div class="text-body-2 text-medium-emphasis mb-4">
      自動切換 <code>pts131/qryseat/time</code>（依時段）與 <code>pts131/qryseat/trnno</code>（指定車次）；因台鐵單次 API 限查 8 小時，超過 8 小時會自動分段查詢合併，並嚴格依結束時間篩選。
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

    <v-row dense class="mt-2">
      <v-col cols="12" md="4">
        <v-text-field
          v-model="trainNosInput"
          label="指定車次（選填，空白分隔如 408 410）"
          prepend-inner-icon="ua:navigation2"
          hint="有填寫會改走 pts131/qryseat/trnno"
        />
      </v-col>
      <v-col cols="6" sm="3" md="2">
        <v-text-field v-model.number="ticketCount" type="number" min="0" max="6" label="一般張數" />
      </v-col>
      <v-col cols="6" sm="3" md="2">
        <v-text-field v-model.number="bicycleCount" type="number" min="0" label="兩鐵車數" />
      </v-col>
      <v-col cols="6" sm="3" md="2">
        <v-select v-model="trainType" :items="trainTypeItems" label="車廂類型" />
      </v-col>
      <v-col cols="6" sm="3" md="2">
        <v-select v-model="favSeat" :items="favSeatItems" label="座位偏好" />
      </v-col>
    </v-row>

    <v-row dense class="mt-1 align-center">
      <v-col cols="6" sm="3" md="2">
        <v-text-field v-model.number="parentChildCount" type="number" min="0" label="親子張數" />
      </v-col>
      <v-col cols="6" sm="3" md="2">
        <v-text-field v-model.number="wheelchairCount" type="number" min="0" label="愛心輪椅數" />
      </v-col>
      <v-col cols="12" sm="6" md="3">
        <v-text-field v-model="customerId" label="訂票人證號（選填）" />
      </v-col>
      <v-col cols="6" sm="6" md="2">
        <v-checkbox v-model="nonReservedSeat" label="包含自由座" hide-details density="compact" />
      </v-col>
      <v-col cols="6" sm="6" md="1">
        <v-checkbox v-model="orderEarlyBird" label="優先早鳥" hide-details density="compact" />
      </v-col>
      <v-col cols="12" md="2" class="d-flex ga-2 justify-end">
        <v-btn
          color="secondary"
          variant="tonal"
          size="large"
          prepend-icon="ua:radio"
          title="以目前查詢條件建立盯票通知"
          @click="sendToWatcher"
        >
          盯票
        </v-btn>
        <v-btn color="primary" size="large" prepend-icon="ua:grid" :loading="loading" @click="submit">
          查詢
        </v-btn>
      </v-col>
    </v-row>

    <v-alert v-if="errorMsg" type="error" variant="tonal" class="mt-4" closable @click:close="errorMsg = ''">
      {{ errorMsg }}
    </v-alert>

    <v-alert v-if="checkResult" type="success" variant="tonal" class="mt-4" density="compact">
      購票日期前置檢查通過：{{ checkResult.reason }}
    </v-alert>

    <v-alert
      v-if="appLaunchHint"
      type="info"
      variant="tonal"
      class="mt-3"
      density="compact"
      closable
      @click:close="appLaunchHint = null"
    >
      <div class="d-flex flex-wrap align-center justify-space-between ga-2">
        <span>
          {{
            appLaunchHint.platform === "desktop"
              ? "已開啟台鐵個人訂票網頁"
              : "已嘗試喚起「台鐵 e訂通」APP"
          }}
          <template v-if="appLaunchHint.summary">
            （{{ appLaunchHint.summary }}{{ appLaunchHint.copied ? "，已複製到剪貼簿" : "" }}）
          </template>
        </span>
        <div class="d-flex flex-wrap ga-2">
          <v-btn size="x-small" variant="tonal" color="primary" :href="appLaunchHint.schemeUrl">
            喚起 e訂通 APP
          </v-btn>
          <v-btn
            size="x-small"
            variant="text"
            color="primary"
            :href="appLaunchHint.webUrl"
            target="_blank"
            rel="noopener"
          >
            台鐵訂票網頁
          </v-btn>
        </div>
      </div>
    </v-alert>

    <div v-if="rows.length > 0" class="mt-4">
      <v-table class="d-none d-md-block border rounded" hover>
        <thead>
          <tr>
            <th>車次</th>
            <th>出發</th>
            <th>抵達</th>
            <th>全票</th>
            <th>半票</th>
            <th>對號座位</th>
            <th>偏好座位</th>
            <th>站票</th>
            <th>優惠 / 大學生折數</th>
            <th>訂票</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="(r, idx) in rows" :key="`${r.trainNo}-${idx}`">
            <td class="font-weight-bold text-primary">{{ r.trainNo }}</td>
            <td>{{ r.startTime }}</td>
            <td>{{ r.arriveTime }}</td>
            <td>${{ r.adultTktPrice }}</td>
            <td>${{ r.halfTktPrice }}</td>
            <td>
              <v-chip size="small" :color="r.isHaveSeat ? 'success' : 'error'" variant="tonal">
                {{ r.isHaveSeat ? "有座" : "無座" }}
              </v-chip>
            </td>
            <td>
              <v-chip
                size="small"
                :color="r.preferredSeat.color"
                variant="tonal"
                :prepend-icon="r.preferredSeat.icon"
              >
                {{ r.preferredSeat.statusText }}
              </v-chip>
            </td>
            <td>
              <v-chip size="small" :color="r.hasStand ? 'info' : 'default'" variant="tonal">
                {{ r.hasStand ? "可站票" : "無" }}
              </v-chip>
            </td>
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
              <v-btn
                size="small"
                :color="r.isHaveSeat || r.hasStand ? 'success' : 'primary'"
                :variant="r.isHaveSeat || r.hasStand ? 'flat' : 'tonal'"
                prepend-icon="ua:smartphone"
                @click="launchBookingApp(r.trainNo)"
              >
                e 訂通訂票
              </v-btn>
            </td>
          </tr>
        </tbody>
      </v-table>

      <div class="d-md-none d-flex flex-column ga-3">
        <v-card v-for="(r, idx) in rows" :key="`mobile-${r.trainNo}-${idx}`" variant="outlined" class="pa-3">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-2">
            <span class="text-subtitle-1 font-weight-bold text-primary">車次 {{ r.trainNo }}</span>
            <div class="d-flex flex-wrap ga-1">
              <v-chip size="small" :color="r.isHaveSeat ? 'success' : 'error'" variant="tonal">
                {{ r.isHaveSeat ? "有對號座" : "無對號座" }}
              </v-chip>
              <v-chip
                size="small"
                :color="r.preferredSeat.color"
                variant="tonal"
                :prepend-icon="r.preferredSeat.icon"
              >
                {{ r.preferredSeat.statusText }}
              </v-chip>
              <v-chip size="small" :color="r.hasStand ? 'info' : 'default'" variant="tonal">
                {{ r.hasStand ? "可站票" : "無站票" }}
              </v-chip>
            </div>
          </div>

          <div class="d-flex align-center justify-space-between ga-2 mb-2">
            <div>
              <div class="text-caption text-medium-emphasis">出發</div>
              <div class="text-body-1 font-weight-medium">{{ r.startTime }}</div>
            </div>
            <span class="text-medium-emphasis">→</span>
            <div class="text-end">
              <div class="text-caption text-medium-emphasis">抵達</div>
              <div class="text-body-1 font-weight-medium">{{ r.arriveTime }}</div>
            </div>
          </div>

          <div class="d-flex flex-wrap align-center ga-4 text-body-2 mb-2">
            <span>全票 <strong class="text-high-emphasis">${{ r.adultTktPrice }}</strong></span>
            <span>半票 <strong class="text-high-emphasis">${{ r.halfTktPrice }}</strong></span>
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

          <v-btn
            size="small"
            block
            class="mt-2"
            :color="r.isHaveSeat || r.hasStand ? 'success' : 'primary'"
            :variant="r.isHaveSeat || r.hasStand ? 'flat' : 'tonal'"
            prepend-icon="ua:smartphone"
            @click="launchBookingApp(r.trainNo)"
          >
            前往台鐵 e 訂通 APP 訂票
          </v-btn>
        </v-card>
      </div>
    </div>

    <v-alert
      v-else-if="rawResp && !rawResp.dry_run"
      type="info"
      variant="tonal"
      class="mt-4"
    >
      查無可訂位班次資料。
    </v-alert>

    <PayloadInspector :payload="rawResp" title="剩餘座位 API 請求 / 回應" :default-open="Boolean(rawResp?.dry_run)" />
  </v-card>
</template>
