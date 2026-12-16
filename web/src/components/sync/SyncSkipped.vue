<script setup lang="ts">
import { computed } from "vue";
import { TriangleAlert } from "lucide-vue-next";

import { sourceInfo } from "../../sources";
import { connectLink, unlinkedSources } from "../../syncPrefs";
import { LinkedNetworks, SessionStatus, SourceId } from "../../../../interfaces/api";

// A source saved as on but not linked yet: the sync leaves it out, said under the Sync now button (issue #119).
const props = defineProps<{ status?: SessionStatus; linked?: LinkedNetworks }>();
const skipped = computed(() => unlinkedSources(props.status, props.linked));
</script>

<template>
  <p v-for="key in skipped" :key="key" class="mt-3 flex flex-wrap items-center gap-x-2 text-sm" data-testid="sync-skipped">
    <TriangleAlert class="size-4 shrink-0 text-warning" aria-hidden="true" />
    <span>{{ $t("syncNow.skipped", { name: sourceInfo[key as SourceId].name }) }}</span>
    <router-link :to="connectLink(key)" class="link">{{ $t("dashboard.connect") }}</router-link>
  </p>
</template>
