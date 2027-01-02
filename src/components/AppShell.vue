<script setup lang="ts">
import { onMounted, ref, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import DownloadPage from '@/components/download/DownloadPage.vue';
import EditorApp from '@/components/editor/EditorApp.vue';
import SettingsPage from '@/components/settings/SettingsPage.vue';
import UpdateNotice from '@/components/update/UpdateNotice.vue';
import { ensureOrtServiceWorker } from '@/lib/ort-sw';

type AppView = 'editor' | 'settings' | 'download';

function viewFromLocation(): AppView {
  if (window.location.pathname.startsWith('/download')) return 'download';
  return window.location.pathname.startsWith('/settings') ? 'settings' : 'editor';
}

// This island is mounted on both pages with transition:persist, so Astro keeps
// the live instance (and all editor state) across client-side navigations.
const view = ref<AppView>(viewFromLocation());
const visited = ref<Record<AppView, boolean>>({
  editor: view.value === 'editor',
  settings: view.value === 'settings',
  download: view.value === 'download',
});

watch(view, (next) => {
  visited.value[next] = true;
});

function syncView() {
  view.value = viewFromLocation();
}

// Astro view-transition hooks; disposed automatically when the island is removed.
useEventListener(document, 'astro:before-swap', syncView);
useEventListener(document, 'astro:after-swap', syncView);

// Register the ORT WASM service worker early so it is controlling fetches
// before the first inference starts (no-op on hosts that keep the raw files).
onMounted(() => {
  void ensureOrtServiceWorker();
});
</script>

<template>
  <EditorApp v-if="visited.editor" v-show="view === 'editor'" :active="view === 'editor'" />
  <SettingsPage v-if="visited.settings" v-show="view === 'settings'" />
  <DownloadPage v-if="visited.download" v-show="view === 'download'" />
  <UpdateNotice />
</template>
