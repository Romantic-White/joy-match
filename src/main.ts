import './styles.css';
import { SoundEngine } from './audio/sound.ts';
import { BoardRenderer } from './render/canvasRenderer.ts';
import { getGoalIconSvg } from './render/icons.ts';
import { MatchBoard } from './sim/board.ts';
import { generateLevel } from './sim/levelGenerator.ts';
import { TILE_METAS } from './sim/types.ts';
import type { BoardEvent, LevelGoal, ObstacleHitInfo, Pos } from './sim/types.ts';
import {
  loadSave,
  normalizeSaveData,
  TOOL_CAPS,
  TOOL_ORDER,
  TOOL_RECHARGE_INTERVAL_MS,
  writeSave,
} from './state/storage.ts';
import type { SaveData, ToolKey } from './state/storage.ts';
import {
  buildSaveEnvelope,
  copyTextWithFallback,
  downloadSaveFile,
  encodeSaveCode,
  formatExportTime,
  parseSaveInput,
  readClipboardWithFallback,
  summarizeSaveData,
} from './state/saveTransfer.ts';
import type { ParseSaveResult } from './state/saveTransfer.ts';
import { initGameTooltips } from './ui/tooltip.ts';

const IDLE_HINT_MS = 5000;
const RECHARGE_TICK_MS = 250;
const RECHARGE_PERSIST_MS = 5000;

const TOOL_LABELS: Readonly<Record<ToolKey, string>> = {
  hint: '提示',
  undo: '撤回',
  hammer: '敲碎锤',
  shuffle: '洗牌',
};

const TOOL_DESCRIPTIONS: Readonly<Record<ToolKey, string>> = {
  hint: '显示最佳可消除的一步',
  undo: '撤回上一步操作',
  hammer: '敲碎任意一格障碍或果花',
  shuffle: '重新排列当前棋盘',
};

class JoyMatchApp {
  private save: SaveData;
  private sound: SoundEngine;
  private board: MatchBoard;
  private renderer: BoardRenderer;

  private displayScore = 0;
  private displayMoves = 0;
  private displayGoals: LevelGoal[] = [];
  private levelToken = 0;
  private hammerMode = false;
  private inVictoryFinale = false;
  private modalDismissable = true;
  private lastWinBonusTool: ToolKey | null = null;
  private bonusPopIndex = 0;
  private dragStart: { pos: Pos; x: number; y: number; pointerId: number } | null = null;
  private idleTimer: number | null = null;
  private bannerTimer: number | null = null;
  private lastRechargeTick = performance.now();
  private lastRechargePersist = performance.now();
  private levelSelectPage = 0;

  // DOM Elements
  private canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  private hudLevelLabel = document.getElementById('hud-level-label') as HTMLElement;
  private hudTemplateName = document.getElementById('hud-template-name') as HTMLElement;
  private hudMoves = document.getElementById('hud-moves') as HTMLElement;
  private movesBox = document.getElementById('moves-box') as HTMLElement;
  private hudScore = document.getElementById('hud-score') as HTMLElement;
  private hudStarFill = document.getElementById('hud-star-fill') as HTMLElement;
  private hudStars = document.getElementById('hud-stars') as HTMLElement;
  private hudColorBadge = document.getElementById('hud-color-badge') as HTMLElement;
  private goalsList = document.getElementById('goals-list') as HTMLElement;
  private levelTip = document.getElementById('level-tip') as HTMLElement;
  private boardBanner = document.getElementById('board-banner') as HTMLElement;
  private rechargeStatusBadge = document.getElementById('recharge-status-badge') as HTMLElement;
  private rechargeBox = document.getElementById('recharge-box') as HTMLElement;
  private rechargeText = document.getElementById('recharge-text') as HTMLElement;
  private rechargeFill = document.getElementById('recharge-fill') as HTMLElement;
  private toolHintBtn = document.getElementById('tool-hint') as HTMLButtonElement;
  private toolUndoBtn = document.getElementById('tool-undo') as HTMLButtonElement;
  private toolHammerBtn = document.getElementById('tool-hammer') as HTMLButtonElement;
  private toolShuffleBtn = document.getElementById('tool-shuffle') as HTMLButtonElement;
  private countHint = document.getElementById('count-hint') as HTMLElement;
  private countUndo = document.getElementById('count-undo') as HTMLElement;
  private countHammer = document.getElementById('count-hammer') as HTMLElement;
  private countShuffle = document.getElementById('count-shuffle') as HTMLElement;
  private toolHintNote = document.getElementById('tool-hint-note') as HTMLElement;
  private btnScaleToggle = document.getElementById('btn-scale-toggle') as HTMLButtonElement;
  private scaleLabel = document.getElementById('scale-label') as HTMLElement;
  private btnSoundToggle = document.getElementById('btn-sound-toggle') as HTMLButtonElement;
  private soundIcon = document.getElementById('sound-icon') as HTMLElement;
  private soundLabel = document.getElementById('sound-label') as HTMLElement;
  private btnLevelSelect = document.getElementById('btn-level-select') as HTMLButtonElement;
  private btnSave = document.getElementById('btn-save') as HTMLButtonElement;
  private btnHelp = document.getElementById('btn-help') as HTMLButtonElement;
  private btnRestart = document.getElementById('btn-restart') as HTMLButtonElement;
  private modalBackdrop = document.getElementById('modal-backdrop') as HTMLElement;
  private modalCard = document.getElementById('modal-card') as HTMLElement;

  constructor() {
    this.save = loadSave();
    this.sound = new SoundEngine(this.save.muted);
    this.applyPreferences();

    const urlParams = new URLSearchParams(window.location.search);
    const previewParam = urlParams.get('preview');
    const previewLevel = previewParam ? Number.parseInt(previewParam, 10) : NaN;
    const startLevel =
      Number.isFinite(previewLevel) && previewLevel >= 1
        ? previewLevel
        : Math.min(this.save.currentLevel, this.save.highestUnlockedLevel);
    this.board = new MatchBoard(generateLevel(startLevel));
    if (urlParams.get('demo') === 'seeker') {
      const c1 = this.board.grid[3][3];
      const c2 = this.board.grid[3][4];
      const c3 = this.board.grid[4][3];
      if (c1?.playable && c1.crate === 0 && !c1.vine && c1.tile) c1.tile.special = 'seeker';
      if (c2?.playable && c2.crate === 0 && !c2.vine && c2.tile) c2.tile.special = 'striped_h';
      if (c3?.playable && c3.crate === 0 && !c3.vine && c3.tile) c3.tile.special = 'bomb';
    }
    this.syncDisplayCounters();
    this.renderer = new BoardRenderer(this.canvas, this.board);

    this.bindEvents();
    initGameTooltips();
    this.startRechargeLoop();
    this.updateHud();
    this.resetIdleTimer();
    this.exposeDebugHandle();
  }

  private applyPreferences(): void {
    document.documentElement.dataset.scale = this.save.largeText ? 'large' : 'standard';
    this.btnScaleToggle.setAttribute('aria-pressed', String(this.save.largeText));
    this.scaleLabel.textContent = this.save.largeText ? '大字：开' : '大字：关';

    this.sound.setMuted(this.save.muted);
    this.btnSoundToggle.setAttribute('aria-pressed', String(this.save.muted));
    this.soundIcon.textContent = this.save.muted ? '🔇' : '🔊';
    this.soundLabel.textContent = this.save.muted ? '音效关' : '音效开';
  }

