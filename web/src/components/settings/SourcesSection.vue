<script setup lang="ts">
import { computed, onMounted, onUnmounted, ref } from "vue";
import { Check, CircleDashed, Info } from "lucide-vue-next";

import SettingsCard from "./SettingsCard.vue";
import SourceMark from "../SourceMark.vue";
import TelegramLink from "../TelegramLink.vue";
import WhatsAppLink from "../WhatsAppLink.vue";
import { api } from "../../api";
import { isDesktop } from "../../settings";
import { linkedinRereads, stableNetworks } from "../../profileLinks";
import { ProfileScanState, SessionStatus } from "../../../../interfaces/api";

const status = ref<SessionStatus>();
const unlinking = ref(false);

async function unlink(): Promise<void> {
  unlinking.value = true;
  await api.whatsappUnlink().catch(() => undefined);
  status.value = await api.status();
  unlinking.value = false;
}

// Linking WhatsApp here (the wizard is only for the first run): the QR code
// shows in place, then the status is watched until WhatsApp reports in.
const linking = ref(false);
// A start that WhatsApp answers with a QR code (the saved link was deleted after a start that timed out, or the phone dropped it) shows the code here too, not a "Reconnecting" that never ends.
const needsQr = computed(() => Boolean(isDesktop.value && status.value?.whatsappStarting && status.value.whatsappQr));
let poll: number | undefined;
let gone = false;
function watchWhatsApp(): void {
  if (gone) return;
  window.clearInterval(poll);
  poll = window.setInterval(async () => {
    status.value = await api.status();
    if (status.value.whatsappConnected) {
      window.clearInterval(poll);
      linking.value = false;
    } else if (!linking.value && !status.value.whatsappStarting) window.clearInterval(poll);
  }, 2000);
}

// Desktop: whether the app is signed in to each site read with the login (issue #80).
const networkNames: Record<string, string> = { instagram: "Instagram", facebook: "Facebook", linkedin: "LinkedIn" };
const logins = ref<ProfileScanState[]>([]);

onMounted(async () => {
  status.value = await api.status();
  // A start in progress: watch it, so the card turns into the QR code, or into Connected, by itself.
  if (status.value.whatsappStarting) watchWhatsApp();
  if (isDesktop.value) logins.value = await api.socialLogins().catch(() => []);
});
onUnmounted(() => {
  gone = true;
  window.clearInterval(poll);
});
</script>

