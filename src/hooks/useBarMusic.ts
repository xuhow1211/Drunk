/**
 * 酒吧背景音的播放控制。
 *
 * 播放路徑有兩條：
 *   1. 主要走線上電台串流，氣質最好。
 *   2. 串流連不上（離線、網路被擋）時，降級為 ambientSynth 的合成環境音。
 *
 * 瀏覽器規定未經使用者互動不得自動播放有聲音的媒體，因此進站時會先
 * 嘗試 play()；被政策擋下時切到 needs-gesture 狀態，等使用者主動點擊
 * 介面上的播放按鈕（不再監聽頁面全域的點擊）。
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  BAR_MUSIC_CHANNEL_STORAGE_KEY,
  BAR_MUSIC_DISMISSED_STORAGE_KEY,
  BAR_MUSIC_VOLUME_STORAGE_KEY,
  DEFAULT_BAR_MUSIC_VOLUME,
  clampVolume,
  findChannelById,
  parseVolumePreference,
  pickRandomChannel,
} from '../lib/barMusic';
import type { AmbientSynth } from '../lib/ambientSynth';
import type { BarMusicChannel, BarMusicVolumePreference } from '../lib/barMusic';

/** 背景音的播放狀態。 */
export type BarMusicStatus =
  /** 正在連線串流。 */
  | 'connecting'
  /** 串流正在播放。 */
  | 'playing'
  /** 使用者暫停。 */
  | 'paused'
  /** 瀏覽器擋下了自動播放，需要使用者點一次。 */
  | 'needs-gesture'
  /** 串流不可用，已降級為合成環境音。 */
  | 'offline'
  /** 使用者主關閉，不再提示。 */
  | 'dismissed';

/** 串流連不上時，等多久改用合成環境音（毫秒）。 */
const FALLBACK_DELAY_MS = 9000;

/** 背景音控制介面。 */
export interface BarMusicController {
  /** 目前狀態。 */
  status: BarMusicStatus;
  /** 目前播放的頻道。 */
  channel: BarMusicChannel;
  /** 音量（0 至 1）。 */
  volume: number;
  /** 是否靜音。 */
  isMuted: boolean;
  /**
   * 合成環境音是否真的在運作。
   *
   * 沒有使用者互動時瀏覽器會讓 AudioContext 停在 suspended（完全靜音），
   * 此時介面要提示使用者點一下才能聽到聲音。
   */
  synthReady: boolean;
  /** 開始播放。 */
  start: () => void;
  /** 暫停播放。 */
  pause: () => void;
  /** 播放與暫停互換。 */
  toggle: () => void;
  /** 調整音量。 */
  changeVolume: (volume: number) => void;
  /** 靜音與取消靜音互換。 */
  toggleMute: () => void;
  /** 隨機換一個頻道。 */
  playAnother: () => void;
  /** 完全關閉背景音。 */
  dismiss: () => void;
}

/** 從 localStorage 讀回使用者調整過的音量與靜音狀態。 */
function readStoredPreference(): BarMusicVolumePreference {
  try {
    return parseVolumePreference(window.localStorage.getItem(BAR_MUSIC_VOLUME_STORAGE_KEY));
  } catch {
    return { volume: DEFAULT_BAR_MUSIC_VOLUME, muted: false };
  }
}

/** 讀出本次分頁要使用的頻道；沒有記錄就隨機挑一個。 */
function resolveInitialChannel(): BarMusicChannel {
  try {
    const stored = window.sessionStorage.getItem(BAR_MUSIC_CHANNEL_STORAGE_KEY);
    const found = findChannelById(stored);
    if (found) return found;
  } catch {
    // sessionStorage 不可用時直接隨機挑選即可
  }
  return pickRandomChannel();
}

/**
 * 使用者是否已經表示不想聽背景音。
 *
 * 「不要背景音」為跨訊息的長期偏好，讀寫以 localStorage 為準；
 * 舊版本曾寫在 sessionStorage，因此 localStorage 沒有紀錄時再檢查
 * sessionStorage（同分頁的舊決定仍要尊重）。
 */
function isDismissed(): boolean {
  try {
    if (window.localStorage.getItem(BAR_MUSIC_DISMISSED_STORAGE_KEY) === '1') return true;
    return window.sessionStorage.getItem(BAR_MUSIC_DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * 判斷播放失敗是否來自瀏覽器的自動播放政策。
 *
 * 只有這一種失敗需要請使用者點一下；
 * 其他失敗（連不上伺服器、媒體格式不支援）代表串流本身不可用，
 * 應該降級為合成環境音而不是一直等使用者點。
 */
function isAutoplayPolicyError(error: unknown): boolean {
  if (typeof DOMException !== 'undefined' && error instanceof DOMException) {
    return error.name === 'NotAllowedError';
  }
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name?: unknown }).name === 'NotAllowedError'
  );
}

/**
 * 管理首頁的酒吧背景音。
 */
