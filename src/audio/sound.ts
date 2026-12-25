// Bright joyful major-pentatonic progression (C5 .. A6) for cascade climbs
const MATCH_SCALE = [
  523.25, // 1: C5
  587.33, // 2: D5
  659.25, // 3: E5
  783.99, // 4: G5
  880.0,  // 5: A5
  1046.5, // 6: C6
  1174.66,// 7: D6
  1318.51,// 8: E6
  1567.98,// 9: G6
  1760.0, // 10: A6
] as const;

export type ObstacleSoundKind = 'ice' | 'crate' | 'vine';
export type LineBlastVariant = 'single' | 'cross' | 'giant';
export type BombBlastVariant = 'normal' | 'pulse2' | 'mega';
export type RainbowComboVariant = 'single' | 'combo' | 'mega';
export type SeekerSoundVariant = 'single' | 'triple' | 'combo';

interface ToneSpec {
  freq: number;
  endFreq?: number;
  duration: number;
  delay?: number;
  type?: OscillatorType;
  gain?: number;
  attack?: number;
  pan?: number;
  filterType?: BiquadFilterType;
  filterFreq?: number;
  filterQ?: number;
  decorative?: boolean;
}

interface NoiseSpec {
  duration: number;
  delay?: number;
  gain?: number;
  attack?: number;
  filterType?: BiquadFilterType;
  startFreq?: number;
  endFreq?: number;
  q?: number;
  pan?: number;
  warm?: boolean;
  reverse?: boolean;
  decorative?: boolean;
}

export class SoundEngine {
  private ctx: AudioContext | null = null;
  private bus: GainNode | null = null;
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private warmNoiseBuffer: AudioBuffer | null = null;
  private muted: boolean;

  private activeVoices = 0;
  private readonly maxVoices = 28;
  private lastTrigger = new Map<string, number>();
  private blastStreak = 0;
  private lastBlastTime = -10;

  constructor(muted = false) {
    this.muted = muted;
  }

  isMuted(): boolean {
    return this.muted;
  }

  setMuted(muted: boolean): void {
    this.muted = muted;
  }

  private ensureGraph(): { ctx: AudioContext; bus: GainNode } | null {
    if (this.muted) return null;
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      const AudioCtx =
        window.AudioContext ||
        (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return null;

      const ctx = new AudioCtx();
      const inputBus = ctx.createGain();
      inputBus.gain.setValueAtTime(1.0, ctx.currentTime);

      // Gentle master silk lowpass keeps phone speakers warm without harsh fizz
      const toneFilter = ctx.createBiquadFilter();
      toneFilter.type = 'lowpass';
      toneFilter.frequency.setValueAtTime(11500, ctx.currentTime);
      toneFilter.Q.setValueAtTime(0.5, ctx.currentTime);

      // Master dynamics compressor glues rapid cascades and prevents clipping
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(18, ctx.currentTime);
      compressor.ratio.setValueAtTime(4, ctx.currentTime);
      compressor.attack.setValueAtTime(0.005, ctx.currentTime);
      compressor.release.setValueAtTime(0.14, ctx.currentTime);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.88, ctx.currentTime);

      inputBus.connect(toneFilter);
      toneFilter.connect(compressor);
      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.bus = inputBus;
      this.buildNoiseBuffers(ctx);
    }

    if (this.ctx.state === 'suspended') {
      void this.ctx.resume().catch(() => {});
    }

