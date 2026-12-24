/**
 * 吹牛骰子 3D 舞台程式合成音效與觸覺回饋引擎。
 *
 * 沿用專案 `ambientSynth.ts` 的零外部音檔設計哲學：
 * - 獨立延遲建立的 `AudioContext`（支援 `webkitAudioContext`），只在首次使用者互動後 `unlock()` 解鎖
 * - 所有音效皆透過 Web Audio API 即時合成（搖骰碰撞、扣桌悶響、掀盅氣流、喊牌共鳴、
 *   開盅五聲音階命中、輸家骰子裂解、最後 3 秒低鼓、勝利大九和弦琶音）
 * - 支援 Android `navigator.vibrate` 觸覺回饋；靜音或 `reducedMotion` 時自動抑制震動
 * - `localStorage` 與 `navigator.vibrate` 呼叫皆以 `try/catch` 保護，避免無痕/沙盒例外
 */

/** 靜音偏好儲存鍵（與 `join-dice-view-mode` 同前綴）。 */
export const DICE_SFX_STORAGE_KEY = 'join-dice-sfx-muted';

/** 五聲音階命中頻率（C5, D5, E5, G5, A5, C6, D6, E6, G6）。 */
const PENTATONIC_HZ: readonly number[] = [
  523.25, 587.33, 659.25, 783.99, 880.0, 1046.5, 1174.66, 1318.51, 1567.98,
];

/** 勝利大九和弦琶音頻率（Cmaj9：C4, E4, G4, B4, D5, G5）。 */
const VICTORY_CHORD_HZ: readonly number[] = [261.63, 329.63, 392.0, 493.88, 587.33, 783.99];

/** 支援 webkit 前綴的 AudioContext 建構子。 */
type AudioContextCtor = new () => AudioContext;

/** 3D 骰盅音效與觸覺引擎控制介面。 */
export interface DiceAudioEngine {
  /** 目前是否靜音。 */
  isMuted(): boolean;
  /** 設定靜音狀態（靜音時同時停止產生音訊與震動）。 */
  setMuted(muted: boolean): void;
  /** 於使用者首次點擊/按鍵時解鎖（建立並 resume AudioContext）。 */
  unlock(): void;
  /** 搖骰聲：6～10 次不規則帶通白噪短脈衝模擬塑膠骰撞擊皮革盅壁。 */
  playShake(reducedMotion?: boolean): void;
  /** 扣桌悶響：低頻正弦掃頻（130Hz → 42Hz）疊加木質瞬態噪音。 */
  playSlam(reducedMotion?: boolean): void;
  /** 掀盅氣流聲：高通/帶通掃頻 whoosh。 */
  playCupLift(reducedMotion?: boolean): void;
  /** 喊牌脈衝：柔和霓虹雙泛音提示音。 */
  playBidPulse(reducedMotion?: boolean): void;
  /** 開盅命中計數音：依 hitIndex 遞升五聲音階，萬用 1 點額外加閃爍高音。 */
  playRevealHit(hitIndex: number, isWild: boolean, reducedMotion?: boolean): void;
  /** 輸家骰子裂解聲：高頻清脆噪音爆裂＋下墜共鳴音。 */
  playDieShatter(reducedMotion?: boolean): void;
  /** 倒數最後 3 秒低鼓提示音。 */
  playCountdownTick(secondsLeft: number, reducedMotion?: boolean): void;
  /** 勝利大九和弦琶音。 */
  playVictoryFanfare(reducedMotion?: boolean): void;
  /** 釋放 AudioContext 與資源（冪等）。 */
  dispose(): void;
}

/**
 * 讀取本地靜音偏好（預設 `false`＝開啟音效）。
 *
 * @returns 是否已設定靜音
 */
export function loadSfxMuted(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return false;
    return window.localStorage.getItem(DICE_SFX_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 儲存靜音偏好至 `localStorage`。
 *
 * @param muted true 為靜音、false 為開啟音效
 */
export function saveSfxMuted(muted: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) return;
    window.localStorage.setItem(DICE_SFX_STORAGE_KEY, muted ? '1' : '0');
  } catch {
    // 隱私瀏覽模式或配額限制時靜默略過
  }
}

/** 取得瀏覽器 AudioContext 建構子（無則回 null）。 */
function getAudioContextCtor(): AudioContextCtor | null {
  if (typeof window === 'undefined') return null;
  const scope = window as unknown as {
    AudioContext?: AudioContextCtor;
    webkitAudioContext?: AudioContextCtor;
  };
  return scope.AudioContext ?? scope.webkitAudioContext ?? null;
}

/** 安全觸發 Android 震動回饋（靜音或偏好減少動態時略過）。 */
function triggerVibrate(
  pattern: number | number[],
  muted: boolean,
  reducedMotion?: boolean,
): void {
  if (muted || reducedMotion) return;
  try {
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(pattern);
    }
  } catch {
    // 部分瀏覽器或權限策略會拋出例外，安全略過
  }
}