export function useBarMusic(): BarMusicController {
  // 改為點擊啟動：首次掛載停在 needs-gesture，不在首屏載入時連線外部電台串流搶頻寬
  const [status, setStatus] = useState<BarMusicStatus>(() =>
    isDismissed() ? 'dismissed' : 'needs-gesture',
  );
  const [channel, setChannel] = useState<BarMusicChannel>(resolveInitialChannel);
  const [volume, setVolumeState] = useState<number>(() => readStoredPreference().volume);
  const [isMuted, setIsMuted] = useState(() => readStoredPreference().muted);
  /** 合成環境音是否真的在運作（沒有使用者互動時會停在 suspended）。 */
  const [synthRunning, setSynthRunning] = useState(false);

  const audioRef = useRef<HTMLAudioElement | null>(null);
  const synthRef = useRef<AmbientSynth | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);
  const disposedRef = useRef(false);
  /** 使用者是否曾主動啟動過播放（未啟動前換台或掛載不主動連線串流）。 */
  const playbackActivatedRef = useRef(false);
  /** 目前實際使用的音源：串流或合成環境音。 */
  const synthModeRef = useRef(false);
  /** 合成環境音是否真的在運作（供 toggle 判斷要啟動還是暫停）。 */
  const synthRunningRef = useRef(false);

  // 以 ref 保存最新狀態，讓下面的 effect 不必把 status 列入相依陣列。
  // 若直接把 status 放進相依陣列，effect 會因為自己更新 status 而無限重跑。
  const statusRef = useRef<BarMusicStatus>(status);
  const volumeRef = useRef(volume);
  const isMutedRef = useRef(isMuted);
  const channelRef = useRef(channel);
  statusRef.current = status;
  volumeRef.current = volume;
  isMutedRef.current = isMuted;
  channelRef.current = channel;
  synthRunningRef.current = synthRunning;

  /** 清除降級計時器。 */
  const clearFallbackTimer = useCallback(() => {
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  /** 關閉串流。 */
  const stopStream = useCallback(() => {
    clearFallbackTimer();
    const audio = audioRef.current;
    if (audio) {
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
    }
  }, [clearFallbackTimer]);

  /** 降級為合成環境音。 */
  const fallbackToSynth = useCallback(() => {
    if (disposedRef.current) return;
    stopStream();
    synthModeRef.current = true;
    setStatus('offline');

    const startSynth = (synth: AmbientSynth) => {
      if (disposedRef.current || statusRef.current === 'paused' || statusRef.current === 'dismissed') {
        return;
      }
      synth.setVolume(isMutedRef.current ? 0 : volumeRef.current);
      void synth
        .start()
        .then(() => {
          if (disposedRef.current) return;
          // 沒有使用者互動時，AudioContext 會停在 suspended（靜音），
          // 介面要據此提示使用者點一下才能聽到聲音。
          setSynthRunning(synth.isRunning());
        })
        .catch(() => {
          // 合成音也開不起來（例如環境不支援 Web Audio）就維持離線模式
        });
    };

    if (synthRef.current) {
      startSynth(synthRef.current);
      return;
    }

    void import('../lib/ambientSynth')
      .then(({ createAmbientSynth }) => {
        if (disposedRef.current) return;
        const synth = synthRef.current ?? createAmbientSynth();
        synthRef.current = synth;
        startSynth(synth);
      })
      .catch(() => {
        // 動態模組載入失敗時維持離線模式提示
      });
  }, [stopStream]);

  /** 按需建立單例音訊元素並綁定事件（僅在使用者啟動播放時才建立）。 */
  const ensureAudioElement = useCallback((): HTMLAudioElement => {
    if (audioRef.current) return audioRef.current;
    const audio = new Audio();
    audio.preload = 'none';
    audio.loop = true;
    audio.volume = isMutedRef.current ? 0 : volumeRef.current;

    audio.addEventListener('playing', () => {
      clearFallbackTimer();
      if (!disposedRef.current) setStatus('playing');
    });
    audio.addEventListener('waiting', () => {
      if (!disposedRef.current && playbackActivatedRef.current && !synthModeRef.current) {
        setStatus('connecting');
      }
    });
    audio.addEventListener('error', () => {
      if (playbackActivatedRef.current) fallbackToSynth();
    });

    audioRef.current = audio;
    return audio;
  }, [clearFallbackTimer, fallbackToSynth]);

  /** 卸載時釋放串流、計時器與合成器。 */
  useEffect(() => {
    disposedRef.current = false;
    return () => {
      disposedRef.current = true;
      stopStream();
      synthRef.current?.stop();
      synthRef.current = null;
      audioRef.current = null;
    };
  }, [stopStream]);

  /** 連線指定頻道串流並啟動降級安全網。 */
  const connectStream = useCallback(
    (streamUrl: string) => {
      const audio = ensureAudioElement();
      clearFallbackTimer();
      audio.src = streamUrl;
      setStatus('connecting');

      const attempt = audio.play();
      if (attempt) {
        attempt
          .then(() => {
            if (!disposedRef.current) {
              clearFallbackTimer();
              setStatus('playing');
            }
          })
          .catch((error: unknown) => {
            if (disposedRef.current) return;
            if (isAutoplayPolicyError(error)) {
              clearFallbackTimer();
              setStatus('needs-gesture');
            } else {
              fallbackToSynth();
            }
          });
      }

      // 串流連不上時降級為合成環境音（play() 既無 resolve 也無 reject 的安全網）
      fallbackTimerRef.current = window.setTimeout(() => {
        fallbackTimerRef.current = null;
        fallbackToSynth();
      }, FALLBACK_DELAY_MS);
    },
    [clearFallbackTimer, ensureAudioElement, fallbackToSynth],
  );

  /**
   * 頻道變更時記住頻道，若已啟動播放且未暫停／未降級，則立即切換串流。
   * 未啟動播放前不建立連線，避免進站就發起外部串流請求。
   */
  useEffect(() => {
    try {
      window.sessionStorage.setItem(BAR_MUSIC_CHANNEL_STORAGE_KEY, channel.id);
    } catch {
      // 無法記錄時不影響播放
    }

    if (!playbackActivatedRef.current) return undefined;
    if (synthModeRef.current) return undefined;
    if (statusRef.current === 'dismissed') return undefined;

    if (statusRef.current === 'paused') {
      const audio = audioRef.current;
      if (audio) audio.src = channel.streamUrl;
      return undefined;
    }

    connectStream(channel.streamUrl);
    return clearFallbackTimer;
  }, [channel, clearFallbackTimer, connectStream]);

  /** 音量變更套用到當下的播放來源。 */
  useEffect(() => {
    const effective = isMuted ? 0 : volume;
    const audio = audioRef.current;
    if (audio) audio.volume = effective;
    synthRef.current?.setVolume(effective);

    try {
      window.localStorage.setItem(
        BAR_MUSIC_VOLUME_STORAGE_KEY,
        JSON.stringify({ volume, muted: isMuted } satisfies BarMusicVolumePreference),
      );
    } catch {
      // 無法寫入時不影響播放
    }
  }, [volume, isMuted]);

  const start = useCallback(() => {
    playbackActivatedRef.current = true;

    // 已經降級為合成音，直接重新啟動合成音
    if (synthModeRef.current) {
      void synthRef.current?.start().then(() => {
        if (!disposedRef.current) setSynthRunning(synthRef.current?.isRunning() ?? false);
      });
      setStatus('offline');
      return;
    }

    connectStream(channelRef.current.streamUrl);
  }, [connectStream]);

  const pause = useCallback(() => {
    if (!synthModeRef.current) {
      const audio = audioRef.current;
      if (audio) {
        audio.pause();
        setStatus('paused');
        return;
      }
    }
    synthRef.current?.stop();
    setStatus('paused');
  }, []);

  const toggle = useCallback(() => {
    const current = statusRef.current;
    // 合成環境音還沒真的啟動（沒有使用者互動時 AudioContext 停在 suspended），
    // 此時按鈕應該是「啟動」而不是「暫停」
    if (current === 'offline' && !synthRunningRef.current) {
      start();
      return;
    }
    // 離線模式下合成環境音同樣算「正在播放」，暫停鈕要能停掉它
    if (current === 'playing' || current === 'offline') {
      pause();
      return;
    }
    start();
  }, [pause, start]);

  // 不再監聽頁面全域的 click／keydown 來啟動播放：
  // 原本的「點擊任何地方就開始播放」會誤把使用者的瀏覽操作當成播放意圖，
  // 改為僅由介面按鈕（右下小喇叭鈕 → 提示卡 → 開始播放，或面板的播放鈕）啟動；
  // 離線模式的合成環境音停在 suspended 時，同樣由播放鈕（toggle → start）resume。

  const changeVolume = useCallback((next: number) => {
    setVolumeState(clampVolume(next));
    setIsMuted(false);
  }, []);

  const toggleMute = useCallback(() => {
    setIsMuted((previous) => !previous);
  }, []);

  const playAnother = useCallback(() => {
    setChannel((previous) => pickRandomChannel(Math.random, previous.id));
  }, []);

  const dismiss = useCallback(() => {
    stopStream();
    synthRef.current?.stop();
    try {
      // 持久化：寫入 localStorage，之後進站也不再彈出
      window.localStorage.setItem(BAR_MUSIC_DISMISSED_STORAGE_KEY, '1');
    } catch {
      // 無法記錄時不影響本次關閉
    }
    setStatus('dismissed');
  }, [stopStream]);

  return {
    status,
    channel,
    volume,
    isMuted,
    synthReady: synthRunning,
    start,
    pause,
    toggle,
    changeVolume,
    toggleMute,
    playAnother,
    dismiss,
  };
}
