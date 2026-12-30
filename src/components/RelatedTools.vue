<script setup lang="ts">
import { ExternalLink } from '@lucide/vue';
import { RELATED_TOOLS } from '@/config/related-tools';
import { t } from '@/lib/i18n';
</script>

<template>
  <div class="space-y-4">
    <a
      v-for="tool in RELATED_TOOLS"
      :key="tool.id"
      :href="tool.url"
      target="_blank"
      rel="noopener noreferrer"
      class="flex items-center gap-4 rounded-2xl border border-border/80 bg-card/40 p-4 transition hover:border-primary/40 hover:bg-accent/30 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none sm:p-5"
    >
      <span
        class="flex size-11 shrink-0 items-center justify-center rounded-xl bg-muted/70 text-muted-foreground"
      >
        <img
          :src="tool.favicon"
          :alt="tool.name"
          referrerpolicy="no-referrer"
          class="size-5 rounded-sm object-contain"
          loading="lazy"
          decoding="async"
        />
      </span>
      <span class="min-w-0 flex-1">
        <span class="block text-[15px] font-medium">{{ tool.name }}</span>
        <span class="mt-0.5 block text-[12px] leading-relaxed text-muted-foreground">
          {{ t(tool.descKey) }}
        </span>
      </span>
      <ExternalLink class="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
    </a>
  </div>
</template>
