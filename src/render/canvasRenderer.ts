import { MatchBoard } from '../sim/board.ts';
import { TILE_METAS } from '../sim/types.ts';
import type {
  BoardEvent,
  Cell,
  ComboFxType,
  HintMove,
  Pos,
  SeekerFlight,
  Tile,
  TileColor,
} from '../sim/types.ts';
import { getFruitSpriteKey, getTileSprite, preloadTileSprites } from './tileSprites.ts';

interface VisualTile {
  tile: Tile;
  x: number;
  y: number;
  fromX: number;
  fromY: number;
  toX: number;
  toY: number;
  scale: number;
  alpha: number;
  startTime: number;
  duration: number;
}

interface Particle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  color: string;
  alpha: number;
  life: number;
  maxLife: number;
  shape: 'circle' | 'shard' | 'star';
}

interface BeamFx {
  fx: ComboFxType;
  origin: Pos;
  partner?: Pos;
  targets: Pos[];
  color?: TileColor;
  flights?: SeekerFlight[];
  startTime: number;
  duration: number;
}

interface FloatingText {
  text: string;
  x: number;
  y: number;
  color: string;
  startTime: number;
  duration: number;
  big: boolean;
}

function easeOutCubic(t: number): number {
  return 1 - Math.pow(1 - t, 3);
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
}

function clamp01(t: number): number {
  return Math.max(0, Math.min(1, t));
}

export class BoardRenderer {
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private board: MatchBoard;

  // Layout metrics (in CSS pixels)
  private width = 560;
  private height = 560;
  private padX = 20;
  private padY = 20;
  private cellSize = 64;

  // Interaction visual state
  selectedPos: Pos | null = null;
  hoverPos: Pos | null = null;
  hintMove: HintMove | null = null;
  hammerMode = false;