<template>
  <SettingsCard>
    <div class="flex flex-wrap items-center gap-3 py-4 first:pt-0" data-testid="settings-source-whatsapp">
      <SourceMark source="whatsapp" />
      <div class="min-w-[10rem] flex-1">
        <div class="font-medium">WhatsApp</div>
        <div class="text-sm text-base-content/60">{{ $t("setup.sources.byPhone") }}</div>
      </div>
      <template v-if="status?.whatsappConnected">
        <span class="badge badge-soft badge-success badge-sm">{{ $t("dashboard.connected") }}</span>
        <button v-if="isDesktop" type="button" class="btn btn-ghost btn-sm" :disabled="unlinking" @click="unlink">{{ $t("setup.sources.unlink") }}</button>
      </template>
      <span v-else-if="status?.whatsappStarting && !needsQr" class="badge badge-ghost badge-sm">{{ $t("setup.sources.reconnecting") }}</span>
      <button v-else-if="status && isDesktop && !linking" type="button" class="btn btn-sm" @click="linking = true">{{ $t("dashboard.connect") }}</button>
      <router-link v-else-if="status && !isDesktop" to="/whatsapp" class="btn btn-sm">{{ $t("dashboard.connect") }}</router-link>
      <div v-if="(linking || needsQr) && !status?.whatsappConnected" class="flex w-full flex-wrap items-start gap-5 rounded-xl border border-base-300 p-4" data-testid="settings-whatsapp-link">
        <WhatsAppLink :size="180" @connecting="watchWhatsApp" />
        <ol class="min-w-[12rem] flex-1 list-inside list-decimal space-y-1 text-sm text-base-content/70">
          <li>{{ $t("whatsapp.step1") }}</li>
          <li>{{ $t("whatsapp.step2") }}</li>
          <li>{{ $t("whatsapp.step3") }}</li>
        </ol>
        <button v-if="!needsQr" type="button" class="btn btn-ghost btn-sm" @click="linking = false">{{ $t("common.cancel") }}</button>
      </div>
    </div>
    <div class="flex flex-wrap items-center gap-3 py-4">
      <SourceMark source="gravatar" />
      <div class="min-w-[10rem] flex-1">
        <div class="font-medium">Gravatar</div>
        <div class="text-sm text-base-content/60">{{ $t("setup.sources.byEmail") }} · {{ $t("dashboard.noSignIn") }}</div>
      </div>
      <span class="badge badge-soft badge-success badge-sm">{{ $t("dashboard.ready") }}</span>
    </div>
    <div class="flex flex-wrap items-start gap-3 py-4" data-testid="settings-source-telegram">
      <SourceMark source="telegram" />
      <div class="min-w-[10rem] flex-1">
        <div class="font-medium">Telegram</div>
        <div class="text-sm text-base-content/60">{{ $t("setup.sources.byPhone") }}</div>
      </div>
      <div class="w-full sm:w-80"><TelegramLink /></div>
    </div>
    <!-- Profile links (issue #51) -->
    <div class="py-4" data-testid="settings-source-links">
      <div class="flex flex-wrap items-center gap-3">
        <SourceMark source="links" />
        <div class="min-w-[10rem] flex-1">
          <div class="font-medium">{{ $t("links.name") }}</div>
          <div class="text-sm text-base-content/60">{{ $t("links.byLink") }}<template v-if="!isDesktop"> · {{ $t("dashboard.noSignIn") }}</template></div>
        </div>
        <span class="badge badge-soft badge-success badge-sm">{{ $t("dashboard.ready") }}</span>
      </div>
      <div class="mt-3 space-y-3 sm:ml-12">
        <ul class="flex flex-wrap gap-1.5" :aria-label="$t('links.networks')">
          <li v-for="n in stableNetworks" :key="n" class="inline-flex items-center gap-1 rounded-full border border-base-300 px-2 py-0.5 text-xs"><Check class="size-3 text-success" />{{ n }}</li>
        </ul>
        <!-- Desktop: these three are read with the login made in Find profiles, never anonymously (issue #80). -->
        <div v-if="isDesktop" class="rounded-xl border border-base-300 p-3" data-testid="settings-social-logins">
          <span class="block text-sm font-medium">{{ $t("links.withLogin") }}</span>
          <span class="mt-1 block text-xs text-base-content/60">{{ $t("links.withLoginText") }}</span>
          <ul class="mt-2 flex flex-wrap gap-1.5">
            <li v-for="n in logins" :key="n.network" class="inline-flex items-center gap-1 rounded-full border border-base-300 px-2 py-0.5 text-xs" :class="n.loggedIn ? '' : 'text-base-content/60'">
              <Check v-if="n.loggedIn" class="size-3 text-success" /><CircleDashed v-else class="size-3" />{{ networkNames[n.network] }} · {{ n.loggedIn ? $t("links.signedIn") : $t("links.notSignedIn") }}
            </li>
          </ul>
          <router-link v-if="logins.some((n) => !n.loggedIn)" to="/app/sync?step=sources" class="btn btn-sm mt-3">{{ $t("links.signInFromProfiles") }}</router-link>
        </div>
        <!-- Which networks a sync reads is chosen in Sync › Sources (issue #83). -->
        <p class="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border border-base-300 p-3 text-sm" data-testid="settings-link-networks">
          <span class="min-w-[12rem] flex-1">{{ $t("links.networksHint") }}</span>
          <router-link to="/app/sync?step=sources" class="btn btn-sm">{{ $t("links.networksLink") }}</router-link>
        </p>
        <label v-if="isDesktop" class="flex cursor-pointer items-start gap-3 rounded-xl border border-base-300 p-3" data-testid="settings-linkedin-rereads">
          <input v-model="linkedinRereads" type="checkbox" class="toggle toggle-primary toggle-sm mt-0.5" />
          <span class="flex-1">
            <span class="block text-sm font-medium">{{ $t("links.linkedinRereads") }}</span>
            <span class="mt-1 block text-xs text-base-content/60">{{ $t("links.linkedinRereadsText") }}</span>
          </span>
        </label>
        <p class="flex gap-1.5 text-xs text-base-content/50"><Info class="mt-px size-3.5 shrink-0" />{{ $t("links.settingsHint") }}</p>
      </div>
    </div>
    <p class="flex items-start gap-1.5 pt-4 text-xs text-base-content/50"><Info class="mt-px size-3.5 shrink-0" />{{ $t(isDesktop ? "setup.sources.unavailableDesktop" : "setup.sources.unavailable") }}</p>
  </SettingsCard>
</template>
