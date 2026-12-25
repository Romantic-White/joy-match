import { hashLevelSeed, SeededRng } from './rng.ts';
import type { LevelConfig, LevelGoal, TileColor } from './types.ts';

interface BoardTemplate {
  id: string;
  name: string;
  pattern: readonly string[];
  sachetCols: readonly number[];
}

// 10 symmetric, flow-friendly 8x8 board layouts ('.' = playable, '#' = cutout)
// Every template guarantees clean vertical/diagonal gravity fill with zero isolated pockets.
const BOARD_TEMPLATES: readonly BoardTemplate[] = [
  {
    id: 'full',
    name: '雅致方庭',
    pattern: [
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
    ],
    sachetCols: [1, 3, 4, 6],
  },
  {
    id: 'trimmed',
    name: '八角花窗',
    pattern: [
      '#......#',
      '........',
      '........',
      '........',
      '........',
      '........',
      '........',
      '#......#',
    ],
    sachetCols: [1, 3, 4, 6],
  },
  {
    id: 'diamond',
    name: '翠玉菱格',
    pattern: [
      '##....##',
      '#......#',
      '........',
      '........',
      '........',
      '........',
      '#......#',
      '##....##',
    ],
    sachetCols: [2, 3, 4, 5],
  },
  {
    id: 'courtyard',
    name: '园林回廊',
    pattern: [
      '........',
      '........',
      '........',
      '...##...',
      '...##...',
      '........',
      '........',
      '........',
    ],
    sachetCols: [1, 2, 5, 6],
  },
  {
    id: 'butterfly',
    name: '蝶恋花影',
    pattern: [
      '........',
      '........',
      '#......#',
      '##....##',
      '##....##',
      '#......#',
      '........',
      '........',
    ],
    sachetCols: [2, 3, 4, 5],
  },
  {
    id: 'twin_bridge',
    name: '双桥烟雨',
    pattern: [
      '........',
      '........',
      '........',
      '#..##..#',
      '#..##..#',
      '........',
      '........',
      '........',
    ],
    sachetCols: [1, 2, 5, 6],
  },
  {
    id: 'lantern',
    name: '宫灯映月',
    pattern: [
      '#......#',
      '........',
      '........',
      '........',
      '........',
      '........',
      '#......#',
      '##....##',
    ],
    sachetCols: [2, 3, 4, 5],
  },
  {
    id: 'cross_garden',
    name: '十字雅苑',
    pattern: [
      '##....##',
      '##....##',
      '........',
      '........',
      '........',
      '........',
      '##....##',
      '##....##',
    ],
    sachetCols: [2, 3, 4, 5],
  },
  {
    id: 'twin_islands',
    name: '碧水双亭',
    pattern: [
      '........',
      '........',
      '..#..#..',
      '........',
      '........',
      '..#..#..',
      '........',
      '........',
    ],
    sachetCols: [1, 3, 4, 6],
  },
  {
    id: 'archway',
    name: '月洞门廊',
    pattern: [
      '#......#',
      '........',
      '...##...',
      '........',
      '........',
      '........',
      '........',
      '#......#',
    ],
    sachetCols: [1, 2, 5, 6],
  },
];

function createMask(pattern: readonly string[]): boolean[][] {
  return pattern.map((row) => Array.from(row).map((ch) => ch === '.'));
}

function emptyNumberGrid(rows: number, cols: number): (0 | 1 | 2)[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => 0 as 0 | 1 | 2));
}

function emptyBoolGrid(rows: number, cols: number): boolean[][] {
  return Array.from({ length: rows }, () => Array.from({ length: cols }, () => false));
}

function placeSymmetricPairs<T>(
  mask: boolean[][],
  rng: SeededRng,
  count: number,
  rowMin: number,
  rowMax: number,
  canPlace: (r: number, c: number) => boolean,
  apply: (r: number, c: number) => T,
): number {
  const candidates: Array<[number, number]> = [];
  for (let r = rowMin; r <= rowMax; r++) {
    for (let c = 0; c < 4; c++) {
      const mirrorC = 7 - c;
      if (mask[r][c] && mask[r][mirrorC] && canPlace(r, c) && canPlace(r, mirrorC)) {
        candidates.push([r, c]);
      }
    }
  }
  rng.shuffle(candidates);
  let placed = 0;
  for (const [r, c] of candidates) {
    if (placed >= count) break;
    const mirrorC = 7 - c;
    if (!canPlace(r, c) || !canPlace(r, mirrorC)) continue;
    apply(r, c);
    placed++;
    if (placed < count && mirrorC !== c) {
      apply(r, mirrorC);
      placed++;
    }
  }
  return placed;
}

