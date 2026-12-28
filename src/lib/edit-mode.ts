import { ref } from 'vue';
import type { EditMode } from './types';

/** Canvas interaction mode shared between the editor and settings. Always starts in paint mode. */
export const editMode = ref<EditMode>('paint');

export function setEditMode(mode: EditMode): void {
  editMode.value = mode;
}
