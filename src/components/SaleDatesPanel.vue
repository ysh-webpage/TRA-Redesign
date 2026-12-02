<script setup lang="ts">
import { computed, ref } from "vue";
import PayloadInspector from "@/components/PayloadInspector.vue";
import { useTraApp } from "@/composables/useTraApp";
import {
  evaluateSaleDate,
  extractSaleWindow,
  parseDateStr,
  type SaleDateCheckResult,
  type SaleWindow,
} from "@/lib/traClient";

const { createClient, sharedQuery, latestSaleWindow } = useTraApp();

const includeDefParam = ref(true);
const checkTargetDate = ref(sharedQuery.date);
const loading = ref(false);
const errorMsg = ref("");
const windowData = ref<SaleWindow | null>(latestSaleWindow.value);
const rawPayload = ref<unknown>(null);

const dateCheck = computed<SaleDateCheckResult | null>(() => {
  if (!windowData.value || !checkTargetDate.value.trim()) return null;
  try {
    return evaluateSaleDate(checkTargetDate.value, windowData.value);
  } catch {
    return null;
  }
});

const checkDateFormatError = computed(() => {
  if (!checkTargetDate.value.trim()) return "";
  try {
    parseDateStr(checkTargetDate.value);
    return "";
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
});

async function querySaleDates() {
  loading.value = true;
  errorMsg.value = "";
  rawPayload.value = null;
  try {
    if (checkTargetDate.value.trim()) {
      parseDateStr(checkTargetDate.value);
    }
    const client = createClient();
    if (client.dryRun) {
      const reqs = [await client.commons()];
      if (includeDefParam.value) {
        reqs.push(await client.defParam());
      }
      rawPayload.value = { dry_run: true, requests: reqs };
      windowData.value = null;
      return;
    }

    const commonsResp = await client.commons();
    const defParamResp = includeDefParam.value ? await client.defParam() : null;
    const win = extractSaleWindow(commonsResp, defParamResp);
    windowData.value = win;
    latestSaleWindow.value = win;
    rawPayload.value = { commons: commonsResp, defParam: defParamResp };
  } catch (err) {
    errorMsg.value = err instanceof Error ? err.message : String(err);
  } finally {
    loading.value = false;
  }
}
</script>

<template>
  <v-card class="pa-4">
    <div class="d-flex flex-wrap align-center justify-space-between ga-2 mb-4">
      <div>
        <div class="text-h6 font-weight-bold">售票日期與訂票規則查詢</div>
        <div class="text-body-2 text-medium-emphasis">
          呼叫 <code>POST /commons</code>（<code>{"version":"2"}</code>）與 <code>POST /defParam</code> 取得即時開放購買天數與時刻表上限。
        </div>
      </div>
      <v-btn
        color="primary"
        prepend-icon="mdi-calendar-search"
        :loading="loading"
        @click="querySaleDates"
      >
        查詢開放售票日期
      </v-btn>
    </div>

    <v-row dense class="align-center mb-2">
      <v-col cols="12" sm="6" md="4">
        <v-text-field
          v-model="checkTargetDate"
          label="檢查指定乘車日期（YYYY-MM-DD）"
          type="date"
          prepend-inner-icon="mdi-calendar-check"
          :error-messages="checkDateFormatError"
        />
      </v-col>
      <v-col cols="12" sm="6" md="4">
        <v-switch
          v-model="includeDefParam"
          color="primary"
          label="一併查詢 /defParam 系統上限規則"
          hide-details
        />
      </v-col>
    </v-row>

    <v-alert v-if="errorMsg" type="error" variant="tonal" class="mt-3" closable @click:close="errorMsg = ''">
      {{ errorMsg }}
    </v-alert>

    <template v-if="windowData">
      <v-alert
        v-if="dateCheck"
        :type="dateCheck.canPurchase ? 'success' : 'warning'"
        variant="tonal"
        class="mt-4"
        :icon="dateCheck.canPurchase ? 'mdi-check-circle' : 'mdi-calendar-alert'"
      >
        <div class="font-weight-bold">
          指定日期檢查 [{{ dateCheck.targetDate }}]：{{ dateCheck.canPurchase ? "已開放購買" : "不可購買" }}
        </div>
        <div class="text-body-2 mt-1">{{ dateCheck.reason }}</div>
      </v-alert>

      <v-row class="mt-2">
        <v-col cols="12" md="6">
          <v-card variant="tonal" color="primary" class="pa-4 h-100">
            <div class="text-subtitle-2 text-medium-emphasis">一般車票開放購買區間</div>
            <div class="text-h5 font-weight-bold my-1">
              {{ windowData.minDate }} ～ {{ windowData.maxDate }}
            </div>
            <div class="text-body-2">
              台北時間今日：{{ windowData.today }}｜距今 {{ windowData.minDays }} ～ {{ windowData.maxDays }} 天
            </div>
          </v-card>
        </v-col>

        <v-col cols="12" md="6">
          <v-card variant="tonal" color="secondary" class="pa-4 h-100">
            <div class="text-subtitle-2 text-medium-emphasis">時刻表查詢與進階規則</div>
            <div v-if="windowData.scheduleMaxDate" class="text-body-1 font-weight-medium mt-1">
              時刻表查詢上限：{{ windowData.scheduleMaxDate }}（{{ windowData.scheduleMaxDays }} 天內）
            </div>
            <div v-if="windowData.appLastBookingTime !== null || windowData.lastBookingTime !== null" class="text-body-2 mt-1">
              當日發車前最晚訂票限制：{{ windowData.appLastBookingTime ?? windowData.lastBookingTime }} 分鐘
            </div>
            <div v-if="windowData.fitPresaleRange" class="text-body-2 mt-1">
              台灣觀巴 / 套票預售天數：{{ windowData.fitPresaleRange.startDay }} ～ {{ windowData.fitPresaleRange.endDay }} 天
            </div>
            <div v-if="windowData.nonRsvFitPresaleRange" class="text-body-2 mt-1">
              自由座套票預售天數：{{ windowData.nonRsvFitPresaleRange.startDay }} ～ {{ windowData.nonRsvFitPresaleRange.endDay }} 天
            </div>
            <div v-if="windowData.nonReservedDates.length > 0" class="text-body-2 mt-1">
              自由座開放日期：{{ windowData.nonReservedDates.join("、") }}
            </div>
          </v-card>
        </v-col>
      </v-row>
    </template>

    <PayloadInspector :payload="rawPayload" title="售票日期 API 請求 / 回應內容" :default-open="Boolean((rawPayload as any)?.dry_run)" />
  </v-card>
</template>
