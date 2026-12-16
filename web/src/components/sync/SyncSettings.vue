<script setup lang="ts">
import { computed, onMounted } from "vue";
import { Check, Plus } from "lucide-vue-next";

import { isDesktop } from "../../settings";
import { sourceInfo } from "../../sources";
import { loginOf, refreshLogins } from "../../loginSearch";
import { linkNetworks, loginNetworks } from "../../profileLinks";
import { isNetwork, selectedSources, setEnabled, sourceUsable, syncPrefs } from "../../syncPrefs";
import { LinkedNetworks, RunOptions, SessionStatus, SourceId, SourceKey } from "../../../../interfaces/api";

// What the next sync uses, as chips (issue #119): click one to change it, here, without the wizard.
const props = defineProps<{ status: SessionStatus; linked?: LinkedNetworks }>();

const nameOf = (key: SourceKey) => (isNetwork(key) ? linkNetworks[key].name : sourceInfo[key as SourceId].name);
// A network with no linked profile has nothing to read; Telegram only counts where the build has its credentials.
const shown = computed(() => syncPrefs.value.order.filter((key) => (key === "whatsapp" ? true : key === "telegram" ? props.status.telegramAvailable : sourceUsable(key, props.status, props.linked))));
const selected = computed(() => selectedSources(props.status, props.linked));
const numbered = (key: SourceKey) => selected.value.indexOf(key) + 1;
// Desktop: a login network the app is signed out of is read without the login; the chip says so.
onMounted(() => void refreshLogins());
const signedOut = (key: SourceKey) => isDesktop.value && loginNetworks.includes(key) && !loginOf(key)?.loggedIn;
const connectLink = (key: SourceKey) => (key === "whatsapp" && !isDesktop.value ? "/whatsapp" : "/app/settings/sources");

const usable = computed(() => shown.value.filter((key) => sourceUsable(key, props.status, props.linked)));
const setAll = (on: boolean) => usable.value.forEach((key) => setEnabled(key, on));

// "I decide every contact" applies nothing, so it leaves the option that applies photos without effect.
const optionKeys: (keyof RunOptions)[] = ["fillMissing", "decideAll"];
const optionDisabled = (key: keyof RunOptions) => key === "fillMissing" && syncPrefs.value.options.decideAll;

const chip = "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm";
const on = "border-primary bg-primary/10 font-semibold text-primary";
const off = "border-base-300 text-base-content/70 hover:border-base-content/40";
</script>

<template>
  <div class="space-y-3" data-testid="sync-settings">
    <ul class="flex flex-wrap items-center gap-2" :aria-label="$t('syncSetup.sources')">
      <li v-for="key in shown" :key="key">
        <router-link v-if="!sourceUsable(key, status, linked)" :to="connectLink(key)" :class="[chip, 'border-dashed border-base-content/40 text-base-content/70']" :data-testid="`chip-${key}`">
          <Plus class="size-3.5" aria-hidden="true" />{{ $t("sources.connect", { name: nameOf(key) }) }}
        </router-link>
        <button
          v-else
          type="button"
          :class="[chip, syncPrefs.enabled.includes(key) ? on : off]"
          :aria-pressed="syncPrefs.enabled.includes(key)"
          :data-testid="`chip-${key}`"
          @click="setEnabled(key, !syncPrefs.enabled.includes(key))"
        >
          <Check v-if="syncPrefs.enabled.includes(key)" class="size-3.5" aria-hidden="true" />
          <template v-if="numbered(key)">{{ numbered(key) }} · </template>{{ nameOf(key) }}<template v-if="signedOut(key)"> · {{ $t("sources.state.signedOut") }}</template>
        </button>
      </li>
      <li><button type="button" class="btn btn-ghost min-h-11 rounded-full text-sm font-normal" data-testid="chips-all-on" @click="setAll(true)">{{ $t("syncNow.allOn") }}</button></li>
      <li><button type="button" class="btn btn-ghost min-h-11 rounded-full text-sm font-normal" data-testid="chips-all-off" @click="setAll(false)">{{ $t("syncNow.allOff") }}</button></li>
    </ul>

    <ul class="flex flex-wrap items-center gap-2" :aria-label="$t('runTab.optionsTitle')">
      <li v-for="key in optionKeys" :key="key">
        <button
          type="button"
          :class="[chip, syncPrefs.options[key] && !optionDisabled(key) ? on : off, { 'opacity-60': optionDisabled(key) }]"
          :aria-pressed="syncPrefs.options[key]"
          :disabled="optionDisabled(key)"
          :data-testid="`chip-${key}`"
          @click="syncPrefs.options[key] = !syncPrefs.options[key]"
        >
          <Check v-if="syncPrefs.options[key] && !optionDisabled(key)" class="size-3.5" aria-hidden="true" />{{ $t(`runTab.options.${key}.title`) }}
        </button>
      </li>
      <li class="ms-auto"><router-link to="/app/sync?step=sources" class="link link-hover inline-flex min-h-11 items-center text-sm">{{ $t("syncNow.changeOrder") }}</router-link></li>
    </ul>

    <p v-if="!selected.length" class="text-sm text-error" role="status" data-testid="no-sources">{{ $t("syncSetup.noSources") }}</p>
  </div>
</template>