export function generateLevel(rawLevel: number): LevelConfig {
  const level = Math.max(1, Math.floor(rawLevel));
  const seed = hashLevelSeed(level);
  const rng = new SeededRng(seed);
  const rows = 8;
  const cols = 8;

  // Every 5th level (5, 10, 15...) is a 5-color "赏花特辑关" with +1 bonus tool on clear!
  const isHarvest = level % 5 === 0;

  // Choose template deterministically with gentle early onboarding
  let template: BoardTemplate;
  if (level === 1) template = BOARD_TEMPLATES[0];
  else if (level === 2) template = BOARD_TEMPLATES[1];
  else if (level === 3) template = BOARD_TEMPLATES[0];
  else if (level === 4) template = BOARD_TEMPLATES[2];
  else if (level === 5) template = BOARD_TEMPLATES[6];
  else if (level === 6) template = BOARD_TEMPLATES[3];
  else if (level === 7) template = BOARD_TEMPLATES[4];
  else if (level === 8) template = BOARD_TEMPLATES[5];
  else {
    const idx = (level * 3 + rng.nextInt(BOARD_TEMPLATES.length)) % BOARD_TEMPLATES.length;
    template = BOARD_TEMPLATES[idx];
  }

  const mask = createMask(template.pattern);
  const iceMap = emptyNumberGrid(rows, cols);
  const crateMap = emptyNumberGrid(rows, cols);
  const vineMap = emptyBoolGrid(rows, cols);

  // Smoothly transition from 5 colors to occasional 6 colors from level 9+
  // Keeping harvest levels and roughly 45% of later levels at 5 colors for elder-friendly cascade joy
  const colorCount: 5 | 6 =
    level < 9 || isHarvest ? 5 : rng.next() < Math.min(0.62, 0.35 + (level - 9) * 0.015) ? 6 : 5;

  // Difficulty scaling factor: smoothly rises and plateaus nicely so infinite levels stay fair
  const tier = Math.min(1, Math.log10(1 + level / 6));

  // Decide which mechanics appear in this level
  let useIce = false;
  let useThickIce = false;
  let useCrate = false;
  let useVine = false;
  let useSachet = false;
  let introTip: string | undefined;

  if (level === 1) {
    introTip = '相邻滑动或点击交换，3连消除；4连/田字2×2/5连合成特效，直接滑动特效即可在目标格引爆！';
  } else if (level === 2) {
    useIce = true;
    introTip = '新元素「薄冰」：在冰格上完成消除或用特效击中，即可融化冰层。';
  } else if (level === 3) {
    useCrate = true;
    introTip = '新元素「木箱」：在木箱旁消除果花可敲裂木箱，敲击两次即可打开！';
  } else if (level === 4) {
    useVine = true;
    useIce = true;
    introTip = '新元素「藤蔓锁」：被藤蔓缠住的果花无法移动，与同色果花连消或用灵蝶即可解开。';
  } else if (level === 5) {
    useSachet = true;
    introTip = '✿ 赏花特辑关（过关赠 +1 锦囊道具）：消除下方果花，让金香囊落到金色出口即可收集！';
  } else if (level === 6) {
    useIce = true;
    useThickIce = true;
    useCrate = true;
    introTip = '新元素「双层厚冰」：厚冰需要消除两次才会完全融化，2×2 田字灵蝶可精准追踪击破！';
  } else if (level === 7) {
    useSachet = true;
    useVine = true;
  } else if (level === 8) {
    useIce = true;
    useThickIce = true;
    useCrate = true;
    useVine = true;
  } else if (isHarvest) {
    useIce = rng.next() < 0.6;
    useThickIce = useIce && rng.next() < 0.4;
    useSachet = !useIce;
    introTip = '✿ 赏花特辑关：5色果花更容易触发连消与超级特效，过关额外赠送 +1 锦囊道具！';
  } else {
    // Infinite procedural mix (1 to 3 active obstacle mechanics so boards never feel cluttered)
    const pool: Array<'ice' | 'crate' | 'vine' | 'sachet'> = ['ice', 'crate', 'vine', 'sachet'];
    rng.shuffle(pool);
    const mechanicCount = level < 14 ? 2 : rng.next() < 0.45 ? 3 : 2;
    const chosen = new Set(pool.slice(0, mechanicCount));
    useIce = chosen.has('ice');
    useThickIce = useIce && (level >= 10 || rng.next() < 0.5);
    useCrate = chosen.has('crate');
    useVine = chosen.has('vine');
    useSachet = chosen.has('sachet');
  }

  let sachetCount = 0;
  const sachetCols: number[] = [];

  if (useSachet) {
    sachetCount = level === 5 ? 2 : Math.min(4, 2 + Math.floor(tier * 2.2) + (rng.next() < 0.35 ? 1 : 0));
    for (const c of template.sachetCols) {
      sachetCols.push(c);
    }
  }

  // Place crates first (never in row 0 so refill entries stay open; avoid blocking all sachet exits)
  let totalCrates = 0;
  if (useCrate) {
    const desiredCrates =
      level === 3
        ? 6
        : Math.min(12, 4 + Math.round(tier * 6) + (rng.nextInt(3) * 2 - 2));
    const clampedCrates = Math.max(4, desiredCrates - (desiredCrates % 2));
    const maxRow = useSachet ? 5 : 6;
    totalCrates = placeSymmetricPairs(
      mask,
      rng,
      clampedCrates,
      2,
      maxRow,
      (r, c) => crateMap[r][c] === 0 && !(useSachet && r === 1 && sachetCols.includes(c)),
      (r, c) => {
        crateMap[r][c] = level === 3 && r % 2 === 0 ? 1 : 2;
      },
    );
  }

  // Place ice (disjoint from crates for crisp elder-friendly readability)
  let totalIceLayers = 0;
  if (useIce) {
    const desiredIceCells =
      level === 2
        ? 8
        : Math.min(18, 6 + Math.round(tier * 10) + rng.nextInt(3) * 2);
    const clampedIce = Math.max(6, desiredIceCells - (desiredIceCells % 2));
    placeSymmetricPairs(
      mask,
      rng,
      clampedIce,
      1,
      6,
      (r, c) => crateMap[r][c] === 0 && iceMap[r][c] === 0,
      (r, c) => {
        const layers: 1 | 2 = useThickIce && (r >= 2 && r <= 5) && rng.next() < 0.55 ? 2 : 1;
        iceMap[r][c] = layers;
        totalIceLayers += layers;
      },
    );
  }

  // Place vine locks (disjoint from crates & row 0 sachet spawns)
  let totalVines = 0;
  if (useVine) {
    const desiredVines =
      level === 4 ? 6 : Math.min(10, 4 + Math.round(tier * 5));
    const clampedVines = Math.max(4, desiredVines - (desiredVines % 2));
    totalVines = placeSymmetricPairs(
      mask,
      rng,
      clampedVines,
      1,
      6,
      (r, c) =>
        crateMap[r][c] === 0 &&
        !vineMap[r][c] &&
        !(useSachet && r <= 1 && sachetCols.includes(c)),
      (r, c) => {
        vineMap[r][c] = true;
      },
    );
  }

  // Build level goals (1 to 3 clear goals)
  const goals: LevelGoal[] = [];

  if (totalIceLayers > 0) {
    goals.push({ type: 'ice', target: totalIceLayers, current: 0 });
  }
  if (totalCrates > 0) {
    goals.push({ type: 'crate', target: totalCrates, current: 0 });
  }
  if (totalVines > 0) {
    goals.push({ type: 'vine', target: totalVines, current: 0 });
  }
  if (sachetCount > 0) {
    goals.push({ type: 'sachet', target: sachetCount, current: 0 });
  }

  // Add fruit/flower color collection goals so every level has vibrant goals (up to 3 goals total)
  const availableColors: TileColor[] =
    colorCount === 5 ? [0, 1, 2, 3, 4] : [0, 1, 2, 3, 4, 5];
  rng.shuffle(availableColors);

  const desiredColorGoals =
    goals.length === 0 ? 2 : goals.length === 1 ? (level <= 3 || rng.next() < 0.65 ? 1 : 0) : 0;

  for (let i = 0; i < desiredColorGoals; i++) {
    const color = availableColors[i];
    const baseTarget =
      level === 1
        ? 12
        : isHarvest
          ? 24 + Math.round(tier * 12)
          : 14 + Math.round(tier * 14) + rng.nextInt(5);
    goals.push({
      type: 'color',
      color,
      target: baseTarget,
      current: 0,
    });
  }

  // Generous elder-friendly move budget scaled to actual obstacle/goal effort
  const obstacleWeight =
    totalIceLayers * 0.65 +
    totalCrates * 1.15 +
    totalVines * 0.85 +
    sachetCount * 3.4 +
    goals
      .filter((g) => g.type === 'color')
      .reduce((acc, g) => acc + g.target * 0.42, 0);

  const colorBonus = colorCount === 6 ? 3 : 0;
  const harvestBonus = isHarvest ? 3 : 0;
  const moves = Math.max(
    18,
    Math.min(34, Math.round(13 + obstacleWeight * 0.55 + colorBonus + harvestBonus)),
  );

  // Star score thresholds
  const baseScore = Math.round(1200 + moves * 95 + obstacleWeight * 45);
  const starThresholds: [number, number, number] = [
    baseScore,
    Math.round(baseScore * 1.55),
    Math.round(baseScore * 2.15),
  ];

  return {
    level,
    seed,
    templateId: template.id,
    templateName: template.name,
    rows,
    cols,
    colorCount,
    moves,
    mask,
    iceMap,
    crateMap,
    vineMap,
    sachetCount,
    sachetCols,
    goals,
    starThresholds,
    isHarvest,
    introTip,
  };
}
