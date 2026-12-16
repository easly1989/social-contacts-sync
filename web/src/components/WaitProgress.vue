<script setup lang="ts">
import { computed, onBeforeUnmount, onMounted, ref } from "vue";
import { useI18n } from "vue-i18n";

import { duration, timeLeft } from "../format";

// The one counter of a long wait (issue #121): a bar, the words "n of N" the page gives, and the time left once it can be measured.
// `total` 0 or missing: not known yet, the bar only says it is working.
const props = defineProps<{ done: number; total?: number; text: string; startedAt?: number; noEstimate?: boolean }>();
const { locale } = useI18n();
// The time left is read again every second: the first seconds say nothing, and a count that stays put still has a pace.
const tick = ref(0);
let timer: number | undefined;
onMounted(() => (timer = window.setInterval(() => tick.value++, 1000)));
onBeforeUnmount(() => window.clearInterval(timer));
// The page moves focus here when the wait starts, so a keyboard or screen reader user lands on the count, not on the page top.
const root = ref<HTMLElement>();
defineExpose({ focus: () => root.value?.focus() });
const left = computed(() => {
  void tick.value;
  return !props.noEstimate && props.total && props.startedAt ? timeLeft(props.done, props.total, props.startedAt) : undefined;
});
</script>

<template>
  <div ref="root" role="status" aria-live="off" tabindex="-1" class="text-left outline-none" data-testid="wait-progress">
    <progress class="progress progress-primary w-full motion-reduce:[&:indeterminate]:animate-none" :value="total ? done : undefined" :max="total || undefined" aria-hidden="true"></progress>
    <p class="mt-1 text-xs text-base-content/60">{{ text }}<template v-if="left !== undefined"> · {{ $t("wait.left", { time: duration(left, locale) }) }}</template></p>
  </div>
</template>
