/**
 * 推酒瓶程式化 Web Audio 合成音效引擎（bottleAudio.ts）單元測試。
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BOTTLE_BGM_ENABLED_KEY,
  BOTTLE_SFX_MUTED_KEY,
  createBottleAudio,
  loadBottleBgmEnabled,
  loadBottleSfxMuted,
  saveBottleBgmEnabled,
  saveBottleSfxMuted,
} from './bottleAudio';

interface RecordedParamCall {
  method:
    | 'setValueAtTime'
    | 'linearRampToValueAtTime'
    | 'exponentialRampToValueAtTime'
    | 'setTargetAtTime'
    | 'cancelScheduledValues';
  value: number;
  time: number;
}

interface RecordedAudioParam {
  value: number;
  calls: RecordedParamCall[];
  setValueAtTime(v: number, t: number): void;
  linearRampToValueAtTime(v: number, t: number): void;
  exponentialRampToValueAtTime(v: number, t: number): void;
  setTargetAtTime(v: number, t: number, tc: number): void;
  cancelScheduledValues(t: number): void;
}

interface RecordedGainNode {
  gain: RecordedAudioParam;
  connectCalls: number;
  disconnectCalls: number;
  connect(): void;
  disconnect(): void;
}

interface RecordedOscillatorNode {
  type: OscillatorType;
  frequency: RecordedAudioParam;
  startCalls: number[];
  stopCalls: Array<number | undefined>;
  disconnectCalls: number;
  connect(): void;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
}

interface RecordedFilterNode {
  type: BiquadFilterType;
  frequency: RecordedAudioParam;
  Q: RecordedAudioParam;
  disconnectCalls: number;
  connect(): void;
  disconnect(): void;
}

interface RecordedBufferSourceNode {
  buffer: AudioBuffer | null;
  loop: boolean;
  onended: (() => void) | null;
  startCalls: number[];
  stopCalls: Array<number | undefined>;
  disconnectCalls: number;
  connect(): void;
  disconnect(): void;
  start(when?: number): void;
  stop(when?: number): void;
}

interface MockAudioEnv {
  contextsCreated: number;
  resumeCalls: number;
  closeCalls: number;
  oscillators: RecordedOscillatorNode[];
  bufferSources: RecordedBufferSourceNode[];
  filters: RecordedFilterNode[];
  gains: RecordedGainNode[];
  allExpRampValues: number[];
  vibrateCalls: number[][];
  storage: Map<string, string>;
  advanceTime(sec: number): void;
}

function createMockAudioEnv(options?: {
  webkitOnly?: boolean;
  throwingStorage?: boolean;
  throwingVibrate?: boolean;
  failCreateBufferCount?: number;
  initialStorage?: Record<string, string>;
}): MockAudioEnv {
  let remainingCreateBufferFailures = options?.failCreateBufferCount ?? 0;
  const storage = new Map<string, string>(Object.entries(options?.initialStorage ?? {}));
  const oscillators: RecordedOscillatorNode[] = [];
  const bufferSources: RecordedBufferSourceNode[] = [];
  const filters: RecordedFilterNode[] = [];
  const gains: RecordedGainNode[] = [];
  const allExpRampValues: number[] = [];
  const vibrateCalls: number[][] = [];

  let currentTime = 1.0;

  const env: MockAudioEnv = {
    contextsCreated: 0,
    resumeCalls: 0,
    closeCalls: 0,
    oscillators,
    bufferSources,
    filters,
    gains,
    allExpRampValues,
    vibrateCalls,
    storage,
    advanceTime(sec: number) {
      currentTime += sec;
    },
  };

  function makeParam(initialValue = 0): RecordedAudioParam {
    const calls: RecordedParamCall[] = [];
    const param: RecordedAudioParam = {
      value: initialValue,
      calls,
      setValueAtTime(v: number, t: number) {
        param.value = v;
        calls.push({ method: 'setValueAtTime', value: v, time: t });
      },
      linearRampToValueAtTime(v: number, t: number) {
        param.value = v;
        calls.push({ method: 'linearRampToValueAtTime', value: v, time: t });
      },
      exponentialRampToValueAtTime(v: number, t: number) {
        param.value = v;
        allExpRampValues.push(v);
        calls.push({ method: 'exponentialRampToValueAtTime', value: v, time: t });
      },
      setTargetAtTime(v: number, t: number, _tc: number) {
        param.value = v;
        calls.push({ method: 'setTargetAtTime', value: v, time: t });
      },
      cancelScheduledValues(t: number) {
        calls.push({ method: 'cancelScheduledValues', value: 0, time: t });
      },
    };
    return param;
  }

  class MockAudioContext {
    state: AudioContextState = 'suspended';
    sampleRate = 44100;
    destination = {};

    constructor() {
      env.contextsCreated += 1;
    }

    get currentTime(): number {
      return currentTime;
    }

    resume(): Promise<void> {
      env.resumeCalls += 1;
      this.state = 'running';
      return Promise.resolve();
    }

    close(): Promise<void> {
      env.closeCalls += 1;
      this.state = 'closed';
      return Promise.resolve();
    }

    createGain(): RecordedGainNode {
      const node: RecordedGainNode = {
        gain: makeParam(1),
        connectCalls: 0,
        disconnectCalls: 0,
        connect() {
          node.connectCalls += 1;
        },
        disconnect() {
          node.disconnectCalls += 1;
        },
      };
      gains.push(node);
      return node;
    }

    createOscillator(): RecordedOscillatorNode {
      const node: RecordedOscillatorNode = {
        type: 'sine',
        frequency: makeParam(440),
        startCalls: [],
        stopCalls: [],
        disconnectCalls: 0,
        connect() {},
        disconnect() {
          node.disconnectCalls += 1;
        },
        start(when = 0) {
          node.startCalls.push(when);
        },
        stop(when?: number) {
          node.stopCalls.push(when);
        },
      };
      oscillators.push(node);
      return node;
    }

    createBiquadFilter(): RecordedFilterNode {
      const node: RecordedFilterNode = {
        type: 'lowpass',
        frequency: makeParam(350),
        Q: makeParam(1),
        disconnectCalls: 0,
        connect() {},
        disconnect() {
          node.disconnectCalls += 1;
        },
      };
      filters.push(node);
      return node;
    }

    createBuffer(_channels: number, length: number, _sampleRate: number): AudioBuffer {
      if (remainingCreateBufferFailures > 0) {
        remainingCreateBufferFailures -= 1;
        throw new Error('createBuffer failed');
      }
      const data = new Float32Array(length);
      return {
        getChannelData: () => data,
      } as unknown as AudioBuffer;
    }

    createBufferSource(): RecordedBufferSourceNode {
      const node: RecordedBufferSourceNode = {
        buffer: null,
        loop: false,
        onended: null,
        startCalls: [],
        stopCalls: [],
        disconnectCalls: 0,
        connect() {},
        disconnect() {
          node.disconnectCalls += 1;
        },
        start(when = 0) {
          node.startCalls.push(when);
        },
        stop(when?: number) {
          node.stopCalls.push(when);
        },
      };
      bufferSources.push(node);
      return node;
    }
  }

  const localStorageMock = options?.throwingStorage
    ? {
        getItem() {
          throw new Error('storage blocked');
        },
        setItem() {
          throw new Error('storage blocked');
        },
      }
    : {
        getItem(key: string) {
          return storage.get(key) ?? null;
        },
        setItem(key: string, value: string) {
          storage.set(key, value);
        },
      };

  const winObj: Record<string, unknown> = {
    localStorage: localStorageMock,
  };
  if (options?.webkitOnly) {
    winObj.webkitAudioContext = MockAudioContext;
  } else {
    winObj.AudioContext = MockAudioContext;
  }

  vi.stubGlobal('window', winObj);
  vi.stubGlobal('navigator', {
    vibrate: options?.throwingVibrate
      ? () => {
          throw new Error('vibrate blocked');
        }
      : (pattern: number | number[]) => {
          vibrateCalls.push(Array.isArray(pattern) ? pattern : [pattern]);
          return true;
        },
  });

  return env;
}

describe('BottleAudio 程式化音效引擎', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('正確讀寫 localStorage 靜音與背景節奏偏好設定', () => {
    const env = createMockAudioEnv();
    expect(BOTTLE_SFX_MUTED_KEY).toBe('join-bottle-push-sfx-muted');
    expect(BOTTLE_BGM_ENABLED_KEY).toBe('join-bottle-push-bgm-enabled');

    expect(loadBottleSfxMuted()).toBe(false);
    expect(loadBottleBgmEnabled()).toBe(false);

    saveBottleSfxMuted(true);
    saveBottleBgmEnabled(true);
    expect(env.storage.get(BOTTLE_SFX_MUTED_KEY)).toBe('1');
    expect(env.storage.get(BOTTLE_BGM_ENABLED_KEY)).toBe('1');
    expect(loadBottleSfxMuted()).toBe(true);
    expect(loadBottleBgmEnabled()).toBe(true);

    const audio = createBottleAudio();
    expect(audio.isMuted()).toBe(true);
    expect(audio.isBgmEnabled()).toBe(true);

    audio.setMuted(false);
    audio.setBgmEnabled(false);
    expect(loadBottleSfxMuted()).toBe(false);
    expect(loadBottleBgmEnabled()).toBe(false);
    audio.dispose();
  });

  it('在 localStorage 拋錯或無 window／navigator 的 Node SSR 環境下完全安全不拋錯', () => {
    createMockAudioEnv({ throwingStorage: true, throwingVibrate: true });
    expect(loadBottleSfxMuted()).toBe(false);
    expect(loadBottleBgmEnabled()).toBe(false);

    const audio1 = createBottleAudio();
    audio1.unlock();
    audio1.playStopThud();
    audio1.setMuted(true);
    audio1.dispose();

    vi.unstubAllGlobals();
    vi.stubGlobal('window', undefined);
    vi.stubGlobal('navigator', undefined);

    const audio2 = createBottleAudio();
    expect(() => {
      audio2.unlock();
      audio2.startSlide(1.2);
      audio2.updateSlideVelocity(0.5);
      audio2.stopSlide();
      audio2.playPushRelease(0.7);
      audio2.playStopThud(0.8);
      audio2.playPerfect();
      audio2.playGlassShatter();
      audio2.playCountdownHeartbeat(2);
      audio2.playEliminationDrum();
      audio2.playChampionFanfare();
      audio2.setBgmEnabled(true);
      audio2.dispose();
    }).not.toThrow();

    const phase = audio2.getBeatPhase();
    expect(phase).toBeGreaterThanOrEqual(0);
    expect(phase).toBeLessThan(1);
  });

  it('懶建立 AudioContext、支援 webkitAudioContext，且靜音時不建立節點也不震動', () => {
    const env = createMockAudioEnv({ webkitOnly: true });
    const audio = createBottleAudio({ initialMuted: true });
    expect(env.contextsCreated).toBe(0);

    audio.unlock();
    audio.playPerfect();
    audio.startSlide(1.5);
    expect(env.contextsCreated).toBe(0);
    expect(env.vibrateCalls).toHaveLength(0);

    audio.setMuted(false);
    audio.unlock();
    expect(env.contextsCreated).toBe(1);
    expect(env.resumeCalls).toBe(1);

    audio.dispose();
  });

  it('setReducedMotion(true) 維持所有音效合成但完全抑制震動回饋', () => {
    const env = createMockAudioEnv();
    const audio = createBottleAudio({ initialReducedMotion: true });

    audio.playPushRelease(0.8);
    audio.playStopThud(0.9);
    audio.playPerfect();
    audio.playGlassShatter();
    audio.playCountdownHeartbeat(1);
    audio.playEliminationDrum();
    audio.playChampionFanfare();

    expect(env.oscillators.length).toBeGreaterThan(10);
    expect(env.vibrateCalls).toHaveLength(0);

    audio.setReducedMotion(false);
    audio.playEliminationDrum();
    expect(env.vibrateCalls).toEqual([[60]]);

    audio.dispose();
  });

  it('連續滑行摩擦聲隨速度平滑調變、重建前即時釋放、停止後零節點外洩', () => {
    const env = createMockAudioEnv();
    const audio = createBottleAudio();

    // 啟動前更新速度為安全空操作
    expect(() => audio.updateSlideVelocity(0.5)).not.toThrow();
    expect(env.contextsCreated).toBe(0);

    audio.startSlide(1.8);
    expect(env.bufferSources).toHaveLength(1);
    const firstNoise = env.bufferSources[0];
    const firstOsc = env.oscillators[0];
    const firstBpFilter = env.filters[0];
    expect(firstNoise?.loop).toBe(true);
    expect(firstBpFilter?.type).toBe('bandpass');

    // 高速與低速更新應呈現單調遞增的濾波頻率與摩擦增益
    audio.updateSlideVelocity(0.9);
    const highFreq = firstBpFilter?.frequency.calls.at(-1)?.value ?? 0;
    audio.updateSlideVelocity(0.15);
    const lowFreq = firstBpFilter?.frequency.calls.at(-1)?.value ?? 0;
    expect(highFreq).toBeGreaterThan(lowFreq);

    // 連續呼叫 startSlide() 應立即停掉並中斷前一次的循環節點
    audio.startSlide(1.2);
    expect(firstNoise?.stopCalls).toHaveLength(1);
    expect(firstNoise?.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(firstOsc?.stopCalls).toHaveLength(1);
    expect(firstOsc?.disconnectCalls).toBeGreaterThanOrEqual(1);

    // stopSlide() 冪等且觸發 onended 時完整中斷所有節點連線
    const secondNoise = env.bufferSources[1];
    const secondOsc = env.oscillators[1];
    audio.stopSlide();
    audio.stopSlide();
    expect(secondNoise?.stopCalls).toHaveLength(1);
    expect(secondOsc?.stopCalls).toHaveLength(1);

    secondNoise?.onended?.();
    expect(secondNoise?.disconnectCalls).toBeGreaterThanOrEqual(1);
    expect(secondOsc?.disconnectCalls).toBeGreaterThanOrEqual(1);

    audio.dispose();
  });

  it('播放全套計畫書 8 種音效與推瓶離手音效，頻率與層次符合配方規格', () => {
    const env = createMockAudioEnv();
    const audio = createBottleAudio();

    // 1. 推瓶離手
    audio.playPushRelease(0.8);
    expect(env.bufferSources.length).toBe(1);
    expect(env.oscillators.length).toBe(1);

    // 2. 停下「叩」聲（低頻下墜 + 噪音瞬態 + >=2000Hz 玻璃輕響）
    const oscBeforeThud = env.oscillators.length;
    audio.playStopThud(0.8);
    const thudOscs = env.oscillators.slice(oscBeforeThud);
    expect(thudOscs).toHaveLength(3);
    expect(thudOscs.some((o) => (o.frequency.calls[0]?.value ?? 0) >= 2000)).toBe(true);

    // 3. Perfect 歡呼 + 大九和弦鐘聲
    const oscBeforePerfect = env.oscillators.length;
    const srcBeforePerfect = env.bufferSources.length;
    audio.playPerfect();
    expect(env.oscillators.length - oscBeforePerfect).toBe(7); // 5 琶音 + 2 襯底
    expect(env.bufferSources.length - srcBeforePerfect).toBe(2); // 2 層歡呼漸強
    expect(env.vibrateCalls.at(-1)).toEqual([18, 35, 32]);

    // 4. 玻璃碎裂（3 段高頻噪音 + 6 顆玻璃碎片高頻泛音 + 1 低音撞擊）
    const oscBeforeShatter = env.oscillators.length;
    const srcBeforeShatter = env.bufferSources.length;
    audio.playGlassShatter();
    expect(env.bufferSources.length - srcBeforeShatter).toBe(3);
    expect(env.oscillators.length - oscBeforeShatter).toBe(7);
    const shardOscs = env.oscillators.slice(oscBeforeShatter, oscBeforeShatter + 6);
    expect(
      shardOscs.every((o) => {
        const f = o.frequency.calls[0]?.value ?? 0;
        return f >= 2400 && f <= 6800;
      }),
    ).toBe(true);

    // 5. 倒數心跳（忽略 4/0/-1/NaN；1 秒比 3 秒頻率更高、間隔更短）
    const oscBeforeInvalidHb = env.oscillators.length;
    audio.playCountdownHeartbeat(4);
    audio.playCountdownHeartbeat(0);
    audio.playCountdownHeartbeat(-1);
    audio.playCountdownHeartbeat(Number.NaN);
    expect(env.oscillators.length).toBe(oscBeforeInvalidHb);

    audio.playCountdownHeartbeat(3);
    const hb3First = env.oscillators[oscBeforeInvalidHb];
    const hb3Second = env.oscillators[oscBeforeInvalidHb + 1];
    const hb3Gap = (hb3Second?.startCalls[0] ?? 0) - (hb3First?.startCalls[0] ?? 0);

    const oscBeforeHb1 = env.oscillators.length;
    audio.playCountdownHeartbeat(1);
    const hb1First = env.oscillators[oscBeforeHb1];
    const hb1Second = env.oscillators[oscBeforeHb1 + 1];
    const hb1Gap = (hb1Second?.startCalls[0] ?? 0) - (hb1First?.startCalls[0] ?? 0);

    expect(hb1First?.frequency.calls[0]?.value ?? 0).toBeGreaterThan(
      hb3First?.frequency.calls[0]?.value ?? 0,
    );
    expect(hb1Gap).toBeLessThan(hb3Gap);

    // 6. 淘汰重低音鼓
    const oscBeforeDrum = env.oscillators.length;
    audio.playEliminationDrum();
    expect(env.oscillators.length - oscBeforeDrum).toBe(2);
    expect(env.vibrateCalls.at(-1)).toEqual([60]);

    // 7. 冠軍勝利號角
    const oscBeforeFanfare = env.oscillators.length;
    audio.playChampionFanfare();
    expect(env.oscillators.length - oscBeforeFanfare).toBe(10); // 6 琶音 + 4 收束和弦

    // 全域不變量：所有 exponentialRampToValueAtTime 參數嚴格 >= 0.0001 且有限
    expect(env.allExpRampValues.length).toBeGreaterThan(0);
    expect(env.allExpRampValues.every((v) => Number.isFinite(v) && v >= 0.0001)).toBe(true);

    audio.dispose();
  });

  it('夜店低頻背景節奏循環、靜音互動與 getBeatPhase() 同步相位驗證', () => {
    vi.useFakeTimers();
    const env = createMockAudioEnv({
      initialStorage: { [BOTTLE_BGM_ENABLED_KEY]: '1' },
    });

    const audio = createBottleAudio({ bgmBpm: 120 }); // 1 拍 = 0.5 秒
    // 建構時保持懶建立，不搶先產生 AudioContext
    expect(env.contextsCreated).toBe(0);

    audio.unlock();
    expect(env.contextsCreated).toBe(1);
    const initialOscCount = env.oscillators.length;
    expect(initialOscCount).toBeGreaterThan(0);

    // 推進時間與排程計時器，應排程後續四拍底鼓與反拍 hi-hat
    env.advanceTime(0.5);
    vi.advanceTimersByTime(120);
    expect(env.oscillators.length).toBeGreaterThan(initialOscCount);
    expect(env.bufferSources.length).toBeGreaterThan(0);

    // getBeatPhase 隨 AudioContext.currentTime 同步推進並嚴格落於 [0, 1)
    const phaseA = audio.getBeatPhase();
    env.advanceTime(0.125); // 1/4 拍
    const phaseB = audio.getBeatPhase();
    expect(phaseA).toBeGreaterThanOrEqual(0);
    expect(phaseA).toBeLessThan(1);
    expect(phaseB).toBeGreaterThanOrEqual(0);
    expect(phaseB).toBeLessThan(1);
    expect(((phaseB - phaseA + 1) % 1)).toBeCloseTo(0.25, 2);

    // 靜音應立即中止滑行與停止 BGM 排程；解除靜音自動恢復 BGM
    audio.startSlide(1.5);
    const activeSlideSrc = env.bufferSources.at(-1);
    audio.setMuted(true);
    expect(activeSlideSrc?.stopCalls).toHaveLength(1);

    const oscCountWhileMuted = env.oscillators.length;
    env.advanceTime(1.0);
    vi.advanceTimersByTime(400);
    expect(env.oscillators.length).toBe(oscCountWhileMuted);

    audio.setMuted(false);
    env.advanceTime(0.5);
    vi.advanceTimersByTime(120);
    expect(env.oscillators.length).toBeGreaterThan(oscCountWhileMuted);

    // 關閉 BGM 後不再排程任何新節點
    audio.setBgmEnabled(false);
    const oscCountAfterOff = env.oscillators.length;
    env.advanceTime(1.0);
    vi.advanceTimersByTime(400);
    expect(env.oscillators.length).toBe(oscCountAfterOff);

    audio.dispose();
  });

  it('dispose() 冪等關閉 AudioContext 一次並讓後續所有呼叫成為安全空操作', () => {
    vi.useFakeTimers();
    const env = createMockAudioEnv();
    const audio = createBottleAudio();

    audio.unlock();
    audio.setBgmEnabled(true);
    audio.startSlide(1.5);

    audio.dispose();
    audio.dispose();
    expect(env.closeCalls).toBe(1);

    const oscAfterDispose = env.oscillators.length;
    env.advanceTime(1.0);
    vi.advanceTimersByTime(400);

    audio.unlock();
    audio.startSlide(1.8);
    audio.updateSlideVelocity(0.5);
    audio.stopSlide();
    audio.playPushRelease(Number.NaN);
    audio.playStopThud(Number.NEGATIVE_INFINITY);
    audio.playPerfect();
    audio.playGlassShatter();
    audio.playCountdownHeartbeat(1);
    audio.playEliminationDrum();
    audio.playChampionFanfare();
    audio.setMuted(false);
    audio.setBgmEnabled(true);

    expect(env.oscillators.length).toBe(oscAfterDispose);
    expect(env.closeCalls).toBe(1);

    const phaseAfterDispose = audio.getBeatPhase();
    expect(phaseAfterDispose).toBeGreaterThanOrEqual(0);
    expect(phaseAfterDispose).toBeLessThan(1);
  });

  it('createBuffer 首次拋錯時維持原子初始化，後續重試可完整建立 noiseBuffer 並正常播放噪音音效', () => {
    const env = createMockAudioEnv({ failCreateBufferCount: 1 });
    const audio = createBottleAudio();

    // 首次解鎖因 createBuffer 失敗而安全略過，不留存半初始化 context
    expect(() => audio.unlock()).not.toThrow();
    expect(env.contextsCreated).toBe(1);

    // 第二次嘗試時應重新建立完整 AudioContext 與 noiseBuffer，使滑行與碎裂聲正常運作
    audio.startSlide(1.5);
    expect(env.contextsCreated).toBe(2);
    expect(env.bufferSources).toHaveLength(1);
    expect(env.bufferSources[0]?.buffer).not.toBeNull();

    audio.stopSlide();
    audio.playGlassShatter();
    expect(env.bufferSources.length).toBeGreaterThan(1);

    audio.dispose();
  });
});
