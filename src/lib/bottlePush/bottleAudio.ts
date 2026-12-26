/**
 * 推酒瓶（Bottle Push）零素材 Web Audio API 程式化合成音效引擎。
 *
 * 完整涵蓋計畫書 8 種音效與推瓶離手氣流回饋：
 * 1. 酒瓶滑行摩擦聲（連續噪音濾波 + 玻璃共鳴，隨滑行速度即時平滑調變，零節點外洩）
 * 2. 推瓶離手氣流與輕彈（`playPushRelease`）
 * 3. 酒瓶停下「叩」輕擊聲（`playStopThud`）
 * 4. 命中 Perfect 歡呼聲 + 閃亮鐘聲和弦（`playPerfect`）
 * 5. 滑出吧台玻璃碎裂聲（`playGlassShatter`）
 * 6. 最後 3 秒倒數心跳聲（`playCountdownHeartbeat`）
 * 7. 淘汰「喝！」低沉重低音鼓聲（`playEliminationDrum`）
 * 8. 冠軍勝利號角旋律（`playChampionFanfare`）
 * 9. 可開關的低音量夜店低頻節奏循環（Lookahead 排程 + `getBeatPhase()` 供畫面光暈同步）
 *
 * 安全設計：
 * - 懶建立 `AudioContext`（僅於首次使用者互動後建立），相容 Safari `webkitAudioContext` 與自動播放限制。
 * - 所有 `exponentialRampToValueAtTime` 目標增益皆強制 `>= 0.0001`，避免瀏覽器拋出 `RangeError`。
 * - 所有 `localStorage` 與 `navigator.vibrate` 呼叫皆具備完整防錯與靜音／減少動態保護。
 */

/** 音效靜音偏好於 localStorage 的儲存鍵值。 */
export const BOTTLE_SFX_MUTED_KEY = 'join-bottle-push-sfx-muted';

/** 夜店背景節奏開關偏好於 localStorage 的儲存鍵值。 */
export const BOTTLE_BGM_ENABLED_KEY = 'join-bottle-push-bgm-enabled';

/** 預設夜店低頻背景節奏 BPM。 */
export const DEFAULT_BGM_BPM = 118;

const MIN_EXP_GAIN = 0.0001;
const MIN_FREQ_HZ = 20;
const SFX_BUS_GAIN = 0.74;
const BGM_BUS_GAIN = 0.22;
const SLIDE_VELOCITY_REF = 2.2;
const NOISE_BUFFER_DURATION_SEC = 1.5;
const BGM_LOOKAHEAD_SEC = 0.12;
const BGM_SCHEDULER_INTERVAL_MS = 40;
const SLIDE_STOP_FADE_SEC = 0.03;
const SLIDE_STOP_BUFFER_SEC = 0.035;
const SLIDE_CLEANUP_FALLBACK_MS = 60;

/** 建立推酒瓶音效引擎的可選參數。 */
export interface BottleAudioOptions {
  /** 初始靜音狀態（未指定時讀取 localStorage，預設 false）。 */
  readonly initialMuted?: boolean;
  /** 初始夜店背景節奏開關（未指定時讀取 localStorage，預設 false）。 */
  readonly initialBgmEnabled?: boolean;
  /** 初始減少動態設定（預設 false；為 true 時抑制震動回饋）。 */
  readonly initialReducedMotion?: boolean;
  /** 夜店低頻背景節奏速度 BPM（預設 118，夾限於 80～160）。 */
  readonly bgmBpm?: number;
}

