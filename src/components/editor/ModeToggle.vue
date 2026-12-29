<script setup lang="ts">
import { computed, type Component } from 'vue';
import { Brush, WandSparkles } from '@lucide/vue';
import Tooltip from '@/components/ui/Tooltip.vue';
import { t } from '@/lib/i18n';
import type { EditMode } from '@/lib/types';

const props = defineProps<{
  modelValue: EditMode;
  disabled?: boolean;
}>();

const emit = defineEmits<{
  'update:modelValue': [value: EditMode];
}>();

const modes = computed<{ value: EditMode; label: string; desc: string; icon: Component }[]>(() => [
  { value: 'paint', label: t('modePaint'), desc: t('modePaintDesc'), icon: Brush },
  { value: 'region', label: t('modeRegion'), desc: t('modeRegionDesc'), icon: WandSparkles },
]);

function onSelect(value: EditMode) {
  if (value === props.modelValue) return;
  emit('update:modelValue', value);
}
</script>

<template>
  <div
    class="flex items-center gap-0.5 rounded-lg bg-transparent p-1 shadow-none backdrop-blur-none lg:bg-card/90 lg:shadow-xl lg:backdrop-blur-xl"
    role="group"
    :aria-label="t('editMode')"
  >
    <Tooltip v-for="mode in modes" :key="mode.value" :content="mode.desc" side="bottom">
      <button
        type="button"
        class="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs transition focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50"
        :class="
          props.modelValue === mode.value
            ? 'text-primary shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--primary)_38%,transparent)] lg:bg-primary/15 lg:hover:bg-primary/20 hover:text-primary'
            : 'text-muted-foreground hover:text-foreground'
        "
        :aria-pressed="props.modelValue === mode.value"
        :disabled="props.disabled"
        @click="onSelect(mode.value)"
      >
        <component :is="mode.icon" class="size-3.5" />
        <span>{{ mode.label }}</span>
      </button>
    </Tooltip>
  </div>
</template>
