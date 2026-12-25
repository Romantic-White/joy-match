// Pentatonic Chinese chime synthesizer (C5, D5, E5, G5, A5, C6, D6, E6, G6)
const PENTATONIC = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98];

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private muted: boolean;

  constructor(muted = false) {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  private ensureContext(): AudioContext | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private playTone(
    freq: number,
    duration: number,
    type: OscillatorType = 'sine',
    volume = 0.14,
    delay = 0,
    endFreq?: number,
  ): void {
    const ctx = this.ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime + delay;

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, now);
    if (endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(40, endFreq), now + duration);
    }

    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(volume, now + 0.015);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + duration);

    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start(now);
    osc.stop(now + duration + 0.02);
  }

  playSelect(): void {
    this.playTone(587.33, 0.09, 'sine', 0.09);
  }

  playSwap(): void {
    this.playTone(440, 0.11, 'triangle', 0.08, 0, 587.33);
  }

  playInvalid(): void {
    this.playTone(260, 0.12, 'triangle', 0.1, 0, 195);
    this.playTone(215, 0.12, 'triangle', 0.08, 0.09, 170);
  }

  playMatch(chain: number): void {
    const idx = Math.min(PENTATONIC.length - 1, Math.max(0, chain - 1));
    const base = PENTATONIC[idx];
    this.playTone(base, 0.24, 'sine', 0.14);
    this.playTone(base * 1.5, 0.2, 'triangle', 0.06, 0.03);
  }

  playSpecialCreate(): void {
    this.playTone(659.25, 0.18, 'sine', 0.12, 0);
    this.playTone(880.0, 0.22, 'sine', 0.12, 0.06);
    this.playTone(1318.51, 0.28, 'triangle', 0.1, 0.12);
  }

  playLineBlast(): void {
    this.playTone(880, 0.24, 'sawtooth', 0.06, 0, 320);
    this.playTone(1046.5, 0.22, 'sine', 0.1, 0.02, 523.25);
  }

  playBombBlast(): void {
    this.playTone(165, 0.28, 'triangle', 0.18, 0, 58);
    this.playTone(392, 0.18, 'sine', 0.09, 0.02, 180);
  }

  playRainbowCombo(): void {
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];
    notes.forEach((f, i) => {
      this.playTone(f, 0.28, 'sine', 0.1, i * 0.045);
    });
  }

  playObstacle(kind: 'ice' | 'crate' | 'vine'): void {
    if (kind === 'ice') {
      this.playTone(1480, 0.11, 'sine', 0.08, 0, 1980);
    } else if (kind === 'crate') {
      this.playTone(230, 0.1, 'triangle', 0.12, 0, 120);
    } else {
      this.playTone(540, 0.12, 'triangle', 0.09, 0, 740);
    }
  }

  playSachetCollect(): void {
    this.playTone(783.99, 0.2, 'sine', 0.14, 0);
    this.playTone(1046.5, 0.25, 'sine', 0.14, 0.08);
    this.playTone(1567.98, 0.35, 'triangle', 0.12, 0.16);
  }

  playHammer(): void {
    this.playTone(300, 0.12, 'triangle', 0.15, 0, 140);
    this.playTone(784, 0.14, 'sine', 0.08, 0.03);
  }

  playShuffle(): void {
    [523.25, 659.25, 783.99, 659.25].forEach((f, i) => {
      this.playTone(f, 0.14, 'sine', 0.08, i * 0.05);
    });
  }

  playWin(): void {
    const fanfare = [523.25, 659.25, 783.99, 1046.5, 1318.51];
    fanfare.forEach((f, i) => {
      this.playTone(f, 0.36, 'sine', 0.13, i * 0.09);
      this.playTone(f * 0.5, 0.3, 'triangle', 0.05, i * 0.09);
    });
  }

  playLose(): void {
    [440, 392, 329.63].forEach((f, i) => {
      this.playTone(f, 0.26, 'sine', 0.1, i * 0.13);
    });
  }
}
