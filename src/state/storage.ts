export const STORAGE_KEY = 'joy_match_save_v1';

export type ToolKey = 'hint' | 'undo' | 'hammer' | 'shuffle';

export interface ToolInventory {
  hint: number;
  undo: number;
  hammer: number;
  shuffle: number;
}

export const TOOL_ORDER: readonly ToolKey[] = ['hint', 'undo', 'hammer', 'shuffle'] as const;

export const TOOL_CAPS: Readonly<ToolInventory> = {
  hint: 5,
  undo: 5,
  hammer: 5,
  shuffle: 5,
};

export const INITIAL_TOOLS: Readonly<ToolInventory> = {
  hint: 3,
  undo: 3,
  hammer: 2,
  shuffle: 2,
};

export const TOOL_RECHARGE_INTERVAL_MS = 90_000;

export interface SaveData {
  highestUnlockedLevel: number;
  currentLevel: number;
  starsByLevel: Record<string, number>;
  bestScoreByLevel: Record<string, number>;
  muted: boolean;
  largeText: boolean;
  tools: ToolInventory;
  toolRechargeElapsedMs: number;
  toolRechargeCursor: number;
}

function clampTool(val: unknown, fallback: number, cap: number): number {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(cap, Math.floor(n)));
}

function sanitizeLevelMap(raw: unknown, minVal: number, maxVal: number): Record<string, number> {
  const out: Record<string, number> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  const keys = Object.keys(raw as Record<string, unknown>).sort((a, b) => Number(a) - Number(b));
  for (const key of keys) {
    if (!/^[1-9]\d*$/.test(key)) continue;
    const n = Number((raw as Record<string, unknown>)[key]);
    if (!Number.isFinite(n)) continue;
    out[key] = Math.max(minVal, Math.min(maxVal, Math.floor(n)));
  }
  return out;
}

export function createDefaultSave(): SaveData {
  return {
    highestUnlockedLevel: 1,
    currentLevel: 1,
    starsByLevel: {},
    bestScoreByLevel: {},
    muted: false,
    largeText: false,
    tools: { ...INITIAL_TOOLS },
    toolRechargeElapsedMs: 0,
    toolRechargeCursor: 0,
  };
}

export function normalizeSaveData(raw: unknown): SaveData {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return createDefaultSave();
  }
  const parsed = raw as Partial<SaveData>;
  const rawTools =
    parsed.tools && typeof parsed.tools === 'object' && !Array.isArray(parsed.tools)
      ? (parsed.tools as Partial<ToolInventory>)
      : {};
  const elapsedRaw = Number(parsed.toolRechargeElapsedMs);
  const cursorRaw = Number(parsed.toolRechargeCursor);

  const highestUnlockedLevel = Math.max(1, Math.floor(Number(parsed.highestUnlockedLevel) || 1));
  const rawCurrent = Math.max(1, Math.floor(Number(parsed.currentLevel) || 1));
  const currentLevel = Math.min(highestUnlockedLevel, rawCurrent);

  return {
    highestUnlockedLevel,
    currentLevel,
    starsByLevel: sanitizeLevelMap(parsed.starsByLevel, 0, 3),
    bestScoreByLevel: sanitizeLevelMap(parsed.bestScoreByLevel, 0, 999_999_999),
    muted: Boolean(parsed.muted),
    largeText: Boolean(parsed.largeText),
    tools: {
      hint: clampTool(rawTools.hint, INITIAL_TOOLS.hint, TOOL_CAPS.hint),
      undo: clampTool(rawTools.undo, INITIAL_TOOLS.undo, TOOL_CAPS.undo),
      hammer: clampTool(rawTools.hammer, INITIAL_TOOLS.hammer, TOOL_CAPS.hammer),
      shuffle: clampTool(rawTools.shuffle, INITIAL_TOOLS.shuffle, TOOL_CAPS.shuffle),
    },
    toolRechargeElapsedMs: Number.isFinite(elapsedRaw)
      ? Math.max(0, Math.min(TOOL_RECHARGE_INTERVAL_MS - 1, Math.floor(elapsedRaw)))
      : 0,
    toolRechargeCursor: Number.isFinite(cursorRaw)
      ? ((Math.floor(cursorRaw) % TOOL_ORDER.length) + TOOL_ORDER.length) % TOOL_ORDER.length
      : 0,
  };
}

export function loadSave(): SaveData {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return createDefaultSave();
    return normalizeSaveData(JSON.parse(raw));
  } catch {
    return createDefaultSave();
  }
}

export function writeSave(save: SaveData): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(normalizeSaveData(save)));
  } catch {
    // Ignore private mode / quota issues gracefully
  }
}
