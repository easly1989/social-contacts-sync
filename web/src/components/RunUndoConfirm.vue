<script setup lang="ts">
import { computed } from "vue";
import { useI18n } from "vue-i18n";

import ConfirmDialog from "./ConfirmDialog.vue";
import { dateTime, number } from "../format";
import { undoSummary } from "../runUndo";
import { RunRecord } from "../../../interfaces/api";

// "Undo all" says what goes back, with the numbers the strip and the counter use (issue #121).
const props = defineProps<{ record: RunRecord; review?: boolean }>();
const emit = defineEmits<{ close: []; confirm: [] }>();
const { locale, t } = useI18n();
const s = computed(() => undoSummary(props.record));
const parts = computed(() =>
  [
    s.value.added && t("lastSync.confirmAdded", { count: number(s.value.added, locale.value) }, s.value.added),
    s.value.restored && t("lastSync.confirmRestored", { count: number(s.value.restored, locale.value) }, s.value.restored),
    s.value.links && t("lastSync.confirmLinks", { count: number(s.value.links, locale.value) }, s.value.links),
  ]
    .filter(Boolean)
    .join(", ")
);
</script>

<template>
  <ConfirmDialog :title="$t(review ? 'lastSync.confirmReviewTitle' : 'lastSync.confirmTitle')" :confirm="$t('lastSync.confirm', { count: number(s.count, locale) }, s.count)" @close="emit('close')" @confirm="emit('confirm')">
    <p>{{ $t(review ? "lastSync.confirmReviewBody" : "lastSync.confirmBody", { when: dateTime(record.startedAt, locale), parts }) }}</p>
    <p v-if="s.cant">{{ $t("lastSync.confirmCant", { count: number(s.cant, locale) }, s.cant) }}</p>
    <p>{{ $t("lastSync.confirmKept") }} {{ $t("lastSync.confirmFinal") }} {{ $t("lastSync.confirmNothing") }}</p>
  </ConfirmDialog>
</template>
