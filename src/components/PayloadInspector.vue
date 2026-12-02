<script setup lang="ts">
import { computed, ref } from "vue";

const props = withDefaults(
  defineProps<{
    payload: unknown;
    title?: string;
    defaultOpen?: boolean;
  }>(),
  {
    title: "請求 / 回應 JSON 檢視",
    defaultOpen: false,
  },
);

const panelOpen = ref<number[]>(props.defaultOpen ? [0] : []);
const copied = ref(false);

const formattedJson = computed(() => JSON.stringify(props.payload, null, 2));

async function copyJson() {
  try {
    await navigator.clipboard.writeText(formattedJson.value);
    copied.value = true;
    setTimeout(() => {
      copied.value = false;
    }, 1500);
  } catch {
    copied.value = false;
  }
}
</script>

<template>
  <v-expansion-panels v-if="payload !== null && payload !== undefined" v-model="panelOpen" multiple class="mt-4">
    <v-expansion-panel>
      <v-expansion-panel-title>
        <div class="d-flex align-center ga-2">
          <v-icon size="small" color="secondary">mdi-code-json</v-icon>
          <span class="font-weight-medium">{{ title }}</span>
        </div>
      </v-expansion-panel-title>
      <v-expansion-panel-text>
        <div class="d-flex justify-end mb-2">
          <v-btn size="small" variant="tonal" prepend-icon="mdi-content-copy" @click="copyJson">
            {{ copied ? "已複製" : "複製 JSON" }}
          </v-btn>
        </div>
        <pre class="pa-3 rounded bg-grey-darken-4 text-grey-lighten-4 overflow-x-auto text-body-2">{{ formattedJson }}</pre>
      </v-expansion-panel-text>
    </v-expansion-panel>
  </v-expansion-panels>
</template>
