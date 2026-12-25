const STORAGE_KEY = 'joy_match_save_v1';

export interface SaveData {
  highestUnlockedLevel: number;
  currentLevel: number;
  starsByLevel: Record<string, number>;
  bestScoreByLevel: Record<string, number>;
  muted: boolean;
  largeText: boolean;
}

const DEFAULT_SAVE: SaveData = {
  highestUnlockedLevel: 1,
  currentLevel: 1,
  starsByLevel: {},
  bestScoreByLevel: {},
  muted: false,
  largeText: false,
};

export function loadSave(): SaveData {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_SAVE, starsByLevel: {}, bestScoreByLevel: {} };
    const parsed = JSON.parse(raw) as Partial<SaveData>;
    return {
      highestUnlockedLevel: Math.max(1, Number(parsed.highestUnlockedLevel) || 1),
      currentLevel: Math.max(1, Number(parsed.currentLevel) || 1),
      starsByLevel: parsed.starsByLevel && typeof parsed.starsByLevel === 'object' ? parsed.starsByLevel : {},
      bestScoreByLevel:
        parsed.bestScoreByLevel && typeof parsed.bestScoreByLevel === 'object' ? parsed.bestScoreByLevel : {},
      muted: Boolean(parsed.muted),
      largeText: Boolean(parsed.largeText),
    };
  } catch {
    return { ...DEFAULT_SAVE, starsByLevel: {}, bestScoreByLevel: {} };
  }
}

export function writeSave(save: SaveData): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(save));
  } catch {
    // Ignore private mode / quota issues gracefully
  }
}
