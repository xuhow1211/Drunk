/**
 * 3D 酒吧牌桌 React 19 輕量包裝元件（由 GamePlayPage 以 React.lazy 動態載入）。
 *
 * 職責：
 * - 建立與銷毀 `DiceSceneController`（React.StrictMode 安全）
 * - 處理手指按住／上滑偷看手勢（0..64px 等比例掀盅）與開盅安全角度拖曳檢視
 * - 於根節點掛載可觀測的 `data-testid="dice-3d-stage"`、`data-scene-state`、
 *   `data-peek-state`、`data-webgl-status` 屬性，供無障礙與 Playwright E2E 驗證
 * - 不將 `<canvas>` 暴露為語意圖片，避免干擾既有的 2D `role="img"` 骰面讀值契約
 */
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import type { DiceAudioEngine } from '../../lib/games/diceAudio';
import type {
  DiceSceneSnapshot,
  SceneChoreographyState,
} from '../../lib/games/scene3d/types';
import {
  DiceSceneController,
  type RevealScanProgress,
} from './DiceSceneController';

/** `DiceTableCanvas` 元件參數（對齊 PROJECT.md §Interface Contracts #5）。 */
export interface DiceTableCanvasProps {
  readonly snapshot: DiceSceneSnapshot;
  readonly audio: DiceAudioEngine;
  readonly onPeekHoldingChange?: (holding: boolean) => void;
  readonly onTogglePeekPinned?: () => void;
  readonly onWebglFallback?: (reason: string) => void;
  readonly className?: string;
}

const SWIPE_PEEK_PX = 64;
const ORBIT_SENSITIVITY = 0.0065;

