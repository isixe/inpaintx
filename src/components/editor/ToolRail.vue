<script setup lang="ts">
import { t } from '@/lib/i18n';
import { computed, type Component } from 'vue';
import {
  Brush,
  Crosshair,
  Eraser,
  Hand,
  Redo2,
  Scan,
  ScanText,
  SquareDashed,
  Trash,
  Undo2,
} from '@lucide/vue';
import Tooltip from '@/components/ui/Tooltip.vue';
import { cn } from '@/lib/cn';
import type { ToolMode } from '@/lib/types';

const props = defineProps<{
  tool: ToolMode;
  hasMask: boolean;
  canUndo?: boolean;
  canRedo?: boolean;
  disabled?: boolean;
  /** True while the editor is in region mode: brush becomes region selection. */
  regionMode?: boolean;
  /** True while the editor is in text mode: only pan + text detection are offered. */
  textMode?: boolean;
}>();

const emit = defineEmits<{
  'update:tool': [value: ToolMode];
  clear: [];
  undo: [];
  redo: [];
  fit: [];
  detect: [];
}>();

const tools = computed<{ value: ToolMode; label: string; icon: Component }[]>(() => {
  if (props.textMode) {
    return [{ value: 'pan', label: t('toolPan'), icon: Hand }];
  }
  return [
    { value: 'pan', label: t('toolPan'), icon: Hand },
    props.regionMode
      ? { value: 'brush', label: t('toolSelectRegion'), icon: Crosshair }
      : { value: 'brush', label: t('toolBrush'), icon: Brush },
    { value: 'rect', label: t('toolRect'), icon: SquareDashed },
    { value: 'erase', label: t('toolErase'), icon: Eraser },
  ];
});

const itemClass =
  'relative inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60 disabled:pointer-events-none disabled:opacity-35';

const activeClass =
  'bg-primary/15 text-primary shadow-[inset_0_0_0_1px_color-mix(in_oklch,var(--primary)_38%,transparent)] hover:bg-primary/20 hover:text-primary';

function isDisabled(value: ToolMode) {
  return Boolean(props.disabled || (props.regionMode && value === 'rect'));
}

function onSelect(value: ToolMode) {
  if (isDisabled(value)) return;
  emit('update:tool', value);
}
</script>

<template>
  <div
    class="pointer-events-auto flex flex-row items-center gap-0.5 lg:flex-col lg:rounded-xl lg:border lg:border-border/80 lg:bg-card/90 lg:p-1.5 lg:shadow-xl lg:shadow-black/10 lg:backdrop-blur-xl dark:lg:shadow-2xl dark:lg:shadow-black/50"
  >
    <Tooltip v-for="item in tools" :key="item.value" :content="item.label" side="left">
      <button
        type="button"
        :aria-pressed="props.tool === item.value"
        :aria-label="item.label"
        :disabled="isDisabled(item.value)"
        :class="cn(itemClass, props.tool === item.value && activeClass)"
        @click="onSelect(item.value)"
      >
        <component :is="item.icon" class="size-[18px]" />
      </button>
    </Tooltip>

    <Tooltip v-if="props.textMode" :content="t('toolDetectText')" side="left">
      <button
        type="button"
        :aria-label="t('toolDetectText')"
        :disabled="props.disabled"
        :class="itemClass"
        @click="emit('detect')"
      >
        <ScanText class="size-[18px]" />
      </button>
    </Tooltip>

    <span class="mx-1 h-6 w-px bg-border lg:h-px lg:w-6" aria-hidden="true" />

    <Tooltip :content="t('clearMask')" side="left">
      <button
        type="button"
        :aria-label="t('clearMask')"
        :disabled="!props.hasMask || props.disabled"
        :class="cn(itemClass, 'hover:text-destructive')"
        @click="emit('clear')"
      >
        <Trash class="size-[18px]" />
      </button>
    </Tooltip>

    <span class="mx-1 h-6 w-px bg-border lg:h-px lg:w-6" aria-hidden="true" />

    <Tooltip :content="t('undoTooltip')" side="left">
      <button
        type="button"
        :aria-label="t('undo')"
        :disabled="!props.canUndo || props.disabled"
        :class="itemClass"
        @click="emit('undo')"
      >
        <Undo2 class="size-[18px]" />
      </button>
    </Tooltip>

    <Tooltip :content="t('redoTooltip')" side="left">
      <button
        type="button"
        :aria-label="t('redo')"
        :disabled="!props.canRedo || props.disabled"
        :class="itemClass"
        @click="emit('redo')"
      >
        <Redo2 class="size-[18px]" />
      </button>
    </Tooltip>

    <span class="mx-1 h-6 w-px bg-border lg:h-px lg:w-6" aria-hidden="true" />

    <Tooltip :content="t('fitView')" side="left">
      <button
        type="button"
        :aria-label="t('fitView')"
        :disabled="props.disabled"
        :class="itemClass"
        @click="emit('fit')"
      >
        <Scan class="size-[18px]" />
      </button>
    </Tooltip>
  </div>
</template>
