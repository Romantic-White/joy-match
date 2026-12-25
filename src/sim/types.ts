export type TileColor = 0 | 1 | 2 | 3 | 4 | 5;

export type SpecialType = 'none' | 'striped_h' | 'striped_v' | 'bomb' | 'rainbow' | 'seeker';

export type TileKind = 'normal' | 'sachet';

export interface TileMeta {
  color: TileColor;
  id: string;
  name: string;
  primary: string;
  secondary: string;
  stroke: string;
}

export const TILE_METAS: readonly TileMeta[] = [
  { color: 0, id: 'apple', name: '红苹果', primary: '#D9413B', secondary: '#FF8A7A', stroke: '#8E1D1A' },
  { color: 1, id: 'orange', name: '金橘子', primary: '#E8871E', secondary: '#FFD074', stroke: '#984F08' },
  { color: 2, id: 'pear', name: '青脆梨', primary: '#56A938', secondary: '#B6E67B', stroke: '#2F6B1C' },
  { color: 3, id: 'grape', name: '紫葡萄', primary: '#7E4CC0', secondary: '#CAA6F7', stroke: '#4A267C' },
  { color: 4, id: 'blossom', name: '粉桃花', primary: '#DF6494', secondary: '#FFC2D9', stroke: '#932F58' },
  { color: 5, id: 'jade', name: '碧玉叶', primary: '#1E9286', secondary: '#7DE0D4', stroke: '#0F5951' },
] as const;

export interface Tile {
  id: number;
  kind: TileKind;
  color: TileColor;
  special: SpecialType;
  primedBomb?: boolean;
}

export interface Cell {
  playable: boolean;
  exit: boolean;
  ice: 0 | 1 | 2;
  crate: 0 | 1 | 2;
  vine: boolean;
  tile: Tile | null;
}

export interface Pos {
  r: number;
  c: number;
}

export type GoalType = 'color' | 'ice' | 'crate' | 'vine' | 'sachet';

export interface LevelGoal {
  type: GoalType;
  color?: TileColor;
  target: number;
  current: number;
}

export interface LevelConfig {
  level: number;
  seed: number;
  templateId: string;
  templateName: string;
  rows: number;
  cols: number;
  colorCount: 5 | 6;
  moves: number;
  mask: boolean[][];
  iceMap: (0 | 1 | 2)[][];
  crateMap: (0 | 1 | 2)[][];
  vineMap: boolean[][];
  sachetCount: number;
  sachetCols: number[];
  goals: LevelGoal[];
  starThresholds: [number, number, number];
  isHarvest: boolean;
  introTip?: string;
}

export type ComboFxType =
  | 'striped_h'
  | 'striped_v'
  | 'bomb'
  | 'bomb_pulse2'
  | 'cross'
  | 'giant_cross'
  | 'mega_bomb'
  | 'rainbow_color'
  | 'rainbow_striped'
  | 'rainbow_bomb'
  | 'rainbow_rainbow'
  | 'seeker_launch'
  | 'seeker_triple'
  | 'seeker_striped'
  | 'seeker_bomb'
  | 'rainbow_seeker';

export interface SeekerFlight {
  from: Pos;
  to: Pos;
  payload?: 'none' | 'striped_h' | 'striped_v' | 'bomb';
}

export interface PoppedTileInfo {
  r: number;
  c: number;
  tile: Tile;
}

export interface ObstacleHitInfo {
  r: number;
  c: number;
  kind: 'ice' | 'crate' | 'vine';
  remaining: number;
}

export interface FallMove {
  tileId: number;
  tile: Tile;
  fromR: number;
  fromC: number;
  toR: number;
  toC: number;
}

export interface SpawnMove {
  tile: Tile;
  fromR: number;
  toR: number;
  col: number;
}

export type BoardEvent =
  | { type: 'swap'; from: Pos; to: Pos; valid: boolean }
  | {
      type: 'combo_fx';
      fx: ComboFxType;
      origin: Pos;
      partner?: Pos;
      color?: TileColor;
      targets: Pos[];
      converted?: Array<{ pos: Pos; special: SpecialType }>;
      flights?: SeekerFlight[];
      label?: string;
    }
  | {
      type: 'win_bonus_convert';
      pos: Pos;
      special: 'striped_h' | 'striped_v' | 'bomb';
      movesLeftAfter: number;
      scoreDelta: number;
    }
  | {
      type: 'clear';
      chain: number;
      scoreDelta: number;
      popped: PoppedTileInfo[];
      specialsSpawned: Array<{ r: number; c: number; tile: Tile }>;
      obstacleHits: ObstacleHitInfo[];
    }
  | {
      type: 'sachet_collect';
      positions: Pos[];
      scoreDelta: number;
    }
  | {
      type: 'fall';
      moves: FallMove[];
      spawns: SpawnMove[];
    }
  | {
      type: 'shuffle';
      moves: FallMove[];
      auto: boolean;
    }
  | {
      type: 'hammer';
      pos: Pos;
      scoreDelta: number;
      popped: PoppedTileInfo[];
      obstacleHits: ObstacleHitInfo[];
    };

export interface HintMove {
  a: Pos;
  b: Pos;
  score: number;
  isCombo: boolean;
}

export interface UndoSnapshot {
  grid: Cell[][];
  movesLeft: number;
  score: number;
  goals: LevelGoal[];
  sachetsRemainingToSpawn: number;
  rngState: number;
  nextTileId: number;
  maxChain: number;
}

export type GameStatus = 'playing' | 'won' | 'lost';
