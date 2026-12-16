<script setup lang="ts">
import { computed, onMounted } from "vue";
import { Check, Plus } from "lucide-vue-next";

import { isDesktop } from "../../settings";
import { sourceInfo } from "../../sources";
import { loginOf, refreshLogins } from "../../loginSearch";
import { linkNetworks, loginNetworks } from "../../profileLinks";
import { connectLink, isNetwork, selectedSources, setEnabled, sourceUsable, syncPrefs } from "../../syncPrefs";
import { LinkedNetworks, RunOptions, SessionStatus, SourceId, SourceKey } from "../../../../interfaces/api";

// What the next sync uses, as chips (issue #119): click one to change it, here, without the wizard.
// `locked`: a sync is going with these settings, so they only show.
const props = defineProps<{ status: SessionStatus; linked?: LinkedNetworks; locked?: boolean }>();

const nameOf = (key: SourceKey) => (isNetwork(key) ? linkNetworks[key].name : sourceInfo[key as SourceId].name);
// A network with no linked profile has nothing to read; Telegram only counts where the build has its credentials.
const shown = computed(() => syncPrefs.value.order.filter((key) => (key === "whatsapp" ? true : key === "telegram" ? props.status.telegramAvailable : sourceUsable(key, props.status, props.linked))));
const selected = computed(() => selectedSources(props.status, props.linked));
const numbered = (key: SourceKey) => selected.value.indexOf(key) + 1;
// Desktop: a login network the app is signed out of is read without the login; the chip says so.
onMounted(() => void refreshLogins());
const signedOut = (key: SourceKey) => isDesktop.value && loginNetworks.includes(key) && !loginOf(key)?.loggedIn;

const usable = computed(() => shown.value.filter((key) => sourceUsable(key, props.status, props.linked)));
const change = (apply: () => void) => !props.locked && apply();
const toggle = (key: SourceKey) => change(() => setEnabled(key, !syncPrefs.value.enabled.includes(key)));
const setAll = (on: boolean) => change(() => usable.value.forEach((key) => setEnabled(key, on)));

// "I decide every contact" applies nothing, so it leaves the option that applies photos without effect.
const optionKeys: (keyof RunOptions)[] = ["fillMissing", "decideAll"];
const optionDisabled = (key: keyof RunOptions) => key === "fillMissing" && syncPrefs.value.options.decideAll;
const optionPressed = (key: keyof RunOptions) => syncPrefs.value.options[key] && !optionDisabled(key);

const chip = "inline-flex min-h-11 items-center gap-1.5 rounded-full border px-3 text-sm";
const on = "border-primary bg-primary/10 font-semibold text-primary";
const off = "border-base-300 text-base-content/70 hover:border-base-content/40";
const link = "link link-hover inline-flex min-h-11 items-center text-sm";
</script>

<template>
  <div class="space-y-3" data-testid="sync-settings" :class="{ 'opacity-70': locked }">
    <ul class="flex flex-wrap items-center gap-2" :aria-label="$t('syncSetup.sources')">
      <li v-for="key in shown" :key="key">
        <router-link v-if="!sourceUsable(key, status, linked)" :to="connectLink(key)" :class="[chip, 'border-dashed border-base-content/40 text-base-content/70']" :data-testid="`chip-${key}`">
          <Plus class="size-3.5" aria-hidden="true" />{{ $t("sources.connect", { name: nameOf(key) }) }}
        </router-link>
        <template v-else>
          <!-- The name stays the source's own; the number and the sign-in state are in the description. -->
          <button
            type="button"
            :class="[chip, syncPrefs.enabled.includes(key) ? on : off]"
            :aria-pressed="syncPrefs.enabled.includes(key)"
            :aria-disabled="locked || undefined"
            :aria-describedby="numbered(key) || signedOut(key) ? `chip-about-${key}` : undefined"
            :data-testid="`chip-${key}`"
            @click="toggle(key)"
          >
            <Check v-if="syncPrefs.enabled.includes(key)" class="size-3.5" aria-hidden="true" />
            <span v-if="numbered(key)" aria-hidden="true">{{ numbered(key) }} ·</span>{{ nameOf(key) }}<span v-if="signedOut(key)" aria-hidden="true"> · {{ $t("sources.state.signedOut") }}</span>
          </button>
          <span v-if="numbered(key) || signedOut(key)" :id="`chip-about-${key}`" class="sr-only">{{ [numbered(key) ? $t("syncNow.position", { n: numbered(key) }) : "", signedOut(key) ? $t("sources.state.signedOut") : ""].filter(Boolean).join(". ") }}</span>
        </template>
      </li>
    </ul>

    <ul class="flex flex-wrap items-center gap-2" :aria-label="$t('runTab.optionsTitle')">
      <li v-for="key in optionKeys" :key="key">
        <button
          type="button"
          :class="[chip, optionPressed(key) ? on : off, { 'opacity-60': optionDisabled(key) }]"
          :aria-pressed="optionPressed(key)"
          :disabled="optionDisabled(key)"
          :aria-disabled="locked || undefined"
          :data-testid="`chip-${key}`"
          @click="change(() => (syncPrefs.options[key] = !syncPrefs.options[key]))"
        >
          <Check v-if="optionPressed(key)" class="size-3.5" aria-hidden="true" />{{ $t(`runTab.options.${key}.title`) }}
        </button>
      </li>
    </ul>

    <div class="flex flex-wrap items-center gap-x-5">
      <button type="button" :class="link" :aria-disabled="locked || undefined" data-testid="chips-all-on" @click="setAll(true)">{{ $t("syncNow.allOn") }}</button>
      <button type="button" :class="link" :aria-disabled="locked || undefined" data-testid="chips-all-off" @click="setAll(false)">{{ $t("syncNow.allOff") }}</button>
      <router-link to="/app/sync?step=sources" :class="link">{{ $t("syncNow.changeOrder") }}</router-link>
    </div>

    <!-- Always there, so a screen reader hears it when it fills. -->
    <p class="text-sm text-error empty:hidden" role="status" data-testid="no-sources">{{ selected.length ? "" : $t("syncSetup.noSources") }}</p>
  </div>
</template>
