import { ref } from 'vue';
import type { EditMode } from './types';

const STORAGE_KEY = 'paintx.edit-mode';

function readEditMode(): EditMode {
  try {
    return localStorage.getItem(STORAGE_KEY) === 'region' ? 'region' : 'paint';
  } catch (error) {
    console.warn('Failed to read edit mode preference:', error);
    return 'paint';
  }
}

/** Canvas interaction mode shared between the editor and settings (persisted). */
export const editMode = ref<EditMode>(readEditMode());

export function setEditMode(mode: EditMode): void {
  editMode.value = mode;
  try {
    localStorage.setItem(STORAGE_KEY, mode);
  } catch (error) {
    console.warn('Failed to save edit mode preference:', error);
  }
}