/** 推酒瓶程式化音效與震動控制介面。 */
export interface BottleAudio {
  /** 於使用者首次點擊或滑動時喚醒 AudioContext（若已開啟背景節奏亦同步啟動）。 */
  unlock(): void;
  /** 取得目前是否處於全域靜音狀態。 */
  isMuted(): boolean;
  /** 切換全域靜音並寫入 localStorage；靜音時立即中止滑行聲與背景節奏。 */
  setMuted(muted: boolean): void;
  /** 取得目前夜店背景節奏開關狀態。 */
  isBgmEnabled(): boolean;
  /** 切換低音量夜店背景節奏並寫入 localStorage。 */
  setBgmEnabled(enabled: boolean): void;
  /** 設定減少動態偏好（開啟時關閉所有震動回饋，不影響音訊播放）。 */
  setReducedMotion(reduced: boolean): void;
  /** 開始連續酒瓶滑行摩擦聲（若前一次尚未結束會立即釋放再重建，防節點外洩）。 */
  startSlide(initialVelocity: number): void;
  /** 依正規化滑行速度（0～1）即時調變摩擦濾波頻率與玻璃共鳴音量。 */
  updateSlideVelocity(normalizedSpeed: number): void;
  /** 淡出並完整釋放連續滑行摩擦聲節點（可重複安全呼叫）。 */
  stopSlide(): void;
  /** 播放推瓶離手瞬間的氣流揮動與瓶頸輕彈音效。 */
  playPushRelease(forceRatio: number): void;
  /** 播放酒瓶停於吧台時的「叩」低沉輕擊與微弱玻璃清響。 */
  playStopThud(intensity?: number): void;
  /** 播放命中 Perfect 的閃亮大九和弦鐘聲與人群歡呼氛圍。 */
  playPerfect(): void;
  /** 播放滑出吧台掉落時的玻璃碎裂聲。 */
  playGlassShatter(): void;
  /** 播放最後 3 秒倒數心跳聲（僅對 1～3 秒生效，越接近 0 越急促）。 */
  playCountdownHeartbeat(secondsLeft: number): void;
  /** 播放玩家淘汰「喝！」時的低沉重低音鼓聲。 */
  playEliminationDrum(): void;
  /** 播放冠軍誕生的霓虹號角勝利旋律。 */
  playChampionFanfare(): void;
  /** 取得當前節拍相位（嚴格落於 `[0, 1)`），供 Canvas 背景光暈隨節奏脈動。 */
  getBeatPhase(): number;
  /** 冪等釋放所有音訊節點、計時器與 AudioContext 資源。 */
  dispose(): void;
}

/** 連續滑行音效的運作中節點鏈。 */
interface ActiveSlideChain {
  noiseSource: AudioBufferSourceNode;
  bandpassFilter: BiquadFilterNode;
  frictionGain: GainNode;
  glassOsc: OscillatorNode;
  glassFilter: BiquadFilterNode;
  glassGain: GainNode;
  slideMasterGain: GainNode;
}

/** 含標準與 Safari 舊版前綴的瀏覽器 Window 型別擴充。 */
interface AudioWindow extends Window {
  AudioContext?: typeof AudioContext;
  webkitAudioContext?: typeof AudioContext;
}

/** 安全夾限數值；非有限值回傳 min。 */
function clampValue(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return min;
  }
  return Math.min(max, Math.max(min, value));
}

/** 確保指數斜坡增益參數嚴格大於等於 0.0001。 */
function safeExpGain(value: number): number {
  if (!Number.isFinite(value)) {
    return MIN_EXP_GAIN;
  }
  return Math.max(MIN_EXP_GAIN, value);
}

/** 確保指數斜坡頻率參數嚴格大於等於 20 Hz。 */
function safeExpFreq(value: number): number {
  if (!Number.isFinite(value)) {
    return MIN_FREQ_HZ;
  }
  return Math.max(MIN_FREQ_HZ, value);
}

/** 讀取高精度單調時間（毫秒），Node 與瀏覽器皆適用。 */
function nowMs(): number {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

/** 從 localStorage 讀取推酒瓶音效靜音設定（預設 false）。 */
export function loadBottleSfxMuted(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    return window.localStorage.getItem(BOTTLE_SFX_MUTED_KEY) === '1';
  } catch {
    return false;
  }
}

/** 將推酒瓶音效靜音設定寫入 localStorage。 */
export function saveBottleSfxMuted(muted: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(BOTTLE_SFX_MUTED_KEY, muted ? '1' : '0');
  } catch {
    // 隱私瀏覽模式或空間配額不足時安全略過
  }
}

/** 從 localStorage 讀取夜店背景節奏開關（預設 false）。 */
export function loadBottleBgmEnabled(): boolean {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return false;
    }
    return window.localStorage.getItem(BOTTLE_BGM_ENABLED_KEY) === '1';
  } catch {
    return false;
  }
}

/** 將夜店背景節奏開關寫入 localStorage。 */
export function saveBottleBgmEnabled(enabled: boolean): void {
  try {
    if (typeof window === 'undefined' || !window.localStorage) {
      return;
    }
    window.localStorage.setItem(BOTTLE_BGM_ENABLED_KEY, enabled ? '1' : '0');
  } catch {
    // 隱私瀏覽模式或空間配額不足時安全略過
  }
}

/** 取得瀏覽器可用的 AudioContext 建構函式。 */
function getAudioContextCtor(): typeof AudioContext | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const audioWin = window as AudioWindow;
  return audioWin.AudioContext ?? audioWin.webkitAudioContext ?? null;
}

/** 安全喚醒暫停中的 AudioContext，吞掉自動播放政策拒絕例外。 */
function safeResume(ctx: AudioContext): void {
  try {
    if (ctx.state === 'suspended') {
      const result = ctx.resume();
      if (result && typeof result.catch === 'function') {
        result.catch(() => {});
      }
    }
  } catch {
    // 略過自動播放政策同步拋錯
  }
}

