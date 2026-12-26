/**
 * 推酒瓶（Bottle Push）互動式 Canvas 舞台與滑動手勢元件。
 *
 * 封裝：
 * 1. `ResizeObserver` 與高解析度 DPR 自適應畫布尺寸管理。
 * 2. 跨裝置一致的 Pointer Events 滑動推瓶手勢（同時支援手機觸控與桌機滑鼠），
 *    強制 `touch-action: none` 與 `setPointerCapture`，避免手機直式推瓶觸發頁面捲動。
 * 3. 以舞台高度標準化滑速並透過 `computeInitialVelocityFromSwipe` 過濾誤觸點擊與反向滑動。
 */

import { useEffect, useRef, useState } from 'react';
import type { PointerEvent as ReactPointerEvent } from 'react';
import { clamp, computeInitialVelocityFromSwipe } from '../../lib/bottlePush';
import type {
  BottlePushPhase,
  BottlePushPlayer,
  RoundConfig,
  RoundResult,
  SlideSimulation,
  SwipeSample,
} from '../../lib/bottlePush';
import { BottlePushRenderer } from './BottlePushRenderer';
import type { RendererCallbacks, RendererSceneState } from './BottlePushRenderer';

/** `BottlePushCanvas` 元件屬性。 */
export interface BottlePushCanvasProps {
  /** 當前遊戲階段。 */
  readonly phase: BottlePushPhase;
  /** 當前進行中回合設定。 */
  readonly roundConfig: RoundConfig | null;
  /** 房間內所有玩家名單。 */
  readonly players: readonly BottlePushPlayer[];
  /** 本機玩家 ID。 */
  readonly localPlayerId: string | null;
  /** 本回合結算權威結果（供同步滑行回放與停點量測）。 */
  readonly roundResult: RoundResult | null;
  /** 本機玩家於推瓶期剛送出的初速度（用於等待其他人時的本地即時預演）。 */
  readonly localPendingVelocity: number | null;
  /** 本機玩家目前是否允許執行滑動推瓶。 */
  readonly canPush: boolean;
  /** 是否啟用減少動態模式。 */
  readonly reducedMotion: boolean;
  /** 取得背景低頻節拍相位（0～1），供背景霓虹光暈與音樂同步脈動。 */
  readonly getBeatPhase?: () => number;
  /** 有效推瓶手勢離手時觸發，僅傳回標準化初速度。 */
  readonly onPushGesture: (initialVelocity: number) => void;
  /** 任何使用者首次觸控或點擊舞台時觸發（用於解鎖 Web Audio）。 */
  readonly onUserGesture?: () => void;
  /** 回放中最高酒瓶滑行速度更新（0～1），供連續摩擦音效調變。 */
  readonly onSlideVelocityChange?: (normalizedSpeed: number) => void;
  /** 任一酒瓶於吧台內平穩停止時觸發（播放「叩」停穩音效）。 */
  readonly onBottleStop?: (playerId: string, sim: SlideSimulation) => void;
  /** 任一酒瓶掉出吧台碎裂時觸發（播放碎杯音效）。 */
  readonly onBottleShatter?: (playerId: string) => void;
  /** 任一酒瓶命中 Perfect 區域時觸發（播放歡呼與提示音）。 */
  readonly onPerfectHit?: (playerId: string) => void;
  /** 本回合全部酒瓶回放與虛線量測完成時觸發。 */
  readonly onReplayComplete?: () => void;
}

/** 進行中指標拖曳狀態。 */
interface ActiveDrag {
  pointerId: number;
  startX: number;
  startY: number;
  samples: SwipeSample[];
}

/**
 * 霓虹夜店吧台互動 Canvas 舞台元件。
 */
