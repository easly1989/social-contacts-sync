<script setup lang="ts">
import { computed, ref, watch } from "vue";
import { useI18n } from "vue-i18n";
import { GitMerge, Phone } from "lucide-vue-next";

import { CleanupScan, DuplicateGroup } from "../../../../interfaces/api";

// The duplicate groups as a table (issue #120): phones and emails visible, a row
// per group to select, the contact to keep, and actions on the selection.
const props = defineProps<{ scan: CleanupScan; busy: boolean }>();
const emit = defineEmits<{
  review: [groupId: string, keepId: string];
  merge: [groups: { groupId: string; keepId: string }[]];
  notDuplicates: [groupIds: string[]];
  markShared: [groupIds: string[]];
}>();
const { t } = useI18n();

const groups = computed(() => props.scan.duplicates);
const isLikely = (g: DuplicateGroup) => g.reasons.some((r) => r !== "name");
const likelyIds = computed(() => groups.value.filter(isLikely).map((g) => g.id));

// The likely groups are selected to start with; "Merge the N likely" is then one click and a preview.
const selected = ref(new Set(likelyIds.value));
const keep = ref<Record<string, string>>({});
const keepOf = (g: DuplicateGroup) => keep.value[g.id] ?? g.contactIds[0];
watch(
  () => groups.value.map((g) => g.id).join(),
  () => {
    const ids = new Set(groups.value.map((g) => g.id));
    selected.value = new Set([...selected.value].filter((id) => ids.has(id)));
  }
);
watch(() => props.scan.scannedAt, () => {
  selected.value = new Set(likelyIds.value);
  keep.value = {};
});

const chosen = computed(() => groups.value.filter((g) => selected.value.has(g.id)));
const allSelected = computed(() => groups.value.length > 0 && chosen.value.length === groups.value.length);
const likelySelected = computed(() => likelyIds.value.length > 0 && chosen.value.length === likelyIds.value.length && chosen.value.every(isLikely));
// Only groups linked by a number have one to mark as shared.
const markable = computed(() => chosen.value.some((g) => g.reasons.includes("phone")));

function setAll(on: boolean): void {
  selected.value = new Set(on ? groups.value.map((g) => g.id) : []);
}
function toggle(id: string, on: boolean): void {
  const next = new Set(selected.value);
  if (on) next.add(id);
  else next.delete(id);
  selected.value = next;
}

const name = (id: string) => props.scan.contacts[id]?.name ?? t("cleanup.noName");
const names = (g: DuplicateGroup) => g.contactIds.map(name).join(" + ");
/** Contact names, with its letter (as in the merge table) when two contacts in the group are called the same. */
function keepLabel(g: DuplicateGroup, id: string, index: number): string {
  const clash = g.contactIds.filter((other) => name(other) === name(id)).length > 1;
  return clash ? `${name(id)} (${String.fromCharCode(65 + index)})` : name(id);
}

function distinct(g: DuplicateGroup, list: "phones" | "emails"): string[] {
  const seen = new Map<string, string>();
  for (const id of g.contactIds)
    for (const item of props.scan.contacts[id]?.[list] ?? []) {
      const key = "e164" in item && item.e164 ? item.e164 : item.value.toLowerCase();
      if (!seen.has(key)) seen.set(key, item.value);
    }
  return [...seen.values()];
}

const shown = 2;
</script>

