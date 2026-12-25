import type { GoalType, TileColor } from '../sim/types.ts';
import { getFruitSpriteKey, getTileSpriteUrl } from './tileSprites.ts';
import type { TileSpriteKey } from './tileSprites.ts';

function spriteImgHtml(key: TileSpriteKey): string {
  const src = getTileSpriteUrl(key);
  return `<img class="goal-sprite-img" src="${src}" alt="" aria-hidden="true" draggable="false" decoding="async" />`;
}

/** Hand-painted transparent PNG sprites matching the Canvas2D board 1:1 for Goals & HUD */
export function getTileSvg(color: TileColor): string {
  return spriteImgHtml(getFruitSpriteKey(color));
}

export function getGoalIconSvg(type: GoalType, color?: TileColor): string {
  if (type === 'color' && color !== undefined) {
    return getTileSvg(color);
  }
  if (type === 'ice') return spriteImgHtml('ice');
  if (type === 'crate') return spriteImgHtml('crate_2');
  if (type === 'vine') return spriteImgHtml('vine');
  return spriteImgHtml('sachet');
}
