import { SeededRng } from './rng.ts';
import type {
  BoardEvent,
  Cell,
  FallMove,
  GameStatus,
  HintMove,
  LevelConfig,
  LevelGoal,
  ObstacleHitInfo,
  PoppedTileInfo,
  Pos,
  SeekerFlight,
  SpawnMove,
  SpecialType,
  Tile,
  TileColor,
  UndoSnapshot,
} from './types.ts';

interface MatchRun {
  orientation: 'h' | 'v' | 'sq';
  color: TileColor;
  cells: Pos[];
}

interface MatchCluster {
  color: TileColor;
  cells: Pos[];
  maxH: number;
  maxV: number;
  hasH: boolean;
  hasV: boolean;
  hasSquare: boolean;
  intersection?: Pos;
}

function posKey(r: number, c: number): string {
  return `${r},${c}`;
}

function cloneCell(cell: Cell): Cell {
  return {
    playable: cell.playable,
    exit: cell.exit,
    ice: cell.ice,
    crate: cell.crate,
    vine: cell.vine,
    tile: cell.tile ? { ...cell.tile } : null,
  };
}

function cloneGrid(grid: Cell[][]): Cell[][] {
  return grid.map((row) => row.map(cloneCell));
}

function cloneGoals(goals: LevelGoal[]): LevelGoal[] {
  return goals.map((g) => ({ ...g }));
}

export class MatchBoard {
  readonly config: LevelConfig;
  grid: Cell[][];
  movesLeft: number;
  score: number;
  goals: LevelGoal[];
  sachetsRemainingToSpawn: number;
  maxChain: number;
  status: GameStatus;

  private rng: SeededRng;
  private nextTileId: number;
  private undoStack: UndoSnapshot[];

  constructor(config: LevelConfig) {
    this.config = config;
    this.rng = new SeededRng(config.seed ^ 0x51a7b3c1);
    this.nextTileId = 1;
    this.movesLeft = config.moves;
    this.score = 0;
    this.goals = cloneGoals(config.goals);
    this.sachetsRemainingToSpawn = config.sachetCount;
    this.maxChain = 1;
    this.status = 'playing';
    this.undoStack = [];
    this.grid = this.buildInitialGrid();
  }

  private allocTile(kind: 'normal' | 'sachet', color: TileColor, special: SpecialType = 'none'): Tile {
    return {
      id: this.nextTileId++,
      kind,
      color,
      special,
    };
  }

  private randomColor(): TileColor {
    return this.rng.nextInt(this.config.colorCount) as TileColor;
  }

