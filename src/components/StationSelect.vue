<script setup lang="ts">
import { computed } from "vue";
import { STATIONS, normalizeStationText, type Station } from "@/lib/stations";

const props = withDefaults(
  defineProps<{
    modelValue: string;
    label?: string;
    prependIcon?: string;
    clearable?: boolean;
  }>(),
  {
    label: "車站",
    prependIcon: "mdi-train",
    clearable: false,
  },
);

const emit = defineEmits<{
  (e: "update:modelValue", value: string): void;
}>();

const selected = computed({
  get: () => props.modelValue,
  set: (v: string | null) => emit("update:modelValue", v ?? ""),
});

const items = computed(() =>
  STATIONS.map((s) => ({
    ...s,
    title: `${s.name_zh} (${s.code})`,
    subtitle: `${s.city_zh} · ${s.name_en}`,
  })),
);

function customFilter(_value: string, query: string, item?: { raw: Station }): boolean {
  if (!query || !item?.raw) return true;
  const s = item.raw;
  const q = query.trim();
  const nq = normalizeStationText(q);
  return (
    s.code.includes(q) ||
    normalizeStationText(s.name_zh).includes(nq) ||
    s.name_en.toLowerCase().includes(nq) ||
    normalizeStationText(s.city_zh).includes(nq) ||
    s.city_en.toLowerCase().includes(nq)
  );
}
</script>

<template>
  <v-autocomplete
    v-model="selected"
    :items="items"
    item-title="title"
    item-value="code"
    :label="label"
    :prepend-inner-icon="prependIcon"
    :custom-filter="customFilter"
    :clearable="clearable"
    placeholder="輸入中文 / 英文站名、縣市或代碼（台/臺皆可）"
  >
    <template #item="{ props: itemProps, item }">
      <v-list-item v-bind="itemProps" :subtitle="item.raw.subtitle">
        <template #append>
          <v-chip
            v-if="item.raw.bike"
            size="x-small"
            color="teal"
            variant="tonal"
            prepend-icon="mdi-bicycle"
            class="mr-1"
          >
            兩鐵
          </v-chip>
          <v-chip size="x-small" variant="outlined">
            {{ item.raw.level }}
          </v-chip>
        </template>
      </v-list-item>
    </template>
  </v-autocomplete>
</template>
