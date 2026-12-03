<script setup lang="ts">
import { computed, ref, toRefs } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import { useTraApp } from "@/composables/useTraApp";
import { extractDiscountMapTags, type FormattedDiscountTag } from "@/lib/discounts";
import { getStationName } from "@/lib/stations";
import type { SaleDateCheckResult } from "@/lib/traClient";

const { sharedQuery, trainDraft, createClient, ensureBookableDate } = useTraApp();

const { trainNos } = toRefs(trainDraft);
const loading = ref(false);
const errorMsg = ref("");
const checkResult = ref<SaleDateCheckResult | null>(null);
const rawResp = ref<Record<string, unknown> | null>(null);

interface StopRow {
  stopOrder: unknown;
  stopStaCode: string;
  stopStaName: string;
  arr: string;
  dep: string;
  comment: string;
}

interface TrainCard {
  trainNo: string;
  startCode: string;
  startName: string;
  endCode: string;
  endName: string;
  status: string;
  lateMins: number | null;
  discountTags: FormattedDiscountTag[];
  stops: StopRow[];
}

const trainCards = computed<TrainCard[]>(() => {
  const data = rawResp.value?.data;
  if (!Array.isArray(data)) return [];
  return data.map((trn: Record<string, unknown>) => {
    const startCode = String(trn.trainStartStaCode ?? "");
    const endCode = String(trn.trainEndStaCode ?? "");
    const info =
      trn.ptrDrivingInfo && typeof trn.ptrDrivingInfo === "object"
        ? (trn.ptrDrivingInfo as Record<string, unknown>)
        : {};
    const lateRaw = info.lateMins;
    const lateMins = typeof lateRaw === "number" && lateRaw > 0 ? lateRaw : null;
    const price = typeof trn.tktPrice === "number" ? trn.tktPrice : null;

    const rawStops = Array.isArray(trn.ptrTrainStopResults)
      ? (trn.ptrTrainStopResults as Record<string, unknown>[])
      : [];
    const stops: StopRow[] = rawStops.map((st) => {
      const code = String(st.stopStaCode ?? "");
      return {
        stopOrder: st.stopOrder ?? "",
        stopStaCode: code,
        stopStaName: getStationName(code),
        arr: String(st.arrTimeStr || st.arrTime || "-"),
        dep: String(st.depTimeStr || st.depTime || "-"),
        comment: String(st.stopStaComment ?? ""),
      };
    });

    return {
      trainNo: String(trn.trainNo ?? ""),
      startCode,
      startName: getStationName(startCode),
      endCode,
      endName: getStationName(endCode),
      status: String(trn.trainStatus ?? "-"),
      lateMins,
      discountTags: extractDiscountMapTags(trn.discountInfoMap, price),
      stops,
    };
  });
});