/** 建立可重複使用的白噪音緩衝。 */
function createNoiseBuffer(context: AudioContext, seconds: number): AudioBuffer {
  const sampleRate = context.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * seconds));
  const buffer = context.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i += 1) {
    data[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** 安全呼叫 resume()，吞掉無互動時瀏覽器拋出的 Promise rejection。 */
function safeResume(context: AudioContext): void {
  if (context.state !== 'suspended') return;
  try {
    const result = context.resume();
    if (result && typeof result.catch === 'function') {
      result.catch(() => {});
    }
  } catch {
    // 靜默忽略
  }
}

/**
 * 建立吹牛骰子 3D 舞台的程式合成音效引擎。
 *
 * @param initialMuted 初始靜音狀態（未指定時讀取 `localStorage`）
 */
export function createDiceAudioEngine(initialMuted?: boolean): DiceAudioEngine {
  let muted = initialMuted ?? loadSfxMuted();
  let disposed = false;
  let context: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;

  /** 確保 AudioContext 與主增益節點就緒（未靜音且未釋放時）。 */
  function ensureContext(): AudioContext | null {
    if (disposed || muted) return null;
    if (!context) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) return null;
      try {
        const active = new Ctor();
        const gain = active.createGain();
        gain.gain.value = 0.72;
        gain.connect(active.destination);
        context = active;
        masterGain = gain;
        noiseBuffer = createNoiseBuffer(active, 0.8);
      } catch {
        return null;
      }
    }
    if (context.state === 'suspended') {
      safeResume(context);
    }
    return context;
  }

  /** 播放單段濾波白噪音短音。 */
  function playNoiseBurst(
    active: AudioContext,
    dest: AudioNode,
    options: {
      startAt: number;
      duration: number;
      filterType: BiquadFilterType;
      freqStart: number;
      freqEnd?: number;
      q?: number;
      gain: number;
      attack?: number;
    },
  ): void {
    if (!noiseBuffer) return;
    const source = active.createBufferSource();
    source.buffer = noiseBuffer;

    const filter = active.createBiquadFilter();
    filter.type = options.filterType;
    filter.frequency.setValueAtTime(options.freqStart, options.startAt);
    if (options.freqEnd !== undefined) {
      filter.frequency.exponentialRampToValueAtTime(
        Math.max(40, options.freqEnd),
        options.startAt + options.duration,
      );
    }
    filter.Q.value = options.q ?? 1.2;

    const env = active.createGain();
    const attack = options.attack ?? 0.004;
    env.gain.setValueAtTime(0.0001, options.startAt);
    env.gain.exponentialRampToValueAtTime(options.gain, options.startAt + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, options.startAt + options.duration);

    source.connect(filter);
    filter.connect(env);
    env.connect(dest);

    const offset = Math.random() * Math.max(0.05, (noiseBuffer.duration || 0.8) - options.duration);
    source.start(options.startAt, offset);
    source.stop(options.startAt + options.duration + 0.02);
  }

  /** 播放單個振盪器音符（可選頻率滑音）。 */
  function playTone(
    active: AudioContext,
    dest: AudioNode,
    options: {
      startAt: number;
      duration: number;
      type: OscillatorType;
      freqStart: number;
      freqEnd?: number;
      gain: number;
      attack?: number;
    },
  ): void {
    const osc = active.createOscillator();
    osc.type = options.type;
    osc.frequency.setValueAtTime(options.freqStart, options.startAt);
    if (options.freqEnd !== undefined) {
      osc.frequency.exponentialRampToValueAtTime(
        Math.max(20, options.freqEnd),
        options.startAt + options.duration,
      );
    }

    const env = active.createGain();
    const attack = options.attack ?? 0.008;
    env.gain.setValueAtTime(0.0001, options.startAt);
    env.gain.exponentialRampToValueAtTime(options.gain, options.startAt + attack);
    env.gain.exponentialRampToValueAtTime(0.0001, options.startAt + options.duration);

    osc.connect(env);
    env.connect(dest);
    osc.start(options.startAt);
    osc.stop(options.startAt + options.duration + 0.02);
  }

  return {
    isMuted() {
      return muted;
    },

    setMuted(nextMuted: boolean) {
      muted = Boolean(nextMuted);
      if (masterGain && context) {
        try {
          masterGain.gain.setValueAtTime(muted ? 0 : 0.72, context.currentTime);
        } catch {
          // 忽略已關閉狀態
        }
      }
    },

    unlock() {
      if (disposed || muted) return;
      ensureContext();
    },

    playShake(reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([12, 30, 12], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const base = active.currentTime;
      const hitCount = 6 + Math.floor(Math.random() * 5); // 6～10 次撞擊
      let t = 0;
      for (let i = 0; i < hitCount; i += 1) {
        const freq = 1800 + Math.random() * 2700; // 1.8kHz～4.5kHz
        const amp = 0.16 + Math.random() * 0.16;
        playNoiseBurst(active, masterGain, {
          startAt: base + t,
          duration: 0.032 + Math.random() * 0.022,
          filterType: 'bandpass',
          freqStart: freq,
          q: 3.4 + Math.random() * 2.2,
          gain: amp,
          attack: 0.002,
        });
        t += 0.045 + Math.random() * 0.048;
      }
    },

    playSlam(reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([30], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      // 低頻正弦波快速掃頻（130Hz → 42Hz）模擬扣桌厚重悶響
      playTone(active, masterGain, {
        startAt: now,
        duration: 0.12,
        type: 'sine',
        freqStart: 130,
        freqEnd: 42,
        gain: 0.55,
        attack: 0.003,
      });
      // 短促木質撞擊噪音瞬態
      playNoiseBurst(active, masterGain, {
        startAt: now,
        duration: 0.065,
        filterType: 'lowpass',
        freqStart: 920,
        freqEnd: 210,
        q: 0.9,
        gain: 0.34,
        attack: 0.002,
      });
    },

    playCupLift(reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([10], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      playNoiseBurst(active, masterGain, {
        startAt: now,
        duration: 0.19,
        filterType: 'highpass',
        freqStart: 620,
        freqEnd: 2600,
        q: 0.85,
        gain: 0.14,
        attack: 0.025,
      });
    },

    playBidPulse(_reducedMotion?: boolean) {
      if (disposed || muted) return;
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      playTone(active, masterGain, {
        startAt: now,
        duration: 0.22,
        type: 'triangle',
        freqStart: 440,
        freqEnd: 660,
        gain: 0.16,
        attack: 0.01,
      });
      playTone(active, masterGain, {
        startAt: now + 0.04,
        duration: 0.28,
        type: 'sine',
        freqStart: 880,
        gain: 0.09,
        attack: 0.012,
      });
    },

    playRevealHit(hitIndex: number, isWild: boolean, reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([12], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const safeIndex = Math.max(0, Math.min(PENTATONIC_HZ.length - 1, Math.floor(hitIndex)));
      const baseFreq = PENTATONIC_HZ[safeIndex] ?? 523.25;
      const now = active.currentTime;

      playTone(active, masterGain, {
        startAt: now,
        duration: 0.24,
        type: 'triangle',
        freqStart: baseFreq,
        gain: 0.22,
        attack: 0.006,
      });

      if (isWild) {
        // 萬用 1 點額外疊加閃爍八度與五度泛音
        playTone(active, masterGain, {
          startAt: now + 0.02,
          duration: 0.34,
          type: 'sine',
          freqStart: baseFreq * 1.5,
          gain: 0.12,
          attack: 0.008,
        });
        playTone(active, masterGain, {
          startAt: now + 0.04,
          duration: 0.38,
          type: 'sine',
          freqStart: baseFreq * 2,
          gain: 0.1,
          attack: 0.01,
        });
      }
    },

    playDieShatter(reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([50], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      playNoiseBurst(active, masterGain, {
        startAt: now,
        duration: 0.22,
        filterType: 'highpass',
        freqStart: 3200,
        freqEnd: 950,
        q: 1.8,
        gain: 0.28,
        attack: 0.002,
      });
      playTone(active, masterGain, {
        startAt: now,
        duration: 0.32,
        type: 'sawtooth',
        freqStart: 540,
        freqEnd: 110,
        gain: 0.14,
        attack: 0.004,
      });
    },

    playCountdownTick(secondsLeft: number, reducedMotion?: boolean) {
      if (disposed || muted || !Number.isFinite(secondsLeft) || secondsLeft <= 0 || secondsLeft > 3) {
        return;
      }
      triggerVibrate([15], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      // 秒數越少低鼓張力越強
      const urgency = secondsLeft === 1 ? 1.15 : secondsLeft === 2 ? 1.0 : 0.85;
      playTone(active, masterGain, {
        startAt: now,
        duration: 0.11,
        type: 'sine',
        freqStart: 98 * urgency,
        freqEnd: 46,
        gain: 0.28 * urgency,
        attack: 0.003,
      });
    },

    playVictoryFanfare(reducedMotion?: boolean) {
      if (disposed || muted) return;
      triggerVibrate([25, 40, 25, 40, 60], muted, reducedMotion);
      const active = ensureContext();
      if (!active || !masterGain) return;

      const now = active.currentTime;
      VICTORY_CHORD_HZ.forEach((freq, idx) => {
        playTone(active, masterGain!, {
          startAt: now + idx * 0.085,
          duration: 0.72,
          type: idx % 2 === 0 ? 'triangle' : 'sine',
          freqStart: freq,
          gain: 0.15,
          attack: 0.015,
        });
      });
    },

    dispose() {
      if (disposed) return;
      disposed = true;
      const active = context;
      context = null;
      masterGain = null;
      noiseBuffer = null;
      if (active) {
        try {
          const result = active.close();
          if (result && typeof result.catch === 'function') {
            result.catch(() => {});
          }
        } catch {
          // 忽略已關閉的例外
        }
      }
    },
  };
}
