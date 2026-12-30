<script setup lang="ts">
import { RELATED_TOOLS } from '@/config/related-tools';
import { t } from '@/lib/i18n';
</script>

<template>
  <div class="space-y-3">
    <h2 class="text-[12px] font-medium text-muted-foreground">{{ t('relatedToolsTitle') }}</h2>
    <ul class="space-y-2">
      <li v-for="tool in RELATED_TOOLS" :key="tool.id">
        <a
          :href="tool.url"
          target="_blank"
          rel="noopener noreferrer"
          class="flex items-start gap-2.5 rounded-lg border border-border/70 p-2.5 transition hover:border-primary/40 hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none"
        >
          <img
            :src="tool.favicon"
            alt=""
            class="size-5 shrink-0 rounded object-contain"
            loading="lazy"
            decoding="async"
          />
          <span class="min-w-0">
            <span class="block truncate text-[13px] font-medium text-foreground">{{ tool.name }}</span>
            <span class="mt-0.5 block text-[11px] leading-snug text-muted-foreground">
              {{ t(tool.descKey) }}
            </span>
          </span>
        </a>
      </li>
    </ul>
  </div>
</template>