  private buildInitialGrid(): Cell[][] {
    const { rows, cols, mask, iceMap, crateMap, vineMap, sachetCols } = this.config;
    const grid: Cell[][] = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (_, c) => ({
        playable: mask[r][c],
        exit: false,
        ice: iceMap[r][c],
        crate: crateMap[r][c],
        vine: vineMap[r][c],
        tile: null,
      })),
    );

    // Mark lowest playable cell in each sachet column as exit
    if (this.config.sachetCount > 0) {
      for (const col of sachetCols) {
        for (let r = rows - 1; r >= 0; r--) {
          if (grid[r][col].playable) {
            grid[r][col].exit = true;
            break;
          }
        }
      }
    }

    // Place initial sachets (up to 2 on board at start, near top of sachetCols)
    const initialSachets = Math.min(2, this.sachetsRemainingToSpawn);
    const chosenCols = [...sachetCols];
    this.rng.shuffle(chosenCols);
    let placedSachets = 0;
    for (const col of chosenCols) {
      if (placedSachets >= initialSachets) break;
      for (let r = 0; r < Math.min(3, rows); r++) {
        const cell = grid[r][col];
        if (cell.playable && cell.crate === 0 && !cell.vine && !cell.exit && !cell.tile) {
          cell.tile = this.allocTile('sachet', 0, 'none');
          placedSachets++;
          this.sachetsRemainingToSpawn--;
          break;
        }
      }
    }

    // Fill remaining open cells with no initial 3-in-a-row matches
    this.fillWithoutInitialMatches(grid);

    // Ensure at least 1 valid move exists on start
    this.grid = grid;
    if (!this.findBestHint()) {
      this.reshuffleGridInPlace(false);
    }

    return this.grid;
  }

  private fillWithoutInitialMatches(grid: Cell[][]): void {
    const { rows, cols, colorCount } = this.config;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = grid[r][c];
        if (!cell.playable || cell.crate > 0 || cell.tile) continue;

        const forbidden = new Set<number>();
        // Check left 2
        if (
          c >= 2 &&
          grid[r][c - 1].tile?.kind === 'normal' &&
          grid[r][c - 2].tile?.kind === 'normal' &&
          grid[r][c - 1].tile!.color === grid[r][c - 2].tile!.color
        ) {
          forbidden.add(grid[r][c - 1].tile!.color);
        }
        // Check up 2
        if (
          r >= 2 &&
          grid[r - 1][c].tile?.kind === 'normal' &&
          grid[r - 2][c].tile?.kind === 'normal' &&
          grid[r - 1][c].tile!.color === grid[r - 2][c].tile!.color
        ) {
          forbidden.add(grid[r - 1][c].tile!.color);
        }
        // Check 2x2 square above-left
        if (
          r >= 1 &&
          c >= 1 &&
          grid[r - 1][c].tile?.kind === 'normal' &&
          grid[r][c - 1].tile?.kind === 'normal' &&
          grid[r - 1][c - 1].tile?.kind === 'normal' &&
          grid[r - 1][c].tile!.color === grid[r][c - 1].tile!.color &&
          grid[r - 1][c].tile!.color === grid[r - 1][c - 1].tile!.color
        ) {
          forbidden.add(grid[r - 1][c].tile!.color);
        }

        const choices: TileColor[] = [];
        for (let colIdx = 0; colIdx < colorCount; colIdx++) {
          if (!forbidden.has(colIdx)) choices.push(colIdx as TileColor);
        }
        const chosen = choices.length > 0 ? this.rng.pick(choices) : this.randomColor();
        cell.tile = this.allocTile('normal', chosen, 'none');
      }
    }
  }

  canUndo(): boolean {
    return this.undoStack.length > 0;
  }

  getUndoDepth(): number {
    return this.undoStack.length;
  }

  private pushUndoSnapshot(): void {
    this.undoStack.push({
      grid: cloneGrid(this.grid),
      movesLeft: this.movesLeft,
      score: this.score,
      goals: cloneGoals(this.goals),
      sachetsRemainingToSpawn: this.sachetsRemainingToSpawn,
      rngState: this.rng.getState(),
      nextTileId: this.nextTileId,
      maxChain: this.maxChain,
    });
    if (this.undoStack.length > 20) {
      this.undoStack.shift();
    }
  }

  undo(): boolean {
    const snap = this.undoStack.pop();
    if (!snap) return false;
    this.grid = cloneGrid(snap.grid);
    this.movesLeft = snap.movesLeft;
    this.score = snap.score;
    this.goals = cloneGoals(snap.goals);
    this.sachetsRemainingToSpawn = snap.sachetsRemainingToSpawn;
    this.rng.setState(snap.rngState);
    this.nextTileId = snap.nextTileId;
    this.maxChain = snap.maxChain;
    this.status = 'playing';
    return true;
  }

  addBonusMoves(count = 5): void {
    this.movesLeft += count;
    if (this.status === 'lost') {
      this.status = 'playing';
    }
  }

  getStars(): number {
    const [s1, s2, s3] = this.config.starThresholds;
    if (this.score >= s3) return 3;
    if (this.score >= s2) return 2;
    if (this.score >= s1) return 1;
    return this.areGoalsComplete() ? 1 : 0;
  }

  areGoalsComplete(): boolean {
    return this.goals.every((g) => g.current >= g.target);
  }

  /** Export a stable string hash of full deterministic simulation state (for undo verification) */
  stateHash(): string {
    const cells: string[] = [];
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const cell = this.grid[r][c];
        const t = cell.tile;
        cells.push(
          `${cell.playable ? 1 : 0}${cell.ice}${cell.crate}${cell.vine ? 1 : 0}:${t ? `${t.id}.${t.kind[0]}.${t.color}.${t.special}.${t.primedBomb ? 1 : 0}` : '_'}`,
        );
      }
    }
    const goalsStr = this.goals.map((g) => `${g.type}${g.color ?? ''}:${g.current}/${g.target}`).join(',');
    return `${this.movesLeft}|${this.score}|${this.sachetsRemainingToSpawn}|${this.rng.getState()}|${this.nextTileId}|${goalsStr}|${cells.join(';')}`;
  }

  inBounds(r: number, c: number): boolean {
    return r >= 0 && r < this.config.rows && c >= 0 && c < this.config.cols;
  }

  canSwapPair(a: Pos, b: Pos): boolean {
    if (!this.inBounds(a.r, a.c) || !this.inBounds(b.r, b.c)) return false;
    if (Math.abs(a.r - b.r) + Math.abs(a.c - b.c) !== 1) return false;
    const ca = this.grid[a.r][a.c];
    const cb = this.grid[b.r][b.c];
    if (!ca.playable || !cb.playable) return false;
    if (ca.crate > 0 || cb.crate > 0) return false;
    if (ca.vine || cb.vine) return false;
    if (!ca.tile || !cb.tile) return false;
    return true;
  }

  private isSpecialComboPair(tA: Tile, tB: Tile): boolean {
    const aSpec = tA.special !== 'none';
    const bSpec = tB.special !== 'none';
    if (aSpec && bSpec) return true;
    if (tA.special === 'rainbow' && tB.kind === 'normal') return true;
    if (tB.special === 'rainbow' && tA.kind === 'normal') return true;
    return false;
  }

  private isSingleSpecialSwap(tA: Tile, tB: Tile): boolean {
    const isSingle = (s: SpecialType) =>
      s === 'striped_h' || s === 'striped_v' || s === 'bomb' || s === 'seeker';
    if (isSingle(tA.special) && tB.kind === 'normal' && tB.special === 'none') return true;
    if (isSingle(tB.special) && tA.kind === 'normal' && tA.special === 'none') return true;
    return false;
  }

  /** Execute a player swap move; returns ordered visual events */
  trySwap(a: Pos, b: Pos): { valid: boolean; events: BoardEvent[] } {
    if (this.status !== 'playing') return { valid: false, events: [] };
    if (!this.canSwapPair(a, b)) return { valid: false, events: [] };

    const cellA = this.grid[a.r][a.c];
    const cellB = this.grid[b.r][b.c];
    const tileA = cellA.tile!;
    const tileB = cellB.tile!;

    const isCombo = this.isSpecialComboPair(tileA, tileB);
    const isSingleSpecial = !isCombo && this.isSingleSpecialSwap(tileA, tileB);

    if (!isCombo && !isSingleSpecial) {
      // Tentatively swap to test for match
      cellA.tile = tileB;
      cellB.tile = tileA;
      const clusters = this.findMatchClusters();
      cellA.tile = tileA;
      cellB.tile = tileB;

      if (clusters.length === 0) {
        return {
          valid: false,
          events: [{ type: 'swap', from: a, to: b, valid: false }],
        };
      }
    }

    // Valid move: snapshot before mutating!
    this.pushUndoSnapshot();
    this.movesLeft = Math.max(0, this.movesLeft - 1);

    // Perform swap: tileA moves to b, tileB moves to a
    cellA.tile = tileB;
    cellB.tile = tileA;

    const events: BoardEvent[] = [{ type: 'swap', from: a, to: b, valid: true }];

    if (isCombo) {
      this.resolveSpecialCombo(a, b, events);
      this.runCascadeLoop(events, 1);
    } else if (isSingleSpecial) {
      // Special detonates at its new target cell (b if tileA was special, a if tileB was special)
      const movedSpecialPos = tileA.special !== 'none' ? b : a;
      const movedSpecialId = tileA.special !== 'none' ? tileA.id : tileB.id;
      const clusters = this.findMatchClusters();
      const specialInClusters = clusters.some((cl) =>
        cl.cells.some((p) => p.r === movedSpecialPos.r && p.c === movedSpecialPos.c),
      );

      if (clusters.length > 0) {
        this.resolveMatchClusters(clusters, events, 1, [b, a]);
      }

      const postTile = this.grid[movedSpecialPos.r][movedSpecialPos.c].tile;
      const stillUnfired =
        postTile !== null &&
        postTile.id === movedSpecialId &&
        postTile.special !== 'none' &&
        !postTile.primedBomb;

      if (!specialInClusters && stillUnfired) {
        this.detonatePositions([movedSpecialPos], events, 1);
      }

      this.runCascadeLoop(events, 1);
    } else {
      this.runCascadeLoop(events, 0, [b, a]);
    }

    this.finalizeTurn(events);
    return { valid: true, events };
  }

  /** Single-cell Hammer helper: clears 1 layer of obstacle or pops tile/special without using a move */
  useHammer(pos: Pos): { valid: boolean; events: BoardEvent[] } {
    if (this.status !== 'playing') return { valid: false, events: [] };
    if (!this.inBounds(pos.r, pos.c)) return { valid: false, events: [] };
    const cell = this.grid[pos.r][pos.c];
    if (!cell.playable) return { valid: false, events: [] };
    if (cell.crate === 0 && cell.ice === 0 && !cell.vine && (!cell.tile || cell.tile.kind === 'sachet')) {
      return { valid: false, events: [] };
    }

    this.pushUndoSnapshot();
    const events: BoardEvent[] = [];
    const popped: PoppedTileInfo[] = [];
    const obstacleHits: ObstacleHitInfo[] = [];
    let scoreDelta = 0;

    if (cell.crate > 0) {
      scoreDelta += this.damageCrate(pos.r, pos.c, obstacleHits);
    } else if (cell.vine) {
      cell.vine = false;
      this.incrementGoal('vine', undefined, 1);
      obstacleHits.push({ r: pos.r, c: pos.c, kind: 'vine', remaining: 0 });
      scoreDelta += 120;
    } else if (cell.tile && cell.tile.special !== 'none') {
      // Trigger the special right where it sits!
      this.score += 100;
      events.push({ type: 'hammer', pos, scoreDelta: 100, popped: [], obstacleHits: [] });
      this.detonatePositions([pos], events, 1);
      this.runCascadeLoop(events, 1);
      this.finalizeTurn(events);
      return { valid: true, events };
    } else {
      if (cell.ice > 0) {
        scoreDelta += this.damageIce(pos.r, pos.c, obstacleHits);
      }
      if (cell.tile && cell.tile.kind === 'normal') {
        const t = cell.tile;
        cell.tile = null;
        popped.push({ r: pos.r, c: pos.c, tile: t });
        this.incrementGoal('color', t.color, 1);
        scoreDelta += 80;
      }
    }

    this.score += scoreDelta;
    events.push({ type: 'hammer', pos, scoreDelta, popped, obstacleHits });
    this.runCascadeLoop(events, 1);
    this.finalizeTurn(events);
    return { valid: true, events };
  }

  /** Manual Shuffle helper (does not cost a move) */
  manualShuffle(): BoardEvent[] {
    if (this.status !== 'playing') return [];
    this.pushUndoSnapshot();
    const moves = this.reshuffleGridInPlace(true);
    return [{ type: 'shuffle', moves, auto: false }];
  }

  private finalizeTurn(events: BoardEvent[]): void {
    // Check win/loss before auto-shuffle
    if (this.areGoalsComplete()) {
      this.status = 'won';
      return;
    }

    if (this.movesLeft <= 0) {
      this.status = 'lost';
      return;
    }

    // Dead-board check → automatic shuffle
    if (!this.findBestHint()) {
      const moves = this.reshuffleGridInPlace(true);
      if (moves.length > 0) {
        events.push({ type: 'shuffle', moves, auto: true });
      }
    }
  }

  /**
   * Victory Remaining-Moves Finale ("清欢盛放结算"):
   * Turns remaining moves into firework rockets/bombs on random normal tiles and detonates them
   * for crisp celebratory score surges (capped at 6 visual launches so total duration stays ~1.6-2.1s).
   */
  runVictoryBonus(): BoardEvent[] {
    if (this.status !== 'won' || this.movesLeft <= 0) return [];

    const totalRemaining = this.movesLeft;
    const events: BoardEvent[] = [];

    const candidates: Pos[] = [];
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const cell = this.grid[r][c];
        if (
          cell.playable &&
          cell.crate === 0 &&
          !cell.vine &&
          cell.tile &&
          cell.tile.kind === 'normal' &&
          cell.tile.special === 'none'
        ) {
          candidates.push({ r, c });
        }
      }
    }
    this.rng.shuffle(candidates);

    const visualSteps = Math.min(totalRemaining, 6, candidates.length);
    const chosen: Array<{ pos: Pos; special: 'striped_h' | 'striped_v' | 'bomb' }> = [];
    const specialsCycle: Array<'striped_h' | 'striped_v' | 'bomb'> = ['striped_h', 'striped_v', 'bomb'];

    for (let i = 0; i < visualSteps; i++) {
      const pos = candidates[i];
      const special = specialsCycle[(i + this.rng.nextInt(3)) % 3];
      const movesConsumed =
        i === visualSteps - 1
          ? this.movesLeft
          : Math.max(1, Math.floor(totalRemaining / visualSteps));
      this.movesLeft = Math.max(0, this.movesLeft - movesConsumed);
      const bonusDelta = movesConsumed * 180;
      this.score += bonusDelta;

      const tile = this.grid[pos.r][pos.c].tile;
      if (tile) {
        tile.special = special;
      }
      chosen.push({ pos, special });
      events.push({
        type: 'win_bonus_convert',
        pos,
        special,
        movesLeftAfter: this.movesLeft,
        scoreDelta: bonusDelta,
      });
    }

    if (this.movesLeft > 0) {
      this.score += this.movesLeft * 180;
      this.movesLeft = 0;
    }

    for (const item of chosen) {
      const tile = this.grid[item.pos.r][item.pos.c].tile;
      if (!tile || tile.special === 'none') continue;
      this.detonatePositions([item.pos], events, 2);
    }

    const fall = this.applyGravityAndRefill();
    if (fall) events.push(fall);
    return events;
  }

  /** Pick highest-value priority targets for Seeker (灵蝶) homing strikes */
  private pickSeekerTargets(count: number, excludeKeys: Set<string>): Pos[] {
    const { rows, cols } = this.config;
    const needIce = this.goals.some((g) => g.type === 'ice' && g.current < g.target);
    const needCrate = this.goals.some((g) => g.type === 'crate' && g.current < g.target);
    const needVine = this.goals.some((g) => g.type === 'vine' && g.current < g.target);
    const needSachet = this.goals.some((g) => g.type === 'sachet' && g.current < g.target);
    const neededColors = new Set<TileColor>();
    for (const g of this.goals) {
      if (g.type === 'color' && g.color !== undefined && g.current < g.target) {
        neededColors.add(g.color);
      }
    }

    const tier1Obstacles: Pos[] = [];
    const tier1SachetSupport: Pos[] = [];
    const tier1Colors: Pos[] = [];
    const tier2Obstacles: Pos[] = [];
    const tier3Normal: Pos[] = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = this.grid[r][c];
        if (!cell.playable) continue;
        const k = posKey(r, c);
        if (excludeKeys.has(k)) continue;
        if (cell.tile?.kind === 'sachet') continue;

        const isGoalObstacle =
          (needCrate && cell.crate > 0) ||
          (needVine && cell.vine) ||
          (needIce && cell.ice > 0);

        if (isGoalObstacle) {
          tier1Obstacles.push({ r, c });
          continue;
        }

        if (needSachet && r > 0 && this.grid[r - 1][c].tile?.kind === 'sachet') {
          tier1SachetSupport.push({ r, c });
          continue;
        }

        if (cell.crate > 0 || cell.vine || cell.ice > 0) {
          tier2Obstacles.push({ r, c });
          continue;
        }

        if (cell.tile && cell.tile.kind === 'normal') {
          if (neededColors.has(cell.tile.color)) {
            tier1Colors.push({ r, c });
          } else {
            tier3Normal.push({ r, c });
          }
        }
      }
    }

    const buckets = [tier1Obstacles, tier1SachetSupport, tier1Colors, tier2Obstacles, tier3Normal];
    const picked: Pos[] = [];
    const pickedKeys = new Set<string>(excludeKeys);

    for (const bucket of buckets) {
      if (picked.length >= count) break;
      this.rng.shuffle(bucket);
      for (const p of bucket) {
        if (picked.length >= count) break;
        const k = posKey(p.r, p.c);
        if (!pickedKeys.has(k)) {
          pickedKeys.add(k);
          picked.push(p);
        }
      }
    }
    return picked;
  }

  private collectCrossNeighbors(origin: Pos): Pos[] {
    const out: Pos[] = [origin];
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dr, dc] of dirs) {
      const nr = origin.r + dr;
      const nc = origin.c + dc;
      if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) {
        out.push({ r: nr, c: nc });
      }
    }
    return out;
  }

  private incrementGoal(type: LevelGoal['type'], color: TileColor | undefined, delta: number): void {
    for (const g of this.goals) {
      if (g.type !== type) continue;
      if (type === 'color' && g.color !== color) continue;
      g.current = Math.min(g.target, g.current + delta);
    }
  }

  private damageIce(r: number, c: number, hits: ObstacleHitInfo[]): number {
    const cell = this.grid[r][c];
    if (cell.ice <= 0) return 0;
    cell.ice = (cell.ice - 1) as 0 | 1 | 2;
    this.incrementGoal('ice', undefined, 1);
    hits.push({ r, c, kind: 'ice', remaining: cell.ice });
    return 100;
  }

  private damageCrate(r: number, c: number, hits: ObstacleHitInfo[]): number {
    const cell = this.grid[r][c];
    if (cell.crate <= 0) return 0;
    cell.crate = (cell.crate - 1) as 0 | 1 | 2;
    hits.push({ r, c, kind: 'crate', remaining: cell.crate });
    if (cell.crate === 0) {
      this.incrementGoal('crate', undefined, 1);
      return 160;
    }
    return 70;
  }

  private resolveSpecialCombo(a: Pos, b: Pos, events: BoardEvent[]): void {
    // Note: tiles were already swapped, so tile originally at A is now at B, and tile originally at B is now at A.
    const tA = this.grid[a.r][a.c].tile!;
    const tB = this.grid[b.r][b.c].tile!;
    const specA = tA.special;
    const specB = tB.special;

    const isStriped = (s: SpecialType) => s === 'striped_h' || s === 'striped_v';
    const center = b; // Focus blast at destination cell

    // 7. Rainbow + Rainbow → Full Board Clear!
    if (specA === 'rainbow' && specB === 'rainbow') {
      const targets: Pos[] = [];
      for (let r = 0; r < this.config.rows; r++) {
        for (let c = 0; c < this.config.cols; c++) {
          if (this.grid[r][c].playable) targets.push({ r, c });
        }
      }
      events.push({
        type: 'combo_fx',
        fx: 'rainbow_rainbow',
        origin: a,
        partner: b,
        targets,
        label: '彩球共振 · 全屏清扫！',
      });
      this.consumeComboPair(a, b, events);
      this.blastCellSet(targets, events, 1, 1);
      return;
    }

    // 5. Rainbow + Striped → Convert all tiles of that color to Striped & fire!
    if ((specA === 'rainbow' && isStriped(specB)) || (specB === 'rainbow' && isStriped(specA))) {
      const otherTile = specA === 'rainbow' ? tB : tA;
      const targetColor = otherTile.color;
      const converted: Array<{ pos: Pos; special: SpecialType }> = [];
      const targets: Pos[] = [];

      this.consumeComboPair(a, b, events);

      let toggle = 0;
      for (let r = 0; r < this.config.rows; r++) {
        for (let c = 0; c < this.config.cols; c++) {
          const cell = this.grid[r][c];
          if (cell.playable && cell.tile && cell.tile.kind === 'normal' && cell.tile.color === targetColor) {
            const newSpec: SpecialType = toggle++ % 2 === 0 ? 'striped_h' : 'striped_v';
            cell.tile.special = newSpec;
            converted.push({ pos: { r, c }, special: newSpec });
            targets.push({ r, c });
          }
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'rainbow_striped',
        origin: specA === 'rainbow' ? a : b,
        partner: specA === 'rainbow' ? b : a,
        color: targetColor,
        targets,
        converted,
        label: '彩球条纹 · 万箭齐发！',
      });

      if (targets.length === 0) {
        const fallbackLine = this.collectLineCells(b.r, b.c, 0);
        this.blastCellSet(fallbackLine, events, 1, 1);
      } else {
        this.detonatePositions(targets, events, 1);
      }
      return;
    }

    // 6. Rainbow + Bomb → Convert all tiles of that color to Bombs & detonate!
    if ((specA === 'rainbow' && specB === 'bomb') || (specB === 'rainbow' && specA === 'bomb')) {
      const otherTile = specA === 'rainbow' ? tB : tA;
      const targetColor = otherTile.color;
      const converted: Array<{ pos: Pos; special: SpecialType }> = [];
      const targets: Pos[] = [];

      this.consumeComboPair(a, b, events);

      for (let r = 0; r < this.config.rows; r++) {
        for (let c = 0; c < this.config.cols; c++) {
          const cell = this.grid[r][c];
          if (cell.playable && cell.tile && cell.tile.kind === 'normal' && cell.tile.color === targetColor) {
            cell.tile.special = 'bomb';
            converted.push({ pos: { r, c }, special: 'bomb' });
            targets.push({ r, c });
          }
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'rainbow_bomb',
        origin: specA === 'rainbow' ? a : b,
        partner: specA === 'rainbow' ? b : a,
        color: targetColor,
        targets,
        converted,
        label: '彩球炸弹 · 连环礼花！',
      });

      if (targets.length === 0) {
        const area: Pos[] = [];
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = b.r + dr;
            const nc = b.c + dc;
            if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) area.push({ r: nr, c: nc });
          }
        }
        this.blastCellSet(area, events, 1, 1);
      } else {
        this.detonatePositions(targets, events, 1);
      }
      return;
    }

    // 6b. Rainbow + Seeker → Convert all tiles of that color to Seekers & launch swarm!
    if ((specA === 'rainbow' && specB === 'seeker') || (specB === 'rainbow' && specA === 'seeker')) {
      const otherTile = specA === 'rainbow' ? tB : tA;
      const targetColor = otherTile.color;
      const converted: Array<{ pos: Pos; special: SpecialType }> = [];
      const origins: Pos[] = [];

      this.consumeComboPair(a, b, events);

      for (let r = 0; r < this.config.rows; r++) {
        for (let c = 0; c < this.config.cols; c++) {
          const cell = this.grid[r][c];
          if (cell.playable && cell.tile && cell.tile.kind === 'normal' && cell.tile.color === targetColor) {
            cell.tile.special = 'seeker';
            converted.push({ pos: { r, c }, special: 'seeker' });
            origins.push({ r, c });
          }
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'rainbow_seeker',
        origin: specA === 'rainbow' ? a : b,
        partner: specA === 'rainbow' ? b : a,
        color: targetColor,
        targets: origins,
        converted,
        label: '彩球灵蝶 · 漫天飞鸢！',
      });

      if (origins.length === 0) {
        const fallbackTargets = this.pickSeekerTargets(3, new Set([posKey(a.r, a.c), posKey(b.r, b.c)]));
        const flights: SeekerFlight[] = fallbackTargets.map((to) => ({ from: center, to, payload: 'none' }));
        events.push({ type: 'combo_fx', fx: 'seeker_triple', origin: center, targets: fallbackTargets, flights });
        this.blastCellSet(fallbackTargets, events, 1, 1, false);
      } else {
        this.detonatePositions(origins, events, 1);
      }
      return;
    }

    // 6c. Seeker + Seeker → Triple Butterfly Precision Strike!
    if (specA === 'seeker' && specB === 'seeker') {
      const cross = this.collectCrossNeighbors(center);
      const exclude = new Set<string>([posKey(a.r, a.c), posKey(b.r, b.c)]);
      const homingTargets = this.pickSeekerTargets(3, exclude);
      const flights: SeekerFlight[] = homingTargets.map((to) => ({ from: center, to, payload: 'none' }));

      events.push({
        type: 'combo_fx',
        fx: 'seeker_triple',
        origin: center,
        partner: a,
        targets: homingTargets,
        flights,
        label: '三蝶齐飞 · 精准打击！',
      });

      this.consumeComboPair(a, b, events);
      const allTargets = new Map<string, Pos>();
      for (const p of [...cross, ...homingTargets]) allTargets.set(posKey(p.r, p.c), p);
      this.blastCellSet(Array.from(allTargets.values()), events, 1, 1, false);
      return;
    }

    // 6d. Seeker + Striped → Carry line-blast arrow to priority target & fire whole row/col there!
    if ((specA === 'seeker' && isStriped(specB)) || (specB === 'seeker' && isStriped(specA))) {
      const stripeDir: 'striped_h' | 'striped_v' =
        specA === 'striped_h' || specB === 'striped_h' ? 'striped_h' : 'striped_v';
      const exclude = new Set<string>([posKey(a.r, a.c), posKey(b.r, b.c)]);
      const picked = this.pickSeekerTargets(1, exclude);
      const dest = picked[0] ?? center;

      const lineTargets: Pos[] = [];
      if (stripeDir === 'striped_h') {
        for (let c = 0; c < this.config.cols; c++) {
          if (this.grid[dest.r][c].playable) lineTargets.push({ r: dest.r, c });
        }
      } else {
        for (let r = 0; r < this.config.rows; r++) {
          if (this.grid[r][dest.c].playable) lineTargets.push({ r, c: dest.c });
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'seeker_striped',
        origin: center,
        partner: a,
        targets: [dest],
        flights: [{ from: center, to: dest, payload: stripeDir }],
        label: '灵蝶携箭 · 精准清行！',
      });

      this.consumeComboPair(a, b, events);
      events.push({ type: 'combo_fx', fx: stripeDir, origin: dest, targets: lineTargets });
      this.blastCellSet(lineTargets, events, 1, 1, false);
      return;
    }

    // 6e. Seeker + Bomb → Carry bomb to priority target & blast 3x3 there!
    if ((specA === 'seeker' && specB === 'bomb') || (specB === 'seeker' && specA === 'bomb')) {
      const exclude = new Set<string>([posKey(a.r, a.c), posKey(b.r, b.c)]);
      const picked = this.pickSeekerTargets(1, exclude);
      const dest = picked[0] ?? center;

      const areaTargets: Pos[] = [];
      for (let dr = -1; dr <= 1; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          const nr = dest.r + dr;
          const nc = dest.c + dc;
          if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) {
            areaTargets.push({ r: nr, c: nc });
          }
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'seeker_bomb',
        origin: center,
        partner: a,
        targets: [dest],
        flights: [{ from: center, to: dest, payload: 'bomb' }],
        label: '灵蝶携弹 · 精准爆破！',
      });

      this.consumeComboPair(a, b, events);
      events.push({ type: 'combo_fx', fx: 'bomb', origin: dest, targets: areaTargets });
      this.blastCellSet(areaTargets, events, 1, 1, false);
      return;
    }

    // 4. Rainbow + Normal → Clear all tiles of that color!
    if (specA === 'rainbow' || specB === 'rainbow') {
      const otherTile = specA === 'rainbow' ? tB : tA;
      const targetColor = otherTile.color;
      const targets: Pos[] = [];

      for (let r = 0; r < this.config.rows; r++) {
        for (let c = 0; c < this.config.cols; c++) {
          const cell = this.grid[r][c];
          if (cell.playable && cell.tile && cell.tile.kind === 'normal' && cell.tile.color === targetColor) {
            targets.push({ r, c });
          }
        }
      }

      events.push({
        type: 'combo_fx',
        fx: 'rainbow_color',
        origin: specA === 'rainbow' ? a : b,
        partner: specA === 'rainbow' ? b : a,
        color: targetColor,
        targets,
        label: '彩球清色！',
      });

      this.consumeComboPair(a, b, events);
      this.blastCellSet(targets, events, 1, 1, true);
      return;
    }

    // 1. Striped + Striped → Full Cross (Row + Column)
    if (isStriped(specA) && isStriped(specB)) {
      const targets = this.collectLineCells(center.r, center.c, 0);
      events.push({
        type: 'combo_fx',
        fx: 'cross',
        origin: center,
        partner: a,
        targets,
        label: '十字清行！',
      });
      this.consumeComboPair(a, b, events);
      this.blastCellSet(targets, events, 1, 1);
      return;
    }

    // 2. Striped + Bomb → Giant 3-Row × 3-Column Cross
    if ((isStriped(specA) && specB === 'bomb') || (specA === 'bomb' && isStriped(specB))) {
      const targets = this.collectLineCells(center.r, center.c, 1);
      events.push({
        type: 'combo_fx',
        fx: 'giant_cross',
        origin: center,
        partner: a,
        targets,
        label: '三行三列 · 巨型十字！',
      });
      this.consumeComboPair(a, b, events);
      this.blastCellSet(targets, events, 1, 1);
      return;
    }

    // 3. Bomb + Bomb → 5×5 Mega Explosion (double strength!)
    if (specA === 'bomb' && specB === 'bomb') {
      const targets: Pos[] = [];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const nr = center.r + dr;
          const nc = center.c + dc;
          if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) {
            targets.push({ r: nr, c: nc });
          }
        }
      }
      events.push({
        type: 'combo_fx',
        fx: 'mega_bomb',
        origin: center,
        partner: a,
        targets,
        label: '双弹轰鸣 · 5×5 大爆破！',
      });
      this.consumeComboPair(a, b, events);
      this.blastCellSet(targets, events, 1, 2);
    }
  }

  private collectLineCells(centerR: number, centerC: number, radius: number): Pos[] {
    const seen = new Set<string>();
    const out: Pos[] = [];
    for (let dr = -radius; dr <= radius; dr++) {
      const r = centerR + dr;
      if (r < 0 || r >= this.config.rows) continue;
      for (let c = 0; c < this.config.cols; c++) {
        if (!this.grid[r][c].playable) continue;
        const k = posKey(r, c);
        if (!seen.has(k)) {
          seen.add(k);
          out.push({ r, c });
        }
      }
    }
    for (let dc = -radius; dc <= radius; dc++) {
      const c = centerC + dc;
      if (c < 0 || c >= this.config.cols) continue;
      for (let r = 0; r < this.config.rows; r++) {
        if (!this.grid[r][c].playable) continue;
        const k = posKey(r, c);
        if (!seen.has(k)) {
          seen.add(k);
          out.push({ r, c });
        }
      }
    }
    return out;
  }

  private consumeComboPair(a: Pos, b: Pos, events: BoardEvent[]): void {
    const popped: PoppedTileInfo[] = [];
    const obstacleHits: ObstacleHitInfo[] = [];
    let scoreDelta = 260;

    for (const p of [a, b]) {
      const cell = this.grid[p.r][p.c];
      if (cell.ice > 0) scoreDelta += this.damageIce(p.r, p.c, obstacleHits);
      if (cell.tile) {
        const t = cell.tile;
        cell.tile = null;
        popped.push({ r: p.r, c: p.c, tile: t });
        if (t.kind === 'normal' && t.special !== 'rainbow') {
          this.incrementGoal('color', t.color, 1);
        }
      }
    }

    this.score += scoreDelta;
    events.push({
      type: 'clear',
      chain: 1,
      scoreDelta,
      popped,
      specialsSpawned: [],
      obstacleHits,
    });
  }

  private detonatePositions(origins: Pos[], events: BoardEvent[], chain: number): void {
    const blastMap = new Map<string, Pos>();
    const triggered = new Set<string>();
    const queue: Pos[] = [];

    for (const o of origins) {
      const k = posKey(o.r, o.c);
      if (!triggered.has(k)) {
        triggered.add(k);
        queue.push(o);
      }
    }

    const newlyPrimed: Pos[] = [];

    while (queue.length > 0) {
      const p = queue.shift()!;
      const cell = this.grid[p.r][p.c];
      const tile = cell.tile;
      if (!tile || tile.special === 'none') continue;

      const spec = tile.special;
      const targets: Pos[] = [];

      if (spec === 'striped_h') {
        for (let c = 0; c < this.config.cols; c++) {
          if (this.grid[p.r][c].playable) targets.push({ r: p.r, c });
        }
        events.push({ type: 'combo_fx', fx: 'striped_h', origin: p, targets });
      } else if (spec === 'striped_v') {
        for (let r = 0; r < this.config.rows; r++) {
          if (this.grid[r][p.c].playable) targets.push({ r, c: p.c });
        }
        events.push({ type: 'combo_fx', fx: 'striped_v', origin: p, targets });
      } else if (spec === 'bomb') {
        const isSecondPulse = Boolean(tile.primedBomb);
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = p.r + dr;
            const nc = p.c + dc;
            if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) {
              targets.push({ r: nr, c: nc });
            }
          }
        }
        events.push({
          type: 'combo_fx',
          fx: isSecondPulse ? 'bomb_pulse2' : 'bomb',
          origin: p,
          targets,
        });
        if (!isSecondPulse) {
          newlyPrimed.push(p);
        }
      } else if (spec === 'seeker') {
        // Cross micro-burst around origin + homing flight to 1 priority target!
        const cross = this.collectCrossNeighbors(p);
        const exclude = new Set<string>(blastMap.keys());
        exclude.add(posKey(p.r, p.c));
        const homing = this.pickSeekerTargets(1, exclude);
        const flights: SeekerFlight[] = homing.map((to) => ({ from: p, to, payload: 'none' }));
        for (const cp of cross) targets.push(cp);
        for (const hp of homing) targets.push(hp);
        events.push({
          type: 'combo_fx',
          fx: 'seeker_launch',
          origin: p,
          targets: homing.length > 0 ? homing : cross,
          flights,
        });
      } else if (spec === 'rainbow') {
        const chosenColor = this.pickBestRainbowAutoColor();
        for (let r = 0; r < this.config.rows; r++) {
          for (let c = 0; c < this.config.cols; c++) {
            const tc = this.grid[r][c].tile;
            if (tc && tc.kind === 'normal' && tc.color === chosenColor) {
              targets.push({ r, c });
            }
          }
        }
        events.push({ type: 'combo_fx', fx: 'rainbow_color', origin: p, color: chosenColor, targets });
      }

      blastMap.set(posKey(p.r, p.c), p);
      for (const tPos of targets) {
        const tk = posKey(tPos.r, tPos.c);
        blastMap.set(tk, tPos);
        const targetTile = this.grid[tPos.r][tPos.c].tile;
        if (targetTile && targetTile.special !== 'none' && !triggered.has(tk)) {
          // Don't prematurely re-trigger an already newly primed bomb in the same wave
          if (!(targetTile.special === 'bomb' && targetTile.primedBomb)) {
            triggered.add(tk);
            queue.push(tPos);
          }
        }
      }
    }

    const primedKeys = new Set(newlyPrimed.map((p) => posKey(p.r, p.c)));
    this.blastCellSet(Array.from(blastMap.values()), events, chain, 1, false, primedKeys);
  }

  private pickBestRainbowAutoColor(): TileColor {
    // Prefer a color still needed by an active goal if present on board
    const counts = new Array<number>(this.config.colorCount).fill(0);
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const t = this.grid[r][c].tile;
        if (t && t.kind === 'normal' && t.special !== 'rainbow') {
          counts[t.color]++;
        }
      }
    }
    for (const g of this.goals) {
      if (g.type === 'color' && g.color !== undefined && g.current < g.target && counts[g.color] > 0) {
        return g.color;
      }
    }
    let bestColor: TileColor = 0;
    let bestCount = -1;
    for (let i = 0; i < counts.length; i++) {
      if (counts[i] > bestCount) {
        bestCount = counts[i];
        bestColor = i as TileColor;
      }
    }
    return bestColor;
  }

  private blastCellSet(
    positions: Pos[],
    events: BoardEvent[],
    chain: number,
    damageStrength: 1 | 2,
    splashAdjacentCrates = false,
    keepPrimedBombKeys?: Set<string>,
  ): void {
    const popped: PoppedTileInfo[] = [];
    const obstacleHits: ObstacleHitInfo[] = [];
    let scoreDelta = 0;
    const secondarySpecials: Pos[] = [];
    const crateSplashDone = new Set<string>();

    for (const p of positions) {
      const cell = this.grid[p.r][p.c];
      if (!cell.playable) continue;

      if (cell.crate > 0) {
        for (let hit = 0; hit < damageStrength && cell.crate > 0; hit++) {
          scoreDelta += this.damageCrate(p.r, p.c, obstacleHits);
        }
        continue;
      }

      if (cell.vine) {
        cell.vine = false;
        this.incrementGoal('vine', undefined, 1);
        obstacleHits.push({ r: p.r, c: p.c, kind: 'vine', remaining: 0 });
        scoreDelta += 110;
        // Vine absorbed the hit; if strength === 2 also pop tile below
        if (damageStrength === 1) continue;
      }

      for (let hit = 0; hit < damageStrength && cell.ice > 0; hit++) {
        scoreDelta += this.damageIce(p.r, p.c, obstacleHits);
      }

      const key = posKey(p.r, p.c);
      if (keepPrimedBombKeys?.has(key) && cell.tile && cell.tile.special === 'bomb') {
        cell.tile.primedBomb = true;
        scoreDelta += 120;
        continue;
      }

      if (cell.tile && cell.tile.kind === 'normal') {
        if (cell.tile.special !== 'none' && !keepPrimedBombKeys) {
          secondarySpecials.push(p);
        }
        const t = cell.tile;
        cell.tile = null;
        popped.push({ r: p.r, c: p.c, tile: t });
        if (t.special !== 'rainbow') {
          this.incrementGoal('color', t.color, 1);
        }
        scoreDelta += Math.round((65 + (t.special !== 'none' ? 90 : 0)) * (1 + (chain - 1) * 0.25));

        if (splashAdjacentCrates) {
          this.damageAdjacentCrates(p, crateSplashDone, obstacleHits, (d) => {
            scoreDelta += d;
          });
        }
      }
    }

    if (popped.length > 0 || obstacleHits.length > 0) {
      this.score += scoreDelta;
      events.push({
        type: 'clear',
        chain,
        scoreDelta,
        popped,
        specialsSpawned: [],
        obstacleHits,
      });
    }

    // Trigger any specials caught inside a rainbow_color / cross / mega_bomb blast
    if (secondarySpecials.length > 0) {
      // They were already popped above, so reconstruct transient detonation waves for them
      const poppedMap = new Map<string, Tile>();
      for (const item of popped) {
        if (item.tile.special !== 'none') {
          poppedMap.set(posKey(item.r, item.c), item.tile);
        }
      }
      const extraTargets = new Map<string, Pos>();
      for (const sp of secondarySpecials) {
        const t = poppedMap.get(posKey(sp.r, sp.c));
        if (!t) continue;
        if (t.special === 'striped_h') {
          const line: Pos[] = [];
          for (let c = 0; c < this.config.cols; c++) {
            if (this.grid[sp.r][c].playable) {
              line.push({ r: sp.r, c });
              extraTargets.set(posKey(sp.r, c), { r: sp.r, c });
            }
          }
          events.push({ type: 'combo_fx', fx: 'striped_h', origin: sp, targets: line });
        } else if (t.special === 'striped_v') {
          const line: Pos[] = [];
          for (let r = 0; r < this.config.rows; r++) {
            if (this.grid[r][sp.c].playable) {
              line.push({ r, c: sp.c });
              extraTargets.set(posKey(r, sp.c), { r, c: sp.c });
            }
          }
          events.push({ type: 'combo_fx', fx: 'striped_v', origin: sp, targets: line });
        } else if (t.special === 'bomb') {
          const area: Pos[] = [];
          for (let dr = -1; dr <= 1; dr++) {
            for (let dc = -1; dc <= 1; dc++) {
              const nr = sp.r + dr;
              const nc = sp.c + dc;
              if (this.inBounds(nr, nc) && this.grid[nr][nc].playable) {
                area.push({ r: nr, c: nc });
                extraTargets.set(posKey(nr, nc), { r: nr, c: nc });
              }
            }
          }
          events.push({ type: 'combo_fx', fx: 'bomb', origin: sp, targets: area });
        } else if (t.special === 'seeker') {
          const cross = this.collectCrossNeighbors(sp);
          const exclude = new Set<string>(extraTargets.keys());
          exclude.add(posKey(sp.r, sp.c));
          const homing = this.pickSeekerTargets(1, exclude);
          for (const cp of cross) extraTargets.set(posKey(cp.r, cp.c), cp);
          for (const hp of homing) extraTargets.set(posKey(hp.r, hp.c), hp);
          events.push({
            type: 'combo_fx',
            fx: 'seeker_launch',
            origin: sp,
            targets: homing.length > 0 ? homing : cross,
            flights: homing.map((to) => ({ from: sp, to, payload: 'none' as const })),
          });
        }
      }
      if (extraTargets.size > 0) {
        this.blastCellSet(Array.from(extraTargets.values()), events, chain + 1, 1);
      }
    }
  }

  private damageAdjacentCrates(
    p: Pos,
    alreadyDamaged: Set<string>,
    obstacleHits: ObstacleHitInfo[],
    addScore: (delta: number) => void,
  ): void {
    const dirs = [
      [-1, 0],
      [1, 0],
      [0, -1],
      [0, 1],
    ];
    for (const [dr, dc] of dirs) {
      const nr = p.r + dr;
      const nc = p.c + dc;
      if (!this.inBounds(nr, nc)) continue;
      const k = posKey(nr, nc);
      if (alreadyDamaged.has(k)) continue;
      if (this.grid[nr][nc].crate > 0) {
        alreadyDamaged.add(k);
        addScore(this.damageCrate(nr, nc, obstacleHits));
      }
    }
  }

  private runCascadeLoop(events: BoardEvent[], initialChain: number, preferredSpawnCells: Pos[] = []): void {
    let chain = initialChain;
    let firstWave = true;

    for (let guard = 0; guard < 40; guard++) {
      // Step 1: Apply gravity + refill if any gaps exist
      const fallEvent = this.applyGravityAndRefill();
      if (fallEvent) {
        events.push(fallEvent);
      }

      // Step 2: Check for drop-down golden sachets reaching exit cells
      const collectedSachets = this.collectExitedSachets();
      if (collectedSachets) {
        events.push(collectedSachets);
        continue; // Run gravity immediately to fill behind collected sachet
      }

      // Step 3: Trigger any primed Wrapped Area Bombs (second 3×3 pulse!)
      const primedBombs = this.findPrimedBombs();
      if (primedBombs.length > 0) {
        chain++;
        this.maxChain = Math.max(this.maxChain, chain);
        this.detonatePositions(primedBombs, events, chain);
        firstWave = false;
        continue;
      }

      // Step 4: Find match clusters
      const clusters = this.findMatchClusters();
      if (clusters.length === 0) {
        break;
      }

      chain++;
      this.maxChain = Math.max(this.maxChain, chain);
      this.resolveMatchClusters(clusters, events, chain, firstWave ? preferredSpawnCells : []);
      firstWave = false;
    }
  }

  private findPrimedBombs(): Pos[] {
    const out: Pos[] = [];
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const t = this.grid[r][c].tile;
        if (t && t.special === 'bomb' && t.primedBomb) {
          out.push({ r, c });
        }
      }
    }
    return out;
  }

  findMatchClusters(): MatchCluster[] {
    const { rows, cols } = this.config;
    const runs: MatchRun[] = [];

    // Horizontal runs
    for (let r = 0; r < rows; r++) {
      let c = 0;
      while (c < cols) {
        const cell = this.grid[r][c];
        const t = cell.tile;
        if (!cell.playable || cell.crate > 0 || !t || t.kind !== 'normal' || t.special === 'rainbow') {
          c++;
          continue;
        }
        const color = t.color;
        let end = c + 1;
        while (end < cols) {
          const nc = this.grid[r][end];
          const nt = nc.tile;
          if (nc.playable && nc.crate === 0 && nt && nt.kind === 'normal' && nt.special !== 'rainbow' && nt.color === color) {
            end++;
          } else {
            break;
          }
        }
        if (end - c >= 3) {
          const cells: Pos[] = [];
          for (let x = c; x < end; x++) cells.push({ r, c: x });
          runs.push({ orientation: 'h', color, cells });
        }
        c = end;
      }
    }

    // Vertical runs
    for (let c = 0; c < cols; c++) {
      let r = 0;
      while (r < rows) {
        const cell = this.grid[r][c];
        const t = cell.tile;
        if (!cell.playable || cell.crate > 0 || !t || t.kind !== 'normal' || t.special === 'rainbow') {
          r++;
          continue;
        }
        const color = t.color;
        let end = r + 1;
        while (end < rows) {
          const nr = this.grid[end][c];
          const nt = nr.tile;
          if (nr.playable && nr.crate === 0 && nt && nt.kind === 'normal' && nt.special !== 'rainbow' && nt.color === color) {
            end++;
          } else {
            break;
          }
        }
        if (end - r >= 3) {
          const cells: Pos[] = [];
          for (let y = r; y < end; y++) cells.push({ r: y, c });
          runs.push({ orientation: 'v', color, cells });
        }
        r = end;
      }
    }

    // 2x2 square matches (田字四消 → 灵蝶追踪特效)
    for (let r = 0; r < rows - 1; r++) {
      for (let c = 0; c < cols - 1; c++) {
        const c00 = this.grid[r][c];
        const c01 = this.grid[r][c + 1];
        const c10 = this.grid[r + 1][c];
        const c11 = this.grid[r + 1][c + 1];
        const sqCells = [c00, c01, c10, c11];
        if (
          sqCells.every(
            (cell) =>
              cell.playable &&
              cell.crate === 0 &&
              cell.tile !== null &&
              cell.tile.kind === 'normal' &&
              cell.tile.special !== 'rainbow',
          )
        ) {
          const color = c00.tile!.color;
          if (
            c01.tile!.color === color &&
            c10.tile!.color === color &&
            c11.tile!.color === color
          ) {
            runs.push({
              orientation: 'sq',
              color,
              cells: [
                { r, c },
                { r, c: c + 1 },
                { r: r + 1, c },
                { r: r + 1, c: c + 1 },
              ],
            });
          }
        }
      }
    }

    if (runs.length === 0) return [];

    // Merge intersecting runs of the same color into clusters
    const used = new Array<boolean>(runs.length).fill(false);
    const clusters: MatchCluster[] = [];

    for (let i = 0; i < runs.length; i++) {
      if (used[i]) continue;
      used[i] = true;
      const color = runs[i].color;
      const group: MatchRun[] = [runs[i]];
      const cellSet = new Map<string, Pos>();
      for (const p of runs[i].cells) cellSet.set(posKey(p.r, p.c), p);

      let expanded = true;
      while (expanded) {
        expanded = false;
        for (let j = 0; j < runs.length; j++) {
          if (used[j] || runs[j].color !== color) continue;
          const overlaps = runs[j].cells.some((p) => cellSet.has(posKey(p.r, p.c)));
          if (overlaps) {
            used[j] = true;
            group.push(runs[j]);
            for (const p of runs[j].cells) cellSet.set(posKey(p.r, p.c), p);
            expanded = true;
          }
        }
      }

      let maxH = 0;
      let maxV = 0;
      let hasH = false;
      let hasV = false;
      let hasSquare = false;
      const hKeys = new Set<string>();
      let intersection: Pos | undefined;

      for (const run of group) {
        if (run.orientation === 'h') {
          hasH = true;
          maxH = Math.max(maxH, run.cells.length);
          for (const p of run.cells) hKeys.add(posKey(p.r, p.c));
        } else if (run.orientation === 'v') {
          hasV = true;
          maxV = Math.max(maxV, run.cells.length);
        } else {
          hasSquare = true;
        }
      }
      if (hasH && hasV) {
        for (const run of group) {
          if (run.orientation === 'v') {
            for (const p of run.cells) {
              if (hKeys.has(posKey(p.r, p.c))) {
                intersection = p;
                break;
              }
            }
          }
          if (intersection) break;
        }
      }

      clusters.push({
        color,
        cells: Array.from(cellSet.values()),
        maxH,
        maxV,
        hasH,
        hasV,
        hasSquare,
        intersection,
      });
    }

    return clusters;
  }

  private resolveMatchClusters(
    clusters: MatchCluster[],
    events: BoardEvent[],
    chain: number,
    preferredSpawnCells: Pos[],
  ): void {
    // 1. Decide special creations BEFORE clearing
    const specialsToSpawn = new Map<string, { pos: Pos; color: TileColor; special: SpecialType }>();
    const allMatchedCells = new Map<string, Pos>();

    for (const cluster of clusters) {
      for (const p of cluster.cells) {
        allMatchedCells.set(posKey(p.r, p.c), p);
      }

      let special: SpecialType = 'none';
      if (cluster.maxH >= 5 || cluster.maxV >= 5) {
        special = 'rainbow';
      } else if (cluster.hasH && cluster.hasV) {
        special = 'bomb';
      } else if (cluster.maxH === 4) {
        special = 'striped_h';
      } else if (cluster.maxV === 4) {
        special = 'striped_v';
      } else if (cluster.hasSquare) {
        special = 'seeker';
      }

      if (special !== 'none') {
        const isCleanSpawn = (p: Pos) => {
          const cell = this.grid[p.r][p.c];
          return !cell.vine && (!cell.tile || cell.tile.special === 'none') && !specialsToSpawn.has(posKey(p.r, p.c));
        };
        let spawnPos: Pos | undefined;
        // Prefer moved swap cell if inside cluster and clean
        for (const pref of preferredSpawnCells) {
          if (cluster.cells.some((p) => p.r === pref.r && p.c === pref.c) && isCleanSpawn(pref)) {
            spawnPos = pref;
            break;
          }
        }
        if (!spawnPos && cluster.intersection && isCleanSpawn(cluster.intersection)) {
          spawnPos = cluster.intersection;
        }
        if (!spawnPos) {
          spawnPos = cluster.cells.find(isCleanSpawn) ?? cluster.cells[Math.floor(cluster.cells.length / 2)];
        }
        specialsToSpawn.set(posKey(spawnPos.r, spawnPos.c), {
          pos: spawnPos,
          color: cluster.color,
          special,
        });
      }
    }

    // 2. Check for existing specials inside the matched cells (detonate them!)
    const specialsToDetonate: Pos[] = [];
    for (const p of allMatchedCells.values()) {
      const cell = this.grid[p.r][p.c];
      if (!cell.vine && cell.tile && cell.tile.special !== 'none') {
        specialsToDetonate.push(p);
      }
    }

    // 3. Clear matched tiles, break vines, melt ice, damage adjacent crates
    const popped: PoppedTileInfo[] = [];
    const obstacleHits: ObstacleHitInfo[] = [];
    const specialsSpawned: Array<{ r: number; c: number; tile: Tile }> = [];
    const cratesDamaged = new Set<string>();
    let scoreDelta = 0;
    const multiplier = 1 + (chain - 1) * 0.35;

    for (const p of allMatchedCells.values()) {
      const key = posKey(p.r, p.c);
      const cell = this.grid[p.r][p.c];

      // Damage adjacent crates
      this.damageAdjacentCrates(p, cratesDamaged, obstacleHits, (d) => {
        scoreDelta += d;
      });

      if (cell.vine) {
        cell.vine = false;
        this.incrementGoal('vine', undefined, 1);
        obstacleHits.push({ r: p.r, c: p.c, kind: 'vine', remaining: 0 });
        scoreDelta += Math.round(120 * multiplier);
        // Tile underneath survives once vine is broken (unless it's a special spawn)
        if (cell.ice > 0) {
          scoreDelta += this.damageIce(p.r, p.c, obstacleHits);
        }
        continue;
      }

      if (cell.ice > 0) {
        scoreDelta += this.damageIce(p.r, p.c, obstacleHits);
      }

      // Skip removing existing special if it will be detonated right below
      if (cell.tile && cell.tile.special !== 'none') {
        continue;
      }

      if (cell.tile) {
        const removed = cell.tile;
        cell.tile = null;
        popped.push({ r: p.r, c: p.c, tile: removed });
        this.incrementGoal('color', removed.color, 1);
        scoreDelta += Math.round(60 * multiplier);
      }

      const spawnInfo = specialsToSpawn.get(key);
      if (spawnInfo) {
        const newSpecialTile = this.allocTile('normal', spawnInfo.color, spawnInfo.special);
        cell.tile = newSpecialTile;
        specialsSpawned.push({ r: p.r, c: p.c, tile: { ...newSpecialTile } });
        scoreDelta += Math.round(150 * multiplier);
      }
    }

    this.score += scoreDelta;
    events.push({
      type: 'clear',
      chain,
      scoreDelta,
      popped,
      specialsSpawned,
      obstacleHits,
    });

    // 4. Detonate any pre-existing specials included in this match!
    if (specialsToDetonate.length > 0) {
      this.detonatePositions(specialsToDetonate, events, chain);
    }
  }

  private isMovableTileCell(r: number, c: number): boolean {
    if (!this.inBounds(r, c)) return false;
    const cell = this.grid[r][c];
    return cell.playable && cell.crate === 0 && !cell.vine && cell.tile !== null;
  }

  private isEmptyOpenCell(r: number, c: number): boolean {
    if (!this.inBounds(r, c)) return false;
    const cell = this.grid[r][c];
    return cell.playable && cell.crate === 0 && !cell.vine && cell.tile === null;
  }

  private countSachetsOnBoard(): number {
    let count = 0;
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        if (this.grid[r][c].tile?.kind === 'sachet') count++;
      }
    }
    return count;
  }

  private applyGravityAndRefill(): BoardEvent | null {
    const { rows, cols, sachetCols } = this.config;
    const originMap = new Map<number, Pos>();
    const spawnedIds = new Set<number>();
    const spawnRecords = new Map<number, { tile: Tile; fromR: number; col: number }>();

    // Record starting coordinates of all tiles currently on the board
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const t = this.grid[r][c].tile;
        if (t) originMap.set(t.id, { r, c });
      }
    }

    // Track highest playable row in each column as its top spawn entry
    const topEntryRow = new Array<number>(cols).fill(-1);
    for (let c = 0; c < cols; c++) {
      for (let r = 0; r < rows; r++) {
        if (this.grid[r][c].playable) {
          topEntryRow[c] = r;
          break;
        }
      }
    }

    const colSpawnDepth = new Array<number>(cols).fill(0);
    let movedAny = false;

    for (let step = 0; step < rows * 3; step++) {
      let stepChanged = false;

      // 1. Vertical fall (bottom-up)
      for (let r = rows - 1; r >= 1; r--) {
        for (let c = 0; c < cols; c++) {
          if (!this.isEmptyOpenCell(r, c)) continue;
          if (this.isMovableTileCell(r - 1, c)) {
            this.grid[r][c].tile = this.grid[r - 1][c].tile;
            this.grid[r - 1][c].tile = null;
            stepChanged = true;
            movedAny = true;
          }
        }
      }

      // 2. Spawn new tiles at top open entry cells
      for (let c = 0; c < cols; c++) {
        const entryR = topEntryRow[c];
        if (entryR < 0) continue;
        if (!this.isEmptyOpenCell(entryR, c)) continue;

        let newTile: Tile;
        const canSpawnSachet =
          this.sachetsRemainingToSpawn > 0 &&
          sachetCols.includes(c) &&
          this.countSachetsOnBoard() < 2 &&
          this.rng.next() < 0.45;

        if (canSpawnSachet) {
          newTile = this.allocTile('sachet', 0, 'none');
          this.sachetsRemainingToSpawn--;
        } else {
          newTile = this.allocTile('normal', this.randomColor(), 'none');
        }

        this.grid[entryR][c].tile = newTile;
        colSpawnDepth[c]++;
        spawnedIds.add(newTile.id);
        spawnRecords.set(newTile.id, {
          tile: { ...newTile },
          fromR: entryR - colSpawnDepth[c],
          col: c,
        });
        stepChanged = true;
        movedAny = true;
      }

      // 3. Diagonal slide into empty cells whose direct above is blocked by a cutout, crate, or vine
      if (!stepChanged) {
        for (let r = rows - 1; r >= 1; r--) {
          for (let c = 0; c < cols; c++) {
            if (!this.isEmptyOpenCell(r, c)) continue;
            const above = this.grid[r - 1][c];
            const blockedAbove = !above.playable || above.crate > 0 || above.vine;
            if (!blockedAbove) continue;

            const diagDirs = (r + c + step) % 2 === 0 ? [-1, 1] : [1, -1];
            for (const dc of diagDirs) {
              const sc = c + dc;
              if (this.isMovableTileCell(r - 1, sc)) {
                this.grid[r][c].tile = this.grid[r - 1][sc].tile;
                this.grid[r - 1][sc].tile = null;
                stepChanged = true;
                movedAny = true;
                break;
              }
            }
          }
        }
      }

      if (!stepChanged) break;
    }

    if (!movedAny) return null;

    const moves: FallMove[] = [];
    const spawns: SpawnMove[] = [];

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const t = this.grid[r][c].tile;
        if (!t) continue;
        if (spawnedIds.has(t.id)) {
          const rec = spawnRecords.get(t.id)!;
          spawns.push({
            tile: { ...t },
            fromR: rec.fromR,
            toR: r,
            col: c,
          });
        } else {
          const orig = originMap.get(t.id);
          if (orig && (orig.r !== r || orig.c !== c)) {
            moves.push({
              tileId: t.id,
              tile: { ...t },
              fromR: orig.r,
              fromC: orig.c,
              toR: r,
              toC: c,
            });
          }
        }
      }
    }

    if (moves.length === 0 && spawns.length === 0) return null;
    return { type: 'fall', moves, spawns };
  }

  private collectExitedSachets(): BoardEvent | null {
    const positions: Pos[] = [];
    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const cell = this.grid[r][c];
        if (cell.exit && cell.tile && cell.tile.kind === 'sachet') {
          cell.tile = null;
          positions.push({ r, c });
        }
      }
    }
    if (positions.length === 0) return null;
    this.incrementGoal('sachet', undefined, positions.length);
    const scoreDelta = positions.length * 400;
    this.score += scoreDelta;
    return { type: 'sachet_collect', positions, scoreDelta };
  }

  /** Find all valid moves and return the highest-value hint for auto-hint & deadlock detection */
  findBestHint(): HintMove | null {
    const { rows, cols } = this.config;
    let best: HintMove | null = null;

    const checkPair = (a: Pos, b: Pos) => {
      if (!this.canSwapPair(a, b)) return;
      const ca = this.grid[a.r][a.c];
      const cb = this.grid[b.r][b.c];
      const tA = ca.tile!;
      const tB = cb.tile!;

      if (this.isSpecialComboPair(tA, tB)) {
        const score = tA.special === 'rainbow' && tB.special === 'rainbow' ? 200 : 120;
        if (!best || score > best.score) {
          best = { a, b, score, isCombo: true };
        }
        return;
      }

      // Tentatively swap
      ca.tile = tB;
      cb.tile = tA;
      const clusters = this.findMatchClusters();
      ca.tile = tA;
      cb.tile = tB;

      if (clusters.length === 0) {
        // Single special swapped with any adjacent normal fruit is a valid direct trigger
        if (this.isSingleSpecialSwap(tA, tB)) {
          const target = tA.special !== 'none' ? b : a;
          const targetCell = this.grid[target.r][target.c];
          // Score < 30 so hints prefer dual combos and regular matches first,
          // while preventing false deadlocks and guiding special triggers when no match exists
          const score = 18 + (targetCell.ice > 0 ? 3 : 0);
          if (!best || score > best.score) {
            best = { a, b, score, isCombo: false };
          }
        }
        return;
      }

      let score = 0;
      for (const cl of clusters) {
        score += cl.cells.length * 10;
        if (cl.maxH >= 5 || cl.maxV >= 5) score += 80;
        else if (cl.hasH && cl.hasV) score += 55;
        else if (cl.maxH === 4 || cl.maxV === 4) score += 35;
        else if (cl.hasSquare) score += 30;

        // Bonus for clearing ice, vines, or goal colors
        for (const p of cl.cells) {
          const cell = this.grid[p.r][p.c];
          if (cell.ice > 0) score += 16;
          if (cell.vine) score += 20;
          if (this.goals.some((g) => g.type === 'color' && g.color === cl.color && g.current < g.target)) {
            score += 8;
          }
        }
      }

      if (!best || score > best.score) {
        best = { a, b, score, isCombo: false };
      }
    };

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (c + 1 < cols) checkPair({ r, c }, { r, c: c + 1 });
        if (r + 1 < rows) checkPair({ r, c }, { r: r + 1, c });
      }
    }

    return best;
  }

  private reshuffleGridInPlace(recordMoves: boolean): FallMove[] {
    const slots: Pos[] = [];
    const tiles: Tile[] = [];
    const originMap = new Map<number, Pos>();

    for (let r = 0; r < this.config.rows; r++) {
      for (let c = 0; c < this.config.cols; c++) {
        const cell = this.grid[r][c];
        if (cell.playable && cell.crate === 0 && !cell.vine && cell.tile && cell.tile.kind === 'normal') {
          slots.push({ r, c });
          tiles.push(cell.tile);
          originMap.set(cell.tile.id, { r, c });
        }
      }
    }

    if (slots.length < 3) return [];

    // Try up to 40 shuffles preserving exact tiles (including specials!) until no pre-match & >=1 valid move
    let solved = false;
    for (let attempt = 0; attempt < 40; attempt++) {
      this.rng.shuffle(tiles);
      for (let i = 0; i < slots.length; i++) {
        const p = slots[i];
        this.grid[p.r][p.c].tile = tiles[i];
      }
      if (this.findMatchClusters().length === 0 && this.findBestHint() !== null) {
        solved = true;
        break;
      }
    }

    // Fallback: recolor plain normal tiles cleanly while guaranteeing a playable move
    if (!solved) {
      for (const p of slots) {
        const t = this.grid[p.r][p.c].tile;
        if (t && t.special === 'none') {
          this.grid[p.r][p.c].tile = null;
        }
      }
      this.fillWithoutInitialMatches(this.grid);

      // Force a guaranteed valid move if somehow still deadlocked
      if (!this.findBestHint()) {
        this.forceGuaranteedMove(slots);
      }
    }

    if (!recordMoves) return [];

    const moves: FallMove[] = [];
    for (const p of slots) {
      const t = this.grid[p.r][p.c].tile;
      if (!t) continue;
      const orig = originMap.get(t.id);
      if (orig && (orig.r !== p.r || orig.c !== p.c)) {
        moves.push({
          tileId: t.id,
          tile: { ...t },
          fromR: orig.r,
          fromC: orig.c,
          toR: p.r,
          toC: p.c,
        });
      }
    }
    return moves;
  }

  private forceGuaranteedMove(slots: Pos[]): void {
    // Look for an L-shape of 3 open normal slots (r,c), (r,c+1), (r+1,c+2) or similar to plant a valid 1-swap match
    for (const p of slots) {
      const candidates: Array<[Pos, Pos, Pos, Pos]> = [
        [p, { r: p.r, c: p.c + 1 }, { r: p.r + 1, c: p.c + 2 }, { r: p.r, c: p.c + 2 }],
        [p, { r: p.r + 1, c: p.c }, { r: p.r + 2, c: p.c + 1 }, { r: p.r + 2, c: p.c }],
      ];
      for (const [p1, p2, p3, swapTarget] of candidates) {
        if (
          [p1, p2, p3, swapTarget].every(
            (q) =>
              this.inBounds(q.r, q.c) &&
              this.grid[q.r][q.c].playable &&
              this.grid[q.r][q.c].crate === 0 &&
              !this.grid[q.r][q.c].vine &&
              this.grid[q.r][q.c].tile?.kind === 'normal' &&
              this.grid[q.r][q.c].tile?.special === 'none',
          )
        ) {
          const color = this.grid[p1.r][p1.c].tile!.color;
          this.grid[p2.r][p2.c].tile!.color = color;
          this.grid[p3.r][p3.c].tile!.color = color;
          const altColor = ((color + 1) % this.config.colorCount) as TileColor;
          this.grid[swapTarget.r][swapTarget.c].tile!.color = altColor;
          if (this.findMatchClusters().length === 0 && this.findBestHint()) {
            return;
          }
        }
      }
    }
  }
}