export function BottlePushCanvas({
  phase,
  roundConfig,
  players,
  localPlayerId,
  roundResult,
  localPendingVelocity,
  canPush,
  reducedMotion,
  getBeatPhase,
  onPushGesture,
  onUserGesture,
  onSlideVelocityChange,
  onBottleStop,
  onBottleShatter,
  onPerfectHit,
  onReplayComplete,
}: BottlePushCanvasProps) {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const rendererRef = useRef<BottlePushRenderer | null>(null);
  const dragRef = useRef<ActiveDrag | null>(null);
  const [gestureHint, setGestureHint] = useState<string | null>(null);
  const hintTimerRef = useRef<number | null>(null);

  // 將最新回呼收斂進 ref，避免重掛載 Canvas 與 rAF 迴圈
  const callbacksRef = useRef<RendererCallbacks>({
    onSlideVelocityChange,
    onBottleStop,
    onBottleShatter,
    onPerfectHit,
    onReplayComplete,
  });
  callbacksRef.current = {
    onSlideVelocityChange,
    onBottleStop,
    onBottleShatter,
    onPerfectHit,
    onReplayComplete,
  };

  // 初始化 Canvas 渲染器與 ResizeObserver（僅於掛載時建立一次）
  useEffect(() => {
    const stage = stageRef.current;
    const canvas = canvasRef.current;
    if (!stage || !canvas) {
      return undefined;
    }

    const initialState: RendererSceneState = {
      phase,
      roundConfig,
      players,
      localPlayerId,
      roundResult,
      localPendingVelocity,
      canPush,
      reducedMotion,
      getBeatPhase,
    };

    const renderer = new BottlePushRenderer(canvas, initialState, {
      onSlideVelocityChange: (v) => callbacksRef.current.onSlideVelocityChange?.(v),
      onBottleStop: (id, sim) => callbacksRef.current.onBottleStop?.(id, sim),
      onBottleShatter: (id) => callbacksRef.current.onBottleShatter?.(id),
      onPerfectHit: (id) => callbacksRef.current.onPerfectHit?.(id),
      onReplayComplete: () => callbacksRef.current.onReplayComplete?.(),
    });
    rendererRef.current = renderer;

    const applySize = () => {
      const rect = stage.getBoundingClientRect();
      renderer.resize(rect.width, rect.height, window.devicePixelRatio || 1);
    };
    applySize();
    renderer.start();

    const observer = new ResizeObserver(applySize);
    observer.observe(stage);

    return () => {
      observer.disconnect();
      renderer.stop();
      rendererRef.current = null;
      if (hintTimerRef.current !== null) {
        window.clearTimeout(hintTimerRef.current);
        hintTimerRef.current = null;
      }
    };
    // 僅於掛載／卸載時初始化，狀態由下方 effect 即時同步
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 同步最新遊戲階段與資料至渲染器
  useEffect(() => {
    rendererRef.current?.updateState(
      {
        phase,
        roundConfig,
        players,
        localPlayerId,
        roundResult,
        localPendingVelocity,
        canPush,
        reducedMotion,
        getBeatPhase,
      },
      {
        onSlideVelocityChange: (v) => callbacksRef.current.onSlideVelocityChange?.(v),
        onBottleStop: (id, sim) => callbacksRef.current.onBottleStop?.(id, sim),
        onBottleShatter: (id) => callbacksRef.current.onBottleShatter?.(id),
        onPerfectHit: (id) => callbacksRef.current.onPerfectHit?.(id),
        onReplayComplete: () => callbacksRef.current.onReplayComplete?.(),
      },
    );

    // 若不再可推瓶（例如倒數結束或已送出），立刻重置殘留拖曳態
    if (!canPush && dragRef.current) {
      dragRef.current = null;
      rendererRef.current?.setDragPreview({
        active: false,
        dxRatio: 0,
        upwardRatio: 0,
        pointerX: 0,
        pointerY: 0,
      });
    }
  }, [
    phase,
    roundConfig,
    players,
    localPlayerId,
    roundResult,
    localPendingVelocity,
    canPush,
    reducedMotion,
    getBeatPhase,
  ]);

  const showTemporaryHint = (message: string) => {
    setGestureHint(message);
    if (hintTimerRef.current !== null) {
      window.clearTimeout(hintTimerRef.current);
    }
    hintTimerRef.current = window.setTimeout(() => {
      setGestureHint(null);
      hintTimerRef.current = null;
    }, 1400);
  };

  const resetDrag = () => {
    dragRef.current = null;
    rendererRef.current?.setDragPreview({
      active: false,
      dxRatio: 0,
      upwardRatio: 0,
      pointerX: 0,
      pointerY: 0,
    });
  };

  const handlePointerDown = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    onUserGesture?.();
    if (!canPush || phase !== 'pushing') {
      return;
    }
    // 僅接受主按鍵或觸控指標
    if (event.pointerType === 'mouse' && event.button !== 0) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    try {
      canvas.setPointerCapture(event.pointerId);
    } catch {
      // 部分測試環境或合成事件不支援 capture 時安全降級
    }

    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    dragRef.current = {
      pointerId: event.pointerId,
      startX: x,
      startY: y,
      samples: [{ x, y, timeMs: performance.now() }],
    };

    rendererRef.current?.setDragPreview({
      active: true,
      dxRatio: 0,
      upwardRatio: 0,
      pointerX: x,
      pointerY: y,
    });
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) {
      return;
    }
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    const nowMs = performance.now();

    active.samples.push({ x, y, timeMs: nowMs });
    if (active.samples.length > 48) {
      active.samples.shift();
    }

    const stageHeight = Math.max(rect.height, 1);
    const stageWidth = Math.max(rect.width, 1);
    const dxRatio = clamp((x - active.startX) / stageWidth, -1, 1);
    const upwardRatio = clamp((active.startY - y) / stageHeight, 0, 1);

    rendererRef.current?.setDragPreview({
      active: true,
      dxRatio,
      upwardRatio,
      pointerX: x,
      pointerY: y,
    });
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) {
      return;
    }
    const canvas = canvasRef.current;
    if (canvas) {
      try {
        if (canvas.hasPointerCapture(event.pointerId)) {
          canvas.releasePointerCapture(event.pointerId);
        }
      } catch {
        // 忽略合成事件 release 失敗
      }
    }

    const rect = canvas?.getBoundingClientRect();
    const stageHeight = rect?.height ?? 600;
    const x = rect ? event.clientX - rect.left : active.startX;
    const y = rect ? event.clientY - rect.top : active.startY;
    const samples = [...active.samples, { x, y, timeMs: performance.now() }];

    resetDrag();

    if (!canPush || phase !== 'pushing') {
      return;
    }

    const initialVelocity = computeInitialVelocityFromSwipe(samples, stageHeight);
    if (initialVelocity === null) {
      showTemporaryHint('請按住酒瓶向杯墊方向上滑推出');
      return;
    }

    setGestureHint(null);
    onPushGesture(initialVelocity);
  };

  const handlePointerCancel = (event: ReactPointerEvent<HTMLCanvasElement>) => {
    const active = dragRef.current;
    if (!active || active.pointerId !== event.pointerId) {
      return;
    }
    resetDrag();
  };

  return (
    <div
      ref={stageRef}
      data-testid="bottle-push-stage"
      className="relative h-full w-full select-none overflow-hidden"
      style={{ touchAction: 'none' }}
    >
      <canvas
        ref={canvasRef}
        data-testid="bottle-push-canvas"
        aria-label="推酒瓶吧台互動舞台：按住酒瓶向上滑動推向粉紅目標杯墊"
        className={`block h-full w-full ${canPush && phase === 'pushing' ? 'cursor-grab active:cursor-grabbing' : 'cursor-default'}`}
        style={{ touchAction: 'none' }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerCancel}
      />

      {/* 推瓶階段底部操作引導提示（不擋觸控） */}
      {phase === 'pushing' && canPush ? (
        <div className="pointer-events-none absolute inset-x-0 bottom-4 flex flex-col items-center gap-1.5 px-4 text-center">
          {gestureHint ? (
            <span className="rounded-full border border-neon-pink/60 bg-night-900/85 px-3.5 py-1 text-xs font-semibold text-neon-pink shadow-[0_0_16px_rgba(251,113,133,0.35)]">
              {gestureHint}
            </span>
          ) : (
            <span className="rounded-full border border-neon-cyan/45 bg-night-900/75 px-3.5 py-1 text-xs font-semibold tracking-wide text-neon-cyan/95">
              按住酒瓶向上滑動推出 · 力道決定滑行距離
            </span>
          )}
        </div>
      ) : null}
    </div>
  );
}