  private bindEvents(): void {
    window.addEventListener('resize', () => this.renderer.resize());
    if (typeof ResizeObserver !== 'undefined' && this.canvas.parentElement) {
      const ro = new ResizeObserver(() => this.renderer.resize());
      ro.observe(this.canvas.parentElement);
    }

    // Pointer interaction on Canvas (supports both click-click and drag-swap smoothly!)
    this.canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e));
    this.canvas.addEventListener('pointermove', (e) => this.onPointerMove(e));
    this.canvas.addEventListener('pointerup', (e) => this.onPointerUp(e));
    this.canvas.addEventListener('pointerleave', () => {
      this.renderer.hoverPos = null;
    });

    // Topbar controls
    this.btnScaleToggle.addEventListener('click', () => {
      this.save.largeText = !this.save.largeText;
      writeSave(this.save);
      this.applyPreferences();
      window.setTimeout(() => this.renderer.resize(), 40);
    });

    this.btnSoundToggle.addEventListener('click', () => {
      this.save.muted = !this.save.muted;
      writeSave(this.save);
      this.applyPreferences();
      if (!this.save.muted) this.sound.playSelect();
    });

    this.btnLevelSelect.addEventListener('click', () => {
      this.levelSelectPage = Math.floor((this.board.config.level - 1) / 16);
      this.openLevelSelectModal();
    });

    this.btnSave.addEventListener('click', () => this.openSaveTransferModal());
    this.btnHelp.addEventListener('click', () => this.openHelpModal());
    this.btnRestart.addEventListener('click', () => this.openRestartConfirmModal());

    // Helper tools
    this.toolHintBtn.addEventListener('click', () => this.triggerHint());
    this.toolUndoBtn.addEventListener('click', () => this.triggerUndo());
    this.toolHammerBtn.addEventListener('click', () => this.toggleHammerMode());
    this.toolShuffleBtn.addEventListener('click', () => void this.triggerManualShuffle());

    // Modal backdrop dismiss (only for dismissable dialogs such as Help / Level Select / Restart Confirm)
    this.modalBackdrop.addEventListener('click', (e) => {
      if (e.target === this.modalBackdrop && this.modalDismissable) {
        this.closeModal();
      }
    });

    window.addEventListener('keydown', (e) => {
      if (this.inVictoryFinale && (e.key === 'Escape' || e.key === ' ' || e.key === 'Enter')) {
        e.preventDefault();
        this.renderer.requestSkipPlayback();
        return;
      }
      if (e.key === 'Escape') {
        if (this.hammerMode) this.setHammerMode(false);
        else if (!this.modalBackdrop.hidden && this.modalDismissable) this.closeModal();
      } else if ((e.key === 'h' || e.key === 'H') && this.board.status === 'playing' && this.modalBackdrop.hidden) {
        this.triggerHint();
      } else if ((e.key === 'z' || e.key === 'Z') && this.board.status === 'playing' && this.modalBackdrop.hidden) {
        this.triggerUndo();
      }
    });

    document.addEventListener('visibilitychange', () => {
      this.lastRechargeTick = performance.now();
      if (document.visibilityState !== 'visible') {
        writeSave(this.save);
      }
    });

    window.addEventListener('beforeunload', () => {
      writeSave(this.save);
    });
  }

  private areAllToolsFull(): boolean {
    return TOOL_ORDER.every((k) => this.save.tools[k] >= TOOL_CAPS[k]);
  }

  private pickNextToolToRecharge(): ToolKey | null {
    let bestKey: ToolKey | null = null;
    let bestCount = Infinity;
    for (let offset = 0; offset < TOOL_ORDER.length; offset++) {
      const idx = (this.save.toolRechargeCursor + offset) % TOOL_ORDER.length;
      const key = TOOL_ORDER[idx];
      const count = this.save.tools[key];
      if (count < TOOL_CAPS[key] && count < bestCount) {
        bestCount = count;
        bestKey = key;
      }
    }
    return bestKey;
  }

  private startRechargeLoop(): void {
    this.lastRechargeTick = performance.now();
    this.lastRechargePersist = this.lastRechargeTick;
    window.setInterval(() => {
      const now = performance.now();
      const delta = now - this.lastRechargeTick;
      this.lastRechargeTick = now;

      if (document.visibilityState !== 'visible') return;
      if (this.areAllToolsFull()) {
        if (this.save.toolRechargeElapsedMs !== 0) {
          this.save.toolRechargeElapsedMs = 0;
          writeSave(this.save);
        }
        this.updateRechargeUi();
        return;
      }

      this.advanceOnlineTime(Math.min(1000, Math.max(0, delta)), false);

      if (now - this.lastRechargePersist >= RECHARGE_PERSIST_MS) {
        this.lastRechargePersist = now;
        writeSave(this.save);
      }
    }, RECHARGE_TICK_MS);
  }

  private advanceOnlineTime(deltaMs: number, forcePersist = true): ToolKey[] {
    const awarded: ToolKey[] = [];
    if (deltaMs <= 0) {
      this.updateRechargeUi();
      return awarded;
    }

    if (this.areAllToolsFull()) {
      this.save.toolRechargeElapsedMs = 0;
      if (forcePersist) writeSave(this.save);
      this.updateRechargeUi();
      return awarded;
    }

    this.save.toolRechargeElapsedMs += Math.floor(deltaMs);

    while (this.save.toolRechargeElapsedMs >= TOOL_RECHARGE_INTERVAL_MS) {
      const nextTool = this.pickNextToolToRecharge();
      if (!nextTool) {
        this.save.toolRechargeElapsedMs = 0;
        break;
      }
      this.save.toolRechargeElapsedMs -= TOOL_RECHARGE_INTERVAL_MS;
      this.save.tools[nextTool] = Math.min(TOOL_CAPS[nextTool], this.save.tools[nextTool] + 1);
      const awardedIdx = TOOL_ORDER.indexOf(nextTool);
      this.save.toolRechargeCursor = (awardedIdx + 1) % TOOL_ORDER.length;
      awarded.push(nextTool);

      if (this.areAllToolsFull()) {
        this.save.toolRechargeElapsedMs = 0;
        break;
      }
    }

    if (awarded.length > 0 || forcePersist) {
      writeSave(this.save);
    }

    if (awarded.length > 0) {
      const lastAwarded = awarded[awarded.length - 1];
      this.sound.playRechargeGift();
      this.showBanner(`🎁 在线伴玩奖励：获得「${TOOL_LABELS[lastAwarded]}」+1`, 2800);
      this.flashAwardedTool(lastAwarded);
      this.updateHud();
    } else {
      this.updateRechargeUi();
    }

    return awarded;
  }

  private flashAwardedTool(key: ToolKey): void {
    const btnMap: Record<ToolKey, HTMLButtonElement> = {
      hint: this.toolHintBtn,
      undo: this.toolUndoBtn,
      hammer: this.toolHammerBtn,
      shuffle: this.toolShuffleBtn,
    };
    const btn = btnMap[key];
    btn.classList.remove('just-awarded');
    void btn.offsetWidth;
    btn.classList.add('just-awarded');
    window.setTimeout(() => btn.classList.remove('just-awarded'), 900);
  }

  private formatCountdown(ms: number): string {
    const totalSec = Math.max(0, Math.ceil(ms / 1000));
    const min = Math.floor(totalSec / 60);
    const sec = totalSec % 60;
    return `${String(min).padStart(2, '0')}:${String(sec).padStart(2, '0')}`;
  }

  private updateRechargeUi(): void {
    const full = this.areAllToolsFull();
    this.rechargeBox.classList.toggle('is-full', full);
    if (full) {
      this.rechargeStatusBadge.textContent = '锦囊已满';
      this.rechargeText.textContent = '锦囊已满';
      this.rechargeFill.style.width = '100%';
    } else {
      const remainMs = Math.max(0, TOOL_RECHARGE_INTERVAL_MS - this.save.toolRechargeElapsedMs);
      const pct = Math.min(100, (this.save.toolRechargeElapsedMs / TOOL_RECHARGE_INTERVAL_MS) * 100);
      this.rechargeStatusBadge.textContent = '在线补给中';
      this.rechargeText.textContent = `在线补给 ${this.formatCountdown(remainMs)} → +1 道具`;
      this.rechargeFill.style.width = `${pct.toFixed(1)}%`;
    }
  }

  loadLevel(levelNum: number): void {
    const level = Math.max(1, Math.floor(levelNum));
    this.levelToken++;
    this.inVictoryFinale = false;
    this.lastWinBonusTool = null;
    this.closeModal();
    this.setHammerMode(false);

    this.save.currentLevel = level;
    if (level > this.save.highestUnlockedLevel) {
      this.save.highestUnlockedLevel = level;
    }
    writeSave(this.save);

    this.board = new MatchBoard(generateLevel(level));
    this.syncDisplayCounters();
    this.renderer.setBoard(this.board);
    this.renderer.resize();
    this.updateHud();
    this.resetIdleTimer();
    this.showBanner(`第 ${level} 关 · ${this.board.config.templateName}`, 1800);
  }

  private onPointerDown(e: PointerEvent): void {
    if (this.inVictoryFinale) {
      this.renderer.requestSkipPlayback();
      return;
    }
    if (this.renderer.isAnimating() || this.board.status !== 'playing') return;
    const pos = this.renderer.clientToCell(e.clientX, e.clientY);
    if (!pos) {
      this.renderer.selectedPos = null;
      return;
    }

    this.resetIdleTimer();
    this.renderer.hintMove = null;

    // Hammer tool active
    if (this.hammerMode) {
      void this.applyHammerAt(pos);
      return;
    }

    const cell = this.board.grid[pos.r][pos.c];
    if (cell.crate > 0 || cell.vine || !cell.tile) {
      this.sound.playInvalid();
      this.renderer.selectedPos = null;
      return;
    }

    // If a neighbor is already selected, swap right away!
    if (this.renderer.selectedPos) {
      const prev = this.renderer.selectedPos;
      if (prev.r === pos.r && prev.c === pos.c) {
        this.renderer.selectedPos = null;
        return;
      }
      if (Math.abs(prev.r - pos.r) + Math.abs(prev.c - pos.c) === 1) {
        this.renderer.selectedPos = null;
        void this.executeSwap(prev, pos);
        return;
      }
    }

    this.renderer.selectedPos = pos;
    this.sound.playSelect();
    this.dragStart = { pos, x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      // Ignore synthetic events without active pointer capture
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const hover = this.renderer.clientToCell(e.clientX, e.clientY);
    this.renderer.hoverPos = hover;

    if (!this.dragStart || this.renderer.isAnimating() || this.board.status !== 'playing') return;
    const dx = e.clientX - this.dragStart.x;
    const dy = e.clientY - this.dragStart.y;
    const threshold = window.innerWidth <= 860 ? 16 : 22;
    if (Math.hypot(dx, dy) < threshold) return;

    const from = this.dragStart.pos;
    const to: Pos =
      Math.abs(dx) >= Math.abs(dy)
        ? { r: from.r, c: from.c + (dx > 0 ? 1 : -1) }
        : { r: from.r + (dy > 0 ? 1 : -1), c: from.c };

    this.dragStart = null;
    this.renderer.selectedPos = null;
    void this.executeSwap(from, to);
  }

  private onPointerUp(e: PointerEvent): void {
    if (this.dragStart && this.dragStart.pointerId === e.pointerId) {
      this.dragStart = null;
    }
  }

  private async executeSwap(a: Pos, b: Pos): Promise<void> {
    if (this.renderer.isAnimating() || this.board.status !== 'playing') return;
    if (!this.board.canSwapPair(a, b)) {
      this.sound.playInvalid();
      return;
    }

    const res = this.board.trySwap(a, b);
    await this.playBoardEvents(res.events);
    this.afterActionSettled();
  }

  private async applyHammerAt(pos: Pos): Promise<void> {
    if (this.save.tools.hammer <= 0 || this.renderer.isAnimating()) return;
    const res = this.board.useHammer(pos);
    if (!res.valid) {
      this.sound.playInvalid();
      this.showBanner('请点击一个可敲碎的障碍或果花格子', 1600);
      return;
    }
    this.save.tools.hammer--;
    writeSave(this.save);
    this.setHammerMode(false);
    await this.playBoardEvents(res.events);
    this.afterActionSettled();
  }

  private async triggerManualShuffle(): Promise<void> {
    if (this.save.tools.shuffle <= 0 || this.renderer.isAnimating() || this.board.status !== 'playing') return;
    this.setHammerMode(false);
    this.renderer.selectedPos = null;
    this.renderer.hintMove = null;
    this.save.tools.shuffle--;
    writeSave(this.save);
    const events = this.board.manualShuffle();
    await this.playBoardEvents(events);
    this.afterActionSettled();
  }

  private triggerHint(): void {
    if (this.renderer.isAnimating() || this.board.status !== 'playing') return;
    if (this.renderer.hintMove) {
      this.sound.playHint();
      this.showBanner('金色闪烁的相邻两格即可消除 💡', 1800);
      return;
    }
    if (this.save.tools.hint <= 0) {
      this.sound.playInvalid();
      this.showBanner('提示道具已用完，在线游玩自动补给中 ⏳', 2000);
      return;
    }
    const hint = this.board.findBestHint();
    if (hint) {
      this.save.tools.hint--;
      writeSave(this.save);
      this.renderer.hintMove = hint;
      this.sound.playHint();
      this.updateHud();
      this.showBanner(hint.isCombo ? '发现强力特效组合！快交换闪烁的两格 ✨' : '试试交换金色闪烁的相邻两格 💡', 2400);
    }
  }

  private triggerUndo(): void {
    if (this.renderer.isAnimating()) return;
    if (this.save.tools.undo <= 0 || !this.board.canUndo()) return;
    this.setHammerMode(false);
    this.renderer.selectedPos = null;
    this.renderer.hintMove = null;
    if (this.board.undo()) {
      this.save.tools.undo--;
      writeSave(this.save);
      this.syncDisplayCounters();
      this.renderer.syncDisplayGridFromBoard();
      this.sound.playUndo();
      this.closeModal();
      this.updateHud();
      this.resetIdleTimer();
      this.showBanner('已撤回上一步，请放心思考 ↩', 1600);
    }
  }

  private toggleHammerMode(): void {
    if (this.save.tools.hammer <= 0 || this.renderer.isAnimating() || this.board.status !== 'playing') return;
    const next = !this.hammerMode;
    this.setHammerMode(next);
    if (next) this.sound.playSelect();
  }

  private setHammerMode(active: boolean): void {
    this.hammerMode = active;
    this.renderer.hammerMode = active;
    this.renderer.selectedPos = null;
    this.toolHammerBtn.classList.toggle('active-mode', active);
    this.canvas.classList.toggle('hammer-cursor', active);
    if (active) {
      this.toolHintNote.textContent = '点击任意冰层、木箱、藤蔓或果花即可敲碎';
      this.toolHintNote.hidden = false;
      this.showBanner('敲碎锤已就绪，点击任意格即可敲碎 🔨', 2400);
    } else {
      this.toolHintNote.textContent = '';
      this.toolHintNote.hidden = true;
    }
  }

  private syncDisplayCounters(): void {
    this.displayScore = this.board.score;
    this.displayMoves = this.board.movesLeft;
    this.displayGoals = this.board.goals.map((g) => ({ ...g }));
  }

  private advanceDisplayCounters(ev?: BoardEvent): void {
    if (!ev) {
      this.syncDisplayCounters();
      return;
    }
    const incGoal = (type: LevelGoal['type'], color: number | undefined, delta: number) => {
      for (const g of this.displayGoals) {
        if (g.type !== type) continue;
        if (type === 'color' && g.color !== color) continue;
        g.current = Math.min(g.target, g.current + delta);
      }
    };
    if (ev.type === 'win_bonus_convert') {
      this.displayMoves = ev.movesLeftAfter;
      this.displayScore += ev.scoreDelta;
    } else if (ev.type === 'clear' || ev.type === 'hammer') {
      this.displayScore += ev.scoreDelta;
      for (const p of ev.popped) {
        if (p.tile.kind === 'normal' && p.tile.special !== 'rainbow') {
          incGoal('color', p.tile.color, 1);
        }
      }
      for (const hit of ev.obstacleHits) {
        if (hit.kind === 'ice') incGoal('ice', undefined, 1);
        else if (hit.kind === 'vine') incGoal('vine', undefined, 1);
        else if (hit.kind === 'crate' && hit.remaining === 0) incGoal('crate', undefined, 1);
      }
    } else if (ev.type === 'sachet_collect') {
      this.displayScore += ev.scoreDelta;
      incGoal('sachet', undefined, ev.positions.length);
    }
  }

  private async playBoardEvents(events: BoardEvent[]): Promise<void> {
    const token = this.levelToken;
    await this.renderer.playEvents(events, {
      onSound: (ev) => {
        if (this.levelToken === token) this.playEventSound(ev);
      },
      onStepUpdate: (ev) => {
        if (this.levelToken !== token) return;
        this.advanceDisplayCounters(ev);
        this.updateHud();
      },
      onBanner: (text) => {
        if (this.levelToken === token) this.showBanner(text, 2400);
      },
    });
    if (this.levelToken !== token) return;
    this.syncDisplayCounters();
  }

  private playObstacleHits(hits: ObstacleHitInfo[], baseDelay = 0): void {
    if (hits.length === 0) return;
    // Deduplicate by obstacle material kind, prioritizing full breaks (remaining === 0)
    const byKind = new Map<ObstacleHitInfo['kind'], boolean>();
    for (const hit of hits) {
      const broken = hit.remaining === 0;
      const prev = byKind.get(hit.kind);
      if (prev === undefined || broken) {
        byKind.set(hit.kind, broken);
      }
    }
    let idx = 0;
    for (const [kind, broken] of byKind.entries()) {
      this.sound.playObstacle(kind, broken, baseDelay + idx * 0.04);
      idx++;
    }
  }

  private playEventSound(ev: BoardEvent): void {
    if (ev.type === 'swap') {
      if (ev.valid) this.sound.playSwap();
      else this.sound.playInvalid();
    } else if (ev.type === 'combo_fx') {
      if (ev.fx === 'rainbow_rainbow') {
        this.sound.playRainbowCombo('mega');
      } else if (ev.fx === 'rainbow_striped' || ev.fx === 'rainbow_bomb' || ev.fx === 'rainbow_seeker') {
        this.sound.playRainbowCombo('combo');
      } else if (ev.fx === 'rainbow_color') {
        this.sound.playRainbowCombo('single');
      } else if (ev.fx === 'seeker_triple') {
        this.sound.playSeekerLaunch('triple');
      } else if (ev.fx === 'seeker_striped' || ev.fx === 'seeker_bomb') {
        this.sound.playSeekerLaunch('combo');
      } else if (ev.fx === 'seeker_launch') {
        this.sound.playSeekerLaunch('single');
      } else if (ev.fx === 'mega_bomb') {
        this.sound.playBombBlast('mega');
      } else if (ev.fx === 'bomb_pulse2') {
        this.sound.playBombBlast('pulse2');
      } else if (ev.fx === 'bomb') {
        this.sound.playBombBlast('normal');
      } else if (ev.fx === 'giant_cross') {
        this.sound.playLineBlast('giant');
      } else if (ev.fx === 'cross') {
        this.sound.playLineBlast('cross');
      } else {
        this.sound.playLineBlast('single');
      }
    } else if (ev.type === 'win_bonus_convert') {
      this.sound.playWinBonusPop(this.bonusPopIndex++);
    } else if (ev.type === 'clear') {
      if (ev.popped.length > 0) {
        this.sound.playMatch(ev.chain);
      }
      if (ev.specialsSpawned.length > 0) {
        this.sound.playSpecialCreate();
      }
      this.playObstacleHits(ev.obstacleHits, 0.025);
    } else if (ev.type === 'sachet_collect') {
      this.sound.playSachetCollect();
    } else if (ev.type === 'hammer') {
      this.sound.playHammer();
      this.playObstacleHits(ev.obstacleHits, 0.03);
    } else if (ev.type === 'shuffle') {
      this.sound.playShuffle();
    }
  }

  private afterActionSettled(): void {
    const token = this.levelToken;
    this.updateHud();
    if (this.board.status === 'won') {
      this.clearIdleTimer();
      void this.playVictoryFinale(token);
      return;
    }
    if (this.board.status === 'lost') {
      this.clearIdleTimer();
      this.sound.playLose();
      window.setTimeout(() => {
        if (this.levelToken === token) this.openLoseModal();
      }, 300);
      return;
    }
    this.resetIdleTimer();
  }

  private async playVictoryFinale(token: number): Promise<void> {
    if (this.board.movesLeft > 0) {
      this.inVictoryFinale = true;
      this.bonusPopIndex = 0;
      this.showBanner('✨ 清欢盛放！余步化特效（点击可跳过）', 2200);
      const finaleEvents = this.board.runVictoryBonus();
      await this.playBoardEvents(finaleEvents);
      this.inVictoryFinale = false;
      if (this.levelToken !== token) return;
    }

    this.syncDisplayCounters();
    this.recordWin();
    this.updateHud();
    this.sound.playWin();
    window.setTimeout(() => {
      if (this.levelToken === token) this.openVictoryModal();
    }, 280);
  }

  private recordWin(): void {
    const lvl = this.board.config.level;
    const key = String(lvl);
    const stars = Math.max(1, this.board.getStars());
    this.save.starsByLevel[key] = Math.max(this.save.starsByLevel[key] || 0, stars);
    this.save.bestScoreByLevel[key] = Math.max(this.save.bestScoreByLevel[key] || 0, this.board.score);
    this.save.highestUnlockedLevel = Math.max(this.save.highestUnlockedLevel, lvl + 1);

    // Every 5th level (赏花特辑关) grants +1 bonus tool on clear!
    this.lastWinBonusTool = null;
    if (this.board.config.isHarvest) {
      const nextTool = this.pickNextToolToRecharge();
      if (nextTool) {
        this.save.tools[nextTool] = Math.min(TOOL_CAPS[nextTool], this.save.tools[nextTool] + 1);
        this.lastWinBonusTool = nextTool;
        this.flashAwardedTool(nextTool);
      }
    }

    writeSave(this.save);
  }

  private resetIdleTimer(): void {
    this.clearIdleTimer();
    // Only provide gentle automatic idle hint on Level 1 (tutorial) so Hint tool stays strategic!
    if (this.board.status !== 'playing' || this.board.config.level !== 1) return;
    this.idleTimer = window.setTimeout(() => {
      if (this.renderer.isAnimating() || this.board.status !== 'playing' || !this.modalBackdrop.hidden) return;
      const hint = this.board.findBestHint();
      if (hint) {
        this.renderer.hintMove = hint;
      }
    }, IDLE_HINT_MS);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer !== null) {
      window.clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private showBanner(text: string, ms = 2200): void {
    this.boardBanner.textContent = text;
    this.boardBanner.hidden = false;
    if (this.bannerTimer !== null) window.clearTimeout(this.bannerTimer);
    this.bannerTimer = window.setTimeout(() => {
      this.boardBanner.hidden = true;
    }, ms);
  }

  private goalLabel(goal: LevelGoal): string {
    if (goal.type === 'color' && goal.color !== undefined) return TILE_METAS[goal.color].name;
    if (goal.type === 'ice') return '融化冰层';
    if (goal.type === 'crate') return '打开木箱';
    if (goal.type === 'vine') return '解开藤蔓';
    return '收集香囊';
  }

  private updateHud(): void {
    const cfg = this.board.config;
    this.btnLevelSelect.classList.toggle('is-blossom-special', cfg.isHarvest);
    this.hudLevelLabel.textContent = cfg.isHarvest ? `✿ 第 ${cfg.level} 关` : `第 ${cfg.level} 关`;
    this.hudTemplateName.textContent = cfg.isHarvest ? `${cfg.templateName} · 赏花特辑` : cfg.templateName;

    this.hudMoves.textContent = String(this.displayMoves);
    this.movesBox.classList.toggle('low-moves', this.displayMoves <= 5 && this.board.status === 'playing');

    this.hudScore.textContent = this.displayScore.toLocaleString('zh-CN');
    const maxStarScore = cfg.starThresholds[2];
    const pct = Math.min(100, Math.round((this.displayScore / maxStarScore) * 100));
    this.hudStarFill.style.transition = this.displayScore === 0 ? 'none' : '';
    this.hudStarFill.style.width = `${pct}%`;

    const [s1, s2, s3] = cfg.starThresholds;
    const earnedStars = this.displayScore >= s3 ? 3 : this.displayScore >= s2 ? 2 : this.displayScore >= s1 ? 1 : 0;
    const starNodes = this.hudStars.querySelectorAll<HTMLElement>('.star-dot');
    starNodes.forEach((node) => {
      const idx = Number(node.dataset.star);
      node.classList.toggle('earned', idx <= earnedStars);
    });

    this.hudColorBadge.textContent = `${cfg.colorCount}色果花`;

    // Render Goal Chips (using animated displayGoals so HUD ticks in real time with visuals!)
    this.goalsList.innerHTML = this.displayGoals
      .map((g) => {
        const remain = Math.max(0, g.target - g.current);
        const done = remain === 0;
        const pct = g.target > 0 ? Math.min(100, Math.round((g.current / g.target) * 100)) : 100;
        return `
          <div class="goal-chip ${done ? 'done' : ''}">
            <div class="goal-icon">${getGoalIconSvg(g.type, g.color)}</div>
            <div class="goal-info">
              <span class="goal-name">${this.goalLabel(g)}</span>
              <span class="goal-remain">${done ? '<span class="goal-check">✓</span> 已完成' : `剩 ${remain}`}</span>
              <div class="goal-progress-track" aria-hidden="true">
                <div class="goal-progress-fill" style="width: ${pct}%"></div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    if (cfg.introTip) {
      this.levelTip.textContent = cfg.introTip;
      this.levelTip.hidden = false;
    } else {
      this.levelTip.hidden = true;
    }

    // Tool counters, disabled states & online recharge bar
    const { hint, undo, hammer, shuffle } = this.save.tools;
    this.countHint.textContent = String(hint);
    this.countUndo.textContent = String(undo);
    this.countHammer.textContent = String(hammer);
    this.countShuffle.textContent = String(shuffle);

    this.toolHintBtn.disabled = hint <= 0 && !this.renderer.hintMove;
    this.toolUndoBtn.disabled = undo <= 0 || !this.board.canUndo();
    this.toolHammerBtn.disabled = hammer <= 0;
    this.toolShuffleBtn.disabled = shuffle <= 0;

    this.toolHintBtn.dataset.tip = hint <= 0 ? '在线游玩自动补给' : TOOL_DESCRIPTIONS.hint;
    this.toolUndoBtn.dataset.tip = undo <= 0 ? '在线游玩自动补给' : TOOL_DESCRIPTIONS.undo;
    this.toolHammerBtn.dataset.tip = hammer <= 0 ? '在线游玩自动补给' : TOOL_DESCRIPTIONS.hammer;
    this.toolShuffleBtn.dataset.tip = shuffle <= 0 ? '在线游玩自动补给' : TOOL_DESCRIPTIONS.shuffle;

    if (!this.hammerMode) {
      this.toolHintNote.hidden = true;
    }
    this.updateRechargeUi();
  }

  private openModal(html: string, dismissable = true): void {
    this.modalDismissable = dismissable;
    this.modalCard.innerHTML = html;
    this.modalBackdrop.hidden = false;
  }

  private closeModal(): void {
    this.modalBackdrop.hidden = true;
    this.modalCard.innerHTML = '';
  }

  private applyImportedSave(importedData: SaveData): void {
    const normalized = normalizeSaveData(importedData);
    writeSave(normalized);
    this.save = normalized;
    this.applyPreferences();

    const targetLevel = Math.min(this.save.currentLevel, this.save.highestUnlockedLevel);
    this.levelToken++;
    this.inVictoryFinale = false;
    this.lastWinBonusTool = null;
    this.closeModal();
    this.setHammerMode(false);

    this.board = new MatchBoard(generateLevel(targetLevel));
    this.syncDisplayCounters();
    this.renderer.setBoard(this.board);
    this.renderer.resize();
    this.updateHud();
    this.resetIdleTimer();
    window.setTimeout(() => this.renderer.resize(), 40);

    this.sound.playRechargeGift();
    this.showBanner('存档已导入并立即生效', 2800);
  }

  private openSaveTransferModal(): void {
    if (this.renderer.isAnimating() || this.inVictoryFinale) return;

    const envelope = buildSaveEnvelope(this.save);
    const saveCode = encodeSaveCode(envelope);
    const currentSummary = summarizeSaveData(this.save);

    this.openModal(
      `
      <div class="modal-header">
        <h2 class="modal-title"><span class="save-emblem" aria-hidden="true">💾</span> 存档管理与转移</h2>
        <button id="m-close" class="modal-close" type="button" aria-label="关闭">✕</button>
      </div>

      <section class="save-section save-summary-card" aria-label="当前浏览器存档概览">
        <div class="save-section-title">当前浏览器存档概览</div>
        <div class="save-summary-grid">
          <div class="save-stat">
            <span class="save-stat-label">当前关卡</span>
            <strong class="save-stat-val">第 ${currentSummary.currentLevel} 关</strong>
            <span class="save-stat-sub">已解锁至第 ${currentSummary.highestUnlockedLevel} 关</span>
          </div>
          <div class="save-stat">
            <span class="save-stat-label">已获总星数</span>
            <strong class="save-stat-val">★ ${currentSummary.totalStars}</strong>
            <span class="save-stat-sub">本地实时保存</span>
          </div>
          <div class="save-stat">
            <span class="save-stat-label">锦囊道具</span>
            <strong class="save-stat-val">${currentSummary.totalTools} 个</strong>
            <span class="save-stat-sub">跨关持久保留</span>
          </div>
        </div>
      </section>

      <section class="save-section">
        <div class="save-section-title">一、导出备份（换手机 / 换浏览器用）</div>
        <textarea
          id="save-export-code"
          class="save-code-box"
          readonly
          rows="3"
          aria-label="单行存档码"
          spellcheck="false"
        >${saveCode}</textarea>
        <div class="save-btn-row">
          <button id="btn-copy-save-code" class="btn-primary save-btn-main" type="button">📋 复制存档码</button>
          <button id="btn-select-save-code" class="btn-secondary" type="button">全选</button>
          <button id="btn-export-save-file" class="btn-amber save-btn-main" type="button">⬇ 导出存档文件 (.json)</button>
        </div>
        <p id="save-export-msg" class="save-feedback" role="status" aria-live="polite" hidden></p>
      </section>

      <section class="save-section">
        <div class="save-section-title">二、导入存档（支持存档码或 .json 文件）</div>
        <label class="save-file-drop" for="save-file-input">
          <span class="save-file-icon" aria-hidden="true">📂</span>
          <span class="save-file-text">选择存档文件导入 (.json / .txt)</span>
          <input id="save-file-input" class="save-file-input" type="file" accept=".json,.txt,application/json,text/plain" />
        </label>
        <textarea
          id="save-import-input"
          class="save-code-box save-code-input"
          rows="3"
          placeholder="长按或粘贴 JOYM1:... 存档码，或粘贴导出的 JSON 内容"
          aria-label="粘贴存档码或 JSON"
          spellcheck="false"
        ></textarea>
        <div class="save-btn-row">
          <button id="btn-paste-clipboard" class="btn-secondary save-btn-main" type="button">📋 读取剪贴板</button>
          <button id="btn-verify-import" class="btn-primary save-btn-main" type="button">🔍 校验并预览存档</button>
        </div>
        <p id="save-import-error" class="save-error-box" role="alert" hidden></p>
        <div id="save-import-preview" class="save-preview-card" hidden>
          <div class="save-preview-head">✓ 校验通过 · 待导入存档概览</div>
          <div id="save-preview-body" class="save-preview-grid"></div>
          <div class="save-btn-row save-preview-actions">
            <button id="btn-cancel-import" class="btn-secondary" type="button">取消</button>
            <button id="btn-confirm-import" class="btn-amber save-btn-main" type="button">确认覆盖当前存档</button>
          </div>
        </div>
      </section>
    `,
      true,
    );

    const exportBox = document.getElementById('save-export-code') as HTMLTextAreaElement | null;
    const exportMsg = document.getElementById('save-export-msg') as HTMLElement | null;
    const fileInput = document.getElementById('save-file-input') as HTMLInputElement | null;
    const importBox = document.getElementById('save-import-input') as HTMLTextAreaElement | null;
    const importErr = document.getElementById('save-import-error') as HTMLElement | null;
    const previewCard = document.getElementById('save-import-preview') as HTMLElement | null;
    const previewBody = document.getElementById('save-preview-body') as HTMLElement | null;

    let pendingImport: Extract<ParseSaveResult, { ok: true }> | null = null;

    const setExportMsg = (msg: string, isWarn = false) => {
      if (!exportMsg) return;
      exportMsg.textContent = msg;
      exportMsg.classList.toggle('is-warn', isWarn);
      exportMsg.hidden = false;
    };

    const clearImportFeedback = () => {
      pendingImport = null;
      if (importErr) {
        importErr.textContent = '';
        importErr.hidden = true;
      }
      if (previewCard) previewCard.hidden = true;
    };

    const showImportError = (msg: string) => {
      pendingImport = null;
      if (previewCard) previewCard.hidden = true;
      if (importErr) {
        importErr.textContent = msg;
        importErr.hidden = false;
      }
    };

    const runValidateAndPreview = (rawText: string) => {
      const res = parseSaveInput(rawText);
      if (!res.ok) {
        this.sound.playInvalid();
        showImportError(res.error);
        return;
      }
      pendingImport = res;
      if (importErr) importErr.hidden = true;
      if (previewBody) {
        const expTime = formatExportTime(res.envelope.exportedAt);
        previewBody.innerHTML = `
          <div class="save-preview-item"><span>导出时间</span><strong>${expTime}</strong></div>
          <div class="save-preview-item"><span>目标关卡</span><strong>第 ${res.summary.currentLevel} 关（已解锁至第 ${res.summary.highestUnlockedLevel} 关）</strong></div>
          <div class="save-preview-item"><span>已获总星数</span><strong>★ ${res.summary.totalStars}</strong></div>
          <div class="save-preview-item"><span>锦囊道具</span><strong>${res.summary.totalTools} 个</strong></div>
        `;
      }
      if (previewCard) {
        previewCard.hidden = false;
        previewCard.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      }
      this.sound.playSelect();
    };

    document.getElementById('m-close')?.addEventListener('click', () => this.closeModal());

    exportBox?.addEventListener('click', () => {
      exportBox.focus();
      exportBox.select();
      exportBox.setSelectionRange(0, exportBox.value.length);
    });

    document.getElementById('btn-select-save-code')?.addEventListener('click', () => {
      if (!exportBox) return;
      exportBox.focus();
      exportBox.select();
      exportBox.setSelectionRange(0, exportBox.value.length);
      this.sound.playSelect();
      setExportMsg('已全选存档码，可手动复制');
    });

    document.getElementById('btn-copy-save-code')?.addEventListener('click', () => {
      void copyTextWithFallback(saveCode, exportBox).then((ok) => {
        if (ok) {
          this.sound.playSelect();
          setExportMsg('✓ 存档码已复制到剪贴板，去另一台设备粘贴即可恢复');
        } else {
          setExportMsg('当前浏览器限制自动复制，已为你选中上方文本框，请长按复制', true);
          if (exportBox) {
            exportBox.focus();
            exportBox.select();
            exportBox.setSelectionRange(0, exportBox.value.length);
          }
        }
      });
    });

    document.getElementById('btn-export-save-file')?.addEventListener('click', () => {
      const filename = downloadSaveFile(envelope);
      this.sound.playSelect();
      setExportMsg(`✓ 已导出存档文件：${filename}`);
    });

    fileInput?.addEventListener('change', () => {
      const file = fileInput.files?.[0];
      if (!file) return;
      const reader = new FileReader();
      reader.onload = () => {
        const text = typeof reader.result === 'string' ? reader.result : '';
        if (importBox) importBox.value = text.trim();
        runValidateAndPreview(text);
      };
      reader.onerror = () => {
        showImportError('读取所选文件失败，请确认文件完整后重试');
      };
      reader.readAsText(file, 'utf-8');
      fileInput.value = '';
    });

    importBox?.addEventListener('input', () => {
      if (pendingImport || (importErr && !importErr.hidden)) {
        clearImportFeedback();
      }
    });

    document.getElementById('btn-paste-clipboard')?.addEventListener('click', () => {
      void readClipboardWithFallback().then((res) => {
        if (!res.ok) {
          showImportError(res.reason);
          importBox?.focus();
          return;
        }
        if (importBox) importBox.value = res.text.trim();
        runValidateAndPreview(res.text);
      });
    });

    document.getElementById('btn-verify-import')?.addEventListener('click', () => {
      runValidateAndPreview(importBox?.value ?? '');
    });

    document.getElementById('btn-cancel-import')?.addEventListener('click', () => {
      clearImportFeedback();
      this.sound.playSelect();
    });

    document.getElementById('btn-confirm-import')?.addEventListener('click', () => {
      if (!pendingImport) return;
      this.applyImportedSave(pendingImport.data);
    });
  }

  private openRestartConfirmModal(): void {
    if (this.renderer.isAnimating() || this.inVictoryFinale) return;
    const lvl = this.board.config.level;
    this.openModal(
      `
      <div class="modal-header">
        <h2 class="modal-title"><span class="confirm-emblem" aria-hidden="true">↻</span> 重新开始第 ${lvl} 关？</h2>
        <button id="m-close" class="modal-close" type="button" aria-label="关闭">✕</button>
      </div>
      <p class="confirm-desc">
        当前剩余步数与已收集进度将重置，是否重开本关？
      </p>
      <div class="modal-actions">
        <button id="m-cancel-restart" class="btn-secondary" type="button">继续本关</button>
        <button id="m-confirm-restart" class="btn-amber" type="button">确认重玩</button>
      </div>
    `,
      true,
    );

    document.getElementById('m-close')?.addEventListener('click', () => this.closeModal());
    document.getElementById('m-cancel-restart')?.addEventListener('click', () => this.closeModal());
    document.getElementById('m-confirm-restart')?.addEventListener('click', () => this.loadLevel(lvl));
  }

  private openVictoryModal(): void {
    const lvl = this.board.config.level;
    const stars = Math.max(1, this.board.getStars());
    const best = this.save.bestScoreByLevel[String(lvl)] || this.board.score;
    const starHtml = [1, 2, 3]
      .map((i) => `<span class="${i <= stars ? 'lit' : 'dim'}">★</span>`)
      .join('');
    const blossomBonusHtml = this.lastWinBonusTool
      ? `<div class="blossom-reward-pill">✿ 赏花特辑关奖励：获赠「${TOOL_LABELS[this.lastWinBonusTool]}」+1</div>`
      : '';

    this.openModal(
      `
      <div class="modal-header">
        <h2 class="modal-title">🎉 第 ${lvl} 关 · 清欢过关！</h2>
      </div>
      <div class="modal-stars" aria-label="获得 ${stars} 颗星">${starHtml}</div>
      ${blossomBonusHtml}
      <div class="modal-stats">
        <div class="stat-box">
          <span class="stat-label">本关得分</span>
          <span class="stat-val">${this.board.score.toLocaleString('zh-CN')}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">最高纪录</span>
          <span class="stat-val">${best.toLocaleString('zh-CN')}</span>
        </div>
        <div class="stat-box">
          <span class="stat-label">最高连消</span>
          <span class="stat-val">×${this.board.maxChain}</span>
        </div>
      </div>
      <div class="modal-actions">
        <button id="m-next-level" class="btn-primary" type="button">进入第 ${lvl + 1} 关 →</button>
        <button id="m-replay" class="btn-secondary" type="button">重玩本关</button>
      </div>
    `,
      false,
    );

    document.getElementById('m-next-level')?.addEventListener('click', () => this.loadLevel(lvl + 1));
    document.getElementById('m-replay')?.addEventListener('click', () => this.loadLevel(lvl));
  }

  private openLoseModal(): void {
    const lvl = this.board.config.level;
    const canUndoNow = this.save.tools.undo > 0 && this.board.canUndo();
    this.openModal(
      `
      <div class="modal-header">
        <h2 class="modal-title">步数用完啦，差一点就过关！</h2>
      </div>
      <p style="margin: 8px 0 14px; font-size: var(--fs-md); color: var(--ink-muted); line-height: 1.6;">
        换个思路，善用条纹、炸弹与 2×2 田字灵蝶组合就能轻松过关！
      </p>
      <div class="modal-actions">
        <button id="m-retry" class="btn-primary" type="button">↻ 重新挑战第 ${lvl} 关</button>
        ${canUndoNow ? `<button id="m-undo-last" class="btn-secondary" type="button">↩ 消耗 1 个撤回返回上一步</button>` : ''}
      </div>
    `,
      false,
    );

    document.getElementById('m-undo-last')?.addEventListener('click', () => this.triggerUndo());
    document.getElementById('m-retry')?.addEventListener('click', () => this.loadLevel(lvl));
  }

  private openLevelSelectModal(): void {
    const pageSize = 16;
    const start = this.levelSelectPage * pageSize + 1;
    const unlocked = this.save.highestUnlockedLevel;
    const totalStars = Object.values(this.save.starsByLevel).reduce((a, b) => a + b, 0);

    const tilesHtml: string[] = [];
    for (let i = 0; i < pageSize; i++) {
      const lvl = start + i;
      const isUnlocked = lvl <= unlocked;
      const isCurrent = lvl === this.board.config.level;
      const stars = this.save.starsByLevel[String(lvl)] || 0;
      const starText = isUnlocked ? '★'.repeat(stars) + '☆'.repeat(3 - stars) : '🔒';
      tilesHtml.push(`
        <button class="level-tile ${isCurrent ? 'current' : ''}" data-lvl="${lvl}" type="button" ${isUnlocked ? '' : 'disabled'}>
          <span class="level-tile-num">第 ${lvl} 关</span>
          <span class="level-tile-stars">${starText}</span>
        </button>
      `);
    }

    this.openModal(`
      <div class="modal-header">
        <h2 class="modal-title">关卡选择</h2>
        <button id="m-close" class="modal-close" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="level-select-summary">
        <span>已解锁至 <strong>第 ${unlocked} 关</strong></span>
        <span>累计星数：<strong>★ ${totalStars}</strong></span>
      </div>
      <div class="level-grid">${tilesHtml.join('')}</div>
      <div class="level-pager">
        <button id="m-prev-page" class="btn-secondary" type="button" ${this.levelSelectPage === 0 ? 'disabled' : ''}>← 上一页</button>
        <span style="font-weight: 700; color: var(--ink-muted);">第 ${start} ~ ${start + pageSize - 1} 关</span>
        <button id="m-next-page" class="btn-secondary" type="button">下一页 →</button>
      </div>
    `);

    document.getElementById('m-close')?.addEventListener('click', () => this.closeModal());
    document.getElementById('m-prev-page')?.addEventListener('click', () => {
      if (this.levelSelectPage > 0) {
        this.levelSelectPage--;
        this.openLevelSelectModal();
      }
    });
    document.getElementById('m-next-page')?.addEventListener('click', () => {
      this.levelSelectPage++;
      this.openLevelSelectModal();
    });
    this.modalCard.querySelectorAll<HTMLButtonElement>('.level-tile[data-lvl]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const lvl = Number(btn.dataset.lvl);
        if (lvl > 0) this.loadLevel(lvl);
      });
    });
  }

  private openHelpModal(): void {
    this.openModal(`
      <div class="modal-header">
        <h2 class="modal-title">清欢玩法与特效图鉴 <span class="version-badge">v0.1.7</span></h2>
        <button id="m-close" class="modal-close" type="button" aria-label="关闭">✕</button>
      </div>
      <div class="help-section">
        <h3>一、基础消除与特效合成</h3>
        <ul class="help-list">
          <li><strong>三连消除</strong>：点击或滑动交换相邻果花，凑齐 3 个相同即可消除。</li>
          <li><strong>2×2 田字四消（青玉灵蝶）</strong>：4 个同色果花排成正方形，合成灵蝶！滑动起飞精准击破当前最缺目标或冰/木箱/藤蔓障碍。</li>
          <li><strong>四连直线（条纹果花）</strong>：4 个排成一行或一列生成，与相邻任意普通果花交换即可在目标格清扫整行或整列。</li>
          <li><strong>L / T 形五消（区域炸弹）</strong>：生成金色光环炸弹，与相邻任意普通果花交换即可在目标格连爆两次 3×3 范围！</li>
          <li><strong>五连直线（七彩宝珠）</strong>：与任意果花交换，瞬间清除全盘该颜色果花。</li>
          <li><strong>自由滑移即爆</strong>：灵蝶、横/竖条纹、区域炸弹、七彩宝珠均无需凑三连，直接与相邻果花滑动即可在目标格引爆！</li>
        </ul>
      </div>
      <div class="help-section">
        <h3>二、超级特效两两互换组合</h3>
        <ul class="help-list">
          <li><strong>灵蝶 + 灵蝶</strong>：三蝶齐飞，精准打击 3 个关键目标/障碍！</li>
          <li><strong>灵蝶 + 条纹 / 炸弹</strong>：灵蝶携箭或携弹飞至关键目标格，落地引爆整行/整列或 3×3！</li>
          <li><strong>条纹 + 条纹 / 炸弹</strong>：十字清行或三行×三列巨型十字清扫！</li>
          <li><strong>炸弹 + 炸弹</strong>：5×5 双倍威力大爆破，直穿厚冰与木箱。</li>
          <li><strong>彩球 + 灵蝶 / 条纹 / 炸弹</strong>：同色果花全变灵蝶/条纹/炸弹漫天连发！</li>
          <li><strong>彩球 + 彩球</strong>：彩球共振，全屏大清扫！</li>
        </ul>
      </div>
      <div class="help-section">
        <h3>三、趣味障碍与赏花特辑</h3>
        <ul class="help-list">
          <li><strong>薄冰 / 厚冰</strong>：在冰格上消除 1 次或 2 次即可融化。</li>
          <li><strong>木箱 / 藤蔓锁</strong>：木箱旁消除 2 次打开；藤蔓锁原地匹配或用灵蝶即可剪断。</li>
          <li><strong>金香囊</strong>：消除下方果花，让香囊落到底部金色出口箭头即可收集。</li>
          <li><strong>✿ 赏花特辑关 & 盛放结算</strong>：每 5 关为赏花特辑关，过关额外赠 +1 锦囊道具；过关余步会化作清欢烟花加分！</li>
        </ul>
      </div>
      <div class="modal-actions">
        <button id="m-ok" class="btn-primary" type="button">知道了，开始游玩</button>
      </div>
    `);

    document.getElementById('m-close')?.addEventListener('click', () => this.closeModal());
    document.getElementById('m-ok')?.addEventListener('click', () => this.closeModal());
  }

  private exposeDebugHandle(): void {
    const win = window as unknown as Record<string, unknown>;
    win.__JOY_MATCH__ = {
      getState: () => ({
        level: this.board.config.level,
        templateName: this.board.config.templateName,
        movesLeft: this.board.movesLeft,
        score: this.board.score,
        status: this.board.status,
        goals: this.board.goals,
        hint: this.board.findBestHint(),
        animating: this.renderer.isAnimating(),
        largeText: this.save.largeText,
        hammerMode: this.hammerMode,
        supplies: { ...this.save.tools },
        rechargeElapsedMs: this.save.toolRechargeElapsedMs,
        allToolsFull: this.areAllToolsFull(),
      }),
      advanceOnlineTime: (ms: number) => this.advanceOnlineTime(ms, true),
      getCellScreenCenter: (r: number, c: number) => {
        const rect = this.canvas.getBoundingClientRect();
        const pt = this.renderer.cellCenter(r, c);
        return { x: rect.left + pt.x, y: rect.top + pt.y };
      },
      loadLevel: (n: number) => this.loadLevel(n),
      injectComboDemo: (
        type:
          | 'cross'
          | 'giant_cross'
          | 'mega_bomb'
          | 'rainbow_striped'
          | 'rainbow_bomb'
          | 'rainbow_rainbow'
          | 'seeker_triple'
          | 'seeker_striped'
          | 'seeker_bomb'
          | 'rainbow_seeker',
      ) => {
        // QA helper to place a pair of adjacent specials at (3,3) and (3,4)
        const c1 = this.board.grid[3][3];
        const c2 = this.board.grid[3][4];
        if (!c1.playable || !c2.playable) return false;
        c1.crate = 0;
        c2.crate = 0;
        c1.vine = false;
        c2.vine = false;
        const map: Record<
          typeof type,
          ['striped_h' | 'bomb' | 'rainbow' | 'seeker', 'striped_v' | 'bomb' | 'rainbow' | 'seeker']
        > = {
          cross: ['striped_h', 'striped_v'],
          giant_cross: ['striped_h', 'bomb'],
          mega_bomb: ['bomb', 'bomb'],
          rainbow_striped: ['rainbow', 'striped_v'],
          rainbow_bomb: ['rainbow', 'bomb'],
          rainbow_rainbow: ['rainbow', 'rainbow'],
          seeker_triple: ['seeker', 'seeker'],
          seeker_striped: ['seeker', 'striped_v'],
          seeker_bomb: ['seeker', 'bomb'],
          rainbow_seeker: ['rainbow', 'seeker'],
        };
        const [s1, s2] = map[type];
        c1.tile = { id: 99001, kind: 'normal', color: 0, special: s1 };
        c2.tile = { id: 99002, kind: 'normal', color: 1, special: s2 };
        this.renderer.syncDisplayGridFromBoard();
        return true;
      },
    };
  }
}

new JoyMatchApp();