/** 建立可重複使用的單聲道白噪音緩衝區。 */
function createWhiteNoiseBuffer(ctx: AudioContext): AudioBuffer {
  const sampleRate = Number.isFinite(ctx.sampleRate) && ctx.sampleRate > 0 ? ctx.sampleRate : 44100;
  const frameCount = Math.max(1, Math.floor(sampleRate * NOISE_BUFFER_DURATION_SEC));
  const buffer = ctx.createBuffer(1, frameCount, sampleRate);
  const channelData = buffer.getChannelData(0);
  for (let i = 0; i < frameCount; i += 1) {
    channelData[i] = Math.random() * 2 - 1;
  }
  return buffer;
}

/** 安全中斷單一音訊節點連線。 */
function safeDisconnect(node: { disconnect?: () => void } | null | undefined): void {
  if (!node || typeof node.disconnect !== 'function') {
    return;
  }
  try {
    node.disconnect();
  } catch {
    // 已中斷連線時略過
  }
}

/** 安全停止單一音訊來源節點。 */
function safeStopSource(
  source: { stop?: (when?: number) => void } | null | undefined,
  when?: number,
): void {
  if (!source || typeof source.stop !== 'function') {
    return;
  }
  try {
    if (when !== undefined) {
      source.stop(when);
    } else {
      source.stop();
    }
  } catch {
    // 尚未啟動或已停止時略過
  }
}

/**
 * 建立推酒瓶程式化 Web Audio 合成音效引擎實例。
 */
