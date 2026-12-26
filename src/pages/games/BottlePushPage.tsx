/**
 * 推酒瓶（Bottle Push）線上多人主頁面與狀態機協調器。
 *
 * 職責：
 * 1. 透過線上同步層 `createSupabaseGameSync`（Supabase Realtime Broadcast + Presence）
 *    驅動完整多人流程（線上大廳 → 等待室 → 回合開場 → 10 秒同步推瓶 → 同步滑行回放 →
 *    結算／淘汰「喝！」或平手加賽 → 冠軍慶祝與同房間再來一局）。
 * 2. 串接 60fps 霓虹夜店 Canvas 舞台（`BottlePushCanvas`）與零檔案 Web Audio 合成音效引擎（`BottleAudio`）。
 * 3. 本頁完全獨立於既有「吹牛骰子」與調酒資料模組。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useAuth } from '../../lib/authStore';
import {
  BOTTLE_PUSH_CONFIG,
  GameSyncError,
  clamp,
  createBottleAudio,
  createSupabaseGameSync,
  isBottlePushOnlineAvailable,
} from '../../lib/bottlePush';
import type {
  BottleAudio,
  BottlePushPhase,
  BottlePushPlayer,
  ConnectionStatus,
  GameSync,
  MatchEndSummary,
  PlayerEliminatedEvent,
  RoundConfig,
  RoundResult,
} from '../../lib/bottlePush';
import { BottlePushCanvas } from '../../components/bottlePush/BottlePushCanvas';
import { GameHud } from '../../components/bottlePush/GameHud';
import { LobbyView } from '../../components/bottlePush/LobbyView';
import { ResultOverlays } from '../../components/bottlePush/ResultOverlays';

/** 偵測系統「減少動態效果」偏好。 */
function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return false;
    }
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * 推酒瓶線上多人主遊戲頁面。
 */