<template>
  <section class="rounded-box border border-base-300 bg-base-100" data-testid="duplicates-table">
    <div class="flex flex-wrap items-center gap-2 border-b border-base-300 px-4 py-3">
      <h2 class="mr-auto text-base font-semibold">{{ $t("cleanup.groupsTitle", groups.length) }}</h2>
      <button v-if="!likelySelected && likelyIds.length" type="button" class="btn btn-ghost btn-sm" :disabled="busy" @click="selected = new Set(likelyIds)">
        {{ $t("cleanup.selectLikely", likelyIds.length) }}
      </button>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="busy || !chosen.length" @click="emit('notDuplicates', chosen.map((g) => g.id))">
        {{ $t("cleanup.notDuplicatesSelected", chosen.length) }}
      </button>
      <button type="button" class="btn btn-ghost btn-sm" :disabled="busy || !markable" @click="emit('markShared', chosen.filter((g) => g.reasons.includes('phone')).map((g) => g.id))">
        <Phone class="size-4" />{{ $t("cleanup.markSharedGroups") }}
      </button>
      <button type="button" class="btn btn-primary btn-sm" :disabled="busy || !chosen.length" @click="emit('merge', chosen.map((g) => ({ groupId: g.id, keepId: keepOf(g) })))">
        <GitMerge class="size-4" />{{ likelySelected ? $t("cleanup.mergeLikely", likelyIds.length) : $t("cleanup.mergeSelected", chosen.length) }}
      </button>
    </div>
    <div class="overflow-x-auto">
      <table class="table min-w-[44rem]">
        <thead>
          <tr>
            <th class="w-10">
              <input type="checkbox" class="checkbox checkbox-primary checkbox-sm" :aria-label="$t('cleanup.selectAll')" :checked="allSelected" :indeterminate.prop="chosen.length > 0 && !allSelected" @change="setAll(($event.target as HTMLInputElement).checked)" />
            </th>
            <th>{{ $t("cleanup.colContacts") }}</th>
            <th>{{ $t("cleanup.colPhone") }}</th>
            <th>{{ $t("cleanup.colEmail") }}</th>
            <th>{{ $t("cleanup.colKeep") }}</th>
            <th>{{ $t("cleanup.colMatch") }}</th>
            <th><span class="sr-only">{{ $t("cleanup.compare") }}</span></th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="g in groups" :key="g.id" class="hover:bg-base-200/50" :data-testid="`group-${g.id}`">
            <td>
              <input type="checkbox" class="checkbox checkbox-primary checkbox-sm" :aria-label="names(g)" :checked="selected.has(g.id)" @change="toggle(g.id, ($event.target as HTMLInputElement).checked)" />
            </td>
            <td class="max-w-48 font-medium">{{ names(g) }}</td>
            <td class="whitespace-nowrap tabular-nums">
              <span v-for="p in distinct(g, 'phones').slice(0, shown)" :key="p" class="block">{{ p }}</span>
              <span v-if="distinct(g, 'phones').length > shown" class="text-xs text-base-content/60" :title="distinct(g, 'phones').join(', ')">{{ $t("cleanup.more", { count: distinct(g, "phones").length - shown }) }}</span>
              <span v-if="!distinct(g, 'phones').length" class="text-base-content/40" aria-hidden="true">-</span>
            </td>
            <td>
              <span v-for="e in distinct(g, 'emails').slice(0, shown)" :key="e" class="block max-w-52 truncate" :title="e">{{ e }}</span>
              <span v-if="distinct(g, 'emails').length > shown" class="text-xs text-base-content/60" :title="distinct(g, 'emails').join(', ')">{{ $t("cleanup.more", { count: distinct(g, "emails").length - shown }) }}</span>
              <span v-if="!distinct(g, 'emails').length" class="text-base-content/40" aria-hidden="true">-</span>
            </td>
            <td>
              <select
                class="select select-sm w-40 max-w-full"
                :aria-label="$t('cleanup.keepFor', { names: names(g) })"
                :value="keepOf(g)"
                @change="keep = { ...keep, [g.id]: ($event.target as HTMLSelectElement).value }"
              >
                <option v-for="(id, i) in g.contactIds" :key="id" :value="id">{{ keepLabel(g, id, i) }}</option>
              </select>
            </td>
            <td><span class="badge badge-soft badge-sm" :class="isLikely(g) ? 'badge-success' : 'badge-warning'">{{ $t(isLikely(g) ? "cleanup.likelyShort" : "cleanup.possibleShort") }}</span></td>
            <td class="text-right">
              <button type="button" class="btn btn-ghost btn-xs" :disabled="busy" :aria-label="$t('cleanup.compareFor', { names: names(g) })" @click="emit('review', g.id, keepOf(g))">{{ $t("cleanup.compare") }}</button>
            </td>
          </tr>
        </tbody>
      </table>
    </div>
  </section>
</template>
