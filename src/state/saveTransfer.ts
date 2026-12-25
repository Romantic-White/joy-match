import { normalizeSaveData, TOOL_ORDER } from './storage.ts';
import type { SaveData } from './storage.ts';

export const SAVE_APP_ID = 'joy-match' as const;
export const SAVE_SCHEMA_VERSION = 1 as const;
export const SAVE_CODE_PREFIX = 'JOYM1:';

export interface SaveSummary {
  currentLevel: number;
  highestUnlockedLevel: number;
  totalStars: number;
  totalTools: number;
}

export interface SaveEnvelope {
  app: typeof SAVE_APP_ID;
  schemaVersion: typeof SAVE_SCHEMA_VERSION;
  exportedAt: string;
  checksum: string;
  summary: SaveSummary;
  data: SaveData;
}

export type ParseSaveResult =
  | { ok: true; envelope: SaveEnvelope; data: SaveData; summary: SaveSummary }
  | { ok: false; error: string };

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder('utf-8', { fatal: true });

/** Deterministic FNV-1a 32-bit hex checksum (8 lowercase hex chars) */
export function fnv1a32Hex(input: string): string {
  const bytes = textEncoder.encode(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < bytes.length; i++) {
    hash ^= bytes[i];
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

function bytesToBase64Url(bytes: Uint8Array): string {
  const CHUNK = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    const slice = bytes.subarray(i, Math.min(i + CHUNK, bytes.length));
    binary += String.fromCharCode(...slice);
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function base64UrlToBytes(raw: string): Uint8Array | null {
  const cleaned = raw.replace(/\s+/g, '');
  if (!cleaned || !/^[A-Za-z0-9\-_]+$/.test(cleaned)) return null;
  const padded = cleaned.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (cleaned.length % 4)) % 4);
  try {
    const binary = atob(padded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  } catch {
    return null;
  }
}

export function summarizeSaveData(save: SaveData): SaveSummary {
  const normalized = normalizeSaveData(save);
  const totalStars = Object.values(normalized.starsByLevel).reduce((sum, v) => sum + v, 0);
  const totalTools = TOOL_ORDER.reduce((sum, key) => sum + normalized.tools[key], 0);
  return {
    currentLevel: normalized.currentLevel,
    highestUnlockedLevel: normalized.highestUnlockedLevel,
    totalStars,
    totalTools,
  };
}

export function buildSaveEnvelope(save: SaveData, now = new Date()): SaveEnvelope {
  const data = normalizeSaveData(save);
  const checksum = fnv1a32Hex(JSON.stringify(data));
  return {
    app: SAVE_APP_ID,
    schemaVersion: SAVE_SCHEMA_VERSION,
    exportedAt: now.toISOString(),
    checksum,
    summary: summarizeSaveData(data),
    data,
  };
}

export function encodeSaveCode(envelope: SaveEnvelope): string {
  const json = JSON.stringify(envelope);
  const bytes = textEncoder.encode(json);
  return `${SAVE_CODE_PREFIX}${bytesToBase64Url(bytes)}`;
}

export function formatSaveJson(envelope: SaveEnvelope): string {
  return JSON.stringify(envelope, null, 2);
}

export function buildExportFilename(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  const datePart = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
  const timePart = `${pad(now.getHours())}${pad(now.getMinutes())}`;
  return `joy-match-save-${datePart}-${timePart}.json`;
}

export function formatExportTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '未知时间';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function downloadSaveFile(envelope: SaveEnvelope, now = new Date()): string {
  const filename = buildExportFilename(now);
  const blob = new Blob([formatSaveJson(envelope)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  return filename;
}

/**
 * Parses and strictly validates either a single-line `JOYM1:...` save code
 * or an exported `.json` envelope string. Never mutates localStorage.
 */
export function parseSaveInput(rawInput: string): ParseSaveResult {
  const trimmed = rawInput.trim();
  if (!trimmed) {
    return { ok: false, error: '请先粘贴存档码或选择存档文件' };
  }

  let jsonText: string;

  if (trimmed.startsWith(SAVE_CODE_PREFIX)) {
    const payload = trimmed.slice(SAVE_CODE_PREFIX.length);
    const bytes = base64UrlToBytes(payload);
    if (!bytes) {
      return { ok: false, error: '存档码格式有误或内容不完整，请重新完整复制' };
    }
    try {
      jsonText = textDecoder.decode(bytes);
    } catch {
      return { ok: false, error: '存档码解码失败，内容可能已被截断或损坏' };
    }
  } else {
    // Reject obvious save codes belonging to another game (e.g. "SUDOKU1:...", "MAHJ1:...")
    const foreignPrefix = /^([A-Z0-9_-]{3,16}):/.exec(trimmed);
    if (foreignPrefix && !trimmed.startsWith('{')) {
      return {
        ok: false,
        error: `该存档码前缀（${foreignPrefix[1]}）不属于《清欢消消乐》，无法导入`,
      };
    }
    jsonText = trimmed;
  }

  let parsedUnknown: unknown;
  try {
    parsedUnknown = JSON.parse(jsonText);
  } catch {
    return { ok: false, error: '无法识别的存档内容：请确认粘贴了完整的 JOYM1 存档码或 .json 文件' };
  }

  if (!parsedUnknown || typeof parsedUnknown !== 'object' || Array.isArray(parsedUnknown)) {
    return { ok: false, error: '存档结构无效，已保护当前存档未被改动' };
  }

  const env = parsedUnknown as Record<string, unknown>;

  if (env.app !== SAVE_APP_ID) {
    const foundApp = typeof env.app === 'string' && env.app.trim() ? env.app.trim() : null;
    return {
      ok: false,
      error: foundApp
        ? `该存档属于其他游戏（${foundApp}），不能导入到《清欢消消乐》`
        : '存档缺少《清欢消消乐》游戏标识，无法导入',
    };
  }

  if (env.schemaVersion !== SAVE_SCHEMA_VERSION) {
    const ver = Number(env.schemaVersion);
    return {
      ok: false,
      error:
        Number.isFinite(ver) && ver > SAVE_SCHEMA_VERSION
          ? `存档版本（v${ver}）高于当前游戏支持版本，请刷新页面后再试`
          : '不支持的存档格式版本，无法导入',
    };
  }

  if (!env.data || typeof env.data !== 'object' || Array.isArray(env.data)) {
    return { ok: false, error: '存档数据主体缺失或已损坏，无法导入' };
  }

  if (typeof env.checksum !== 'string' || !/^[0-9a-f]{8}$/i.test(env.checksum)) {
    return { ok: false, error: '存档校验码缺失或格式无效，无法导入' };
  }

  // Strictly verify checksum against exact envelope data payload before normalization
  const actualChecksum = fnv1a32Hex(JSON.stringify(env.data));
  if (actualChecksum !== env.checksum.toLowerCase()) {
    return {
      ok: false,
      error: '存档校验失败：内容可能不完整或已被修改，已保护当前存档未被改动',
    };
  }

  const normalizedData = normalizeSaveData(env.data);
  const summary = summarizeSaveData(normalizedData);
  const envelope: SaveEnvelope = {
    app: SAVE_APP_ID,
    schemaVersion: SAVE_SCHEMA_VERSION,
    exportedAt: typeof env.exportedAt === 'string' ? env.exportedAt : '',
    checksum: actualChecksum,
    summary,
    data: normalizedData,
  };

  return { ok: true, envelope, data: normalizedData, summary };
}

export async function copyTextWithFallback(text: string, selectEl?: HTMLTextAreaElement | null): Promise<boolean> {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fall through to execCommand fallback
    }
  }

  try {
    const target = selectEl ?? document.createElement('textarea');
    const isTemp = !selectEl;
    if (isTemp) {
      target.value = text;
      target.setAttribute('readonly', 'true');
      target.style.position = 'fixed';
      target.style.left = '-9999px';
      target.style.top = '0';
      document.body.appendChild(target);
    }
    target.focus();
    target.select();
    target.setSelectionRange(0, target.value.length);
    const copied = document.execCommand('copy');
    if (isTemp) target.remove();
    return copied;
  } catch {
    return false;
  }
}

export async function readClipboardWithFallback(): Promise<
  { ok: true; text: string } | { ok: false; reason: string }
> {
  if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
    return {
      ok: false,
      reason: '当前浏览器不支持一键读取剪贴板，请长按下方输入框手动粘贴存档码',
    };
  }
  try {
    const text = await navigator.clipboard.readText();
    if (!text.trim()) {
      return { ok: false, reason: '剪贴板里暂时没有内容，请先复制存档码' };
    }
    return { ok: true, text };
  } catch {
    return {
      ok: false,
      reason: '浏览器未授权读取剪贴板，请长按下方输入框手动粘贴存档码',
    };
  }
}