async function submit() {
  loading.value = true;
  errorMsg.value = "";
  checkResult.value = null;
  rawResp.value = null;
  try {
    const cleanNos = trainNos.value.map((x) => String(x).trim()).filter(Boolean);
    if (cleanNos.length === 0) {
      throw new Error("請輸入至少一個車次號碼");
    }
    const client = createClient();
    checkResult.value = await ensureBookableDate(client, sharedQuery.date);
    rawResp.value = await client.queryByTrainNo(sharedQuery.date, cleanNos);
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <v-card class="pa-4">
    <div class="text-h6 font-weight-bold mb-1">依車次查詢停靠與即時誤點動態</div>
    <div class="text-body-2 text-medium-emphasis mb-4">
      對應 <code>POST /pts134/queryByTrainNo</code>，自動送出 <code>yyyy-MM-dd HH:mm:ss</code> 格式的 <code>trnDate</code>，並展開各停靠站到離站時刻與大學生／早鳥優惠折數。
    </div>

    <v-row dense class="align-center">
      <v-col cols="12" sm="4" md="3">
        <v-text-field v-model="sharedQuery.date" label="乘車日期" type="date" />
      </v-col>
      <v-col cols="12" sm="8" md="7">
        <v-combobox
          v-model="trainNos"
          label="車次號碼（可輸入多個，按 Enter 新增）"
          prepend-inner-icon="ua:navigation2"
          multiple
          chips
          closable-chips
          hint="例如：123、408、3000"
        />
      </v-col>
      <v-col cols="12" md="2" class="d-flex justify-end">
        <v-btn color="primary" block size="large" prepend-icon="ua:explore" :loading="loading" @click="submit">
          查詢車次
        </v-btn>
      </v-col>
    </v-row>

    <v-alert v-if="errorMsg" type="error" variant="tonal" class="mt-4" closable @click:close="errorMsg = ''">
      {{ errorMsg }}
    </v-alert>

    <v-alert v-if="checkResult" type="success" variant="tonal" class="mt-4" density="compact">
      購票日期前置檢查通過：{{ checkResult.reason }}
    </v-alert>

    <v-row v-if="trainCards.length > 0" class="mt-3">
      <v-col v-for="trn in trainCards" :key="trn.trainNo" cols="12">
        <v-card variant="outlined" class="pa-4">
          <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-3">
            <div class="d-flex flex-wrap align-center ga-2">
              <v-chip color="primary" variant="flat" class="font-weight-bold">
                車次 {{ trn.trainNo }}
              </v-chip>
              <span class="text-subtitle-1 font-weight-bold">
                {{ trn.startName }}({{ trn.startCode }}) → {{ trn.endName }}({{ trn.endCode }})
              </span>
            </div>
            <div class="d-flex flex-wrap align-center ga-2">
              <v-chip size="small" color="secondary" variant="tonal">
                狀態：{{ trn.status }}
              </v-chip>
              <v-chip v-if="trn.lateMins" size="small" color="error" variant="tonal">
                晚 {{ trn.lateMins }} 分
              </v-chip>
              <v-chip
                v-for="tag in trn.discountTags"
                :key="tag.fullText"
                size="small"
                :color="tag.color"
                variant="tonal"
                :prepend-icon="tag.icon"
              >
                {{ tag.fullText }}
              </v-chip>
            </div>
          </div>

          <div v-if="trn.stops.length > 0">
            <v-table density="compact" class="d-none d-md-block border rounded">
              <thead>
                <tr>
                  <th>序</th>
                  <th>車站</th>
                  <th>代碼</th>
                  <th>到站</th>
                  <th>離站</th>
                  <th>備註</th>
                </tr>
              </thead>
              <tbody>
                <tr v-for="st in trn.stops" :key="`${trn.trainNo}-${st.stopOrder}-${st.stopStaCode}`">
                  <td>{{ st.stopOrder }}</td>
                  <td class="font-weight-medium">{{ st.stopStaName }}</td>
                  <td class="text-medium-emphasis">{{ st.stopStaCode }}</td>
                  <td>{{ st.arr }}</td>
                  <td>{{ st.dep }}</td>
                  <td>{{ st.comment }}</td>
                </tr>
              </tbody>
            </v-table>

            <div class="d-md-none d-flex flex-column ga-2">
              <v-sheet
                v-for="st in trn.stops"
                :key="`mobile-${trn.trainNo}-${st.stopOrder}-${st.stopStaCode}`"
                border
                rounded
                class="pa-2 px-3"
              >
                <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-1">
                  <div class="d-flex align-center ga-2">
                    <v-chip size="x-small" color="primary" variant="tonal">#{{ st.stopOrder }}</v-chip>
                    <span class="font-weight-bold">{{ st.stopStaName }}</span>
                    <span class="text-caption text-medium-emphasis">{{ st.stopStaCode }}</span>
                  </div>
                  <span v-if="st.comment" class="text-caption text-warning">{{ st.comment }}</span>
                </div>
                <div class="d-flex align-center justify-space-between text-body-2">
                  <span>到站 <strong>{{ st.arr }}</strong></span>
                  <span>離站 <strong>{{ st.dep }}</strong></span>
                </div>
              </v-sheet>
            </div>
          </div>
        </v-card>
      </v-col>
    </v-row>

    <v-alert
      v-else-if="rawResp && !rawResp.dry_run"
      type="info"
      variant="tonal"
      class="mt-4"
    >
      查無該車次資料。
    </v-alert>

    <PayloadInspector :payload="rawResp" title="車次動態 API 請求 / 回應" :default-open="Boolean(rawResp?.dry_run)" />
  </v-card>
</template>
