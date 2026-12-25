/// <reference types="vite/client" />
import type { TileColor } from '../sim/types.ts';

export type TileSpriteKey =
  | 'apple'
  | 'orange'
  | 'pear'
  | 'grape'
  | 'peach'
  | 'jade'
  | 'crate_2'
  | 'crate_1'
  | 'ice'
  | 'ice_1'
  | 'ice_2'
  | 'vine'
  | 'sachet'
  | 'rainbow';

export const FRUIT_SPRITE_KEYS: readonly TileSpriteKey[] = [
  'apple',
  'orange',
  'pear',
  'grape',
  'peach',
  'jade',
] as const;

const ALL_SPRITE_KEYS: readonly TileSpriteKey[] = [
  'apple',
  'orange',
  'pear',
  'grape',
  'peach',
  'jade',
  'crate_2',
  'crate_1',
  'ice',
  'ice_1',
  'ice_2',
  'vine',
  'sachet',
  'rainbow',
];

const spriteCache = new Map<TileSpriteKey, HTMLImageElement>();
let preloaded = false;

export function getTileSpriteUrl(key: TileSpriteKey): string {
  const base = import.meta.env.BASE_URL.endsWith('/')
    ? import.meta.env.BASE_URL
    : `${import.meta.env.BASE_URL}/`;
  return `${base}assets/tiles/${key}.png`;
}

export function getFruitSpriteKey(color: TileColor): TileSpriteKey {
  return FRUIT_SPRITE_KEYS[color];
}

export function preloadTileSprites(): void {
  if (preloaded || typeof Image === 'undefined') return;
  preloaded = true;

  for (const key of ALL_SPRITE_KEYS) {
    const img = new Image();
    img.decoding = 'async';
    img.src = getTileSpriteUrl(key);
    spriteCache.set(key, img);
  }
}

export function getTileSprite(key: TileSpriteKey): HTMLImageElement | null {
  if (!preloaded) preloadTileSprites();
  const img = spriteCache.get(key);
  if (!img || !img.complete || img.naturalWidth === 0) return null;
  return img;
}