export function createBottleAudio(options?: BottleAudioOptions): BottleAudio {
  let muted = options?.initialMuted ?? loadBottleSfxMuted();
  let bgmEnabled = options?.initialBgmEnabled ?? loadBottleBgmEnabled();
  let reducedMotion = options?.initialReducedMotion ?? false;
  let disposed = false;

  const bpm = clampValue(options?.bgmBpm ?? DEFAULT_BGM_BPM, 80, 160);
  const beatDurationSec = 60 / bpm;
  const stepDurationSec = beatDurationSec / 2;

  // --- 懶建立之音訊圖節點 ---
  let context: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  let sfxBus: GainNode | null = null;
  let bgmBus: GainNode | null = null;
  let noiseBuffer: AudioBuffer | null = null;

  // --- 連續滑行音效狀態 ---
  let activeSlide: ActiveSlideChain | null = null;
  const pendingCleanupTimers = new Set<ReturnType<typeof globalThis.setTimeout>>();
  const pendingCleanups = new Set<() => void>();

  // --- 夜店背景節奏排程狀態 ---
  let bgmTimer: ReturnType<typeof globalThis.setInterval> | null = null;
  let nextStepTime = 0;
  let bgmBeatEpochSec = 0;
  let bgmStepIndex = 0;
  const fallbackEpochMs = nowMs();

  /** 依條件安全觸發裝置震動（靜音或減少動態時全面停用）。 */
  function triggerVibrate(pattern: number[]): void {
    if (disposed || muted || reducedMotion) {
      return;
    }
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(pattern);
      }
    } catch {
      // 不支援震動或瀏覽器阻擋時安全略過
    }
  }

  /** 懶建立 AudioContext 與總線節點圖；不支援 Web Audio 或已釋放時回傳 null。 */
  function ensureContext(): AudioContext | null {
    if (disposed) {
      return null;
    }

    if (!context) {
      const Ctor = getAudioContextCtor();
      if (!Ctor) {
        return null;
      }
      try {
        const ctx = new Ctor();
        const master = ctx.createGain();
        const sfx = ctx.createGain();
        const bgm = ctx.createGain();

        master.gain.setValueAtTime(muted ? 0 : 1, ctx.currentTime);
        sfx.gain.setValueAtTime(SFX_BUS_GAIN, ctx.currentTime);
        bgm.gain.setValueAtTime(bgmEnabled && !muted ? BGM_BUS_GAIN : 0, ctx.currentTime);

        sfx.connect(master);
        bgm.connect(master);
        master.connect(ctx.destination);

        const buffer = createWhiteNoiseBuffer(ctx);

        context = ctx;
        masterGain = master;
        sfxBus = sfx;
        bgmBus = bgm;
        noiseBuffer = buffer;
      } catch {
        return null;
      }
    }

    safeResume(context);
    return context;
  }

  /** 播放單一振盪器包絡音色（可選經過濾波器）。 */
  function playTone(params: {
    bus: GainNode;
    ctx: AudioContext;
    type: OscillatorType;
    freqStart: number;
    freqEnd?: number;
    startTime: number;
    duration: number;
    attack: number;
    gain: number;
    filter?: {
      type: BiquadFilterType;
      freqStart: number;
      freqEnd?: number;
      q?: number;
    };
  }): void {
    const { bus, ctx, type, startTime } = params;
    const duration = Math.max(0.01, params.duration);
    const safeAttack = Math.min(Math.max(0.001, params.attack), Math.max(0.001, duration * 0.45));
    const startFreq = safeExpFreq(params.freqStart);
    const endFreq = safeExpFreq(params.freqEnd ?? params.freqStart);
    const peakGain = safeExpGain(params.gain);

    const osc = ctx.createOscillator();
    const env = ctx.createGain();

    osc.type = type;
    osc.frequency.setValueAtTime(startFreq, startTime);
    if (params.freqEnd !== undefined && endFreq !== startFreq) {
      osc.frequency.exponentialRampToValueAtTime(endFreq, startTime + duration);
    }

    env.gain.setValueAtTime(MIN_EXP_GAIN, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + safeAttack);
    env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, startTime + duration);

    if (params.filter) {
      const biquad = ctx.createBiquadFilter();
      const fStart = safeExpFreq(params.filter.freqStart);
      const fEnd = safeExpFreq(params.filter.freqEnd ?? params.filter.freqStart);
      biquad.type = params.filter.type;
      biquad.Q.setValueAtTime(params.filter.q ?? 1, startTime);
      biquad.frequency.setValueAtTime(fStart, startTime);
      if (params.filter.freqEnd !== undefined && fEnd !== fStart) {
        biquad.frequency.exponentialRampToValueAtTime(fEnd, startTime + duration);
      }
      osc.connect(biquad);
      biquad.connect(env);
    } else {
      osc.connect(env);
    }

    env.connect(bus);
    osc.start(startTime);
    osc.stop(startTime + duration + 0.01);
  }

  /** 播放經濾波器整形的白噪音脈衝。 */
  function playNoiseBurst(params: {
    bus: GainNode;
    ctx: AudioContext;
    filterType: BiquadFilterType;
    freqStart: number;
    freqEnd?: number;
    q: number;
    startTime: number;
    duration: number;
    attack: number;
    gain: number;
  }): void {
    if (!noiseBuffer) {
      return;
    }

    const { bus, ctx, filterType, q, startTime } = params;
    const duration = Math.max(0.01, params.duration);
    const safeAttack = Math.min(Math.max(0.001, params.attack), Math.max(0.001, duration * 0.45));
    const fStart = safeExpFreq(params.freqStart);
    const fEnd = safeExpFreq(params.freqEnd ?? params.freqStart);
    const peakGain = safeExpGain(params.gain);

    const src = ctx.createBufferSource();
    src.buffer = noiseBuffer;
    src.loop = false;

    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, startTime);
    filter.frequency.setValueAtTime(fStart, startTime);
    if (params.freqEnd !== undefined && fEnd !== fStart) {
      filter.frequency.exponentialRampToValueAtTime(fEnd, startTime + duration);
    }

    const env = ctx.createGain();
    env.gain.setValueAtTime(MIN_EXP_GAIN, startTime);
    env.gain.linearRampToValueAtTime(peakGain, startTime + safeAttack);
    env.gain.exponentialRampToValueAtTime(MIN_EXP_GAIN, startTime + duration);

    src.connect(filter);
    filter.connect(env);
    env.connect(bus);

    src.start(startTime);
    src.stop(startTime + duration + 0.01);
  }

  /** 立即或淡出停止並斷開連續滑行音效節點鏈。 */
  function teardownSlide(immediate: boolean): void {
    const chain = activeSlide;
    if (!chain) {
      return;
    }
    activeSlide = null;

    let cleaned = false;
    let fallbackTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

    const cleanupNodes = (): void => {
      if (cleaned) {
        return;
      }
      cleaned = true;
      pendingCleanups.delete(cleanupNodes);
      if (fallbackTimer !== null) {
        globalThis.clearTimeout(fallbackTimer);
        pendingCleanupTimers.delete(fallbackTimer);
        fallbackTimer = null;
      }
      chain.noiseSource.onended = null;
      safeDisconnect(chain.noiseSource);
      safeDisconnect(chain.bandpassFilter);
      safeDisconnect(chain.frictionGain);
      safeDisconnect(chain.glassOsc);
      safeDisconnect(chain.glassFilter);
      safeDisconnect(chain.glassGain);
      safeDisconnect(chain.slideMasterGain);
    };

    if (immediate || !context) {
      safeStopSource(chain.noiseSource);
      safeStopSource(chain.glassOsc);
      cleanupNodes();
      return;
    }

    const now = context.currentTime;
    try {
      chain.slideMasterGain.gain.cancelScheduledValues(now);
      chain.slideMasterGain.gain.setValueAtTime(
        Math.max(MIN_EXP_GAIN, chain.slideMasterGain.gain.value || 1),
        now,
      );
      chain.slideMasterGain.gain.linearRampToValueAtTime(0, now + SLIDE_STOP_FADE_SEC);
    } catch {
      // 略過 AudioParam 排程異常
    }

    pendingCleanups.add(cleanupNodes);
    chain.noiseSource.onended = cleanupNodes;
    safeStopSource(chain.noiseSource, now + SLIDE_STOP_BUFFER_SEC);
    safeStopSource(chain.glassOsc, now + SLIDE_STOP_BUFFER_SEC);

    fallbackTimer = globalThis.setTimeout(cleanupNodes, SLIDE_CLEANUP_FALLBACK_MS);
    pendingCleanupTimers.add(fallbackTimer);
  }

  /** 排程即將到來的夜店四拍重低音與反拍輕 hi-hat 節奏。 */
  function scheduleBgmSteps(): void {
    if (disposed || muted || !bgmEnabled || !context || !bgmBus) {
      return;
    }

    const now = context.currentTime;
    // 若分頁背景休眠導致排程落後超過 0.5 秒，重新對齊避免音符瞬間爆發
    if (now - nextStepTime > 0.5) {
      nextStepTime = now + 0.02;
      bgmBeatEpochSec = nextStepTime - (bgmStepIndex % 2) * stepDurationSec;
    }

    while (nextStepTime < now + BGM_LOOKAHEAD_SEC) {
      const stepInBar = bgmStepIndex % 8;
      const t = nextStepTime;

      if (stepInBar % 2 === 0) {
        // 偶數步（正拍）：Four-on-the-floor 夜店重低音底鼓
        playTone({
          bus: bgmBus,
          ctx: context,
          type: 'sine',
          freqStart: 92,
          freqEnd: 40,
          startTime: t,
          duration: 0.16,
          attack: 0.004,
          gain: stepInBar === 0 ? 0.52 : 0.44,
        });
      } else {
        // 奇數步（反拍）：輕柔高通 hi-hat 節奏感
        playNoiseBurst({
          bus: bgmBus,
          ctx: context,
          filterType: 'highpass',
          freqStart: 6500,
          q: 1.2,
          startTime: t,
          duration: 0.035,
          attack: 0.002,
          gain: 0.11,
        });
      }

      if (stepInBar === 0 || stepInBar === 4) {
        // 第 1、3 拍補上溫暖次低音貝斯脈動（A1 / C2）
        playTone({
          bus: bgmBus,
          ctx: context,
          type: 'triangle',
          freqStart: stepInBar === 0 ? 55.0 : 65.41,
          startTime: t,
          duration: 0.34,
          attack: 0.015,
          gain: 0.18,
          filter: {
            type: 'lowpass',
            freqStart: 220,
            q: 1.0,
          },
        });
      }

      nextStepTime += stepDurationSec;
      bgmStepIndex += 1;
    }
  }

  /** 啟動夜店背景節奏排程器。 */
  function startBgmLoop(): void {
    if (disposed || muted || !bgmEnabled || !context || !bgmBus || bgmTimer !== null) {
      return;
    }

    try {
      bgmBus.gain.setValueAtTime(BGM_BUS_GAIN, context.currentTime);
    } catch {
      // 略過排程例外
    }

    nextStepTime = context.currentTime + 0.02;
    bgmBeatEpochSec = nextStepTime;
    bgmStepIndex = 0;

    // 立即排程第一拍，消除啟動延遲並讓測試環境可即時驗證
    scheduleBgmSteps();
    bgmTimer = globalThis.setInterval(scheduleBgmSteps, BGM_SCHEDULER_INTERVAL_MS);
  }

  /** 停止夜店背景節奏排程器並將 BGM 總線靜音。 */
  function stopBgmLoop(): void {
    if (bgmTimer !== null) {
      globalThis.clearInterval(bgmTimer);
      bgmTimer = null;
    }
    if (bgmBus && context) {
      try {
        bgmBus.gain.setValueAtTime(0, context.currentTime);
      } catch {
        // 略過例外
      }
    }
  }

  return {
    unlock(): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (ctx && bgmEnabled && bgmTimer === null) {
        startBgmLoop();
      }
    },

    isMuted(): boolean {
      return muted;
    },

    setMuted(nextMuted: boolean): void {
      if (disposed) {
        return;
      }
      muted = Boolean(nextMuted);
      saveBottleSfxMuted(muted);

      if (muted) {
        teardownSlide(true);
        stopBgmLoop();
        if (masterGain && context) {
          try {
            masterGain.gain.setValueAtTime(0, context.currentTime);
          } catch {
            // 略過例外
          }
        }
        return;
      }

      if (masterGain && context) {
        try {
          masterGain.gain.setValueAtTime(1, context.currentTime);
        } catch {
          // 略過例外
        }
        safeResume(context);
      }

      if (bgmEnabled) {
        const ctx = ensureContext();
        if (ctx) {
          startBgmLoop();
        }
      }
    },

    isBgmEnabled(): boolean {
      return bgmEnabled;
    },

    setBgmEnabled(enabled: boolean): void {
      if (disposed) {
        return;
      }
      bgmEnabled = Boolean(enabled);
      saveBottleBgmEnabled(bgmEnabled);

      if (bgmEnabled) {
        if (!muted) {
          const ctx = ensureContext();
          if (ctx) {
            startBgmLoop();
          }
        }
      } else {
        stopBgmLoop();
      }
    },

    setReducedMotion(reduced: boolean): void {
      if (disposed) {
        return;
      }
      reducedMotion = Boolean(reduced);
    },

    startSlide(initialVelocity: number): void {
      if (disposed || muted || !Number.isFinite(initialVelocity) || initialVelocity <= 0) {
        return;
      }

      const ctx = ensureContext();
      if (!ctx || !sfxBus || !noiseBuffer) {
        return;
      }

      // 若前一次滑行聲尚未結束，立即停止並釋放，杜絕循環節點堆積
      if (activeSlide) {
        teardownSlide(true);
      }

      const speed = clampValue(initialVelocity / SLIDE_VELOCITY_REF, 0.05, 1);
      const now = ctx.currentTime;

      const noiseSource = ctx.createBufferSource();
      noiseSource.buffer = noiseBuffer;
      noiseSource.loop = true;

      const bandpassFilter = ctx.createBiquadFilter();
      bandpassFilter.type = 'bandpass';
      bandpassFilter.Q.setValueAtTime(2.6, now);
      bandpassFilter.frequency.setValueAtTime(safeExpFreq(420 + speed * 1680), now);

      const frictionGain = ctx.createGain();
      frictionGain.gain.setValueAtTime(safeExpGain(0.02 + speed * 0.22), now);

      const glassOsc = ctx.createOscillator();
      glassOsc.type = 'triangle';
      glassOsc.frequency.setValueAtTime(safeExpFreq(260 + speed * 380), now);

      const glassFilter = ctx.createBiquadFilter();
      glassFilter.type = 'bandpass';
      glassFilter.Q.setValueAtTime(4.0, now);
      glassFilter.frequency.setValueAtTime(safeExpFreq(750 + speed * 950), now);

      const glassGain = ctx.createGain();
      glassGain.gain.setValueAtTime(safeExpGain(0.004 + speed * 0.045), now);

      const slideMasterGain = ctx.createGain();
      slideMasterGain.gain.setValueAtTime(MIN_EXP_GAIN, now);
      slideMasterGain.gain.linearRampToValueAtTime(1.0, now + 0.02);

      noiseSource.connect(bandpassFilter);
      bandpassFilter.connect(frictionGain);
      frictionGain.connect(slideMasterGain);

      glassOsc.connect(glassFilter);
      glassFilter.connect(glassGain);
      glassGain.connect(slideMasterGain);

      slideMasterGain.connect(sfxBus);

      noiseSource.start(now);
      glassOsc.start(now);

      activeSlide = {
        noiseSource,
        bandpassFilter,
        frictionGain,
        glassOsc,
        glassFilter,
        glassGain,
        slideMasterGain,
      };
    },

    updateSlideVelocity(normalizedSpeed: number): void {
      if (disposed || muted || !activeSlide || !context) {
        return;
      }

      const speed = clampValue(normalizedSpeed, 0, 1);
      const now = context.currentTime;
      const tau = 0.035;

      const bpFreq = safeExpFreq(420 + speed * 1680);
      const fGain = speed <= 0.005 ? MIN_EXP_GAIN : 0.02 + speed * 0.22;
      const gFreq = safeExpFreq(260 + speed * 380);
      const gFilterFreq = safeExpFreq(750 + speed * 950);
      const gGain = speed <= 0.005 ? MIN_EXP_GAIN : 0.004 + speed * 0.045;

      activeSlide.bandpassFilter.frequency.setTargetAtTime(bpFreq, now, tau);
      activeSlide.frictionGain.gain.setTargetAtTime(fGain, now, tau);
      activeSlide.glassOsc.frequency.setTargetAtTime(gFreq, now, tau);
      activeSlide.glassFilter.frequency.setTargetAtTime(gFilterFreq, now, tau);
      activeSlide.glassGain.gain.setTargetAtTime(gGain, now, tau);
    },

    stopSlide(): void {
      if (disposed) {
        return;
      }
      teardownSlide(false);
    },

    playPushRelease(forceRatio: number): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const force = clampValue(forceRatio, 0, 1);
      const now = ctx.currentTime;

      // 氣流揮動聲
      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'bandpass',
        freqStart: 500 + force * 400,
        freqEnd: 1600 + force * 1400,
        q: 1.4,
        startTime: now,
        duration: 0.09 + force * 0.06,
        attack: 0.006,
        gain: 0.08 + force * 0.14,
      });

      // 瓶頸輕彈衝量音
      playTone({
        bus: sfxBus,
        ctx,
        type: 'triangle',
        freqStart: 320 + force * 180,
        freqEnd: 180 + force * 80,
        startTime: now,
        duration: 0.055,
        attack: 0.003,
        gain: 0.08 + force * 0.1,
      });

      triggerVibrate([Math.round(8 + force * 14)]);
    },

    playStopThud(intensity = 0.7): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const amp = clampValue(intensity, 0.15, 1);
      const now = ctx.currentTime;

      // 吧台木質低沉「叩」聲
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 145,
        freqEnd: 52,
        startTime: now,
        duration: 0.09,
        attack: 0.003,
        gain: 0.24 * amp,
      });

      // 表面接觸瞬態
      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'lowpass',
        freqStart: 780,
        freqEnd: 220,
        q: 0.9,
        startTime: now,
        duration: 0.045,
        attack: 0.002,
        gain: 0.14 * amp,
      });

      // 微弱玻璃主頻與泛音清響
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 2280,
        startTime: now,
        duration: 0.075,
        attack: 0.002,
        gain: 0.065 * amp,
      });

      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 3420,
        startTime: now,
        duration: 0.048,
        attack: 0.002,
        gain: 0.03 * amp,
      });

      triggerVibrate([Math.round(10 + amp * 12)]);
    },

    playPerfect(): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const now = ctx.currentTime;

      // 閃亮大九和弦鐘聲琶音（C6, E6, G6, B6, D7）
      const chimeNotes = [1046.5, 1318.51, 1567.98, 1975.53, 2349.32];
      for (let i = 0; i < chimeNotes.length; i += 1) {
        const freq = chimeNotes[i];
        if (freq === undefined) {
          continue;
        }
        playTone({
          bus: sfxBus,
          ctx,
          type: i % 2 === 0 ? 'triangle' : 'sine',
          freqStart: freq,
          startTime: now + i * 0.048,
          duration: 0.46,
          attack: 0.006,
          gain: i === chimeNotes.length - 1 ? 0.1 : 0.13,
        });
      }

      // 溫暖和聲襯底
      for (const bedFreq of [523.25, 659.25]) {
        playTone({
          bus: sfxBus,
          ctx,
          type: 'sine',
          freqStart: bedFreq,
          startTime: now,
          duration: 0.52,
          attack: 0.015,
          gain: 0.08,
        });
      }

      // 合成人群歡呼與星光氣流漸強
      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'bandpass',
        freqStart: 750,
        freqEnd: 1450,
        q: 2.2,
        startTime: now + 0.03,
        duration: 0.42,
        attack: 0.07,
        gain: 0.14,
      });

      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'bandpass',
        freqStart: 2200,
        freqEnd: 3800,
        q: 1.6,
        startTime: now + 0.06,
        duration: 0.36,
        attack: 0.05,
        gain: 0.09,
      });

      triggerVibrate([18, 35, 32]);
    },

    playGlassShatter(): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const now = ctx.currentTime;

      // 三段高頻玻璃碎裂瞬態噪音
      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'highpass',
        freqStart: 2800,
        freqEnd: 1100,
        q: 1.4,
        startTime: now,
        duration: 0.16,
        attack: 0.002,
        gain: 0.3,
      });

      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'bandpass',
        freqStart: 4200,
        freqEnd: 2400,
        q: 2.0,
        startTime: now + 0.045,
        duration: 0.12,
        attack: 0.002,
        gain: 0.18,
      });

      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'highpass',
        freqStart: 3600,
        freqEnd: 1800,
        q: 1.8,
        startTime: now + 0.105,
        duration: 0.14,
        attack: 0.003,
        gain: 0.12,
      });

      // 6 顆隨機高頻非諧玻璃碎片散落聲（2400～6800 Hz）
      for (let i = 0; i < 6; i += 1) {
        const delay = 0.005 + i * 0.028 + Math.random() * 0.02;
        const shardFreq = 2400 + Math.random() * 4400;
        const shardDur = 0.05 + Math.random() * 0.08;
        const shardGain = 0.045 + Math.random() * 0.04;
        playTone({
          bus: sfxBus,
          ctx,
          type: 'sine',
          freqStart: shardFreq,
          startTime: now + delay,
          duration: shardDur,
          attack: 0.002,
          gain: shardGain,
        });
      }

      // 落地低頻撞擊底音
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 160,
        freqEnd: 48,
        startTime: now,
        duration: 0.11,
        attack: 0.002,
        gain: 0.22,
      });

      triggerVibrate([45, 25, 20]);
    },

    playCountdownHeartbeat(secondsLeft: number): void {
      if (
        disposed ||
        muted ||
        !Number.isFinite(secondsLeft) ||
        secondsLeft <= 0 ||
        secondsLeft > 3
      ) {
        return;
      }

      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      let urgency: number;
      let dubDelay: number;
      if (secondsLeft <= 1) {
        urgency = 1.2;
        dubDelay = 0.12;
      } else if (secondsLeft <= 2) {
        urgency = 1.05;
        dubDelay = 0.14;
      } else {
        urgency = 0.9;
        dubDelay = 0.16;
      }

      const now = ctx.currentTime;

      // 第一下心跳（Lub）
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 76 * urgency,
        freqEnd: 38,
        startTime: now,
        duration: 0.12,
        attack: 0.008,
        gain: 0.3 * urgency,
      });

      // 第二下心跳（Dub）
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 92 * urgency,
        freqEnd: 44,
        startTime: now + dubDelay,
        duration: 0.1,
        attack: 0.006,
        gain: 0.24 * urgency,
      });

      triggerVibrate([12, 45, 16]);
    },

    playEliminationDrum(): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const now = ctx.currentTime;

      // 低沉重低音下墜鼓聲
      playTone({
        bus: sfxBus,
        ctx,
        type: 'sine',
        freqStart: 115,
        freqEnd: 32,
        startTime: now,
        duration: 0.52,
        attack: 0.004,
        gain: 0.54,
      });

      // 暗沉低通共鳴尾韻
      playTone({
        bus: sfxBus,
        ctx,
        type: 'triangle',
        freqStart: 68,
        freqEnd: 36,
        startTime: now,
        duration: 0.62,
        attack: 0.008,
        gain: 0.24,
        filter: {
          type: 'lowpass',
          freqStart: 280,
          freqEnd: 80,
          q: 2.4,
        },
      });

      // 鼓皮衝擊瞬態
      playNoiseBurst({
        bus: sfxBus,
        ctx,
        filterType: 'lowpass',
        freqStart: 600,
        freqEnd: 140,
        q: 0.9,
        startTime: now,
        duration: 0.08,
        attack: 0.002,
        gain: 0.22,
      });

      triggerVibrate([60]);
    },

    playChampionFanfare(): void {
      if (disposed || muted) {
        return;
      }
      const ctx = ensureContext();
      if (!ctx || !sfxBus) {
        return;
      }

      const now = ctx.currentTime;

      // 上行霓虹合成銅管琶音（C4, E4, G4, B4, C5, G5）
      const arpNotes = [261.63, 329.63, 392.0, 493.88, 523.25, 783.99];
      for (let i = 0; i < arpNotes.length; i += 1) {
        const freq = arpNotes[i];
        if (freq === undefined) {
          continue;
        }
        playTone({
          bus: sfxBus,
          ctx,
          type: 'triangle',
          freqStart: freq,
          startTime: now + i * 0.075,
          duration: 0.44,
          attack: 0.012,
          gain: 0.14,
        });
      }

      // 溫暖大三和弦收束長音（C4, E4, G4, C5）
      const resolveNotes = [261.63, 329.63, 392.0, 523.25];
      for (const freq of resolveNotes) {
        playTone({
          bus: sfxBus,
          ctx,
          type: 'sine',
          freqStart: freq,
          startTime: now + 0.46,
          duration: 0.95,
          attack: 0.025,
          gain: 0.11,
        });
      }

      triggerVibrate([25, 40, 25, 40, 65]);
    },

    getBeatPhase(): number {
      let raw: number;
      if (!disposed && !muted && bgmEnabled && bgmTimer !== null && context) {
        raw = (context.currentTime - bgmBeatEpochSec) / beatDurationSec;
      } else {
        raw = (nowMs() - fallbackEpochMs) / 1000 / beatDurationSec;
      }

      const normalized = ((raw % 1) + 1) % 1;
      if (!Number.isFinite(normalized) || normalized >= 1 || normalized < 0) {
        return 0;
      }
      return normalized;
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;

      teardownSlide(true);

      // 立即清空所有尚未執行的淡出斷線回呼與計時器
      for (const cleanup of Array.from(pendingCleanups)) {
        cleanup();
      }
      pendingCleanups.clear();
      for (const timer of Array.from(pendingCleanupTimers)) {
        globalThis.clearTimeout(timer);
      }
      pendingCleanupTimers.clear();

      stopBgmLoop();

      const ctxToClose = context;
      context = null;
      masterGain = null;
      sfxBus = null;
      bgmBus = null;
      noiseBuffer = null;

      if (ctxToClose) {
        try {
          const result = ctxToClose.close();
          if (result && typeof result.catch === 'function') {
            result.catch(() => {});
          }
        } catch {
          // 忽略重複關閉或環境不支援例外
        }
      }
    },
  };
}