/** 懶載入預設匯出元件：3D 暗夜霓虹酒吧牌桌。 */
export default function DiceTableCanvas(props: DiceTableCanvasProps) {
  const { snapshot, audio, onPeekHoldingChange, onTogglePeekPinned, onWebglFallback, className } =
    props;

  const containerRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<DiceSceneController | null>(null);

  const [sceneState, setSceneState] = useState<SceneChoreographyState>('PEEK_IDLE');
  const [webglReady, setWebglReady] = useState(false);
  const [swipeAmount, setSwipeAmount] = useState(0);
  const [scanProgress, setScanProgress] = useState<RevealScanProgress | null>(null);

  // 追蹤最新回呼避免重建 WebGLRenderer
  const callbacksRef = useRef({ onPeekHoldingChange, onWebglFallback });
  callbacksRef.current = { onPeekHoldingChange, onWebglFallback };

  // 指標拖曳狀態
  const pointerStateRef = useRef<{
    id: number;
    mode: 'peek' | 'orbit';
    startX: number;
    startY: number;
    lastX: number;
    lastY: number;
  } | null>(null);

  // 初始化並管理 Three.js 控制器生命週期
  useEffect(() => {
    const container = containerRef.current;
    const canvas = canvasRef.current;
    if (!container || !canvas) return;

    let controller: DiceSceneController | null = null;
    try {
      controller = new DiceSceneController({
        container,
        canvas,
        audio,
        onStateChange: (state) => setSceneState(state),
        onRevealScanUpdate: (progress) => setScanProgress(progress),
        onWebglFallback: (reason) => {
          setWebglReady(false);
          callbacksRef.current.onWebglFallback?.(reason);
        },
      });
      controllerRef.current = controller;
      setWebglReady(true);
    } catch (cause) {
      const msg = cause instanceof Error ? cause.message : '無法建立 WebGL 場景';
      setWebglReady(false);
      callbacksRef.current.onWebglFallback?.(msg);
      return;
    }

    return () => {
      controllerRef.current = null;
      controller?.dispose();
    };
  }, [audio]);

  // 單向同步最新遊戲狀態快照
  useEffect(() => {
    controllerRef.current?.updateSnapshot(snapshot);
  }, [snapshot, webglReady]);

  // 視窗失焦或切換分頁時強制釋放按住偷看
  useEffect(() => {
    const releaseHold = () => {
      pointerStateRef.current = null;
      setSwipeAmount(0);
      controllerRef.current?.setSwipePeekAmount(0);
      callbacksRef.current.onPeekHoldingChange?.(false);
    };
    window.addEventListener('blur', releaseHold);
    document.addEventListener('visibilitychange', releaseHold);
    return () => {
      window.removeEventListener('blur', releaseHold);
      document.removeEventListener('visibilitychange', releaseHold);
    };
  }, []);

  // 換回合或進入開盅時重置滑動偷看量
  useEffect(() => {
    setSwipeAmount(0);
    controllerRef.current?.setSwipePeekAmount(0);
  }, [snapshot.roundNo, snapshot.reveal]);

  const selfPlayer = snapshot.selfUserId
    ? snapshot.players.find((p) => p.userId === snapshot.selfUserId) ?? null
    : null;
  const selfEliminated = Boolean(selfPlayer?.eliminated);
  const canPeekGesture =
    snapshot.roundStatus === 'bidding' &&
    !snapshot.reveal &&
    !snapshot.winnerUserId &&
    !selfEliminated &&
    !snapshot.peekPinned;

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    audio.unlock();
    const controller = controllerRef.current;
    if (!controller) return;

    if (controller.canOrbitInspect()) {
      pointerStateRef.current = {
        id: event.pointerId,
        mode: 'orbit',
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      return;
    }

    if (canPeekGesture) {
      pointerStateRef.current = {
        id: event.pointerId,
        mode: 'peek',
        startX: event.clientX,
        startY: event.clientY,
        lastX: event.clientX,
        lastY: event.clientY,
      };
      event.currentTarget.setPointerCapture?.(event.pointerId);
      callbacksRef.current.onPeekHoldingChange?.(true);
    }
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = pointerStateRef.current;
    if (!active || active.id !== event.pointerId) return;
    const controller = controllerRef.current;
    if (!controller) return;

    if (active.mode === 'orbit') {
      const dx = event.clientX - active.lastX;
      const dy = event.clientY - active.lastY;
      active.lastX = event.clientX;
      active.lastY = event.clientY;
      controller.addDragOffset(-dx * ORBIT_SENSITIVITY, dy * ORBIT_SENSITIVITY);
      return;
    }

    const upwardPx = Math.max(0, active.startY - event.clientY);
    const ratio = Math.min(1, upwardPx / SWIPE_PEEK_PX);
    setSwipeAmount(ratio);
    controller.setSwipePeekAmount(ratio);
  };

  const finishPointer = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = pointerStateRef.current;
    if (!active || active.id !== event.pointerId) return;
    pointerStateRef.current = null;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (active.mode === 'peek') {
      setSwipeAmount(0);
      controllerRef.current?.setSwipePeekAmount(0);
      callbacksRef.current.onPeekHoldingChange?.(false);
    }
  };

  const peekStateAttr = snapshot.peekPinned
    ? 'pinned'
    : snapshot.peekHolding || swipeAmount > 0.05
      ? 'holding'
      : 'closed';

  return (
    <div
      ref={containerRef}
      data-testid="dice-3d-stage"
      data-scene-state={sceneState}
      data-peek-state={peekStateAttr}
      data-webgl-status={webglReady ? 'ready' : 'initializing'}
      className={`relative overflow-hidden rounded-[22px] border border-white/10 bg-[radial-gradient(circle_at_50%_35%,rgba(168,85,247,0.18),rgba(8,7,13,0.92)_72%)] ${className ?? ''}`}
    >
      <canvas
        ref={canvasRef}
        aria-hidden="true"
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={finishPointer}
        onPointerCancel={finishPointer}
        className="block h-full w-full touch-none select-none cursor-grab active:cursor-grabbing"
      />

      {/* 開盅即時掃描命中計數條 */}
      {snapshot.reveal && scanProgress ? (
        <div
          aria-live="polite"
          className="pointer-events-none absolute left-1/2 top-3 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 flex-wrap items-center justify-center gap-x-2 gap-y-0.5 rounded-full border border-neon-cyan/50 bg-night-900/80 px-4 py-1.5 text-center text-xs font-bold text-ink shadow-[0_6px_20px_rgba(0,0,0,0.45)] backdrop-blur-sm"
        >
          {scanProgress.focusPlayerName ? (
            <span className="whitespace-nowrap text-neon-gold">{scanProgress.focusPlayerName}</span>
          ) : null}
          <span className="whitespace-nowrap">
            命中{' '}
            <span className="font-display text-base text-neon-cyan tabular-nums">
              {scanProgress.matchedSoFar}
            </span>{' '}
            顆
          </span>
          {scanProgress.bidCount !== null && scanProgress.bidFace !== null ? (
            <span className="whitespace-nowrap text-ink-muted">
              （喊 {scanProgress.bidCount} 個 {scanProgress.bidFace} 點）
            </span>
          ) : null}
        </div>
      ) : null}

      {/* 開盅檢視拖曳提示 */}
      {snapshot.reveal && !snapshot.winnerUserId ? (
        <p className="pointer-events-none absolute bottom-2 right-3 rounded-full bg-night-900/65 px-2.5 py-1 text-[11px] font-medium text-ink-muted">
          可拖曳旋轉檢視全桌
        </p>
      ) : null}

      {/* 預設蓋緊提示（非干擾式浮條，提醒可按住／上滑偷看或常駐展開） */}
      {sceneState === 'PEEK_IDLE' && !snapshot.reveal && !selfEliminated && snapshot.roundStatus === 'bidding' ? (
        <div className="pointer-events-none absolute bottom-2.5 left-1/2 flex -translate-x-1/2 items-center gap-2 whitespace-nowrap rounded-full border border-white/15 bg-night-900/75 px-3 py-1 text-[11px] font-medium text-ink-muted">
          <span>按住或上滑骰盅偷看</span>
          {onTogglePeekPinned ? (
            <button
              type="button"
              onClick={onTogglePeekPinned}
              className="pointer-events-auto rounded-full bg-neon-cyan/15 px-2 py-0.5 text-[11px] font-semibold text-neon-cyan transition hover:bg-neon-cyan/25"
            >
              展開
            </button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