    if (!this.bus) return null;
    return { ctx: this.ctx, bus: this.bus };
  }

  private buildNoiseBuffers(ctx: AudioContext): void {
    const length = Math.floor(ctx.sampleRate * 1.2);
    const white = ctx.createBuffer(1, length, ctx.sampleRate);
    const whiteData = white.getChannelData(0);
    for (let i = 0; i < length; i++) {
      whiteData[i] = Math.random() * 2 - 1;
    }

    // Paul Kellet pink-ish noise approximation for warmer wood, bloom & air textures
    const warm = ctx.createBuffer(1, length, ctx.sampleRate);
    const warmData = warm.getChannelData(0);
    let b0 = 0;
    let b1 = 0;
    let b2 = 0;
    let b3 = 0;
    let b4 = 0;
    let b5 = 0;
    let b6 = 0;
    for (let i = 0; i < length; i++) {
      const w = whiteData[i];
      b0 = 0.99886 * b0 + w * 0.0555179;
      b1 = 0.99332 * b1 + w * 0.0750759;
      b2 = 0.96900 * b2 + w * 0.1538520;
      b3 = 0.86650 * b3 + w * 0.3104856;
      b4 = 0.55000 * b4 + w * 0.5329522;
      b5 = -0.7616 * b5 - w * 0.0168980;
      const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.12;
      b6 = w * 0.115926;
      warmData[i] = Math.max(-1, Math.min(1, pink));
    }

    this.whiteNoiseBuffer = white;
    this.warmNoiseBuffer = warm;
  }

  private jitter(value: number, pct = 0.025): number {
    return value * (1 + (Math.random() * 2 - 1) * pct);
  }

  private microDelay(maxSec = 0.008): number {
    return Math.random() * maxSec;
  }

  private allowTrigger(key: string, minGapSec: number): boolean {
    const graph = this.ensureGraph();
    if (!graph) return false;
    const now = graph.ctx.currentTime;
    const prev = this.lastTrigger.get(key) ?? -10;
    if (now - prev < minGapSec) return false;
    this.lastTrigger.set(key, now);
    return true;
  }

  private connectOutput(ctx: AudioContext, bus: GainNode, source: AudioNode, pan = 0): AudioNode {
    if (pan !== 0 && typeof ctx.createStereoPanner === 'function') {
      const panner = ctx.createStereoPanner();
      panner.pan.setValueAtTime(Math.max(-0.85, Math.min(0.85, pan)), ctx.currentTime);
      source.connect(panner);
      panner.connect(bus);
      return panner;
    }
    source.connect(bus);
    return source;
  }

  private gainScaleForLoad(): number {
    if (this.activeVoices <= 10) return 1;
    return Math.max(0.58, 1 - (this.activeVoices - 10) * 0.025);
  }

  private playTone(spec: ToneSpec): void {
    const graph = this.ensureGraph();
    if (!graph) return;
    if (spec.decorative && this.activeVoices >= this.maxVoices - 6) return;
    if (this.activeVoices >= this.maxVoices) return;

    const { ctx, bus } = graph;
    const delay = Math.max(0, spec.delay ?? 0);
    const start = ctx.currentTime + delay;
    const dur = Math.max(0.015, spec.duration);
    const attack = Math.min(dur * 0.45, Math.max(0.003, spec.attack ?? 0.008));
    const peakGain = Math.max(0.0005, (spec.gain ?? 0.12) * this.gainScaleForLoad());

    const osc = ctx.createOscillator();
    osc.type = spec.type ?? 'sine';
    const startFreq = Math.max(28, spec.freq);
    osc.frequency.setValueAtTime(startFreq, start);
    if (spec.endFreq !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(Math.max(28, spec.endFreq), start + dur);
    }

    const gainNode = ctx.createGain();
    gainNode.gain.setValueAtTime(0.0001, start);
    gainNode.gain.linearRampToValueAtTime(peakGain, start + attack);
    gainNode.gain.exponentialRampToValueAtTime(0.0001, start + dur);

    let lastNode: AudioNode = osc;
    let filterNode: BiquadFilterNode | null = null;
    if (spec.filterFreq !== undefined) {
      filterNode = ctx.createBiquadFilter();
      filterNode.type = spec.filterType ?? 'lowpass';
      filterNode.frequency.setValueAtTime(Math.max(40, spec.filterFreq), start);
      filterNode.Q.setValueAtTime(spec.filterQ ?? 0.8, start);
      lastNode.connect(filterNode);
      lastNode = filterNode;
    }

    lastNode.connect(gainNode);
    const outNode = this.connectOutput(ctx, bus, gainNode, spec.pan ?? 0);

    this.activeVoices++;
    osc.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try {
        osc.disconnect();
        filterNode?.disconnect();
        gainNode.disconnect();
        if (outNode !== gainNode) outNode.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    };

    osc.start(start);
    osc.stop(start + dur + 0.025);
  }

  private playNoise(spec: NoiseSpec): void {
    const graph = this.ensureGraph();
    if (!graph) return;
    const buffer = spec.warm ? this.warmNoiseBuffer : this.whiteNoiseBuffer;
    if (!buffer) return;
    if (spec.decorative && this.activeVoices >= this.maxVoices - 6) return;
    if (this.activeVoices >= this.maxVoices) return;

    const { ctx, bus } = graph;
    const delay = Math.max(0, spec.delay ?? 0);
    const start = ctx.currentTime + delay;
    const dur = Math.max(0.015, spec.duration);
    const peakGain = Math.max(0.0005, (spec.gain ?? 0.1) * this.gainScaleForLoad());

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = spec.filterType ?? 'bandpass';
    const startFreq = Math.max(40, spec.startFreq ?? 1400);
    filter.frequency.setValueAtTime(startFreq, start);
    if (spec.endFreq !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, spec.endFreq), start + dur);
    }
    filter.Q.setValueAtTime(spec.q ?? 1.4, start);

    const gainNode = ctx.createGain();
    if (spec.reverse) {
      const rise = Math.max(0.02, dur * 0.78);
      gainNode.gain.setValueAtTime(0.0002, start);
      gainNode.gain.exponentialRampToValueAtTime(peakGain, start + rise);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    } else {
      const attack = Math.min(dur * 0.4, Math.max(0.002, spec.attack ?? 0.005));
      gainNode.gain.setValueAtTime(0.0001, start);
      gainNode.gain.linearRampToValueAtTime(peakGain, start + attack);
      gainNode.gain.exponentialRampToValueAtTime(0.0001, start + dur);
    }

    src.connect(filter);
    filter.connect(gainNode);
    const outNode = this.connectOutput(ctx, bus, gainNode, spec.pan ?? 0);

    const randomOffset = Math.random() * Math.max(0.05, buffer.duration - dur - 0.05);
    this.activeVoices++;
    src.onended = () => {
      this.activeVoices = Math.max(0, this.activeVoices - 1);
      try {
        src.disconnect();
        filter.disconnect();
        gainNode.disconnect();
        if (outNode !== gainNode) outNode.disconnect();
      } catch {
        // Ignore already-disconnected nodes
      }
    };

    src.start(start, randomOffset, dur + 0.025);
  }

  /** Warm struck wooden marimba / kalimba / celesta voice (fundamental + decaying harmonic) */
  private playPluckOrChime(opts: {
    freq: number;
    duration: number;
    delay?: number;
    gain?: number;
    overtoneRatio?: number;
    overtoneGain?: number;
    pan?: number;
    decorative?: boolean;
  }): void {
    const f = this.jitter(opts.freq, 0.018);
    const d = opts.delay ?? 0;
    const g = opts.gain ?? 0.13;

    // Warm resonant body
    this.playTone({
      freq: f,
      duration: opts.duration,
      delay: d,
      type: 'sine',
      gain: g,
      attack: 0.006,
      pan: opts.pan,
      decorative: opts.decorative,
    });

    // Shorter harmonic overtone gives organic bell/kalimba/marimba timbre
    const ratio = opts.overtoneRatio ?? 2.0;
    this.playTone({
      freq: f * ratio,
      duration: opts.duration * 0.48,
      delay: d,
      type: 'triangle',
      gain: g * (opts.overtoneGain ?? 0.32),
      attack: 0.004,
      pan: opts.pan,
      filterType: 'lowpass',
      filterFreq: Math.min(7200, f * ratio * 1.9),
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 1. Select / Tap Tile — soft hollow wooden tap (transient click + marimba body)
  // ---------------------------------------------------------------------------
  playSelect(): void {
    if (!this.allowTrigger('select', 0.04)) return;
    const base = this.jitter(410, 0.03);
    const pan = (Math.random() - 0.5) * 0.14;

    // Crisp finger-on-wood transient click
    this.playNoise({
      duration: 0.024,
      filterType: 'bandpass',
      startFreq: this.jitter(1750, 0.08),
      endFreq: 920,
      q: 2.6,
      gain: 0.11,
      attack: 0.002,
      pan,
      warm: true,
    });

    // Warm hollow marimba body resonance
    this.playTone({
      freq: base,
      endFreq: base * 0.87,
      duration: 0.072,
      type: 'sine',
      gain: 0.135,
      attack: 0.003,
      pan,
    });

    // Subtle wooden bar overtone (~2.76x marimba resonance)
    this.playTone({
      freq: base * 2.74,
      duration: 0.028,
      type: 'sine',
      gain: 0.034,
      attack: 0.002,
      pan,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Tile Swap — crisp silky air-swoosh + soft wooden slide
  // ---------------------------------------------------------------------------
  playSwap(): void {
    if (!this.allowTrigger('swap', 0.05)) return;
    const pan = (Math.random() - 0.5) * 0.18;

    // Silky filtered air swoosh
    this.playNoise({
      duration: 0.115,
      filterType: 'bandpass',
      startFreq: this.jitter(820, 0.06),
      endFreq: this.jitter(2350, 0.06),
      q: 1.5,
      gain: 0.12,
      attack: 0.022,
      pan,
      warm: false,
    });

    // Soft wooden glide body
    this.playTone({
      freq: this.jitter(325, 0.025),
      endFreq: this.jitter(495, 0.025),
      duration: 0.095,
      type: 'triangle',
      gain: 0.075,
      attack: 0.012,
      filterType: 'lowpass',
      filterFreq: 1300,
      pan: -pan,
    });

    // Light wooden slide onset tick
    this.playNoise({
      duration: 0.02,
      filterType: 'bandpass',
      startFreq: 1280,
      q: 3.0,
      gain: 0.055,
      attack: 0.002,
      warm: true,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 3. Invalid Swap — gentle, friendly low double-thud ("bo-bump")
  // ---------------------------------------------------------------------------
  playInvalid(): void {
    if (!this.allowTrigger('invalid', 0.12)) return;

    // First cushion thud ("bo-")
    this.playTone({
      freq: this.jitter(215, 0.025),
      endFreq: 146,
      duration: 0.095,
      type: 'sine',
      gain: 0.14,
      attack: 0.006,
      pan: -0.08,
    });
    this.playNoise({
      duration: 0.045,
      filterType: 'lowpass',
      startFreq: 420,
      q: 0.8,
      gain: 0.065,
      warm: true,
      pan: -0.08,
    });

    // Second softer lower thud ("-bump")
    this.playTone({
      freq: this.jitter(172, 0.025),
      endFreq: 118,
      duration: 0.115,
      delay: 0.092,
      type: 'sine',
      gain: 0.125,
      attack: 0.006,
      pan: 0.08,
    });
    this.playNoise({
      duration: 0.05,
      delay: 0.092,
      filterType: 'lowpass',
      startFreq: 340,
      q: 0.8,
      gain: 0.055,
      warm: true,
      pan: 0.08,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 4. Normal Match & Cascade Combo (combo 1..10)
  //    Juicy water-droplet / crystal jelly pop + kalimba/celesta climb + sparkle
  // ---------------------------------------------------------------------------
  playMatch(chain: number): void {
    if (!this.allowTrigger('match', 0.055)) return;
    const clamped = Math.max(1, Math.min(MATCH_SCALE.length, Math.floor(chain)));
    const idx = clamped - 1;
    const base = this.jitter(MATCH_SCALE[idx], 0.022);
    const pan = ((idx % 2 === 0 ? -1 : 1) * Math.min(0.26, 0.06 + idx * 0.022));

    // 1) Juicy upward pitch-bend water-droplet / jelly bubble pop transient
    this.playTone({
      freq: base * 0.56,
      endFreq: base * 1.16,
      duration: 0.058,
      type: 'sine',
      gain: 0.155,
      attack: 0.004,
      pan,
    });

    // Micro liquid pop surface click
    this.playNoise({
      duration: 0.02,
      filterType: 'bandpass',
      startFreq: Math.min(4800, base * 3.1),
      endFreq: Math.min(6200, base * 4.2),
      q: 3.4,
      gain: 0.042,
      attack: 0.002,
      pan,
      decorative: true,
    });

    // 2) Warm kalimba / celesta harmonic body climbing the pentatonic progression
    this.playPluckOrChime({
      freq: base,
      duration: 0.24 + Math.min(0.14, idx * 0.016),
      delay: 0.012,
      gain: 0.135,
      overtoneRatio: clamped >= 4 ? 2.0 : 1.5,
      overtoneGain: clamped >= 4 ? 0.34 : 0.28,
      pan,
    });

    // 3) High cascade combos (>= 3): shimmering octave sparkle overtones!
    if (clamped >= 3) {
      const sparkle1 = Math.min(3520, base * 2.0);
      const nextIdx = Math.min(MATCH_SCALE.length - 1, idx + 2);
      const sparkle2 = Math.min(3950, MATCH_SCALE[nextIdx] * 1.5);

      this.playTone({
        freq: this.jitter(sparkle1, 0.02),
        duration: 0.22,
        delay: 0.042 + this.microDelay(0.008),
        type: 'sine',
        gain: 0.068,
        attack: 0.005,
        pan: -pan * 1.1,
        decorative: true,
      });

      this.playTone({
        freq: this.jitter(sparkle2, 0.02),
        duration: 0.26,
        delay: 0.082 + this.microDelay(0.01),
        type: 'triangle',
        gain: 0.05,
        attack: 0.006,
        filterType: 'lowpass',
        filterFreq: 5600,
        pan: pan * 1.15,
        decorative: true,
      });
    }

    // Extra lush fifth harmony pillow on thrilling chains (>= 5)
    if (clamped >= 5) {
      this.playTone({
        freq: base * 0.5,
        duration: 0.3,
        delay: 0.02,
        type: 'sine',
        gain: 0.075,
        attack: 0.014,
        pan: 0,
        decorative: true,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 5. Obstacle-Specific Material Foley (Ice, Wooden Crate, Vine Lock)
  // ---------------------------------------------------------------------------
  playObstacle(kind: ObstacleSoundKind, broken = true, delay = 0): void {
    if (!this.allowTrigger(`obs_${kind}`, 0.055)) return;
    const baseDelay = Math.max(0, delay);

    if (kind === 'ice') {
      // Crisp crystalline glass / ice crackle: highpassed noise burst + staggered metallic pings
      this.playNoise({
        duration: broken ? 0.095 : 0.06,
        delay: baseDelay,
        filterType: 'highpass',
        startFreq: 3200,
        endFreq: 5800,
        q: 1.1,
        gain: broken ? 0.11 : 0.085,
        attack: 0.002,
        warm: false,
      });

      const pings = broken ? [2380, 3190, 4120, 5040] : [2540, 3580];
      pings.forEach((f, i) => {
        const shardPan = (i % 2 === 0 ? -1 : 1) * (0.12 + i * 0.07);
        this.playTone({
          freq: this.jitter(f, 0.045),
          endFreq: this.jitter(f * 1.07, 0.03),
          duration: broken ? 0.115 - i * 0.012 : 0.075,
          delay: baseDelay + i * 0.019 + this.microDelay(0.006),
          type: 'sine',
          gain: broken ? 0.062 - i * 0.006 : 0.058,
          attack: 0.002,
          pan: shardPan,
          decorative: i >= 2,
        });
      });
      return;
    }

    if (kind === 'crate') {
      // Warm hollow woody knock + snappy splinter crunch
      this.playTone({
        freq: this.jitter(260, 0.04),
        endFreq: 122,
        duration: 0.088,
        delay: baseDelay,
        type: 'triangle',
        gain: 0.16,
        attack: 0.003,
        filterType: 'lowpass',
        filterFreq: 760,
        pan: -0.06,
      });

      this.playNoise({
        duration: 0.058,
        delay: baseDelay,
        filterType: 'bandpass',
        startFreq: this.jitter(520, 0.08),
        endFreq: 310,
        q: 2.8,
        gain: 0.17,
        attack: 0.002,
        warm: true,
      });

      // Snappy splinter crack (single dry crack on hit; cascading crunch on full break)
      const cracks = broken ? [1180, 1680, 860] : [1320];
      cracks.forEach((freq, i) => {
        this.playNoise({
          duration: 0.042,
          delay: baseDelay + 0.016 + i * 0.025 + this.microDelay(0.005),
          filterType: 'bandpass',
          startFreq: this.jitter(freq, 0.09),
          endFreq: freq * 0.65,
          q: 2.4,
          gain: broken ? 0.125 - i * 0.018 : 0.105,
          attack: 0.002,
          pan: (i - 1) * 0.14,
          warm: false,
          decorative: i >= 2,
        });
      });

      if (broken) {
        this.playTone({
          freq: this.jitter(188, 0.04),
          endFreq: 96,
          duration: 0.105,
          delay: baseDelay + 0.032,
          type: 'sine',
          gain: 0.11,
          attack: 0.004,
          pan: 0.08,
          decorative: true,
        });
      }
      return;
    }

    // Vine lock snap: elastic botanical stem pluck + crisp leaf rustle
    this.playTone({
      freq: this.jitter(385, 0.04),
      endFreq: this.jitter(680, 0.04),
      duration: 0.036,
      delay: baseDelay,
      type: 'triangle',
      gain: 0.115,
      attack: 0.002,
      filterType: 'bandpass',
      filterFreq: 920,
      filterQ: 1.4,
      pan: -0.08,
    });
    this.playTone({
      freq: this.jitter(560, 0.04),
      endFreq: 295,
      duration: 0.09,
      delay: baseDelay + 0.024,
      type: 'sine',
      gain: 0.09,
      attack: 0.003,
      pan: 0.08,
    });
    this.playNoise({
      duration: 0.068,
      delay: baseDelay + 0.01,
      filterType: 'bandpass',
      startFreq: 2150,
      endFreq: 3450,
      q: 1.7,
      gain: 0.095,
      attack: 0.008,
      pan: 0.12,
      warm: false,
    });
    this.playNoise({
      duration: 0.055,
      delay: baseDelay + 0.048,
      filterType: 'bandpass',
      startFreq: 1750,
      endFreq: 2650,
      q: 1.6,
      gain: 0.065,
      attack: 0.008,
      pan: -0.14,
      warm: false,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 5d. Golden Sachet Collected — warm Chinese jade bell / chime arpeggio glide
  // ---------------------------------------------------------------------------
  playSachetCollect(): void {
    if (!this.allowTrigger('sachet', 0.09)) return;
    const notes = [783.99, 880.0, 1046.5, 1174.66, 1567.98]; // G5 A5 C6 D6 G6
    notes.forEach((freq, i) => {
      const delay = i * 0.054;
      const pan = -0.22 + i * 0.11;
      const isLast = i === notes.length - 1;

      // Jade bell fundamental
      this.playTone({
        freq: this.jitter(freq, 0.012),
        duration: isLast ? 0.56 : 0.28,
        delay,
        type: 'sine',
        gain: isLast ? 0.15 : 0.115,
        attack: 0.005,
        pan,
      });

      // Authentic jade-chime upper partial (~2.76x bell mode, soft & fleeting)
      this.playTone({
        freq: this.jitter(freq * 2.74, 0.015),
        duration: isLast ? 0.24 : 0.12,
        delay,
        type: 'sine',
        gain: isLast ? 0.042 : 0.028,
        attack: 0.003,
        pan,
        decorative: true,
      });
    });

    // Warm lower resonance cushion on resolved top chime
    this.playTone({
      freq: 523.25,
      duration: 0.48,
      delay: 0.21,
      type: 'triangle',
      gain: 0.06,
      attack: 0.02,
      filterType: 'lowpass',
      filterFreq: 1200,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 6a. Create Special — sparkling upward harp / celesta shimmer
  // ---------------------------------------------------------------------------
  playSpecialCreate(): void {
    if (!this.allowTrigger('special_create', 0.08)) return;
    const notes = [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98];
    notes.forEach((freq, i) => {
      const delay = 0.02 + i * 0.036;
      const pan = -0.26 + i * 0.104;
      this.playPluckOrChime({
        freq,
        duration: i === notes.length - 1 ? 0.42 : 0.22,
        delay,
        gain: i === notes.length - 1 ? 0.125 : 0.095,
        overtoneRatio: 2.0,
        overtoneGain: 0.36,
        pan,
        decorative: i === 2 || i === 4,
      });
    });

    // Delicate airy shimmer halo
    this.playNoise({
      duration: 0.22,
      delay: 0.04,
      filterType: 'bandpass',
      startFreq: 2600,
      endFreq: 5200,
      q: 2.0,
      gain: 0.048,
      attack: 0.03,
      warm: false,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 6b. Striped Line Blast — crisp sweeping whoosh-zip beam + harmonic tail
  // ---------------------------------------------------------------------------
  playLineBlast(variant: LineBlastVariant = 'single'): void {
    const graph = this.ensureGraph();
    if (!graph) return;
    if (!this.allowTrigger('line_blast', 0.055)) return;

    const now = graph.ctx.currentTime;
    if (now - this.lastBlastTime < 0.45) {
      this.blastStreak = Math.min(6, this.blastStreak + 1);
    } else {
      this.blastStreak = 0;
    }
    this.lastBlastTime = now;
    const pitchLift = 1 + this.blastStreak * 0.04;

    // Sweeping air-zip beam
    this.playNoise({
      duration: variant === 'giant' ? 0.29 : 0.21,
      filterType: 'bandpass',
      startFreq: this.jitter(760 * pitchLift, 0.05),
      endFreq: this.jitter(3600 * pitchLift, 0.05),
      q: 2.1,
      gain: variant === 'single' ? 0.15 : 0.18,
      attack: 0.012,
      pan: variant === 'single' ? 0 : -0.22,
      warm: false,
    });

    // Sleek laser/silk zip core (filtered triangle, warm & never harsh)
    this.playTone({
      freq: this.jitter(1180 * pitchLift, 0.03),
      endFreq: 460 * pitchLift,
      duration: 0.2,
      type: 'triangle',
      gain: 0.11,
      attack: 0.008,
      filterType: 'lowpass',
      filterFreq: 3200,
      pan: variant === 'single' ? 0 : -0.18,
    });

    // Bright harmonic tail
    this.playTone({
      freq: this.jitter(1568 * pitchLift, 0.025),
      endFreq: 1046.5 * pitchLift,
      duration: 0.24,
      delay: 0.025,
      type: 'sine',
      gain: 0.085,
      attack: 0.01,
      pan: variant === 'single' ? 0.06 : 0.22,
      decorative: true,
    });

    // Cross / Giant Cross gets an opposing second stereo beam
    if (variant === 'cross' || variant === 'giant') {
      this.playNoise({
        duration: 0.22,
        delay: 0.04,
        filterType: 'bandpass',
        startFreq: 2800,
        endFreq: 840,
        q: 2.0,
        gain: 0.14,
        attack: 0.014,
        pan: 0.24,
        warm: false,
      });
    }

    // Giant Cross (Striped + Bomb) adds a weighty sub-punch underneath the beams
    if (variant === 'giant') {
      this.playTone({
        freq: 155,
        endFreq: 52,
        duration: 0.26,
        type: 'sine',
        gain: 0.2,
        attack: 0.006,
      });
    }
  }

  // ---------------------------------------------------------------------------
  // 6c. Wrapped Area Bomb — warm punchy low-end "thump-boom!" (phone-friendly)
  // ---------------------------------------------------------------------------
  playBombBlast(variant: BombBlastVariant = 'normal'): void {
    if (!this.allowTrigger('bomb_blast', 0.065)) return;
    const isMega = variant === 'mega';
    const isPulse2 = variant === 'pulse2';

    const subStart = isMega ? 155 : isPulse2 ? 132 : 146;
    const subEnd = isMega ? 42 : isPulse2 ? 44 : 50;
    const subDur = isMega ? 0.34 : isPulse2 ? 0.29 : 0.25;

    // 1) Controlled sub-bass thump drop
    this.playTone({
      freq: this.jitter(subStart, 0.03),
      endFreq: subEnd,
      duration: subDur,
      type: 'sine',
      gain: isMega ? 0.24 : isPulse2 ? 0.21 : 0.19,
      attack: 0.005,
    });

    // 2) Upper-bass chest punch (clearly audible on mobile speakers!)
    this.playTone({
      freq: this.jitter(isMega ? 265 : 240, 0.03),
      endFreq: isMega ? 74 : 84,
      duration: isMega ? 0.2 : 0.15,
      type: 'triangle',
      gain: isMega ? 0.17 : 0.14,
      attack: 0.004,
      filterType: 'lowpass',
      filterFreq: 460,
    });

    // 3) Soft diffused warm noise bloom
    this.playNoise({
      duration: isMega ? 0.32 : isPulse2 ? 0.26 : 0.22,
      delay: 0.01,
      filterType: 'lowpass',
      startFreq: isMega ? 1250 : 960,
      endFreq: 210,
      q: 0.9,
      gain: isMega ? 0.21 : 0.16,
      attack: 0.008,
      warm: true,
    });

    // Subtle warm golden spark tail so explosion feels joyful, not harsh
    this.playTone({
      freq: this.jitter(isPulse2 ? 587.33 : 523.25, 0.03),
      endFreq: isPulse2 ? 392 : 330,
      duration: 0.18,
      delay: 0.025,
      type: 'sine',
      gain: 0.065,
      attack: 0.008,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 6d. Rainbow Orb / Special-Special Mega Combos — radiant chordal flourish
  // ---------------------------------------------------------------------------
  playRainbowCombo(variant: RainbowComboVariant = 'combo'): void {
    if (!this.allowTrigger('rainbow_combo', 0.1)) return;
    const isMega = variant === 'mega';
    const isSingle = variant === 'single';

    const scale = isMega
      ? [523.25, 659.25, 783.99, 987.77, 1046.5, 1174.66, 1318.51, 1567.98, 2093.0]
      : isSingle
        ? [523.25, 659.25, 783.99, 1046.5, 1318.51, 1567.98]
        : [523.25, 587.33, 659.25, 783.99, 1046.5, 1318.51, 1567.98, 1760.0];

    // Warm radiant chordal swell underneath
    const padNotes = isMega ? [261.63, 329.63, 392.0] : [261.63, 392.0];
    padNotes.forEach((f, idx) => {
      this.playTone({
        freq: f,
        duration: isMega ? 0.65 : 0.48,
        delay: 0.015,
        type: 'triangle',
        gain: 0.075,
        attack: 0.05,
        filterType: 'lowpass',
        filterFreq: 1100,
        pan: idx === 0 ? -0.15 : 0.15,
        decorative: idx > 0,
      });
    });

    // Cascading celesta & sparkle flourish sweeping across stereo
    const step = isMega ? 0.044 : 0.042;
    scale.forEach((freq, i) => {
      const pan = -0.3 + (i / Math.max(1, scale.length - 1)) * 0.6;
      this.playPluckOrChime({
        freq,
        duration: i === scale.length - 1 ? 0.5 : 0.28,
        delay: i * step,
        gain: i === scale.length - 1 ? 0.13 : 0.1,
        overtoneRatio: 2.0,
        overtoneGain: 0.38,
        pan,
        decorative: i > 1 && i < scale.length - 1 && i % 2 === 1,
      });
    });

    // Shimmering airy sparkle wash
    this.playNoise({
      duration: isMega ? 0.44 : 0.3,
      delay: 0.05,
      filterType: 'bandpass',
      startFreq: 1800,
      endFreq: 5400,
      q: 1.6,
      gain: isMega ? 0.095 : 0.068,
      attack: 0.05,
      warm: false,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 6e. Seeker Butterfly Launch — airy fluttering wings + bright jade chime arc
  // ---------------------------------------------------------------------------
  playSeekerLaunch(variant: SeekerSoundVariant = 'single'): void {
    if (!this.allowTrigger('seeker_launch', 0.06)) return;
    const isMulti = variant !== 'single';

    // Delicate fluttering wing puffs
    const flaps = variant === 'triple' ? 5 : 3;
    for (let i = 0; i < flaps; i++) {
      const delay = i * 0.042;
      this.playNoise({
        duration: 0.048,
        delay,
        filterType: 'bandpass',
        startFreq: 1450 + i * 240,
        endFreq: 2600 + i * 280,
        q: 2.2,
        gain: 0.075,
        attack: 0.01,
        pan: (i % 2 === 0 ? -1 : 1) * 0.2,
        warm: false,
        decorative: i >= 2,
      });
    }

    // Uplifting jade-chime flight arc
    const notes =
      variant === 'triple'
        ? [659.25, 783.99, 987.77, 1318.51, 1567.98]
        : isMulti
          ? [659.25, 880.0, 1174.66, 1567.98]
          : [659.25, 987.77, 1318.51];
    notes.forEach((freq, i) => {
      this.playPluckOrChime({
        freq,
        duration: i === notes.length - 1 ? 0.34 : 0.2,
        delay: i * 0.048,
        gain: i === notes.length - 1 ? 0.12 : 0.095,
        overtoneRatio: 2.0,
        overtoneGain: 0.34,
        pan: -0.22 + (i / Math.max(1, notes.length - 1)) * 0.44,
        decorative: i > 0 && i < notes.length - 1,
      });
    });
  }

  /** Victory Remaining-Moves Finale firework pop + rising chime */
  playWinBonusPop(step: number): void {
    if (!this.allowTrigger('win_bonus', 0.06)) return;
    const idx = Math.min(MATCH_SCALE.length - 1, Math.max(0, step));
    const freq = MATCH_SCALE[idx];
    this.playPluckOrChime({
      freq,
      duration: 0.28,
      gain: 0.125,
      overtoneRatio: 2.0,
      overtoneGain: 0.36,
      pan: ((step % 2 === 0 ? -1 : 1) * 0.2),
    });
    this.playNoise({
      duration: 0.075,
      filterType: 'bandpass',
      startFreq: 1600,
      endFreq: 3800,
      q: 1.8,
      gain: 0.065,
      attack: 0.008,
      warm: false,
      decorative: true,
    });
  }

  // ---------------------------------------------------------------------------
  // 7. Tools, Online Recharge Gift, Shuffle, Victory & Out-of-Moves
  // ---------------------------------------------------------------------------

  /** 敲碎锤: crisp tactile wooden mallet bonk */
  playHammer(): void {
    if (!this.allowTrigger('hammer', 0.08)) return;

    // Punchy mallet impact knock
    this.playTone({
      freq: this.jitter(350, 0.03),
      endFreq: 122,
      duration: 0.095,
      type: 'triangle',
      gain: 0.19,
      attack: 0.002,
      filterType: 'lowpass',
      filterFreq: 980,
    });

    // Hollow wooden "bonk" resonant ring
    this.playTone({
      freq: this.jitter(690, 0.03),
      endFreq: 470,
      duration: 0.085,
      delay: 0.006,
      type: 'sine',
      gain: 0.125,
      attack: 0.003,
    });

    // Tight impact contact slap
    this.playNoise({
      duration: 0.03,
      filterType: 'bandpass',
      startFreq: 1350,
      endFreq: 680,
      q: 2.2,
      gain: 0.15,
      attack: 0.002,
      warm: true,
    });
  }

  /** 撤回: gentle reverse swoosh + soft rewind motif */
  playUndo(): void {
    if (!this.allowTrigger('undo', 0.1)) return;

    // Gentle reverse-envelope air pull
    this.playNoise({
      duration: 0.17,
      filterType: 'bandpass',
      startFreq: 2300,
      endFreq: 680,
      q: 1.7,
      gain: 0.115,
      reverse: true,
      warm: true,
      pan: -0.1,
    });

    // Soft reverse-feeling harmonic step-back
    this.playPluckOrChime({
      freq: 659.25,
      duration: 0.13,
      delay: 0.015,
      gain: 0.095,
      overtoneRatio: 2.0,
      overtoneGain: 0.22,
      pan: 0.14,
    });
    this.playPluckOrChime({
      freq: 523.25,
      duration: 0.19,
      delay: 0.085,
      gain: 0.11,
      overtoneRatio: 2.0,
      overtoneGain: 0.24,
      pan: -0.14,
    });
  }

  /** 提示: gentle warm lantern ping */
  playHint(): void {
    if (!this.allowTrigger('hint', 0.1)) return;
    this.playPluckOrChime({
      freq: 880.0,
      duration: 0.2,
      delay: 0,
      gain: 0.1,
      overtoneRatio: 2.0,
      overtoneGain: 0.28,
      pan: -0.08,
    });
    this.playPluckOrChime({
      freq: 1318.51,
      duration: 0.28,
      delay: 0.065,
      gain: 0.095,
      overtoneRatio: 2.0,
      overtoneGain: 0.26,
      pan: 0.08,
    });
  }

  /** 洗牌: tactile card-riffle / tile-flutter sweep */
  playShuffle(): void {
    if (!this.allowTrigger('shuffle', 0.18)) return;
    const flickCount = 7;

    for (let i = 0; i < flickCount; i++) {
      const delay = i * 0.032 + this.microDelay(0.005);
      const frac = i / (flickCount - 1);
      const pan = -0.26 + frac * 0.52;

      // Crisp card / tile riffle tick
      this.playNoise({
        duration: 0.032,
        delay,
        filterType: 'bandpass',
        startFreq: 1050 + frac * 1350,
        endFreq: 750 + frac * 900,
        q: 2.3,
        gain: 0.105,
        attack: 0.003,
        pan,
        warm: true,
        decorative: i % 2 === 1,
      });

      // Soft wooden tile clack pitch contour
      this.playTone({
        freq: this.jitter(440 + frac * 280, 0.04),
        endFreq: 380 + frac * 220,
        duration: 0.038,
        delay,
        type: 'sine',
        gain: 0.06,
        attack: 0.002,
        pan,
        decorative: i > 0 && i < flickCount - 1,
      });
    }

    // Light settling chime as the new board lands
    this.playPluckOrChime({
      freq: 1046.5,
      duration: 0.22,
      delay: flickCount * 0.032 + 0.02,
      gain: 0.09,
      overtoneRatio: 2.0,
      overtoneGain: 0.24,
      pan: 0,
    });
  }

  /** 在线补给奖励: warm cozy music-box chime */
  playRechargeGift(): void {
    if (!this.allowTrigger('gift', 0.25)) return;
    const melody = [
      { freq: 783.99, delay: 0.0, dur: 0.28, pan: -0.18 },   // G5
      { freq: 987.77, delay: 0.095, dur: 0.28, pan: -0.06 }, // B5
      { freq: 1174.66, delay: 0.19, dur: 0.3, pan: 0.08 },   // D6
      { freq: 1567.98, delay: 0.29, dur: 0.56, pan: 0.18 },  // G6
    ];

    for (const note of melody) {
      // Delicate music-box tine fundamental
      this.playTone({
        freq: this.jitter(note.freq, 0.01),
        duration: note.dur,
        delay: note.delay,
        type: 'sine',
        gain: 0.12,
        attack: 0.004,
        pan: note.pan,
      });
      // Soft sparkling 3x music-box tine overtone
      this.playTone({
        freq: this.jitter(note.freq * 3.0, 0.012),
        duration: note.dur * 0.35,
        delay: note.delay,
        type: 'sine',
        gain: 0.025,
        attack: 0.002,
        pan: note.pan,
        decorative: true,
      });
    }

    // Cozy warm lower cushion on resolution
    this.playTone({
      freq: 392.0, // G4
      duration: 0.54,
      delay: 0.29,
      type: 'triangle',
      gain: 0.075,
      attack: 0.02,
      filterType: 'lowpass',
      filterFreq: 950,
    });
  }

  /** 过关: bright uplifting celebratory fanfare */
  playWin(): void {
    if (!this.allowTrigger('win', 0.3)) return;
    const phrase = [
      { freq: 523.25, delay: 0.0, dur: 0.26, pan: -0.2 },   // C5
      { freq: 659.25, delay: 0.09, dur: 0.26, pan: -0.1 },  // E5
      { freq: 783.99, delay: 0.18, dur: 0.28, pan: 0.0 },   // G5
      { freq: 880.0, delay: 0.27, dur: 0.24, pan: 0.1 },    // A5
      { freq: 1046.5, delay: 0.36, dur: 0.62, pan: 0.18 },  // C6
    ];

    for (const n of phrase) {
      this.playPluckOrChime({
        freq: n.freq,
        duration: n.dur,
        delay: n.delay,
        gain: 0.135,
        overtoneRatio: 2.0,
        overtoneGain: 0.32,
        pan: n.pan,
      });
    }

    // Warm celebratory final C-major chord bloom
    const finalChord = [
      { freq: 261.63, gain: 0.085, pan: -0.15 }, // C4
      { freq: 523.25, gain: 0.09, pan: -0.08 },  // C5
      { freq: 659.25, gain: 0.085, pan: 0.08 },  // E5
      { freq: 783.99, gain: 0.085, pan: 0.16 },  // G5
      { freq: 1318.51, gain: 0.075, pan: 0.22 }, // E6
    ];
    finalChord.forEach((c, i) => {
      this.playTone({
        freq: this.jitter(c.freq, 0.01),
        duration: 0.68,
        delay: 0.38 + i * 0.015,
        type: i === 0 ? 'triangle' : 'sine',
        gain: c.gain,
        attack: 0.018,
        filterType: i === 0 ? 'lowpass' : undefined,
        filterFreq: i === 0 ? 1100 : undefined,
        pan: c.pan,
        decorative: i >= 3,
      });
    });

    // Joyful trailing sparkle chimes
    this.playTone({
      freq: 1567.98,
      duration: 0.32,
      delay: 0.54,
      type: 'sine',
      gain: 0.065,
      attack: 0.006,
      pan: -0.22,
      decorative: true,
    });
    this.playTone({
      freq: 2093.0,
      duration: 0.38,
      delay: 0.64,
      type: 'sine',
      gain: 0.055,
      attack: 0.006,
      pan: 0.22,
      decorative: true,
    });
  }

  /** 步数用尽: gentle, warm sympathetic cadence */
  playLose(): void {
    if (!this.allowTrigger('lose', 0.3)) return;
    const cadence = [
      { freq: 440.0, delay: 0.0, dur: 0.26, pan: -0.12 },   // A4
      { freq: 392.0, delay: 0.16, dur: 0.28, pan: 0.0 },    // G4
      { freq: 329.63, delay: 0.32, dur: 0.32, pan: 0.1 },   // E4
      { freq: 293.66, delay: 0.49, dur: 0.5, pan: 0.0 },    // D4
    ];

    for (const n of cadence) {
      this.playTone({
        freq: this.jitter(n.freq, 0.012),
        duration: n.dur,
        delay: n.delay,
        type: 'sine',
        gain: 0.11,
        attack: 0.016,
        pan: n.pan,
      });
      this.playTone({
        freq: n.freq * 1.5,
        duration: n.dur * 0.45,
        delay: n.delay,
        type: 'triangle',
        gain: 0.028,
        attack: 0.014,
        filterType: 'lowpass',
        filterFreq: 1100,
        pan: n.pan,
        decorative: true,
      });
    }

    // Soft comforting low wood cushion
    this.playTone({
      freq: 220.0,
      duration: 0.48,
      delay: 0.49,
      type: 'triangle',
      gain: 0.06,
      attack: 0.025,
      filterType: 'lowpass',
      filterFreq: 640,
      decorative: true,
    });
  }
}
