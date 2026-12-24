import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createDiceAudioEngine,
  DICE_SFX_STORAGE_KEY,
  loadSfxMuted,
  saveSfxMuted,
} from './diceAudio';

interface RecordedOscillator {
  type: OscillatorType;
  frequency: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  connect: ReturnType<typeof vi.fn>;
  start: ReturnType<typeof vi.fn>;
  stop: ReturnType<typeof vi.fn>;
}

interface RecordedFilter {
  type: BiquadFilterType;
  frequency: {
    setValueAtTime: ReturnType<typeof vi.fn>;
    exponentialRampToValueAtTime: ReturnType<typeof vi.fn>;
  };
  Q: { value: number };
  connect: ReturnType<typeof vi.fn>;
}

interface MockAudioEnv {
  oscillators: RecordedOscillator[];
  filters: RecordedFilter[];
  bufferSources: number;
  resumeCalls: number;
  closeCalls: number;
  vibrateCalls: Array<number | number[]>;
  storage: Map<string, string>;
  contextState: AudioContextState;
  setContextState: (state: AudioContextState) => void;
}

function installMocks(initialStorage?: Record<string, string>): MockAudioEnv {
  const oscillators: RecordedOscillator[] = [];
  const filters: RecordedFilter[] = [];
  const vibrateCalls: Array<number | number[]> = [];
  const storage = new Map<string, string>(Object.entries(initialStorage ?? {}));

  const env: MockAudioEnv = {
    oscillators,
    filters,
    bufferSources: 0,
    resumeCalls: 0,
    closeCalls: 0,
    vibrateCalls,
    storage,
    contextState: 'suspended',
    setContextState(state: AudioContextState) {
      env.contextState = state;
    },
  };

  class MockAudioContext {
    sampleRate = 44100;
    currentTime = 1.5;
    destination = {};
    get state() {
      return env.contextState;
    }
    createGain() {
      return {
        gain: {
          value: 1,
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
      };
    }
    createBuffer(channels: number, length: number, sampleRate: number) {
      const channelData = new Float32Array(length);
      return {
        duration: length / sampleRate,
        numberOfChannels: channels,
        getChannelData: () => channelData,
      };
    }
    createBufferSource() {
      env.bufferSources += 1;
      return {
        buffer: null,
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
    }
    createBiquadFilter() {
      const filter: RecordedFilter = {
        type: 'lowpass',
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        Q: { value: 1 },
        connect: vi.fn(),
      };
      filters.push(filter);
      return filter;
    }
    createOscillator() {
      const osc: RecordedOscillator = {
        type: 'sine',
        frequency: {
          setValueAtTime: vi.fn(),
          exponentialRampToValueAtTime: vi.fn(),
        },
        connect: vi.fn(),
        start: vi.fn(),
        stop: vi.fn(),
      };
      oscillators.push(osc);
      return osc;
    }
    resume() {
      env.resumeCalls += 1;
      env.contextState = 'running';
      return Promise.resolve();
    }
    close() {
      env.closeCalls += 1;
      env.contextState = 'closed';
      return Promise.resolve();
    }
  }

  vi.stubGlobal('window', {
    AudioContext: MockAudioContext,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
    },
  });
  vi.stubGlobal('navigator', {
    vibrate: vi.fn((pattern: number | number[]) => {
      vibrateCalls.push(pattern);
      return true;
    }),
  });

  return env;
}

describe('diceAudio', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('讀寫靜音偏好並使用正確的 storage key', () => {
    installMocks();
    expect(DICE_SFX_STORAGE_KEY).toBe('join-dice-sfx-muted');
    expect(loadSfxMuted()).toBe(false);
    saveSfxMuted(true);
    expect(loadSfxMuted()).toBe(true);
    saveSfxMuted(false);
    expect(loadSfxMuted()).toBe(false);
  });

  it('localStorage 拋出例外時安全降級不噴錯', () => {
    vi.stubGlobal('window', {
      localStorage: {
        getItem: () => {
          throw new Error('blocked');
        },
        setItem: () => {
          throw new Error('quota');
        },
      },
    });
    expect(loadSfxMuted()).toBe(false);
    expect(() => saveSfxMuted(true)).not.toThrow();
  });

  it('unlock 會延遲建立並 resume AudioContext；靜音時不建立也不震動', () => {
    const env = installMocks();
    const mutedEngine = createDiceAudioEngine(true);
    mutedEngine.unlock();
    mutedEngine.playShake();
    mutedEngine.playSlam();
    mutedEngine.playCupLift();
    mutedEngine.playBidPulse();
    mutedEngine.playRevealHit(0, true);
    mutedEngine.playDieShatter();
    mutedEngine.playCountdownTick(2);
    mutedEngine.playVictoryFanfare();
    expect(env.resumeCalls).toBe(0);
    expect(env.oscillators).toHaveLength(0);
    expect(env.bufferSources).toBe(0);
    expect(env.vibrateCalls).toHaveLength(0);

    const engine = createDiceAudioEngine(false);
    expect(engine.isMuted()).toBe(false);
    engine.unlock();
    expect(env.resumeCalls).toBe(1);
    engine.setMuted(true);
    expect(engine.isMuted()).toBe(true);
    engine.dispose();
    expect(env.closeCalls).toBe(1);
    // 重複 dispose 冪等
    engine.dispose();
    expect(env.closeCalls).toBe(1);
  });

  it('reducedMotion 會保留音效但抑制震動回饋', () => {
    const env = installMocks();
    const engine = createDiceAudioEngine(false);
    engine.playShake(true);
    engine.playSlam(true);
    engine.playCupLift(true);
    engine.playRevealHit(1, false, true);
    engine.playDieShatter(true);
    engine.playCountdownTick(1, true);
    engine.playVictoryFanfare(true);

    expect(env.bufferSources).toBeGreaterThan(0);
    expect(env.oscillators.length).toBeGreaterThan(0);
    expect(env.vibrateCalls).toHaveLength(0);
  });

  it('搖骰產生 6～10 次帶通噪音撞擊與震動', () => {
    const env = installMocks();
    const engine = createDiceAudioEngine(false);
    engine.playShake(false);

    expect(env.bufferSources).toBeGreaterThanOrEqual(6);
    expect(env.bufferSources).toBeLessThanOrEqual(10);
    expect(env.filters.every((f) => f.type === 'bandpass')).toBe(true);
    expect(env.vibrateCalls).toEqual([[12, 30, 12]]);
  });

  it('扣桌產生低頻正弦掃頻 (130Hz→42Hz) 與震動 [30]', () => {
    const env = installMocks();
    const engine = createDiceAudioEngine(false);
    engine.playSlam(false);

    expect(env.oscillators).toHaveLength(1);
    expect(env.oscillators[0]?.frequency.setValueAtTime).toHaveBeenCalledWith(130, 1.5);
    expect(env.oscillators[0]?.frequency.exponentialRampToValueAtTime).toHaveBeenCalledWith(
      42,
      expect.any(Number),
    );
    expect(env.bufferSources).toBe(1);
    expect(env.vibrateCalls).toEqual([[30]]);
  });

  it('開盅命中依五聲音階遞升，萬用骰額外疊加泛音', () => {
    const env = installMocks();
    const engine = createDiceAudioEngine(false);
    engine.playRevealHit(0, false, false);
    const baseCount = env.oscillators.length;
    const freq0 = env.oscillators[0]?.frequency.setValueAtTime.mock.calls[0]?.[0] as number;

    engine.playRevealHit(3, true, false);
    const freq3 = env.oscillators[baseCount]?.frequency.setValueAtTime.mock.calls[0]?.[0] as number;
    expect(freq3).toBeGreaterThan(freq0);
    // 萬用骰產生 3 個振盪器（基音 + 五度 + 八度）
    expect(env.oscillators.length - baseCount).toBe(3);
  });

  it('倒數低鼓只對 1～3 秒發聲；裂解與勝利和弦正常觸發', () => {
    const env = installMocks();
    const engine = createDiceAudioEngine(false);
    engine.playCountdownTick(5, false);
    engine.playCountdownTick(0, false);
    expect(env.oscillators).toHaveLength(0);

    engine.playCountdownTick(3, false);
    expect(env.oscillators).toHaveLength(1);

    engine.playDieShatter(false);
    expect(env.vibrateCalls).toContainEqual([50]);

    const beforeFanfare = env.oscillators.length;
    engine.playVictoryFanfare(false);
    expect(env.oscillators.length - beforeFanfare).toBe(6);
  });
});