  // Animation state
  private animating = false;
  private rafId = 0;
  private now = 0;
  private displayGrid: Cell[][] = [];
  private activeSwap: {
    from: Pos;
    to: Pos;
    valid: boolean;
    tileA: Tile | null;
    tileB: Tile | null;
    startTime: number;
    duration: number;
  } | null = null;
  private fallingTiles: VisualTile[] = [];
  private poppingTiles: Array<{ tile: Tile; r: number; c: number; startTime: number; duration: number }> = [];
  private beams: BeamFx[] = [];
  private particles: Particle[] = [];
  private floatingTexts: FloatingText[] = [];
  private shakeUntil = 0;
  private shakeIntensity = 0;
  private comboGlowUntil = 0;
  private comboGlowStrength = 0;
  private skipPlayback = false;
  private sleepResolver: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, board: MatchBoard) {
    this.canvas = canvas;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('Canvas 2D context unavailable');
    this.ctx = ctx;
    this.board = board;
    preloadTileSprites();
    this.syncDisplayGridFromBoard();
    this.resize();
    this.startLoop();
  }

  setBoard(board: MatchBoard): void {
    this.board = board;
    this.selectedPos = null;
    this.hintMove = null;
    this.activeSwap = null;
    this.fallingTiles = [];
    this.poppingTiles = [];
    this.beams = [];
    this.particles = [];
    this.floatingTexts = [];
    this.comboGlowUntil = 0;
    this.comboGlowStrength = 0;
    this.skipPlayback = false;
    this.animating = false;
    this.syncDisplayGridFromBoard();
  }

  requestSkipPlayback(): void {
    this.skipPlayback = true;
    if (this.sleepResolver) {
      const resolve = this.sleepResolver;
      this.sleepResolver = null;
      resolve();
    }
  }

  isAnimating(): boolean {
    return this.animating;
  }

  syncDisplayGridFromBoard(): void {
    this.displayGrid = this.board.grid.map((row) =>
      row.map((cell) => ({
        ...cell,
        tile: cell.tile ? { ...cell.tile } : null,
      })),
    );
  }

  resize(): void {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const rect = parent.getBoundingClientRect();
    const size = Math.max(240, Math.floor(Math.min(rect.width, rect.height)));
    const dpr = Math.min(3, window.devicePixelRatio || 1);

    this.width = size;
    this.height = size;
    this.canvas.style.width = `${size}px`;
    this.canvas.style.height = `${size}px`;
    this.canvas.width = Math.round(size * dpr);
    this.canvas.height = Math.round(size * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    const compact = size < 430;
    const extraBottom = this.board.config.sachetCount > 0 ? (compact ? 14 : 22) : compact ? 6 : 10;
    const pad = compact ? 8 : Math.round(size * 0.036);
    const usableW = size - pad * 2;
    const usableH = size - pad * 2 - extraBottom;
    this.cellSize = Math.floor(Math.min(usableW / this.board.config.cols, usableH / this.board.config.rows));
    const boardW = this.cellSize * this.board.config.cols;
    const boardH = this.cellSize * this.board.config.rows;
    this.padX = Math.floor((size - boardW) / 2);
    this.padY = Math.floor((size - extraBottom - boardH) / 2) + (compact ? 2 : 4);
    if (this.displayGrid.length > 0) {
      this.render(this.now || performance.now());
    }
  }

  clientToCell(clientX: number, clientY: number): Pos | null {
    const rect = this.canvas.getBoundingClientRect();
    const x = clientX - rect.left;
    const y = clientY - rect.top;
    const c = Math.floor((x - this.padX) / this.cellSize);
    const r = Math.floor((y - this.padY) / this.cellSize);
    if (r < 0 || r >= this.board.config.rows || c < 0 || c >= this.board.config.cols) {
      return null;
    }
    if (!this.board.grid[r][c].playable) return null;
    return { r, c };
  }

  cellCenter(r: number, c: number): { x: number; y: number } {
    return {
      x: this.padX + (c + 0.5) * this.cellSize,
      y: this.padY + (r + 0.5) * this.cellSize,
    };
  }

  /** Play back an ordered list of simulation events smoothly */
  async playEvents(
    events: BoardEvent[],
    callbacks: {
      onSound: (ev: BoardEvent) => void;
      onStepUpdate: (ev?: BoardEvent) => void;
      onBanner?: (text: string) => void;
    },
  ): Promise<void> {
    if (events.length === 0) {
      this.syncDisplayGridFromBoard();
      callbacks.onStepUpdate();
      return;
    }

    this.animating = true;
    this.skipPlayback = false;

    for (const ev of events) {
      if (this.skipPlayback) break;
      const start = performance.now();
      callbacks.onSound(ev);

      if (ev.type === 'swap') {
        const cellA = this.displayGrid[ev.from.r][ev.from.c];
        const cellB = this.displayGrid[ev.to.r][ev.to.c];
        const tileA = cellA.tile;
        const tileB = cellB.tile;
        const duration = ev.valid ? 165 : 240;

        this.activeSwap = {
          from: ev.from,
          to: ev.to,
          valid: ev.valid,
          tileA,
          tileB,
          startTime: start,
          duration,
        };
        await this.sleep(duration);
        this.activeSwap = null;

        if (ev.valid) {
          cellA.tile = tileB;
          cellB.tile = tileA;
        }
      } else if (ev.type === 'combo_fx') {
        const isSeekerFlight = Boolean(ev.flights && ev.flights.length > 0);
        const isBig =
          ev.fx === 'rainbow_rainbow' ||
          ev.fx === 'rainbow_striped' ||
          ev.fx === 'rainbow_bomb' ||
          ev.fx === 'rainbow_seeker' ||
          ev.fx === 'mega_bomb' ||
          ev.fx === 'giant_cross';
        const duration = isBig ? 420 : isSeekerFlight ? 380 : 260;

        if (ev.converted) {
          for (const item of ev.converted) {
            const cell = this.displayGrid[item.pos.r][item.pos.c];
            if (cell.tile) cell.tile.special = item.special;
          }
        }

        this.beams.push({
          fx: ev.fx,
          origin: ev.origin,
          partner: ev.partner,
          targets: ev.targets,
          color: ev.color,
          flights: ev.flights,
          startTime: start,
          duration,
        });

        if (isBig || ev.fx === 'bomb' || ev.fx === 'bomb_pulse2' || ev.fx === 'cross') {
          this.triggerShake(isBig ? 7 : 4, isBig ? 280 : 160);
        }
        if (isBig || isSeekerFlight) {
          this.triggerComboGlow(isBig ? 0.95 : 0.72, 1050);
        }

        if (ev.label) {
          const pt = this.cellCenter(ev.origin.r, ev.origin.c);
          this.floatingTexts.push({
            text: ev.label,
            x: Math.max(125, Math.min(this.width - 125, pt.x)),
            y: Math.max(72, pt.y - 12),
            color: '#A63222',
            startTime: start,
            duration: 1180,
            big: true,
          });
        }

        await this.sleep(isBig ? 300 : isSeekerFlight ? 290 : 155);
      } else if (ev.type === 'win_bonus_convert') {
        const cell = this.displayGrid[ev.pos.r][ev.pos.c];
        if (cell.tile) {
          cell.tile.special = ev.special;
        }
        this.spawnStarBurst(ev.pos.r, ev.pos.c);
        this.triggerComboGlow(0.85, 900);
        const pt = this.cellCenter(ev.pos.r, ev.pos.c);
        this.floatingTexts.push({
          text: `+${ev.scoreDelta}`,
          x: pt.x,
          y: pt.y - 6,
          color: '#B86E0B',
          startTime: start,
          duration: 720,
          big: false,
        });
        callbacks.onStepUpdate(ev);
        await this.sleep(125);
      } else if (ev.type === 'clear') {
        const duration = 190;

        for (const hit of ev.obstacleHits) {
          const cell = this.displayGrid[hit.r][hit.c];
          if (hit.kind === 'ice') cell.ice = hit.remaining as 0 | 1 | 2;
          if (hit.kind === 'crate') cell.crate = hit.remaining as 0 | 1 | 2;
          if (hit.kind === 'vine') cell.vine = hit.remaining > 0;
          this.spawnObstacleParticles(hit.r, hit.c, hit.kind);
        }

        for (const p of ev.popped) {
          this.displayGrid[p.r][p.c].tile = null;
          this.poppingTiles.push({ tile: p.tile, r: p.r, c: p.c, startTime: start, duration });
          this.spawnTileParticles(p.r, p.c, p.tile);
        }

        for (const sp of ev.specialsSpawned) {
          this.displayGrid[sp.r][sp.c].tile = { ...sp.tile };
          this.spawnStarBurst(sp.r, sp.c);
        }

        // Elegant ink-gold combo callouts & soft tea-gold frame shimmer
        if (ev.popped.length > 0) {
          const mid = ev.popped[Math.floor(ev.popped.length / 2)];
          const pt = this.cellCenter(mid.r, mid.c);
          if (ev.chain >= 2) {
            const label =
              ev.chain === 2
                ? '连消 ×2 · 妙手'
                : ev.chain === 3
                  ? '连消 ×3 · 清欢'
                  : ev.chain === 4
                    ? '连消 ×4 · 惊鸿'
                    : `连消 ×${ev.chain} · 满庭芳`;
            this.triggerComboGlow(Math.min(1, 0.5 + (ev.chain - 1) * 0.18), 1100);
            this.floatingTexts.push({
              text: label,
              x: Math.max(115, Math.min(this.width - 115, this.width * 0.5)),
              y: Math.max(82, Math.min(this.height - 82, pt.y - 12)),
              color: ev.chain >= 4 ? '#A83220' : ev.chain === 3 ? '#B4620B' : '#1B6E54',
              startTime: start,
              duration: 1080,
              big: true,
            });
          } else if (ev.scoreDelta > 0) {
            this.floatingTexts.push({
              text: `+${ev.scoreDelta}`,
              x: pt.x,
              y: pt.y,
              color: '#8D5A12',
              startTime: start,
              duration: 750,
              big: false,
            });
          }
        }

        callbacks.onStepUpdate(ev);
        await this.sleep(duration);
      } else if (ev.type === 'hammer') {
        const duration = 220;
        for (const hit of ev.obstacleHits) {
          const cell = this.displayGrid[hit.r][hit.c];
          if (hit.kind === 'ice') cell.ice = hit.remaining as 0 | 1 | 2;
          if (hit.kind === 'crate') cell.crate = hit.remaining as 0 | 1 | 2;
          if (hit.kind === 'vine') cell.vine = hit.remaining > 0;
          this.spawnObstacleParticles(hit.r, hit.c, hit.kind);
        }
        for (const p of ev.popped) {
          this.displayGrid[p.r][p.c].tile = null;
          this.poppingTiles.push({ tile: p.tile, r: p.r, c: p.c, startTime: start, duration });
          this.spawnTileParticles(p.r, p.c, p.tile);
        }
        this.triggerShake(4, 150);
        this.spawnStarBurst(ev.pos.r, ev.pos.c);
        callbacks.onStepUpdate(ev);
        await this.sleep(duration);
      } else if (ev.type === 'sachet_collect') {
        for (const p of ev.positions) {
          this.displayGrid[p.r][p.c].tile = null;
          this.spawnStarBurst(p.r, p.c);
          const pt = this.cellCenter(p.r, p.c);
          this.floatingTexts.push({
            text: '香囊入袋！+400',
            x: Math.max(96, Math.min(this.width - 96, pt.x)),
            y: pt.y - 10,
            color: '#B86E0B',
            startTime: start,
            duration: 1050,
            big: true,
          });
        }
        callbacks.onStepUpdate(ev);
        await this.sleep(240);
      } else if (ev.type === 'fall') {
        const duration = 210;
        const movingVisuals: VisualTile[] = [];
        const clearedOrigins = new Set<string>();

        for (const m of ev.moves) {
          clearedOrigins.add(`${m.fromR},${m.fromC}`);
        }
        for (const key of clearedOrigins) {
          const [r, c] = key.split(',').map(Number);
          this.displayGrid[r][c].tile = null;
        }
        for (const m of ev.moves) {
          this.displayGrid[m.toR][m.toC].tile = null;
          const fromPt = this.cellCenter(m.fromR, m.fromC);
          const toPt = this.cellCenter(m.toR, m.toC);
          movingVisuals.push({
            tile: { ...m.tile },
            x: fromPt.x,
            y: fromPt.y,
            fromX: fromPt.x,
            fromY: fromPt.y,
            toX: toPt.x,
            toY: toPt.y,
            scale: 1,
            alpha: 1,
            startTime: start,
            duration: duration + Math.min(80, Math.abs(m.toR - m.fromR) * 18),
          });
        }
        for (const s of ev.spawns) {
          this.displayGrid[s.toR][s.col].tile = null;
          const fromPt = this.cellCenter(s.fromR, s.col);
          const toPt = this.cellCenter(s.toR, s.col);
          movingVisuals.push({
            tile: { ...s.tile },
            x: fromPt.x,
            y: fromPt.y,
            fromX: fromPt.x,
            fromY: fromPt.y,
            toX: toPt.x,
            toY: toPt.y,
            scale: 1,
            alpha: 1,
            startTime: start,
            duration: duration + Math.min(90, Math.abs(s.toR - s.fromR) * 18),
          });
        }

        this.fallingTiles = movingVisuals;
        const maxDur = movingVisuals.reduce((acc, v) => Math.max(acc, v.duration), duration);
        await this.sleep(maxDur);
        this.fallingTiles = [];

        for (const m of ev.moves) {
          this.displayGrid[m.toR][m.toC].tile = { ...m.tile };
        }
        for (const s of ev.spawns) {
          this.displayGrid[s.toR][s.col].tile = { ...s.tile };
        }
      } else if (ev.type === 'shuffle') {
        if (callbacks.onBanner) {
          callbacks.onBanner(ev.auto ? '棋盘无路可走，已自动为您洗牌 ✨' : '已为您重新排列棋盘 ✨');
        }
        const duration = 340;
        const movingVisuals: VisualTile[] = [];
        for (const m of ev.moves) {
          this.displayGrid[m.fromR][m.fromC].tile = null;
        }
        for (const m of ev.moves) {
          this.displayGrid[m.toR][m.toC].tile = null;
          const fromPt = this.cellCenter(m.fromR, m.fromC);
          const toPt = this.cellCenter(m.toR, m.toC);
          movingVisuals.push({
            tile: { ...m.tile },
            x: fromPt.x,
            y: fromPt.y,
            fromX: fromPt.x,
            fromY: fromPt.y,
            toX: toPt.x,
            toY: toPt.y,
            scale: 1,
            alpha: 1,
            startTime: start,
            duration,
          });
        }
        this.fallingTiles = movingVisuals;
        await this.sleep(duration);
        this.fallingTiles = [];
        this.syncDisplayGridFromBoard();
      }
    }

    this.syncDisplayGridFromBoard();
    callbacks.onStepUpdate();
    this.skipPlayback = false;
    this.animating = false;
  }

  private sleep(ms: number): Promise<void> {
    if (this.skipPlayback) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        if (this.sleepResolver === done) this.sleepResolver = null;
        resolve();
      };
      this.sleepResolver = done;
      window.setTimeout(done, ms);
    });
  }

  private triggerComboGlow(strength: number, durationMs: number): void {
    this.comboGlowStrength = Math.max(this.comboGlowStrength, strength);
    this.comboGlowUntil = Math.max(this.comboGlowUntil, performance.now() + durationMs);
  }

  private triggerShake(intensity: number, durationMs: number): void {
    this.shakeIntensity = Math.max(this.shakeIntensity, intensity);
    this.shakeUntil = Math.max(this.shakeUntil, performance.now() + durationMs);
  }

  private spawnTileParticles(r: number, c: number, tile: Tile): void {
    const pt = this.cellCenter(r, c);
    const meta = TILE_METAS[tile.color];
    const colors = tile.special === 'rainbow' ? ['#F43F5E', '#F59E0B', '#10B981', '#8B5CF6'] : [meta.primary, meta.secondary, '#FFF9E8'];
    for (let i = 0; i < 8; i++) {
      const ang = (Math.PI * 2 * i) / 8 + Math.random() * 0.4;
      const speed = 1.6 + Math.random() * 3.1;
      this.particles.push({
        x: pt.x,
        y: pt.y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 0.8,
        size: 4 + Math.random() * 4.5,
        color: colors[i % colors.length],
        alpha: 1,
        life: 0,
        maxLife: 340 + Math.random() * 200,
        shape: i % 3 === 0 ? 'star' : 'circle',
      });
    }
  }

  private spawnObstacleParticles(r: number, c: number, kind: 'ice' | 'crate' | 'vine'): void {
    const pt = this.cellCenter(r, c);
    const palette =
      kind === 'ice'
        ? ['#E0F7FF', '#93D5F0', '#FFFFFF']
        : kind === 'crate'
          ? ['#C98A4B', '#9D622A', '#E7BC83']
          : ['#489842', '#7ED26A', '#2D632A'];
    for (let i = 0; i < 9; i++) {
      const ang = Math.random() * Math.PI * 2;
      const speed = 1.8 + Math.random() * 3.2;
      this.particles.push({
        x: pt.x,
        y: pt.y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed - 1.1,
        size: 4.5 + Math.random() * 4.5,
        color: palette[i % palette.length],
        alpha: 1,
        life: 0,
        maxLife: 380 + Math.random() * 180,
        shape: 'shard',
      });
    }
  }

  private spawnStarBurst(r: number, c: number): void {
    const pt = this.cellCenter(r, c);
    for (let i = 0; i < 12; i++) {
      const ang = (Math.PI * 2 * i) / 12;
      const speed = 2.0 + Math.random() * 2.8;
      this.particles.push({
        x: pt.x,
        y: pt.y,
        vx: Math.cos(ang) * speed,
        vy: Math.sin(ang) * speed,
        size: 5 + Math.random() * 3.5,
        color: i % 2 === 0 ? '#FFD15C' : '#FFF7D6',
        alpha: 1,
        life: 0,
        maxLife: 450,
        shape: 'star',
      });
    }
  }

  private startLoop(): void {
    let last = performance.now();
    const tick = (t: number) => {
      const dt = Math.min(40, t - last);
      last = t;
      this.now = t;
      this.updateParticles(dt);
      this.render(t);
      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  destroy(): void {
    window.cancelAnimationFrame(this.rafId);
  }

  private updateParticles(dt: number): void {
    const factor = dt / 16.67;
    for (let i = this.particles.length - 1; i >= 0; i--) {
      const p = this.particles[i];
      p.life += dt;
      if (p.life >= p.maxLife) {
        this.particles.splice(i, 1);
        continue;
      }
      p.x += p.vx * factor;
      p.y += p.vy * factor;
      p.vy += 0.12 * factor;
      p.alpha = 1 - p.life / p.maxLife;
    }

    this.poppingTiles = this.poppingTiles.filter((pt) => this.now - pt.startTime < pt.duration);
    this.beams = this.beams.filter((b) => this.now - b.startTime < b.duration);
    this.floatingTexts = this.floatingTexts.filter((f) => this.now - f.startTime < f.duration);
  }

  private render(t: number): void {
    const ctx = this.ctx;
    ctx.clearRect(0, 0, this.width, this.height);

    ctx.save();
    if (t < this.shakeUntil) {
      const decay = (this.shakeUntil - t) / 280;
      const mag = this.shakeIntensity * clamp01(decay);
      ctx.translate((Math.random() - 0.5) * 2 * mag, (Math.random() - 0.5) * 2 * mag);
    }

    this.drawBoardBackdrop(ctx, t);
    this.drawCellsAndObstacles(ctx);
    this.drawTiles(ctx, t);
    this.drawCellOverlays(ctx, t);
    this.drawSelectionAndHint(ctx, t);
    this.drawBeams(ctx, t);
    this.drawParticles(ctx);
    this.drawFloatingTexts(ctx, t);

    ctx.restore();
  }

  private drawBoardBackdrop(ctx: CanvasRenderingContext2D, t: number): void {
    const { rows, cols } = this.board.config;
    const cs = this.cellSize;
    const hasExit = this.board.config.sachetCount > 0;

    // Multi-layer Tea-Wood & Celadon Porcelain Frame
    const compact = this.width < 430;
    const framePad = compact ? 6 : 11;
    const exitTray = hasExit ? (compact ? 13 : 16) : 0;
    const fx = this.padX - framePad;
    const fy = this.padY - framePad;
    const fw = cols * cs + framePad * 2;
    const fh = rows * cs + framePad * 2 + exitTray;

    ctx.save();

    // Soft tabletop drop shadow + combo tea-gold outer shimmer
    const glowRemain = t < this.comboGlowUntil ? clamp01((this.comboGlowUntil - t) / 1000) : 0;
    if (glowRemain > 0) {
      const pulse = 0.72 + 0.28 * Math.sin(t * 0.014);
      ctx.shadowColor = `rgba(224, 158, 40, ${0.52 * glowRemain * this.comboGlowStrength * pulse})`;
      ctx.shadowBlur = 18;
      ctx.shadowOffsetY = 0;
    } else {
      ctx.shadowColor = 'rgba(72, 52, 24, 0.14)';
      ctx.shadowBlur = 14;
      ctx.shadowOffsetY = 5;
    }

    // Outer warm tea-wood lacquer bezel
    const outerGrad = ctx.createLinearGradient(fx, fy, fx, fy + fh);
    outerGrad.addColorStop(0, '#EFE6D2');
    outerGrad.addColorStop(0.5, '#E7DBC1');
    outerGrad.addColorStop(1, '#DCCCA9');
    ctx.fillStyle = outerGrad;
    ctx.strokeStyle = glowRemain > 0 ? '#D49428' : '#BBA57D';
    ctx.lineWidth = glowRemain > 0 ? 2.8 : 2.2;
    this.roundRect(ctx, fx, fy, fw, fh, 19);
    ctx.fill();
    ctx.stroke();

    // Reset shadow for crisp interior layers
    ctx.shadowColor = 'transparent';
    ctx.shadowBlur = 0;
    ctx.shadowOffsetY = 0;

    // Top ivory highlight rim
    ctx.strokeStyle = 'rgba(255, 253, 246, 0.72)';
    ctx.lineWidth = 1.4;
    this.roundRect(ctx, fx + 2, fy + 2, fw - 4, fh - 4, 17);
    ctx.stroke();

    // Inner recessed porcelain tray groove + celadon hairline
    ctx.fillStyle = '#E1D6BE';
    this.roundRect(ctx, fx + 5, fy + 5, fw - 10, fh - 10, 14);
    ctx.fill();
    ctx.strokeStyle =
      glowRemain > 0
        ? `rgba(222, 154, 34, ${0.32 + 0.45 * glowRemain})`
        : 'rgba(38, 122, 98, 0.26)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Four delicate corner filigree accents (subtle tea-gold回纹/petal dots)
    if (!compact) {
      const inset = 9;
      const corners: Array<[number, number, number, number]> = [
        [fx + inset, fy + inset, 1, 1],
        [fx + fw - inset, fy + inset, -1, 1],
        [fx + inset, fy + fh - inset, 1, -1],
        [fx + fw - inset, fy + fh - inset, -1, -1],
      ];
      ctx.strokeStyle = 'rgba(158, 122, 68, 0.42)';
      ctx.lineWidth = 1.5;
      ctx.lineCap = 'round';
      for (const [cx, cy, sx, sy] of corners) {
        ctx.beginPath();
        ctx.moveTo(cx, cy + sy * 7);
        ctx.lineTo(cx, cy);
        ctx.lineTo(cx + sx * 7, cy);
        ctx.stroke();
      }
    }

    // Draw exit chevrons cleanly INSIDE the lower exit tray under sachet exit columns
    const pulse = 0.5 + 0.5 * Math.sin(t * 0.005);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!this.displayGrid[r]?.[c]?.exit) continue;
        const cx = this.padX + (c + 0.5) * cs;
        const cy = this.padY + (r + 1) * cs + 9 + pulse * 2.5;
        ctx.fillStyle = `rgba(196, 124, 10, ${0.78 + pulse * 0.22})`;
        ctx.beginPath();
        ctx.moveTo(cx - 8, cy - 4.5);
        ctx.lineTo(cx + 8, cy - 4.5);
        ctx.lineTo(cx, cy + 5.5);
        ctx.closePath();
        ctx.fill();
      }
    }
    ctx.restore();
  }

  private drawCellsAndObstacles(ctx: CanvasRenderingContext2D): void {
    const { rows, cols } = this.board.config;
    const cs = this.cellSize;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = this.displayGrid[r][c];
        if (!cell.playable) continue;

        const x = this.padX + c * cs;
        const y = this.padY + r * cs;

        // Warm ivory & porcelain-cream alternating cells so hand-painted fruits pop clearly
        ctx.fillStyle = (r + c) % 2 === 0 ? '#FFFDF8' : '#F3ECDC';
        this.roundRect(ctx, x + 1.5, y + 1.5, cs - 3, cs - 3, 9);
        ctx.fill();

        // Delicate recessed cell hairline
        ctx.strokeStyle = 'rgba(186, 168, 134, 0.26)';
        ctx.lineWidth = 1;
        ctx.stroke();

        // Exit cell warm golden bottom border
        if (cell.exit) {
          ctx.strokeStyle = 'rgba(214, 152, 26, 0.72)';
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(x + 8, y + cs - 3);
          ctx.lineTo(x + cs - 8, y + cs - 3);
          ctx.stroke();
        }

        // Subtle icy bed tint underneath tile (hand-painted crystal frost overlay renders above tile)
        if (cell.ice === 1 || cell.ice === 2) {
          this.drawIceCellBed(ctx, x + 2, y + 2, cs - 4, cell.ice);
        }

        // Wooden Crate blocker (occupies cell)
        if (cell.crate === 1 || cell.crate === 2) {
          this.drawCrateCell(ctx, x + 2, y + 2, cs - 4, cell.crate);
        }
      }
    }
  }

  private drawIceCellBed(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, layers: 1 | 2): void {
    ctx.save();
    ctx.fillStyle = layers === 2 ? 'rgba(176, 224, 246, 0.44)' : 'rgba(206, 238, 252, 0.26)';
    this.roundRect(ctx, x, y, s, s, 9);
    ctx.fill();
    ctx.restore();
  }

  private drawCellOverlays(ctx: CanvasRenderingContext2D, t: number): void {
    const { rows, cols } = this.board.config;
    const cs = this.cellSize;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = this.displayGrid[r][c];
        if (!cell.playable) continue;

        if (cell.ice === 1 || cell.ice === 2) {
          const x = this.padX + c * cs;
          const y = this.padY + r * cs;
          this.drawIceCell(ctx, x + 1, y + 1, cs - 2, cell.ice, t);
        }

        if (cell.vine) {
          const pt = this.cellCenter(r, c);
          this.drawVineOverlay(ctx, pt.x, pt.y, cs);
        }
      }
    }
  }

  private drawIceCell(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, layers: 1 | 2, t: number): void {
    const sprite = getTileSprite(layers === 2 ? 'ice_2' : 'ice_1');
    if (sprite) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, x, y, s, s);

      // Gentle frost-glint rim highlight on 2-layer thick ice for instant elder-friendly distinction
      if (layers === 2) {
        const shimmer = 0.22 + 0.16 * Math.sin(t * 0.0035 + x * 0.04 + y * 0.04);
        ctx.strokeStyle = `rgba(255, 255, 255, ${shimmer + 0.35})`;
        ctx.lineWidth = 1.6;
        this.roundRect(ctx, x + 2.5, y + 2.5, s - 5, s - 5, 9);
        ctx.stroke();

        // Compact crystal pip badge on top-right corner for unmistakable 2-layer readout
        ctx.fillStyle = '#FFFFFF';
        ctx.strokeStyle = '#3C8CB8';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.arc(x + s - 8.5, y + 8.5, 4.2, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
      return;
    }

    // Fallback procedural ice while PNG is loading
    ctx.save();
    const grad = ctx.createLinearGradient(x, y, x + s, y + s);
    if (layers === 2) {
      grad.addColorStop(0, 'rgba(212, 242, 255, 0.56)');
      grad.addColorStop(1, 'rgba(118, 190, 230, 0.48)');
    } else {
      grad.addColorStop(0, 'rgba(220, 246, 255, 0.36)');
      grad.addColorStop(1, 'rgba(164, 217, 242, 0.30)');
    }
    ctx.fillStyle = grad;
    this.roundRect(ctx, x, y, s, s, 9);
    ctx.fill();

    ctx.strokeStyle = layers === 2 ? '#3F8DB8' : '#74B8DC';
    ctx.lineWidth = layers === 2 ? 2.4 : 1.5;
    ctx.stroke();
    ctx.restore();
  }

  private drawCrateCell(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, hp: 1 | 2): void {
    const sprite = getTileSprite(hp === 2 ? 'crate_2' : 'crate_1');
    if (sprite) {
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, x, y, s, s);
      ctx.restore();
      return;
    }

    // Fallback procedural crate while PNG is loading
    ctx.save();
    // Base wooden crate
    ctx.fillStyle = hp === 2 ? '#C8894B' : '#B7783C';
    ctx.strokeStyle = '#734217';
    ctx.lineWidth = 2.2;
    this.roundRect(ctx, x, y, s, s, 8);
    ctx.fill();
    ctx.stroke();

    // Inner recessed wood planks
    ctx.fillStyle = hp === 2 ? '#DC9F62' : '#C98A4E';
    this.roundRect(ctx, x + 5, y + 5, s - 10, s - 10, 4);
    ctx.fill();

    // Cross slats
    ctx.strokeStyle = '#8A5220';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(x + 5, y + s * 0.5);
    ctx.lineTo(x + s - 5, y + s * 0.5);
    ctx.moveTo(x + s * 0.5, y + 5);
    ctx.lineTo(x + s * 0.5, y + s - 5);
    ctx.stroke();

    // Diagonal bamboo brace or crack for 1-HP damaged crate
    if (hp === 2) {
      ctx.strokeStyle = '#F2CA96';
      ctx.lineWidth = 1.5;
      this.roundRect(ctx, x + 4, y + 4, s - 8, s - 8, 5);
      ctx.stroke();
    } else {
      ctx.strokeStyle = '#3D1E07';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(x + s * 0.22, y + s * 0.18);
      ctx.lineTo(x + s * 0.48, y + s * 0.45);
      ctx.lineTo(x + s * 0.38, y + s * 0.62);
      ctx.lineTo(x + s * 0.78, y + s * 0.82);
      ctx.stroke();
    }
    ctx.restore();
  }

  private drawTiles(ctx: CanvasRenderingContext2D, t: number): void {
    const { rows, cols } = this.board.config;

    // 1. Static tiles on displayGrid
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const cell = this.displayGrid[r][c];
        if (!cell.playable || !cell.tile) continue;

        if (
          this.activeSwap &&
          ((this.activeSwap.from.r === r && this.activeSwap.from.c === c) ||
            (this.activeSwap.to.r === r && this.activeSwap.to.c === c))
        ) {
          continue;
        }

        const pt = this.cellCenter(r, c);
        let scale = 1;
        if (this.selectedPos && this.selectedPos.r === r && this.selectedPos.c === c) {
          scale = 1.09 + 0.03 * Math.sin(t * 0.01);
        } else if (
          this.hintMove &&
          ((this.hintMove.a.r === r && this.hintMove.a.c === c) ||
            (this.hintMove.b.r === r && this.hintMove.b.c === c))
        ) {
          scale = 1.0 + 0.07 * Math.sin(t * 0.008);
        }

        this.drawTileAt(ctx, cell.tile, pt.x, pt.y, scale, 1, t);
      }
    }

    // 2. Active swap tiles
    if (this.activeSwap) {
      const sw = this.activeSwap;
      const pRaw = clamp01((t - sw.startTime) / sw.duration);
      const p = sw.valid ? easeOutCubic(pRaw) : Math.sin(pRaw * Math.PI) * 0.45;
      const aPt = this.cellCenter(sw.from.r, sw.from.c);
      const bPt = this.cellCenter(sw.to.r, sw.to.c);

      if (sw.tileB) {
        this.drawTileAt(
          ctx,
          sw.tileB,
          bPt.x + (aPt.x - bPt.x) * p,
          bPt.y + (aPt.y - bPt.y) * p,
          1.02,
          1,
          t,
        );
      }
      if (sw.tileA) {
        this.drawTileAt(
          ctx,
          sw.tileA,
          aPt.x + (bPt.x - aPt.x) * p,
          aPt.y + (bPt.y - aPt.y) * p,
          1.06,
          1,
          t,
        );
      }
    }

    // 3. Falling / shuffling tiles (clipped cleanly to board frame!)
    if (this.fallingTiles.length > 0) {
      ctx.save();
      this.roundRect(
        ctx,
        this.padX - 4,
        this.padY - 4,
        this.board.config.cols * this.cellSize + 8,
        this.board.config.rows * this.cellSize + 8,
        12,
      );
      ctx.clip();

      for (const ft of this.fallingTiles) {
        const p = clamp01((t - ft.startTime) / ft.duration);
        const eased = easeOutBack(p);
        const clampedEase = p < 0.85 ? easeOutCubic(p) : Math.min(1.03, eased);
        const x = ft.fromX + (ft.toX - ft.fromX) * clampedEase;
        const y = ft.fromY + (ft.toY - ft.fromY) * clampedEase;
        this.drawTileAt(ctx, ft.tile, x, y, 1, 1, t);
      }
      ctx.restore();
    }

    // 4. Popping tiles
    for (const pt of this.poppingTiles) {
      const p = clamp01((t - pt.startTime) / pt.duration);
      const pos = this.cellCenter(pt.r, pt.c);
      const scale = p < 0.35 ? 1 + p * 0.65 : Math.max(0.01, 1.22 * (1 - (p - 0.35) / 0.65));
      const alpha = 1 - p;
      this.drawTileAt(ctx, pt.tile, pos.x, pos.y, scale, alpha, t);
    }
  }

  private drawTileAt(
    ctx: CanvasRenderingContext2D,
    tile: Tile,
    cx: number,
    cy: number,
    scale: number,
    alpha: number,
    t: number,
  ): void {
    const r = this.cellSize * 0.41;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(cx, cy);
    ctx.scale(scale, scale);

    // Subtle soft ground shadow for crisp separation
    ctx.fillStyle = 'rgba(72, 54, 28, 0.12)';
    ctx.beginPath();
    ctx.ellipse(0, r * 0.84, r * 0.74, r * 0.24, 0, 0, Math.PI * 2);
    ctx.fill();

    if (tile.kind === 'sachet') {
      this.drawGoldenSachet(ctx, r, t);
      ctx.restore();
      return;
    }

    if (tile.special === 'rainbow') {
      this.drawRainbowOrb(ctx, r, t);
      ctx.restore();
      return;
    }

    // Striped special: refined luminous ivory-gold halo behind hand-painted fruit
    if (tile.special === 'striped_h' || tile.special === 'striped_v') {
      const pulse = 0.65 + 0.35 * Math.sin(t * 0.008);
      ctx.save();
      const grad = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.15);
      grad.addColorStop(0, `rgba(255, 249, 219, ${0.55 * pulse})`);
      grad.addColorStop(0.7, `rgba(246, 201, 92, ${0.34 * pulse})`);
      grad.addColorStop(1, 'rgba(246, 201, 92, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.15, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(218, 152, 32, ${0.55 + 0.3 * pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.03, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Bomb special: warm pulsing golden-amber lantern aura behind hand-painted fruit
    if (tile.special === 'bomb') {
      const pulse = 0.5 + 0.5 * Math.sin(t * (tile.primedBomb ? 0.02 : 0.008));
      ctx.save();
      const aura = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r * 1.18);
      if (tile.primedBomb) {
        aura.addColorStop(0, `rgba(255, 224, 178, ${0.55 + pulse * 0.25})`);
        aura.addColorStop(0.68, `rgba(235, 76, 56, ${0.38 + pulse * 0.28})`);
        aura.addColorStop(1, 'rgba(235, 76, 56, 0)');
      } else {
        aura.addColorStop(0, `rgba(255, 244, 198, ${0.55 + pulse * 0.2})`);
        aura.addColorStop(0.68, `rgba(238, 154, 28, ${0.34 + pulse * 0.22})`);
        aura.addColorStop(1, 'rgba(238, 154, 28, 0)');
      }
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = tile.primedBomb ? '#D6382D' : '#D98612';
      ctx.lineWidth = 2.4;
      this.roundRect(ctx, -r * 1.05, -r * 1.05, r * 2.1, r * 2.1, r * 0.52);
      ctx.stroke();

      ctx.strokeStyle = 'rgba(255, 248, 214, 0.85)';
      ctx.lineWidth = 1.2;
      this.roundRect(ctx, -r * 0.96, -r * 0.96, r * 1.92, r * 1.92, r * 0.46);
      ctx.stroke();
      ctx.restore();
    }

    // Seeker special (2x2 田字灵蝶): soft celadon-jade shimmer halo behind fruit
    if (tile.special === 'seeker') {
      const pulse = 0.62 + 0.38 * Math.sin(t * 0.009);
      ctx.save();
      const aura = ctx.createRadialGradient(0, 0, r * 0.2, 0, 0, r * 1.18);
      aura.addColorStop(0, `rgba(222, 250, 240, ${0.65 * pulse})`);
      aura.addColorStop(0.68, `rgba(42, 168, 134, ${0.34 * pulse})`);
      aura.addColorStop(1, 'rgba(42, 168, 134, 0)');
      ctx.fillStyle = aura;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(31, 132, 104, ${0.58 + 0.28 * pulse})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.03, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    // Draw real hand-painted fruit/flower PNG sprite (with graceful fallback while loading)
    const fruitScale = tile.special === 'none' ? 1 : 0.91;
    ctx.save();
    ctx.scale(fruitScale, fruitScale);
    this.drawFruitOrFlower(ctx, tile.color, r);
    ctx.restore();

    // Striped directional shimmer ribbon & twin arrows (keeps hand-painted fruit center clear!)
    if (tile.special === 'striped_h' || tile.special === 'striped_v') {
      this.drawStripedOverlay(ctx, r, tile.special === 'striped_h', t);
    } else if (tile.special === 'bomb') {
      // Twin warm lantern sparkle crests on bomb corners
      const glint = 0.85 + 0.15 * Math.sin(t * 0.01);
      ctx.fillStyle = '#FFF9D6';
      ctx.strokeStyle = tile.primedBomb ? '#B42318' : '#B56705';
      ctx.lineWidth = 1.3;
      this.drawStar(ctx, r * 0.72, -r * 0.72, 4, r * 0.34 * glint, r * 0.13 * glint);
      ctx.fill();
      ctx.stroke();
      this.drawStar(ctx, -r * 0.72, r * 0.72, 4, r * 0.24 * glint, r * 0.1 * glint);
      ctx.fill();
      ctx.stroke();
    } else if (tile.special === 'seeker') {
      // Jade-and-gold fluttering butterfly emblem perched cleanly on top-right edge
      this.drawSeekerButterfly(ctx, r * 0.36, -r * 0.34, r * 0.56, t, -0.22);
    }

    ctx.restore();
  }

  private drawFruitOrFlower(ctx: CanvasRenderingContext2D, color: TileColor, r: number): void {
    const sprite = getTileSprite(getFruitSpriteKey(color));
    if (sprite) {
      const size = r * 2.24;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
      return;
    }

    // Fallback procedural illustration while PNG is loading
    const meta = TILE_METAS[color];

    if (color === 0) {
      // 红苹果 (Apple)
      ctx.fillStyle = meta.primary;
      ctx.strokeStyle = meta.stroke;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.64);
      ctx.bezierCurveTo(-r * 0.72, -r * 0.94, -r * 1.06, -r * 0.1, -r * 0.84, r * 0.56);
      ctx.bezierCurveTo(-r * 0.65, r * 1.04, -r * 0.16, r * 0.98, 0, r * 0.82);
      ctx.bezierCurveTo(r * 0.16, r * 0.98, r * 0.65, r * 1.04, r * 0.84, r * 0.56);
      ctx.bezierCurveTo(r * 1.06, -r * 0.1, r * 0.72, -r * 0.94, 0, -r * 0.64);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Gloss
      ctx.fillStyle = meta.secondary;
      ctx.globalAlpha *= 0.75;
      ctx.beginPath();
      ctx.ellipse(-r * 0.38, -r * 0.18, r * 0.2, r * 0.34, -0.35, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      // Stem & Leaf
      ctx.strokeStyle = '#6B3D1E';
      ctx.lineWidth = 2.6;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.62);
      ctx.quadraticCurveTo(r * 0.1, -r * 0.98, r * 0.26, -r * 1.04);
      ctx.stroke();

      ctx.fillStyle = '#5BB247';
      ctx.strokeStyle = '#2F6B1C';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(r * 0.08, -r * 0.74);
      ctx.quadraticCurveTo(r * 0.62, -r * 1.05, r * 0.68, -r * 0.62);
      ctx.quadraticCurveTo(r * 0.34, -r * 0.48, r * 0.08, -r * 0.74);
      ctx.fill();
      ctx.stroke();
    } else if (color === 1) {
      // 金橘子 (Plump Tangerine)
      ctx.fillStyle = meta.primary;
      ctx.strokeStyle = meta.stroke;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.ellipse(0, r * 0.12, r * 0.95, r * 0.78, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      // Citrus shine
      ctx.fillStyle = meta.secondary;
      ctx.beginPath();
      ctx.ellipse(-r * 0.34, -r * 0.18, r * 0.3, r * 0.17, -0.35, 0, Math.PI * 2);
      ctx.fill();

      // Subtle dimples
      ctx.fillStyle = 'rgba(152, 79, 8, 0.25)';
      ctx.beginPath();
      ctx.arc(r * 0.42, r * 0.28, 1.8, 0, Math.PI * 2);
      ctx.arc(r * 0.22, r * 0.48, 1.8, 0, Math.PI * 2);
      ctx.arc(-r * 0.38, r * 0.36, 1.8, 0, Math.PI * 2);
      ctx.fill();

      // Green calyx + leaf
      ctx.fillStyle = '#4B9634';
      ctx.beginPath();
      ctx.arc(0, -r * 0.64, r * 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#60BA48';
      ctx.strokeStyle = '#2F6B1C';
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.moveTo(r * 0.04, -r * 0.66);
      ctx.quadraticCurveTo(r * 0.58, -r * 1.04, r * 0.72, -r * 0.6);
      ctx.quadraticCurveTo(r * 0.36, -r * 0.44, r * 0.04, -r * 0.66);
      ctx.fill();
      ctx.stroke();
    } else if (color === 2) {
      // 青脆梨 (Crisp Pear - unmistakably tapered silhouette!)
      ctx.fillStyle = meta.primary;
      ctx.strokeStyle = meta.stroke;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.86);
      ctx.bezierCurveTo(-r * 0.42, -r * 0.86, -r * 0.46, -r * 0.32, -r * 0.62, -r * 0.05);
      ctx.bezierCurveTo(-r * 0.92, r * 0.35, -r * 0.76, r * 0.94, 0, r * 0.94);
      ctx.bezierCurveTo(r * 0.76, r * 0.94, r * 0.92, r * 0.35, r * 0.62, -r * 0.05);
      ctx.bezierCurveTo(r * 0.46, -r * 0.32, r * 0.42, -r * 0.86, 0, -r * 0.86);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = meta.secondary;
      ctx.beginPath();
      ctx.ellipse(-r * 0.28, r * 0.25, r * 0.19, r * 0.33, -0.22, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = '#6B3D1E';
      ctx.lineWidth = 2.4;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.86);
      ctx.quadraticCurveTo(r * 0.14, -r * 1.08, r * 0.28, -r * 1.04);
      ctx.stroke();
    } else if (color === 3) {
      // 紫葡萄 (Berry Cluster - triangle cluster silhouette!)
      ctx.strokeStyle = '#6B3D1E';
      ctx.lineWidth = 2.3;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -r * 1.02);
      ctx.lineTo(0, -r * 0.66);
      ctx.stroke();

      ctx.fillStyle = '#5BB247';
      ctx.strokeStyle = '#2F6B1C';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.76);
      ctx.quadraticCurveTo(-r * 0.56, -r * 1.04, -r * 0.62, -r * 0.62);
      ctx.quadraticCurveTo(-r * 0.28, -r * 0.48, 0, -r * 0.76);
      ctx.fill();
      ctx.stroke();

      const br = r * 0.32;
      const berries: Array<[number, number]> = [
        [-r * 0.44, -r * 0.32],
        [0, -r * 0.38],
        [r * 0.44, -r * 0.32],
        [-r * 0.24, r * 0.15],
        [r * 0.24, r * 0.15],
        [0, r * 0.62],
      ];
      for (const [bx, by] of berries) {
        ctx.fillStyle = meta.primary;
        ctx.strokeStyle = meta.stroke;
        ctx.lineWidth = 1.7;
        ctx.beginPath();
        ctx.arc(bx, by, br, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = meta.secondary;
        ctx.beginPath();
        ctx.arc(bx - br * 0.3, by - br * 0.3, br * 0.28, 0, Math.PI * 2);
        ctx.fill();
      }
    } else if (color === 4) {
      // 粉桃花 (5-Petal Blossom - floral silhouette!)
      for (let i = 0; i < 5; i++) {
        const ang = -Math.PI / 2 + (i * Math.PI * 2) / 5;
        const px = Math.cos(ang) * r * 0.52;
        const py = Math.sin(ang) * r * 0.52;
        ctx.fillStyle = meta.primary;
        ctx.strokeStyle = meta.stroke;
        ctx.lineWidth = 1.8;
        ctx.beginPath();
        ctx.arc(px, py, r * 0.44, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = meta.secondary;
        ctx.beginPath();
        ctx.arc(px * 1.12, py * 1.12, r * 0.17, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#FFE07D';
      ctx.strokeStyle = '#B8750A';
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.34, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else {
      // 碧玉叶 (Jade Leaf - sharp pointed leaf silhouette!)
      ctx.fillStyle = meta.primary;
      ctx.strokeStyle = meta.stroke;
      ctx.lineWidth = 2.1;
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.98);
      ctx.bezierCurveTo(r * 0.86, -r * 0.48, r * 0.92, r * 0.36, 0, r * 0.98);
      ctx.bezierCurveTo(-r * 0.92, r * 0.36, -r * 0.86, -r * 0.48, 0, -r * 0.98);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Jade central vein & branches
      ctx.strokeStyle = '#A8F5EA';
      ctx.lineWidth = 2;
      ctx.lineCap = 'round';
      ctx.beginPath();
      ctx.moveTo(0, -r * 0.66);
      ctx.lineTo(0, r * 0.68);
      ctx.moveTo(0, -r * 0.15);
      ctx.lineTo(r * 0.38, -r * 0.38);
      ctx.moveTo(0, r * 0.22);
      ctx.lineTo(-r * 0.4, -r * 0.02);
      ctx.moveTo(0, r * 0.42);
      ctx.lineTo(r * 0.36, r * 0.18);
      ctx.stroke();
    }
  }

  private drawStripedOverlay(ctx: CanvasRenderingContext2D, r: number, horizontal: boolean, t: number): void {
    const pulse = 0.78 + 0.22 * Math.sin(t * 0.009);
    const nudge = Math.sin(t * 0.009) * r * 0.06;
    ctx.save();
    if (!horizontal) ctx.rotate(Math.PI / 2);

    // Translucent silk-gold directional shimmer streak across the center
    const ribbon = ctx.createLinearGradient(-r * 1.05, 0, r * 1.05, 0);
    ribbon.addColorStop(0, `rgba(255, 250, 224, ${0.88 * pulse})`);
    ribbon.addColorStop(0.28, `rgba(255, 246, 206, ${0.36 * pulse})`);
    ribbon.addColorStop(0.5, `rgba(255, 250, 224, ${0.18 * pulse})`);
    ribbon.addColorStop(0.72, `rgba(255, 246, 206, ${0.36 * pulse})`);
    ribbon.addColorStop(1, `rgba(255, 250, 224, ${0.88 * pulse})`);
    ctx.fillStyle = ribbon;
    this.roundRect(ctx, -r * 1.02, -r * 0.18, r * 2.04, r * 0.36, r * 0.18);
    ctx.fill();

    // Crisp luminous golden directional arrowheads hugging both edges
    ctx.fillStyle = '#FFF9DC';
    ctx.strokeStyle = '#9C5C08';
    ctx.lineWidth = 1.6;
    ctx.lineJoin = 'round';

    // Left arrow
    ctx.beginPath();
    ctx.moveTo(-r * 1.08 - nudge, 0);
    ctx.lineTo(-r * 0.64 - nudge, -r * 0.29);
    ctx.lineTo(-r * 0.72 - nudge, 0);
    ctx.lineTo(-r * 0.64 - nudge, r * 0.29);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Right arrow
    ctx.beginPath();
    ctx.moveTo(r * 1.08 + nudge, 0);
    ctx.lineTo(r * 0.64 + nudge, -r * 0.29);
    ctx.lineTo(r * 0.72 + nudge, 0);
    ctx.lineTo(r * 0.64 + nudge, r * 0.29);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  private drawRainbowOrb(ctx: CanvasRenderingContext2D, r: number, t: number): void {
    const sprite = getTileSprite('rainbow');
    if (sprite) {
      const pulse = 0.72 + 0.28 * Math.sin(t * 0.007);
      ctx.save();

      // Subtle iridescent lotus halo behind orb
      const glow = ctx.createRadialGradient(0, 0, r * 0.45, 0, 0, r * 1.22);
      glow.addColorStop(0, `rgba(255, 248, 222, ${0.46 * pulse})`);
      glow.addColorStop(0.65, `rgba(216, 180, 254, ${0.32 * pulse})`);
      glow.addColorStop(1, 'rgba(216, 180, 254, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.22, 0, Math.PI * 2);
      ctx.fill();

      const size = r * 2.26;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);

      // Orbiting tiny pearlescent star glint
      const ang = t * 0.0024;
      ctx.fillStyle = '#FFFDF0';
      this.drawStar(ctx, Math.cos(ang) * r * 0.86, Math.sin(ang) * r * 0.86, 4, r * 0.22, r * 0.08);
      ctx.fill();

      ctx.restore();
      return;
    }

    // Fallback procedural orb while PNG is loading
    ctx.save();
    const rot = t * 0.0022;

    // Outer pearlescent rim
    ctx.fillStyle = '#FFFDF5';
    ctx.strokeStyle = '#B57A18';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.94, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();

    // 6 rotating colorful jade-petal wedges
    const segColors = ['#E14B44', '#F39C2A', '#5BB53D', '#22A295', '#8C52D6', '#EB6C9E'];
    for (let i = 0; i < 6; i++) {
      const a0 = rot + (i * Math.PI * 2) / 6;
      const a1 = a0 + Math.PI / 3;
      ctx.fillStyle = segColors[i];
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.arc(0, 0, r * 0.78, a0, a1);
      ctx.closePath();
      ctx.fill();
    }

    // Center golden star core
    ctx.fillStyle = '#FFF7D4';
    ctx.strokeStyle = '#C98512';
    ctx.lineWidth = 1.6;
    this.drawStar(ctx, 0, 0, 6, r * 0.48, r * 0.24);
    ctx.fill();
    ctx.stroke();

    ctx.restore();
  }

  private drawGoldenSachet(ctx: CanvasRenderingContext2D, r: number, t: number): void {
    const sprite = getTileSprite('sachet');
    if (sprite) {
      const shimmer = 0.65 + 0.35 * Math.sin(t * 0.006);
      ctx.save();

      // Gentle golden treasure halo behind embroidered sachet
      const glow = ctx.createRadialGradient(0, 0, r * 0.25, 0, 0, r * 1.18);
      glow.addColorStop(0, `rgba(255, 232, 152, ${0.5 * shimmer})`);
      glow.addColorStop(1, 'rgba(255, 214, 102, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, r * 1.18, 0, Math.PI * 2);
      ctx.fill();

      const size = r * 2.26;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, -size / 2, -size / 2, size, size);
      ctx.restore();
      return;
    }

    // Fallback procedural sachet while PNG is loading
    const shimmer = 0.5 + 0.5 * Math.sin(t * 0.006);
    ctx.save();

    // Golden loop cord at top
    ctx.strokeStyle = '#C88512';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.arc(0, -r * 0.78, r * 0.24, Math.PI, 0);
    ctx.stroke();

    // Embroidered crimson silk body
    ctx.fillStyle = '#C93232';
    ctx.strokeStyle = '#7E1616';
    ctx.lineWidth = 2.1;
    ctx.beginPath();
    ctx.moveTo(-r * 0.46, -r * 0.45);
    ctx.bezierCurveTo(-r * 0.92, -r * 0.05, -r * 0.82, r * 0.74, 0, r * 0.82);
    ctx.bezierCurveTo(r * 0.82, r * 0.74, r * 0.92, -r * 0.05, r * 0.46, -r * 0.45);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Golden drawstring collar
    ctx.fillStyle = '#F7C948';
    ctx.strokeStyle = '#996008';
    ctx.lineWidth = 1.5;
    this.roundRect(ctx, -r * 0.52, -r * 0.58, r * 1.04, r * 0.24, r * 0.1);
    ctx.fill();
    ctx.stroke();

    // Embroidered golden diamond charm
    ctx.fillStyle = shimmer > 0.5 ? '#FFE685' : '#FFD152';
    ctx.strokeStyle = '#A16708';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, -r * 0.14);
    ctx.lineTo(r * 0.34, r * 0.2);
    ctx.lineTo(0, r * 0.54);
    ctx.lineTo(-r * 0.34, r * 0.2);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();

    // Golden tassel below
    ctx.strokeStyle = '#E5A11A';
    ctx.lineWidth = 2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, r * 0.82);
    ctx.lineTo(0, r * 1.08);
    ctx.moveTo(-r * 0.14, r * 0.82);
    ctx.lineTo(-r * 0.22, r * 1.04);
    ctx.moveTo(r * 0.14, r * 0.82);
    ctx.lineTo(r * 0.22, r * 1.04);
    ctx.stroke();

    ctx.restore();
  }

  private drawVineOverlay(ctx: CanvasRenderingContext2D, cx: number, cy: number, cs: number): void {
    const sprite = getTileSprite('vine');
    if (sprite) {
      const size = cs * 0.98;
      ctx.save();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(sprite, cx - size / 2, cy - size / 2, size, size);
      ctx.restore();
      return;
    }

    // Fallback procedural vine while PNG is loading
    const h = cs * 0.44;
    ctx.save();
    ctx.translate(cx, cy);

    // Braided diagonal vines around edges so center fruit stays legible
    ctx.strokeStyle = '#2B6928';
    ctx.lineWidth = 4.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-h, -h * 0.72);
    ctx.quadraticCurveTo(-h * 0.2, -h * 0.95, h, -h * 0.65);
    ctx.moveTo(-h, h * 0.65);
    ctx.quadraticCurveTo(h * 0.2, h * 0.95, h, h * 0.72);
    ctx.moveTo(-h * 0.78, -h);
    ctx.quadraticCurveTo(-h * 0.95, 0, -h * 0.75, h);
    ctx.moveTo(h * 0.75, -h);
    ctx.quadraticCurveTo(h * 0.95, 0, h * 0.78, h);
    ctx.stroke();

    // Lighter vine highlight & tiny leaves at corners
    ctx.strokeStyle = '#5CB34C';
    ctx.lineWidth = 1.8;
    ctx.stroke();

    const leaves: Array<[number, number]> = [
      [-h * 0.75, -h * 0.72],
      [h * 0.75, -h * 0.68],
      [-h * 0.72, h * 0.7],
      [h * 0.72, h * 0.74],
    ];
    ctx.fillStyle = '#6BCB56';
    ctx.strokeStyle = '#245721';
    ctx.lineWidth = 1.2;
    for (const [lx, ly] of leaves) {
      ctx.beginPath();
      ctx.ellipse(lx, ly, 5.2, 3.2, lx * ly > 0 ? 0.6 : -0.6, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    }

    ctx.restore();
  }

  private drawSelectionAndHint(ctx: CanvasRenderingContext2D, t: number): void {
    const cs = this.cellSize;

    // Hammer hover target
    if (this.hammerMode && this.hoverPos) {
      const { r, c } = this.hoverPos;
      const x = this.padX + c * cs;
      const y = this.padY + r * cs;
      ctx.save();
      ctx.fillStyle = 'rgba(217, 119, 6, 0.22)';
      ctx.strokeStyle = '#D97706';
      ctx.lineWidth = 3;
      this.roundRect(ctx, x + 2, y + 2, cs - 4, cs - 4, 10);
      ctx.fill();
      ctx.stroke();
      ctx.restore();
    }

    // Selected cell golden ring
    if (this.selectedPos) {
      const { r, c } = this.selectedPos;
      const x = this.padX + c * cs;
      const y = this.padY + r * cs;
      ctx.save();
      ctx.strokeStyle = '#D9820B';
      ctx.lineWidth = 3.5;
      this.roundRect(ctx, x + 2.5, y + 2.5, cs - 5, cs - 5, 10);
      ctx.stroke();
      ctx.restore();
    }

    // Idle auto-hint / manual hint gentle breathing ring + arrow
    if (this.hintMove && !this.animating) {
      const pulse = 0.5 + 0.5 * Math.sin(t * 0.0075);
      const { a, b } = this.hintMove;
      ctx.save();
      ctx.strokeStyle = `rgba(214, 134, 14, ${0.55 + pulse * 0.45})`;
      ctx.lineWidth = 3.2;
      ctx.setLineDash([6, 4]);
      for (const p of [a, b]) {
        const x = this.padX + p.c * cs;
        const y = this.padY + p.r * cs;
        this.roundRect(ctx, x + 3, y + 3, cs - 6, cs - 6, 10);
        ctx.stroke();
      }
      ctx.setLineDash([]);

      // Small double-headed connecting badge between the two hint tiles
      const aPt = this.cellCenter(a.r, a.c);
      const bPt = this.cellCenter(b.r, b.c);
      const mx = (aPt.x + bPt.x) / 2;
      const my = (aPt.y + bPt.y) / 2;
      ctx.fillStyle = '#F59E0B';
      ctx.strokeStyle = '#FFFFFF';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(mx, my, 10 + pulse * 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();

      ctx.fillStyle = '#FFFFFF';
      ctx.font = 'bold 12px sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(a.r === b.r ? '⇄' : '⇅', mx, my + 0.5);
      ctx.restore();
    }
  }

  private drawBeams(ctx: CanvasRenderingContext2D, t: number): void {
    const cs = this.cellSize;
    for (const b of this.beams) {
      const p = clamp01((t - b.startTime) / b.duration);
      const alpha = Math.sin(p * Math.PI);
      const orig = this.cellCenter(b.origin.r, b.origin.c);

      ctx.save();
      ctx.globalAlpha = alpha;

      if (b.fx === 'striped_h' || b.fx === 'cross' || b.fx === 'giant_cross') {
        const thickness = b.fx === 'giant_cross' ? cs * 2.6 : cs * 0.58;
        const grad = ctx.createLinearGradient(0, orig.y - thickness / 2, 0, orig.y + thickness / 2);
        grad.addColorStop(0, 'rgba(255, 224, 130, 0)');
        grad.addColorStop(0.5, 'rgba(255, 248, 214, 0.95)');
        grad.addColorStop(1, 'rgba(255, 224, 130, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(this.padX, orig.y - thickness / 2, this.board.config.cols * cs, thickness);
      }

      if (b.fx === 'striped_v' || b.fx === 'cross' || b.fx === 'giant_cross') {
        const thickness = b.fx === 'giant_cross' ? cs * 2.6 : cs * 0.58;
        const grad = ctx.createLinearGradient(orig.x - thickness / 2, 0, orig.x + thickness / 2, 0);
        grad.addColorStop(0, 'rgba(255, 224, 130, 0)');
        grad.addColorStop(0.5, 'rgba(255, 248, 214, 0.95)');
        grad.addColorStop(1, 'rgba(255, 224, 130, 0)');
        ctx.fillStyle = grad;
        ctx.fillRect(orig.x - thickness / 2, this.padY, thickness, this.board.config.rows * cs);
      }

      if (b.fx === 'bomb' || b.fx === 'bomb_pulse2' || b.fx === 'mega_bomb') {
        const maxRad = b.fx === 'mega_bomb' ? cs * 2.9 : cs * 1.75;
        const rad = maxRad * easeOutCubic(p);
        const grad = ctx.createRadialGradient(orig.x, orig.y, rad * 0.1, orig.x, orig.y, rad);
        grad.addColorStop(0, 'rgba(255, 250, 220, 0.92)');
        grad.addColorStop(0.55, b.fx === 'mega_bomb' ? 'rgba(249, 115, 22, 0.65)' : 'rgba(245, 158, 11, 0.55)');
        grad.addColorStop(1, 'rgba(245, 158, 11, 0)');
        ctx.fillStyle = grad;
        ctx.beginPath();
        ctx.arc(orig.x, orig.y, rad, 0, Math.PI * 2);
        ctx.fill();
      }

      if (
        b.fx === 'rainbow_color' ||
        b.fx === 'rainbow_striped' ||
        b.fx === 'rainbow_bomb' ||
        b.fx === 'rainbow_seeker' ||
        b.fx === 'rainbow_rainbow'
      ) {
        const hueColor = b.color !== undefined ? TILE_METAS[b.color].primary : '#F59E0B';
        ctx.strokeStyle = b.fx === 'rainbow_rainbow' ? '#FFE58F' : hueColor;
        ctx.lineWidth = b.fx === 'rainbow_rainbow' ? 3 : 4;
        ctx.lineCap = 'round';

        const step = b.fx === 'rainbow_rainbow' ? 3 : 1;
        for (let i = 0; i < b.targets.length; i += step) {
          const tp = this.cellCenter(b.targets[i].r, b.targets[i].c);
          ctx.beginPath();
          ctx.moveTo(orig.x, orig.y);
          const mx = (orig.x + tp.x) / 2 + Math.sin(i * 1.7 + p * 8) * 14;
          const my = (orig.y + tp.y) / 2 + Math.cos(i * 1.7 + p * 8) * 14;
          ctx.quadraticCurveTo(mx, my, tp.x, tp.y);
          ctx.stroke();

          ctx.fillStyle = '#FFFBEA';
          ctx.beginPath();
          ctx.arc(tp.x, tp.y, 7 * (1 - p * 0.4), 0, Math.PI * 2);
          ctx.fill();
        }

        if (b.fx === 'rainbow_rainbow') {
          const rad = this.width * 0.72 * easeOutCubic(p);
          ctx.strokeStyle = 'rgba(255, 240, 179, 0.9)';
          ctx.lineWidth = 10 * (1 - p);
          ctx.beginPath();
          ctx.arc(orig.x, orig.y, rad, 0, Math.PI * 2);
          ctx.stroke();
        }
      }

      // Seeker (灵蝶) curved homing flights with jade-gold ribbon trails
      if (b.flights && b.flights.length > 0) {
        const flyP = easeOutCubic(p);
        for (let i = 0; i < b.flights.length; i++) {
          const fl = b.flights[i];
          const sp = this.cellCenter(fl.from.r, fl.from.c);
          const ep = this.cellCenter(fl.to.r, fl.to.c);
          const dx = ep.x - sp.x;
          const dy = ep.y - sp.y;
          const dist = Math.hypot(dx, dy) || 1;
          const side = i % 2 === 0 ? 1 : -1;
          const arcLift = Math.min(86, 28 + dist * 0.24);
          const ctrlX = (sp.x + ep.x) / 2 + (-dy / dist) * arcLift * side;
          const ctrlY = (sp.y + ep.y) / 2 + (dx / dist) * arcLift * side - 16;

          // Luminous jade-gold trailing ribbon
          const trailGrad = ctx.createLinearGradient(sp.x, sp.y, ep.x, ep.y);
          trailGrad.addColorStop(0, 'rgba(42, 168, 134, 0.06)');
          trailGrad.addColorStop(0.55, 'rgba(92, 208, 172, 0.55)');
          trailGrad.addColorStop(1, 'rgba(255, 232, 152, 0.92)');
          ctx.strokeStyle = trailGrad;
          ctx.lineWidth = 4.2;
          ctx.lineCap = 'round';
          ctx.beginPath();
          ctx.moveTo(sp.x, sp.y);
          ctx.quadraticCurveTo(ctrlX, ctrlY, ep.x, ep.y);
          ctx.stroke();

          // Current position along quadratic Bezier
          const inv = 1 - flyP;
          const bx = inv * inv * sp.x + 2 * inv * flyP * ctrlX + flyP * flyP * ep.x;
          const by = inv * inv * sp.y + 2 * inv * flyP * ctrlY + flyP * flyP * ep.y;
          const tx = 2 * inv * (ctrlX - sp.x) + 2 * flyP * (ep.x - ctrlX);
          const ty = 2 * inv * (ctrlY - sp.y) + 2 * flyP * (ep.y - ctrlY);
          const heading = Math.atan2(ty, tx) + Math.PI / 2;

          // Target lock ring blooming at destination
          ctx.strokeStyle = `rgba(232, 168, 42, ${0.8 * (1 - p * 0.4)})`;
          ctx.lineWidth = 2.4;
          ctx.beginPath();
          ctx.arc(ep.x, ep.y, cs * (0.28 + 0.26 * (1 - flyP)), 0, Math.PI * 2);
          ctx.stroke();

          // Fluttering jade-gold butterfly in flight
          this.drawSeekerButterfly(ctx, bx, by, cs * 0.34, t * 1.9 + i * 90, heading);

          // Tiny carried payload glint for seeker+striped / seeker+bomb
          if (fl.payload === 'bomb') {
            ctx.fillStyle = '#F59E0B';
            ctx.strokeStyle = '#FFF8D6';
            ctx.lineWidth = 1.4;
            ctx.beginPath();
            ctx.arc(bx, by + 4, 5.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          } else if (fl.payload === 'striped_h' || fl.payload === 'striped_v') {
            ctx.fillStyle = '#FFF9D6';
            ctx.strokeStyle = '#B86E0B';
            ctx.lineWidth = 1.4;
            this.drawStar(ctx, bx, by, 4, 9, 3.5);
            ctx.fill();
            ctx.stroke();
          }
        }
      }

      ctx.restore();
    }
  }

  private drawSeekerButterfly(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    size: number,
    t: number,
    angle = 0,
  ): void {
    const flap = 0.72 + 0.28 * Math.sin(t * 0.015);
    ctx.save();
    ctx.translate(cx, cy);
    ctx.rotate(angle);

    // Subtle ivory halo so butterfly stays crisp over any fruit color
    ctx.fillStyle = 'rgba(255, 253, 245, 0.72)';
    ctx.beginPath();
    ctx.arc(0, 0, size * 0.92, 0, Math.PI * 2);
    ctx.fill();

    // Upper & lower celadon-jade wings with gold rim
    const wingGrad = ctx.createLinearGradient(-size, -size, size, size);
    wingGrad.addColorStop(0, '#4AC29F');
    wingGrad.addColorStop(0.55, '#1F8A6F');
    wingGrad.addColorStop(1, '#F6C858');

    ctx.fillStyle = wingGrad;
    ctx.strokeStyle = '#0F5443';
    ctx.lineWidth = 1.35;

    for (const dir of [-1, 1]) {
      ctx.save();
      ctx.scale(dir * flap, 1);

      // Upper wing
      ctx.beginPath();
      ctx.moveTo(0, -size * 0.05);
      ctx.bezierCurveTo(size * 0.45, -size * 0.92, size * 1.12, -size * 0.56, size * 0.88, size * 0.04);
      ctx.bezierCurveTo(size * 0.62, size * 0.22, size * 0.2, size * 0.14, 0, size * 0.05);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Lower wing
      ctx.beginPath();
      ctx.moveTo(0, size * 0.08);
      ctx.bezierCurveTo(size * 0.58, size * 0.14, size * 0.74, size * 0.68, size * 0.34, size * 0.76);
      ctx.bezierCurveTo(size * 0.12, size * 0.78, size * 0.02, size * 0.44, 0, size * 0.22);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();

      // Golden wing highlight spot
      ctx.fillStyle = '#FFF6C8';
      ctx.beginPath();
      ctx.arc(size * 0.52, -size * 0.26, size * 0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = wingGrad;

      ctx.restore();
    }

    // Golden silk body & delicate antennae
    ctx.fillStyle = '#C87E10';
    ctx.beginPath();
    ctx.ellipse(0, size * 0.08, size * 0.12, size * 0.42, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = '#8F5608';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.moveTo(-size * 0.04, -size * 0.28);
    ctx.quadraticCurveTo(-size * 0.2, -size * 0.58, -size * 0.32, -size * 0.52);
    ctx.moveTo(size * 0.04, -size * 0.28);
    ctx.quadraticCurveTo(size * 0.2, -size * 0.58, size * 0.32, -size * 0.52);
    ctx.stroke();

    ctx.restore();
  }

  private drawParticles(ctx: CanvasRenderingContext2D): void {
    for (const p of this.particles) {
      ctx.save();
      ctx.globalAlpha = clamp01(p.alpha);
      ctx.fillStyle = p.color;
      if (p.shape === 'circle') {
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.size * 0.5, 0, Math.PI * 2);
        ctx.fill();
      } else if (p.shape === 'shard') {
        ctx.translate(p.x, p.y);
        ctx.rotate(p.life * 0.012);
        ctx.fillRect(-p.size * 0.45, -p.size * 0.3, p.size * 0.9, p.size * 0.6);
      } else {
        this.drawStar(ctx, p.x, p.y, 4, p.size * 0.7, p.size * 0.3);
        ctx.fill();
      }
      ctx.restore();
    }
  }

  private drawFloatingTexts(ctx: CanvasRenderingContext2D, t: number): void {
    for (const f of this.floatingTexts) {
      const p = clamp01((t - f.startTime) / f.duration);
      const y = f.y - easeOutCubic(p) * 32;
      const alpha = p < 0.72 ? 1 : 1 - (p - 0.72) / 0.28;
      const popScale = f.big && p < 0.16 ? 0.84 + easeOutBack(p / 0.16) * 0.16 : 1;
      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.translate(f.x, y);
      ctx.scale(popScale, popScale);
      ctx.font = f.big
        ? '800 20px "PingFang SC", "Microsoft YaHei", sans-serif'
        : '700 17px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';

      if (f.big) {
        const tw = ctx.measureText(f.text).width;
        const pw = tw + 26;
        const ph = 34;
        ctx.fillStyle = 'rgba(255, 252, 242, 0.94)';
        ctx.strokeStyle = 'rgba(210, 158, 56, 0.82)';
        ctx.lineWidth = 1.8;
        this.roundRect(ctx, -pw / 2, -ph / 2, pw, ph, 17);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, 0, 0.5);
      } else {
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = 'rgba(255, 252, 242, 0.95)';
        ctx.strokeText(f.text, 0, 0);
        ctx.fillStyle = f.color;
        ctx.fillText(f.text, 0, 0);
      }
      ctx.restore();
    }
  }

  private roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
    const rad = Math.min(r, w / 2, h / 2);
    ctx.beginPath();
    ctx.moveTo(x + rad, y);
    ctx.arcTo(x + w, y, x + w, y + h, rad);
    ctx.arcTo(x + w, y + h, x, y + h, rad);
    ctx.arcTo(x, y + h, x, y, rad);
    ctx.arcTo(x, y, x + w, y, rad);
    ctx.closePath();
  }

  private drawStar(
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    spikes: number,
    outerR: number,
    innerR: number,
  ): void {
    let rot = -Math.PI / 2;
    const step = Math.PI / spikes;
    ctx.beginPath();
    for (let i = 0; i < spikes * 2; i++) {
      const rad = i % 2 === 0 ? outerR : innerR;
      const x = cx + Math.cos(rot) * rad;
      const y = cy + Math.sin(rot) * rad;
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
      rot += step;
    }
    ctx.closePath();
  }
}