export function BottlePushPage() {
  const { displayName } = useAuth();
  const onlineAvailable = isBottlePushOnlineAvailable();
  const reducedMotion = usePrefersReducedMotion();

  // --- 核心遊戲狀態 ---
  const [phase, setPhase] = useState<BottlePushPhase>('lobby');
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [roomCode, setRoomCode] = useState<string | null>(null);
  const [localPlayerId, setLocalPlayerId] = useState<string | null>(null);
  const [players, setPlayers] = useState<BottlePushPlayer[]>([]);
  const [roundConfig, setRoundConfig] = useState<RoundConfig | null>(null);
  const [roundResult, setRoundResult] = useState<RoundResult | null>(null);
  const [eliminatedEvent, setEliminatedEvent] = useState<PlayerEliminatedEvent | null>(null);
  const [matchEndSummary, setMatchEndSummary] = useState<MatchEndSummary | null>(null);
  const [localPendingVelocity, setLocalPendingVelocity] = useState<number | null>(null);
  const [secondsLeft, setSecondsLeft] = useState<number>(BOTTLE_PUSH_CONFIG.roundTimeLimitSec);
  const [busy, setBusy] = useState(false);
  const [lobbyError, setLobbyError] = useState<string | null>(null);

  // --- 轉場霓虹光條掃過（wipe）識別鍵 ---
  const [wipeKey, setWipeKey] = useState(0);

  // --- 音效狀態 ---
  const audioRef = useRef<BottleAudio | null>(null);
  const [isMuted, setIsMuted] = useState(false);
  const [isBgmEnabled, setIsBgmEnabled] = useState(false);

  // --- Sync 實例與計時器 Refs ---
  const syncRef = useRef<GameSync | null>(null);
  const introTimerRef = useRef<number | null>(null);
  const replaySafetyTimerRef = useRef<number | null>(null);
  const pendingElimRef = useRef<PlayerEliminatedEvent | null>(null);
  const lastHeartbeatSecRef = useRef<number | null>(null);
  const slideSoundActiveRef = useRef(false);

  const triggerWipe = useCallback(() => {
    setWipeKey((k) => k + 1);
  }, []);

  // 初始化 Web Audio 合成器
  useEffect(() => {
    const audio = createBottleAudio();
    audio.setReducedMotion(reducedMotion);
    audioRef.current = audio;
    setIsMuted(audio.isMuted());
    setIsBgmEnabled(audio.isBgmEnabled());
    return () => {
      audio.dispose();
      audioRef.current = null;
    };
    // 僅於掛載／卸載時建立一次，reducedMotion 變更由下方 effect 同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    audioRef.current?.setReducedMotion(reducedMotion);
  }, [reducedMotion]);

  // 初始化線上 SupabaseGameSync 實例與所有事件訂閱
  useEffect(() => {
    const sync = createSupabaseGameSync({
      nextRoundDelayMs: 4800,
    });
    syncRef.current = sync;

    const clearPhaseTimers = () => {
      if (introTimerRef.current !== null) {
        window.clearTimeout(introTimerRef.current);
        introTimerRef.current = null;
      }
      if (replaySafetyTimerRef.current !== null) {
        window.clearTimeout(replaySafetyTimerRef.current);
        replaySafetyTimerRef.current = null;
      }
    };

    const unsubConn = sync.onConnectionChange((status) => {
      setConnectionStatus(status);
    });

    const unsubPlayers = sync.onPlayerList((nextPlayers) => {
      setPlayers(nextPlayers);
    });

    const unsubRoundStart = sync.onRoundStart((round) => {
      clearPhaseTimers();
      pendingElimRef.current = null;
      lastHeartbeatSecRef.current = null;
      slideSoundActiveRef.current = false;
      audioRef.current?.stopSlide();

      setRoundConfig(round);
      setRoundResult(null);
      setEliminatedEvent(null);
      setMatchEndSummary(null);
      setLocalPendingVelocity(null);
      setSecondsLeft(round.timeLimitSec);
      setPhase('round_intro');
      triggerWipe();

      introTimerRef.current = window.setTimeout(() => {
        introTimerRef.current = null;
        setPhase((current) => (current === 'round_intro' ? 'pushing' : current));
      }, 850);
    });

    const unsubRoundResult = sync.onRoundResult((result) => {
      clearPhaseTimers();
      setRoundResult(result);
      setLocalPendingVelocity(null);
      setPhase('resolving');

      const maxVel = result.results.reduce(
        (acc, r) => Math.max(acc, r.initialVelocity ?? 0),
        0,
      );
      if (maxVel > 0) {
        slideSoundActiveRef.current = true;
        audioRef.current?.startSlide(maxVel);
      }

      // 安全保護計時：即使分頁切換導致 rAF 暫停，仍確保切換至結算面板
      replaySafetyTimerRef.current = window.setTimeout(() => {
        replaySafetyTimerRef.current = null;
        if (slideSoundActiveRef.current) {
          slideSoundActiveRef.current = false;
          audioRef.current?.stopSlide();
        }
        setPhase((current) => {
          if (current !== 'resolving') return current;
          if (pendingElimRef.current) {
            setEliminatedEvent(pendingElimRef.current);
            audioRef.current?.playEliminationDrum();
          }
          return 'round_end';
        });
      }, 2800);
    });

    const unsubEliminated = sync.onPlayerEliminated((event) => {
      pendingElimRef.current = event;
      setPhase((current) => {
        if (current === 'round_end') {
          setEliminatedEvent(event);
          audioRef.current?.playEliminationDrum();
        }
        return current;
      });
    });

    const unsubMatchEnd = sync.onMatchEnd((summary) => {
      clearPhaseTimers();
      if (slideSoundActiveRef.current) {
        slideSoundActiveRef.current = false;
        audioRef.current?.stopSlide();
      }
      setMatchEndSummary(summary);
      setPhase('champion');
      triggerWipe();
      audioRef.current?.playChampionFanfare();
    });

    return () => {
      clearPhaseTimers();
      unsubConn();
      unsubPlayers();
      unsubRoundStart();
      unsubRoundResult();
      unsubEliminated();
      unsubMatchEnd();
      sync.dispose();
      syncRef.current = null;
    };
  }, [triggerWipe]);

  // 10 秒同步倒數計時器（含最後 3 秒心跳音效）
  useEffect(() => {
    if (phase !== 'pushing' || !roundConfig) {
      return undefined;
    }

    const deadlineMs = roundConfig.deadlineAtMs ?? Date.now() + roundConfig.timeLimitSec * 1000;
    const tick = () => {
      const remainingMs = Math.max(0, deadlineMs - Date.now());
      const sec = Math.ceil(remainingMs / 1000);
      setSecondsLeft(sec);
      if (
        sec >= 1 &&
        sec <= BOTTLE_PUSH_CONFIG.urgentCountdownSec &&
        lastHeartbeatSecRef.current !== sec
      ) {
        lastHeartbeatSecRef.current = sec;
        audioRef.current?.playCountdownHeartbeat(sec);
      }
    };

    tick();
    const intervalId = window.setInterval(tick, 120);
    return () => window.clearInterval(intervalId);
  }, [phase, roundConfig]);

  // --- 衍生玩家權限與狀態 ---
  const localPlayer = useMemo(
    () => players.find((p) => p.id === localPlayerId) ?? null,
    [players, localPlayerId],
  );
  const isHost = localPlayer?.isHost ?? false;
  const isLocalEliminated = localPlayer ? !localPlayer.isAlive : false;
  const isLocalEligibleThisRound =
    Boolean(localPlayerId) &&
    Boolean(roundConfig?.activePlayerIds.includes(localPlayerId ?? ''));
  const hasLocalPushed = Boolean(localPlayer?.hasPushed) || localPendingVelocity !== null;
  const isSafeObserver =
    Boolean(roundConfig?.isTieBreaker) && !isLocalEliminated && !isLocalEligibleThisRound;
  const canPush =
    phase === 'pushing' && isLocalEligibleThisRound && !hasLocalPushed && !isLocalEliminated;

  // --- 使用者操作回呼 ---
  const unlockAudio = useCallback(() => {
    audioRef.current?.unlock();
  }, []);

  const handleToggleMute = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.unlock();
    const next = !audio.isMuted();
    audio.setMuted(next);
    setIsMuted(next);
  }, []);

  const handleToggleBgm = useCallback(() => {
    const audio = audioRef.current;
    if (!audio) return;
    audio.unlock();
    const next = !audio.isBgmEnabled();
    audio.setBgmEnabled(next);
    setIsBgmEnabled(next);
  }, []);

  const handleCreateRoom = useCallback(
    async (options: { nickname: string; preferredColor: string }) => {
      const sync = syncRef.current;
      if (!sync) return;
      unlockAudio();
      setBusy(true);
      setLobbyError(null);
      try {
        const session = await sync.createRoom(options);
        setRoomCode(session.roomCode);
        setLocalPlayerId(session.localPlayerId);
        setPlayers(session.players);
        setPhase('waiting');
        triggerWipe();
      } catch (err) {
        setLobbyError(err instanceof Error ? err.message : '建立房間失敗，請再試一次。');
      } finally {
        setBusy(false);
      }
    },
    [triggerWipe, unlockAudio],
  );

  const handleJoinRoom = useCallback(
    async (code: string, options: { nickname: string; preferredColor: string }) => {
      const sync = syncRef.current;
      if (!sync) return;
      unlockAudio();
      setBusy(true);
      setLobbyError(null);
      try {
        const session = await sync.joinRoom(code, options);
        setRoomCode(session.roomCode);
        setLocalPlayerId(session.localPlayerId);
        setPlayers(session.players);
        setPhase('waiting');
        triggerWipe();
      } catch (err) {
        setLobbyError(
          err instanceof GameSyncError || err instanceof Error
            ? err.message
            : '加入房間失敗，請確認代碼是否正確。',
        );
      } finally {
        setBusy(false);
      }
    },
    [triggerWipe, unlockAudio],
  );

  const handleStartGame = useCallback(async () => {
    const sync = syncRef.current;
    if (!sync) return;
    unlockAudio();
    setBusy(true);
    setLobbyError(null);
    try {
      await sync.startGame();
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : '無法開始遊戲，請確認人數是否足夠。');
    } finally {
      setBusy(false);
    }
  }, [unlockAudio]);

  const handleLeaveRoom = useCallback(async () => {
    const sync = syncRef.current;
    if (!sync) return;
    if (introTimerRef.current !== null) {
      window.clearTimeout(introTimerRef.current);
      introTimerRef.current = null;
    }
    if (replaySafetyTimerRef.current !== null) {
      window.clearTimeout(replaySafetyTimerRef.current);
      replaySafetyTimerRef.current = null;
    }
    audioRef.current?.stopSlide();
    slideSoundActiveRef.current = false;
    pendingElimRef.current = null;

    await sync.leaveRoom();
    setRoomCode(null);
    setLocalPlayerId(null);
    setPlayers([]);
    setRoundConfig(null);
    setRoundResult(null);
    setEliminatedEvent(null);
    setMatchEndSummary(null);
    setLocalPendingVelocity(null);
    setLobbyError(null);
    setPhase('lobby');
    triggerWipe();
  }, [triggerWipe]);

  const handleReconnect = useCallback(async () => {
    const sync = syncRef.current;
    if (!sync) return;
    setBusy(true);
    try {
      await sync.reconnect();
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : '重新連線失敗，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }, []);

  const handlePlayAgain = useCallback(async () => {
    const sync = syncRef.current;
    if (!sync) return;
    unlockAudio();
    setBusy(true);
    try {
      await sync.playAgain();
    } catch (err) {
      setLobbyError(err instanceof Error ? err.message : '無法重新開始，請稍後再試。');
    } finally {
      setBusy(false);
    }
  }, [unlockAudio]);

  const handlePushGesture = useCallback((initialVelocity: number) => {
    const sync = syncRef.current;
    if (!sync) return;
    const forceRatio = clamp(
      (initialVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity) /
        (BOTTLE_PUSH_CONFIG.maxInitialVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity),
      0.15,
      1,
    );
    setLocalPendingVelocity(initialVelocity);
    audioRef.current?.playPushRelease(forceRatio);

    void sync.submitPush(initialVelocity).catch(() => {
      // 若恰逢倒數歸零或已鎖定，靜默忽略晚到送出
    });
  }, []);

  // --- Canvas 回放事件與音效同步 ---
  const handleSlideVelocityChange = useCallback((normalizedSpeed: number) => {
    if (!slideSoundActiveRef.current) return;
    if (normalizedSpeed <= 0.01) {
      slideSoundActiveRef.current = false;
      audioRef.current?.stopSlide();
    } else {
      audioRef.current?.updateSlideVelocity(normalizedSpeed);
    }
  }, []);

  const handleBottleStop = useCallback(() => {
    audioRef.current?.playStopThud(0.8);
  }, []);

  const handleBottleShatter = useCallback(() => {
    audioRef.current?.playGlassShatter();
  }, []);

  const handlePerfectHit = useCallback(() => {
    audioRef.current?.playPerfect();
  }, []);

  const handleReplayComplete = useCallback(() => {
    if (replaySafetyTimerRef.current !== null) {
      window.clearTimeout(replaySafetyTimerRef.current);
      replaySafetyTimerRef.current = null;
    }
    if (slideSoundActiveRef.current) {
      slideSoundActiveRef.current = false;
      audioRef.current?.stopSlide();
    }
    setPhase((current) => {
      if (current !== 'resolving') return current;
      if (pendingElimRef.current) {
        setEliminatedEvent(pendingElimRef.current);
        audioRef.current?.playEliminationDrum();
      }
      return 'round_end';
    });
  }, []);

  const getBeatPhase = useCallback(() => audioRef.current?.getBeatPhase() ?? 0, []);

  // 淘汰者於剩餘回合中觀戰時套用灰階濾鏡（冠軍結算解除灰階讓大家共享慶祝）
  const shouldGreyOutStage =
    isLocalEliminated && phase !== 'lobby' && phase !== 'waiting' && phase !== 'champion';

  return (
    <div
      data-testid="bottle-push-page"
      data-phase={phase}
      className="mx-auto flex w-full max-w-[1440px] items-center justify-center overflow-x-hidden px-0 py-0 md:px-6 md:py-3"
    >
      {/* 直式優先互動遊戲框：手機滿版不捲動；桌機優雅置中呈街機吧台比例 */}
      <div className="relative h-[calc(100dvh-7rem)] min-h-[520px] w-full overflow-hidden bg-night-900 md:h-[calc(100dvh-6.25rem)] md:max-h-[820px] md:max-w-[520px] md:rounded-3xl md:border md:border-neon-cyan/30 md:shadow-[0_0_54px_rgba(34,211,238,0.16)]">
        {/* 底層 60fps 霓虹夜店 Canvas 舞台（全階段常駐，大廳也有活潑夜店背景） */}
        <div
          className={`h-full w-full transition-[filter] duration-700 ${
            shouldGreyOutStage ? 'grayscale-[0.82] brightness-75' : ''
          }`}
        >
          <BottlePushCanvas
            phase={phase}
            roundConfig={roundConfig}
            players={players}
            localPlayerId={localPlayerId}
            roundResult={roundResult}
            localPendingVelocity={localPendingVelocity}
            canPush={canPush}
            reducedMotion={reducedMotion}
            getBeatPhase={getBeatPhase}
            onPushGesture={handlePushGesture}
            onUserGesture={unlockAudio}
            onSlideVelocityChange={handleSlideVelocityChange}
            onBottleStop={handleBottleStop}
            onBottleShatter={handleBottleShatter}
            onPerfectHit={handlePerfectHit}
            onReplayComplete={handleReplayComplete}
          />
        </div>

        {/* 斷線重連浮動提示列（僅於進房後若發生斷線時顯示） */}
        {roomCode && connectionStatus === 'disconnected' ? (
          <div className="absolute inset-x-3 top-14 z-35 flex items-center justify-between gap-2 rounded-xl border border-neon-pink/60 bg-night-900/90 px-3 py-2 text-xs text-neon-pink shadow-lg">
            <span>即時連線中斷，請嘗試重新連線</span>
            <button
              type="button"
              disabled={busy}
              onClick={handleReconnect}
              className="rounded-lg bg-neon-pink/25 px-2.5 py-1 font-bold text-white hover:bg-neon-pink/40"
            >
              重連
            </button>
          </div>
        ) : null}

        {/* 線上大廳與等待室 */}
        {phase === 'lobby' || phase === 'waiting' ? (
          <LobbyView
            mode={phase}
            onlineAvailable={onlineAvailable}
            defaultNickname={displayName}
            roomCode={roomCode}
            localPlayerId={localPlayerId}
            players={players}
            isHost={isHost}
            busy={busy}
            errorMessage={lobbyError}
            isMuted={isMuted}
            onToggleMute={handleToggleMute}
            isBgmEnabled={isBgmEnabled}
            onToggleBgm={handleToggleBgm}
            onCreateRoom={handleCreateRoom}
            onJoinRoom={handleJoinRoom}
            onStartGame={handleStartGame}
            onLeaveRoom={handleLeaveRoom}
          />
        ) : (
          /* 遊戲中頂部 HUD */
          <GameHud
            phase={phase}
            roomCode={roomCode}
            players={players}
            localPlayerId={localPlayerId}
            roundConfig={roundConfig}
            secondsLeft={secondsLeft}
            isLocalEliminated={isLocalEliminated}
            hasLocalPushed={hasLocalPushed}
            isSafeObserver={isSafeObserver}
            isMuted={isMuted}
            onToggleMute={handleToggleMute}
            isBgmEnabled={isBgmEnabled}
            onToggleBgm={handleToggleBgm}
            onLeaveRoom={handleLeaveRoom}
          />
        )}

        {/* 回合開場、結算／「喝！」懲罰與冠軍浮層 */}
        <ResultOverlays
          phase={phase}
          roundConfig={roundConfig}
          roundResult={roundResult}
          eliminatedEvent={eliminatedEvent}
          matchEndSummary={matchEndSummary}
          players={players}
          localPlayerId={localPlayerId}
          isHost={isHost}
          busy={busy}
          onPlayAgain={handlePlayAgain}
          onBackToLobby={handleLeaveRoom}
        />

        {/* 畫面切換霓虹光條掃過（wipe）轉場 */}
        {wipeKey > 0 && !reducedMotion ? (
          <div
            key={wipeKey}
            aria-hidden="true"
            className="bp-neon-wipe pointer-events-none absolute inset-y-0 left-0 z-40 w-2/3 bg-gradient-to-r from-transparent via-neon-cyan/40 to-transparent shadow-[0_0_40px_rgba(34,211,238,0.65)]"
          />
        ) : null}
      </div>
    </div>
  );
}
