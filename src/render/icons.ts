import type { GoalType, TileColor } from '../sim/types.ts';

/** Crisp inline SVG icons matching the Canvas2D illustrations 1:1 for Goals & Help Guide */
export function getTileSvg(color: TileColor): string {
  switch (color) {
    case 0: // 红苹果
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 11 C13 9 7 15 8 23 C9 31 15 35 20 34 C25 35 31 31 32 23 C33 15 27 9 20 11 Z" fill="#D9413B" stroke="#8E1D1A" stroke-width="2"/>
        <ellipse cx="14.5" cy="18.5" rx="3.2" ry="5" fill="#FF9A8B" opacity="0.65" transform="rotate(-18 14.5 18.5)"/>
        <path d="M20 11 Q21 6 24 5" fill="none" stroke="#6B3D1E" stroke-width="2.4" stroke-linecap="round"/>
        <path d="M21 9 Q28 5 29 10 Q24 13 21 9 Z" fill="#5BB247" stroke="#2F6B1C" stroke-width="1.2"/>
      </svg>`;
    case 1: // 金橘子
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <ellipse cx="20" cy="22.5" rx="13.5" ry="11.5" fill="#E8871E" stroke="#984F08" stroke-width="2"/>
        <ellipse cx="15" cy="18.5" rx="4.2" ry="2.6" fill="#FFD98A" opacity="0.72" transform="rotate(-20 15 18.5)"/>
        <circle cx="20" cy="11.5" r="2.2" fill="#4E9434"/>
        <path d="M20 11 Q27 6 30 11 Q25 14 20 11 Z" fill="#5CB445" stroke="#2F6B1C" stroke-width="1.2"/>
      </svg>`;
    case 2: // 青脆梨
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 9 C16 9 14.5 13.5 14 17 C13 21 9.5 23.5 10.5 28.5 C11.5 33.5 16 35.5 20 35.5 C24 35.5 28.5 33.5 29.5 28.5 C30.5 23.5 27 21 26 17 C25.5 13.5 24 9 20 9 Z" fill="#56A938" stroke="#2F6B1C" stroke-width="2"/>
        <ellipse cx="16" cy="24" rx="2.6" ry="4.5" fill="#C9F08A" opacity="0.65" transform="rotate(-12 16 24)"/>
        <path d="M20 9 Q21.5 5 24 4.5" fill="none" stroke="#6B3D1E" stroke-width="2.2" stroke-linecap="round"/>
      </svg>`;
    case 3: // 紫葡萄
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 6 Q21 10 20 12" stroke="#5E3A1E" stroke-width="2.2" stroke-linecap="round"/>
        <path d="M20 10 Q13 6 12 11 Q16 14 20 11 Z" fill="#59AD43" stroke="#2F6B1C" stroke-width="1.1"/>
        <g fill="#7E4CC0" stroke="#4A267C" stroke-width="1.5">
          <circle cx="14.5" cy="16" r="4.6"/>
          <circle cx="20" cy="15.5" r="4.6"/>
          <circle cx="25.5" cy="16" r="4.6"/>
          <circle cx="17" cy="22.5" r="4.6"/>
          <circle cx="23" cy="22.5" r="4.6"/>
          <circle cx="20" cy="29" r="4.6"/>
        </g>
        <circle cx="13.5" cy="14.5" r="1.4" fill="#E1C9FF" opacity="0.8"/>
        <circle cx="19" cy="14" r="1.4" fill="#E1C9FF" opacity="0.8"/>
        <circle cx="16" cy="21" r="1.4" fill="#E1C9FF" opacity="0.8"/>
      </svg>`;
    case 4: // 粉桃花
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <g fill="#DF6494" stroke="#932F58" stroke-width="1.6">
          <circle cx="20" cy="11.5" r="6.2"/>
          <circle cx="28" cy="17.5" r="6.2"/>
          <circle cx="25" cy="27" r="6.2"/>
          <circle cx="15" cy="27" r="6.2"/>
          <circle cx="12" cy="17.5" r="6.2"/>
        </g>
        <circle cx="20" cy="20" r="5" fill="#FFE07D" stroke="#C58215" stroke-width="1.5"/>
        <circle cx="18.6" cy="18.6" r="1.3" fill="#FFF7D6"/>
      </svg>`;
    case 5: // 碧玉叶
      return `<svg viewBox="0 0 40 40" aria-hidden="true">
        <path d="M20 5 C30 11 33 21 20 35 C7 21 10 11 20 5 Z" fill="#1E9286" stroke="#0F5951" stroke-width="2"/>
        <path d="M20 9 L20 31 M20 16 L25 13 M20 22 L14.5 18.5 M20 26 L25.5 22.5" stroke="#9FF0E5" stroke-width="1.8" stroke-linecap="round"/>
      </svg>`;
  }
}

export function getGoalIconSvg(type: GoalType, color?: TileColor): string {
  if (type === 'color' && color !== undefined) {
    return getTileSvg(color);
  }
  if (type === 'ice') {
    return `<svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="6" width="28" height="28" rx="6" fill="#CBEAF7" stroke="#539EC4" stroke-width="2.2"/>
      <path d="M11 14 L18 10 M11 25 L26 11 M21 29 L29 21" stroke="#FFFFFF" stroke-width="2.4" stroke-linecap="round" opacity="0.9"/>
    </svg>`;
  }
  if (type === 'crate') {
    return `<svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="6" y="6" width="28" height="28" rx="5" fill="#C98A4B" stroke="#7A491D" stroke-width="2.2"/>
      <path d="M6 15 H34 M6 25 H34 M15 6 V34 M25 6 V34" stroke="#8F5724" stroke-width="2"/>
      <rect x="10" y="10" width="20" height="20" rx="2" fill="none" stroke="#E8B87D" stroke-width="1.4"/>
    </svg>`;
  }
  if (type === 'vine') {
    return `<svg viewBox="0 0 40 40" aria-hidden="true">
      <rect x="7" y="7" width="26" height="26" rx="6" fill="#F2EAD9" stroke="#C5B698" stroke-width="1.5"/>
      <path d="M9 11 Q20 20 31 29 M31 11 Q20 20 9 29" fill="none" stroke="#367C32" stroke-width="4" stroke-linecap="round"/>
      <path d="M14 14 Q18 9 21 14 Q17 17 14 14 Z" fill="#63BA53"/>
      <path d="M23 26 Q28 22 30 27 Q26 30 23 26 Z" fill="#63BA53"/>
    </svg>`;
  }
  // sachet (金香囊)
  return `<svg viewBox="0 0 40 40" aria-hidden="true">
    <path d="M15 9 Q20 4 25 9" fill="none" stroke="#C58215" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M13 13 C9 18 9 29 20 32 C31 29 31 18 27 13 Z" fill="#D43B3B" stroke="#8C1A1A" stroke-width="2"/>
    <rect x="13" y="11" width="14" height="4" rx="2" fill="#F6C851" stroke="#9B6308" stroke-width="1.4"/>
    <path d="M20 18 L24 22 L20 26 L16 22 Z" fill="#FFE282" stroke="#B67610" stroke-width="1.2"/>
    <path d="M20 32 V37 M17 32 L16 36 M23 32 L24 36" stroke="#E5A21B" stroke-width="1.8" stroke-linecap="round"/>
  </svg>`;
}
