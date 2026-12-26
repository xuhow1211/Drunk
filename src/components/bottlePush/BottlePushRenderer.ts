/**
 * 推酒瓶（Bottle Push）霓虹夜店風 Canvas 2D 渲染引擎。
 *
 * 採分層繪製架構（由遠至近，目標 60fps）：
 * 1. 深藍紫近黑漸層夜店背景 ＋ 音樂節奏同步脈動光暈
 * 2. 遠牆酒瓶架剪影 ＋ 微弱彩色背光
 * 3. 遠方霓虹招牌（平時顯示 `BAR`、冠軍結算切換為閃爍 `CHAMPION`，帶呼吸光暈與偶發閃爍故障）
 * 4. 空氣感漂浮微塵／霧氣粒子
 * 5. 深色亮面透視吧台 ＋ 細微水痕高光 ＋ 瓶身／燈條反射倒影 ＋ 淡出滑行濕痕
 * 6. 吧台前緣延伸至畫面外的青色霓虹燈條（含 Bloom 光暈溢出）
 * 7. 目標杯墊（粉紅外環＋白色中心點＋微光十字準星，酒瓶接近時光暈增強）
 * 8. 停點標記（玩家代表色光點＋動畫虛線量測線＋距離標籤）
 * 9. 玻璃酒瓶（半透明瓶身＋玩家霓虹描邊＋慣性晃動酒液＋速度搖晃＋邊緣傾倒掉落）
 * 10. 摩擦火花、推瓶漣漪、瓶口酒液飛濺、碎杯碎片、Perfect 沖天光柱／衝擊波／星光彩帶、速度線與震屏
 */

import {
  BOTTLE_PUSH_CONFIG,
  BOTTLE_START_POS,
  clamp,
  computeLiquidTilt,
  formatRelativeDistanceCm,
  sampleSlideAtTime,
  simulateSlide,
} from '../../lib/bottlePush';
import type {
  BottlePushPhase,
  BottlePushPlayer,
  RoundConfig,
  RoundResult,
  SlideSimulation,
} from '../../lib/bottlePush';
import { BottleParticleSystem } from './particles';

/** 渲染器即時互動手勢狀態（供視差位移、速度線與推力預覽光環使用）。 */
export interface DragPreviewState {
  /** 是否正按住酒瓶拖曳中。 */
  readonly active: boolean;
  /** 正規化水平拖曳量（-1～1）。 */
  readonly dxRatio: number;
  /** 正規化向上推曳量（0～1）。 */
  readonly upwardRatio: number;
  /** 當前手勢位置（CSS 像素）。 */
  readonly pointerX: number;
  readonly pointerY: number;
}

/** 渲染器所需的完整畫面狀態快照。 */
export interface RendererSceneState {
  readonly phase: BottlePushPhase;
  readonly roundConfig: RoundConfig | null;
  readonly players: readonly BottlePushPlayer[];
  readonly localPlayerId: string | null;
  readonly roundResult: RoundResult | null;
  /** 本機玩家於當前推瓶階段是否剛送出推力（尚未進回放前的即時本地飛出預演）。 */
  readonly localPendingVelocity: number | null;
  readonly canPush: boolean;
  readonly reducedMotion: boolean;
  readonly getBeatPhase?: () => number;
}

/** 渲染器向頁面與音效層回報的精準視覺事件回呼。 */
export interface RendererCallbacks {
  readonly onSlideVelocityChange?: (normalizedSpeed: number) => void;
  readonly onBottleStop?: (playerId: string, sim: SlideSimulation) => void;
  readonly onBottleShatter?: (playerId: string) => void;
  readonly onPerfectHit?: (playerId: string) => void;
  readonly onReplayComplete?: () => void;
}

/** 單一酒瓶在回放中的事件觸發狀態。 */
interface ReplayBottleTracker {
  readonly playerId: string;
  readonly color: string;
  readonly nickname: string;
  readonly laneOffset: number;
  readonly sim: SlideSimulation;
  stoppedFired: boolean;
  shatterFired: boolean;
  perfectFired: boolean;
  stopTimestampSec: number | null;
  wetTrailCooldown: number;
}

/** 牆面酒瓶架單一剪影定義（預先產生以維持穩定構圖）。 */
interface ShelfBottleSilhouette {
  readonly shelfRow: 0 | 1;
  readonly xRatio: number;
  readonly widthRatio: number;
  readonly heightRatio: number;
  readonly neckRatio: number;
  readonly glowColor: string;
}

/** 預先建構的夜店牆面酒瓶架剪影資料。 */
const SHELF_SILHOUETTES: readonly ShelfBottleSilhouette[] = [
  { shelfRow: 0, xRatio: 0.08, widthRatio: 0.032, heightRatio: 0.068, neckRatio: 0.36, glowColor: '#a855f7' },
  { shelfRow: 0, xRatio: 0.14, widthRatio: 0.028, heightRatio: 0.058, neckRatio: 0.32, glowColor: '#22d3ee' },
  { shelfRow: 0, xRatio: 0.21, widthRatio: 0.035, heightRatio: 0.072, neckRatio: 0.4, glowColor: '#fb7185' },
  { shelfRow: 0, xRatio: 0.28, widthRatio: 0.026, heightRatio: 0.056, neckRatio: 0.34, glowColor: '#fbbf24' },
  { shelfRow: 0, xRatio: 0.72, widthRatio: 0.03, heightRatio: 0.064, neckRatio: 0.35, glowColor: '#22d3ee' },
  { shelfRow: 0, xRatio: 0.79, widthRatio: 0.034, heightRatio: 0.07, neckRatio: 0.38, glowColor: '#a855f7' },
  { shelfRow: 0, xRatio: 0.86, widthRatio: 0.028, heightRatio: 0.06, neckRatio: 0.33, glowColor: '#fb7185' },
  { shelfRow: 0, xRatio: 0.92, widthRatio: 0.032, heightRatio: 0.066, neckRatio: 0.36, glowColor: '#34d399' },
  { shelfRow: 1, xRatio: 0.06, widthRatio: 0.029, heightRatio: 0.062, neckRatio: 0.35, glowColor: '#fbbf24' },
  { shelfRow: 1, xRatio: 0.13, widthRatio: 0.036, heightRatio: 0.074, neckRatio: 0.38, glowColor: '#fb7185' },
  { shelfRow: 1, xRatio: 0.2, widthRatio: 0.027, heightRatio: 0.055, neckRatio: 0.3, glowColor: '#34d399' },
  { shelfRow: 1, xRatio: 0.27, widthRatio: 0.031, heightRatio: 0.066, neckRatio: 0.34, glowColor: '#a855f7' },
  { shelfRow: 1, xRatio: 0.73, widthRatio: 0.033, heightRatio: 0.068, neckRatio: 0.37, glowColor: '#fb7185' },
  { shelfRow: 1, xRatio: 0.8, widthRatio: 0.027, heightRatio: 0.058, neckRatio: 0.32, glowColor: '#fbbf24' },
  { shelfRow: 1, xRatio: 0.87, widthRatio: 0.035, heightRatio: 0.072, neckRatio: 0.39, glowColor: '#22d3ee' },
  { shelfRow: 1, xRatio: 0.94, widthRatio: 0.028, heightRatio: 0.06, neckRatio: 0.33, glowColor: '#a855f7' },
];

/** 透視吧台幾何佈局參數（依畫布尺寸動態推算）。 */
interface BarGeometry {
  readonly width: number;
  readonly height: number;
  readonly nearY: number;
  readonly farY: number;
  readonly nearHalfW: number;
  readonly farHalfW: number;
  readonly centerX: number;
}

/**
 * 推酒瓶 Canvas 2D 主渲染器。
 */
export class BottlePushRenderer {
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly particles: BottleParticleSystem;

  private width = 375;
  private height = 600;
  private dpr = 1;

  private state: RendererSceneState;
  private callbacks: RendererCallbacks;
  private drag: DragPreviewState = {
    active: false,
    dxRatio: 0,
    upwardRatio: 0,
    pointerX: 0,
    pointerY: 0,
  };

  private rafId: number | null = null;
  private lastFrameMs = 0;
  private clockSec = 0;

  // --- 霓虹招牌偶發閃爍故障狀態 ---
  private nextFlickerSec = 3.2;
  private flickerRemainingSec = 0;

  // --- 鏡頭跟隨與視差狀態 ---
  private cameraShiftY = 0;
  private cameraShiftX = 0;
  private targetCameraShiftY = 0;
  private targetCameraShiftX = 0;

  // --- 回合同步滑行回放狀態 ---
  private replayKey = '';
  private replayElapsedSec = 0;
  private replayCompleteFired = false;
  private replayTrackers: ReplayBottleTracker[] = [];
  private measureDashProgress = 0;

  // --- 本地玩家剛推瓶但等待其他玩家時的即時預演 ---
  private localPreviewSim: SlideSimulation | null = null;
  private localPreviewElapsedSec = 0;
  private localPreviewKey = '';
  private localPreviewWetCooldown = 0;
  private localPreviewShatterFired = false;

  constructor(
    canvas: HTMLCanvasElement,
    initialState: RendererSceneState,
    callbacks: RendererCallbacks = {},
  ) {
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('無法取得 Canvas 2D 繪圖上下文');
    }
    this.canvas = canvas;
    this.ctx = ctx;
    this.state = initialState;
    this.callbacks = callbacks;
    this.particles = new BottleParticleSystem(initialState.reducedMotion);
  }

  /** 更新舞台 CSS 尺寸並依裝置 DPR 重設緩衝解析度。 */
  public resize(width: number, height: number, dpr = window.devicePixelRatio || 1): void {
    const safeW = Math.max(160, Math.round(width));
    const safeH = Math.max(240, Math.round(height));
    const safeDpr = Math.min(Math.max(dpr, 1), 2);
    if (safeW === this.width && safeH === this.height && safeDpr === this.dpr) {
      return;
    }
    this.width = safeW;
    this.height = safeH;
    this.dpr = safeDpr;
    this.canvas.width = Math.round(safeW * safeDpr);
    this.canvas.height = Math.round(safeH * safeDpr);
  }

  /** 更新遊戲畫面狀態與回呼參考。 */
  public updateState(nextState: RendererSceneState, callbacks: RendererCallbacks): void {
    const prevPhase = this.state.phase;
    this.state = nextState;
    this.callbacks = callbacks;
    this.particles.setReducedMotion(nextState.reducedMotion);

    // 進入新回合（round_intro / pushing）時清理舊回放與粒子
    if (
      (nextState.phase === 'round_intro' || nextState.phase === 'waiting') &&
      prevPhase !== nextState.phase
    ) {
      this.replayKey = '';
      this.replayTrackers = [];
      this.replayElapsedSec = 0;
      this.replayCompleteFired = false;
      this.measureDashProgress = 0;
      this.localPreviewSim = null;
      this.localPreviewKey = '';
      this.localPreviewShatterFired = false;
      this.particles.clearTransientEffects();
    }

    // 本機玩家剛送出推力但尚在等待其他玩家時，啟動本地即時飛出預演
    const roundId = nextState.roundConfig
      ? `${nextState.roundConfig.roundNumber}-${nextState.roundConfig.tieBreakerAttempt}`
      : 'none';

    if (
      nextState.phase === 'pushing' &&
      nextState.roundConfig &&
      nextState.localPendingVelocity !== null
    ) {
      const previewKey = `${roundId}:${nextState.localPendingVelocity.toFixed(4)}`;
      if (previewKey !== this.localPreviewKey) {
        this.localPreviewKey = previewKey;
        this.localPreviewElapsedSec = 0;
        this.localPreviewWetCooldown = 0;
        this.localPreviewShatterFired = false;
        this.localPreviewSim = simulateSlide(
          nextState.localPendingVelocity,
          nextState.roundConfig.friction,
          nextState.roundConfig.targetDistance,
        );
        const geom = this.getBarGeometry();
        const startPt = this.barToScreen(BOTTLE_START_POS, 0, geom);
        const localPlayer = nextState.players.find((p) => p.id === nextState.localPlayerId);
        const color = localPlayer?.color ?? '#22d3ee';
        const forceRatio = clamp(
          (nextState.localPendingVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity) /
            (BOTTLE_PUSH_CONFIG.maxInitialVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity),
          0.15,
          1,
        );
        this.particles.spawnPushRelease(startPt.x, startPt.y, startPt.y - 34 * startPt.scale, forceRatio, color);
      }
    } else if (nextState.phase !== 'pushing') {
      this.localPreviewSim = null;
    }

    // 收到權威 RoundResult 並進入 resolving 時，初始化全體玩家同步滑行回放
    if (
      (nextState.phase === 'resolving' || nextState.phase === 'round_end') &&
      nextState.roundResult
    ) {
      const nextReplayKey = `${nextState.roundResult.roundNumber}-${nextState.roundResult.tieBreakerAttempt}-${nextState.roundResult.results.map((r) => `${r.playerId}:${r.stopPosition ?? 'f'}`).join(',')}`;
      if (nextReplayKey !== this.replayKey) {
        this.initReplay(nextReplayKey, nextState.roundResult);
      }
    }
  }

  /** 更新即時拖曳手勢狀態（供視差與瞄準回饋使用）。 */
  public setDragPreview(preview: DragPreviewState): void {
    this.drag = preview;
  }

  /** 取得本機玩家酒瓶在畫布內的互動起點矩形（供手勢命中輔助）。 */
  public getStartBottleScreenPoint(): { x: number; y: number } {
    const geom = this.getBarGeometry();
    const pt = this.barToScreen(BOTTLE_START_POS, 0, geom);
    return { x: pt.x, y: pt.y };
  }

  /** 啟動 60fps requestAnimationFrame 渲染迴圈。 */
  public start(): void {
    if (this.rafId !== null) {
      return;
    }
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number) => {
      const rawDtSec = (nowMs - this.lastFrameMs) / 1000;
      this.lastFrameMs = nowMs;
      // 限制最大單幀時間步長 50ms，避免分頁切換後物理或粒子暴衝
      const dtSec = clamp(Number.isFinite(rawDtSec) ? rawDtSec : 1 / 60, 0, 0.05);

      this.step(dtSec);
      this.render();

      this.rafId = window.requestAnimationFrame(tick);
    };
    this.rafId = window.requestAnimationFrame(tick);
  }

  /** 停止渲染迴圈並釋放排程。 */
  public stop(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
  }

  /** 初始化全體參賽酒瓶的同步回放追蹤器。 */
  private initReplay(key: string, result: RoundResult): void {
    this.replayKey = key;
    this.replayElapsedSec = 0;
    this.replayCompleteFired = false;
    this.measureDashProgress = 0;
    this.localPreviewSim = null;
    this.particles.clearTransientEffects();

    const validEntries = result.results.filter((entry) => entry.simulation !== null);
    const total = validEntries.length;
    const geom = this.getBarGeometry();

    this.replayTrackers = validEntries.map((entry, idx) => {
      // 多瓶同步滑行時微幅分散於吧台橫向車道，避免完全重疊遮擋
      const laneOffset =
        total <= 1 ? 0 : ((idx / (total - 1)) - 0.5) * Math.min(0.68, 0.24 * (total - 1));
      const sim = entry.simulation!;
      const startPt = this.barToScreen(sim.startPos, laneOffset, geom);
      const forceRatio = clamp(
        (sim.initialVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity) /
          (BOTTLE_PUSH_CONFIG.maxInitialVelocity - BOTTLE_PUSH_CONFIG.minInitialVelocity),
        0.15,
        1,
      );
      this.particles.spawnPushRelease(
        startPt.x,
        startPt.y,
        startPt.y - 34 * startPt.scale,
        forceRatio,
        entry.color,
      );
      return {
        playerId: entry.playerId,
        color: entry.color,
        nickname: entry.nickname,
        laneOffset,
        sim,
        stoppedFired: false,
        shatterFired: false,
        perfectFired: false,
        stopTimestampSec: null,
        wetTrailCooldown: 0,
      };
    });

    // 若本回合全員棄權（無任何瓶子滑行），短暫展示後即通知回放完成
    if (this.replayTrackers.length === 0) {
      this.replayCompleteFired = true;
      this.callbacks.onSlideVelocityChange?.(0);
      this.callbacks.onReplayComplete?.();
    }
  }

  /** 推算透視吧台幾何座標。 */
  private getBarGeometry(): BarGeometry {
    const width = this.width;
    const height = this.height;
    const centerX = width * 0.5;
    // 遠端地平線約在上方 28%（上方留給 BAR 招牌、酒瓶架與 HUD），近端貼近底部 94%
    const farY = height * 0.29;
    const nearY = height * 0.93;
    const nearHalfW = Math.min(width * 0.44, 230);
    const farHalfW = nearHalfW * 0.46;
    return { width, height, nearY, farY, nearHalfW, farHalfW, centerX };
  }

  /**
   * 將吧台相對座標 `(barPos ∈ [0, 1], laneOffset ∈ [-1, 1])` 投影至畫布 CSS 座標與透視縮放比。
   * 採用柔和透視深度曲線，讓遠方杯墊與近端起點皆維持清晰可讀比例。
   */
  private barToScreen(
    barPos: number,
    laneOffset: number,
    geom: BarGeometry,
  ): { x: number; y: number; scale: number; halfWidth: number } {
    const t = clamp(barPos, -0.05, 1.15);
    // 透視壓縮：越往遠處距離感越收斂
    const depth = 1 - Math.pow(1 - clamp(t, 0, 1), 1.28);
    const y = geom.nearY + (geom.farY - geom.nearY) * (t <= 1 ? depth : 1 + (t - 1) * 0.55);
    const halfWidth = geom.nearHalfW + (geom.farHalfW - geom.nearHalfW) * clamp(depth, 0, 1);
    const x = geom.centerX + laneOffset * halfWidth * 0.72;
    const scale = 1 - 0.44 * clamp(depth, 0, 1);
    return { x, y, scale, halfWidth };
  }

  /** 推進單幀動畫、物理回放、鏡頭跟隨與粒子狀態。 */
  private step(dtSec: number): void {
    this.clockSec += dtSec;

    // 1. 霓虹招牌偶發閃爍故障計時
    if (!this.state.reducedMotion) {
      if (this.flickerRemainingSec > 0) {
        this.flickerRemainingSec = Math.max(0, this.flickerRemainingSec - dtSec);
      } else if (this.clockSec >= this.nextFlickerSec) {
        this.flickerRemainingSec = 0.14 + Math.random() * 0.22;
        this.nextFlickerSec = this.clockSec + 2.8 + Math.random() * 4.5;
      }
    }

    const geom = this.getBarGeometry();

    // 2. 推瓶拖曳中的視差與速度線回饋
    if (this.state.phase === 'pushing' && this.drag.active) {
      this.targetCameraShiftX = -this.drag.dxRatio * 14;
      this.targetCameraShiftY = this.drag.upwardRatio * 18;
      if (this.drag.upwardRatio > 0.08) {
        const localPlayer = this.state.players.find((p) => p.id === this.state.localPlayerId);
        this.particles.spawnSpeedLines(
          this.drag.upwardRatio,
          localPlayer?.color ?? '#22d3ee',
          dtSec,
        );
      }
    } else if (this.state.phase === 'pushing' && this.localPreviewSim) {
      // 本機剛推出酒瓶、等待其他玩家時的即時預演
      this.localPreviewElapsedSec += dtSec;
      const sample = sampleSlideAtTime(this.localPreviewSim, this.localPreviewElapsedSec);
      const localPlayer = this.state.players.find((p) => p.id === this.state.localPlayerId);
      const color = localPlayer?.color ?? '#22d3ee';
      const pt = this.barToScreen(sample.position, 0, geom);
      const normSpeed = clamp(sample.velocity / BOTTLE_PUSH_CONFIG.maxInitialVelocity, 0, 1);

      if (!sample.isStopped && !sample.hasFallen) {
        this.particles.spawnFrictionSparks(pt.x, pt.y + 4, normSpeed, color, dtSec);
        this.particles.spawnSpeedLines(normSpeed * 0.85, color, dtSec);
        this.localPreviewWetCooldown -= dtSec;
        if (this.localPreviewWetCooldown <= 0) {
          this.particles.spawnWetTrail(sample.position, 0, color);
          this.localPreviewWetCooldown = 0.055;
        }
      } else if (sample.hasFallen && sample.fallProgress >= 0.72 && !this.localPreviewShatterFired) {
        this.localPreviewShatterFired = true;
        this.particles.spawnGlassShatter(pt.x, pt.y - 8, color);
      }

      this.targetCameraShiftX = 0;
      this.targetCameraShiftY = (sample.position - BOTTLE_START_POS) * 28;
    } else if (this.state.phase === 'resolving' || this.state.phase === 'round_end') {
      // 3. 同步回放所有玩家滑行與鏡頭跟隨最遠酒瓶
      this.replayElapsedSec += dtSec;

      let maxNormalizedSpeed = 0;
      let farthestPos = BOTTLE_START_POS;
      let allFinished = this.replayTrackers.length > 0;

      for (const tracker of this.replayTrackers) {
        const sample = sampleSlideAtTime(tracker.sim, this.replayElapsedSec);
        farthestPos = Math.max(farthestPos, sample.position);
        const pt = this.barToScreen(sample.position, tracker.laneOffset, geom);

        if (!sample.isStopped && !sample.hasFallen) {
          allFinished = false;
          const normSpeed = clamp(sample.velocity / BOTTLE_PUSH_CONFIG.maxInitialVelocity, 0, 1);
          maxNormalizedSpeed = Math.max(maxNormalizedSpeed, normSpeed);
          this.particles.spawnFrictionSparks(pt.x, pt.y + 4, normSpeed, tracker.color, dtSec);
          this.particles.spawnSpeedLines(normSpeed * 0.7, tracker.color, dtSec);
          tracker.wetTrailCooldown -= dtSec;
          if (tracker.wetTrailCooldown <= 0) {
            this.particles.spawnWetTrail(sample.position, tracker.laneOffset, tracker.color);
            tracker.wetTrailCooldown = 0.06;
          }
        } else if (sample.isStopped) {
          if (!tracker.stoppedFired) {
            tracker.stoppedFired = true;
            tracker.stopTimestampSec = this.replayElapsedSec;
            this.callbacks.onBottleStop?.(tracker.playerId, tracker.sim);
            if (tracker.sim.isPerfect && !tracker.perfectFired) {
              tracker.perfectFired = true;
              this.particles.spawnPerfectBurst(pt.x, pt.y, tracker.color);
              this.callbacks.onPerfectHit?.(tracker.playerId);
            }
          }
        } else if (sample.hasFallen) {
          if (sample.fallProgress < 1) {
            allFinished = false;
          }
          if (sample.fallProgress >= 0.7 && !tracker.shatterFired) {
            tracker.shatterFired = true;
            this.particles.spawnGlassShatter(pt.x, pt.y - 8, tracker.color);
            this.callbacks.onBottleShatter?.(tracker.playerId);
          }
        }
      }

      this.callbacks.onSlideVelocityChange?.(maxNormalizedSpeed);

      if (allFinished) {
        // 停妥後動畫展開虛線量測線，並將鏡頭溫和拉回對焦杯墊
        this.measureDashProgress = Math.min(1, this.measureDashProgress + dtSec * 2.2);
        const coasterPos = this.state.roundResult?.targetDistance ?? 0.6;
        this.targetCameraShiftX = 0;
        this.targetCameraShiftY = (coasterPos - BOTTLE_START_POS) * 16;

        if (!this.replayCompleteFired && this.measureDashProgress >= 0.85) {
          this.replayCompleteFired = true;
          this.callbacks.onReplayComplete?.();
        }
      } else {
        // 滑行中鏡頭跟隨最遠的瓶子
        this.targetCameraShiftX = 0;
        this.targetCameraShiftY = (farthestPos - BOTTLE_START_POS) * 34;
      }
    } else {
      this.targetCameraShiftX = 0;
      this.targetCameraShiftY = 0;
      this.callbacks.onSlideVelocityChange?.(0);
    }

    // 4. 冠軍結算持續灑落彩帶雨
    if (this.state.phase === 'champion') {
      this.particles.spawnChampionConfettiRain(this.width, dtSec);
    }

    // 5. 鏡頭平滑阻尼插值（ease-out 追蹤感）
    const camLerp = this.state.reducedMotion ? 1 : 1 - Math.exp(-dtSec * 7.5);
    this.cameraShiftX += (this.targetCameraShiftX - this.cameraShiftX) * camLerp;
    this.cameraShiftY += (this.targetCameraShiftY - this.cameraShiftY) * camLerp;

    // 6. 推進所有粒子系統
    this.particles.update(dtSec, this.height);
  }

  /** 執行完整單幀分層繪製。 */
  private render(): void {
    const ctx = this.ctx;
    const width = this.width;
    const height = this.height;
    const budget = this.particles.getBudget();
    const beatPhase = this.state.getBeatPhase ? this.state.getBeatPhase() : (this.clockSec * 1.9) % 1;
    // 節拍低頻脈衝強度（拍點瞬間亮起、柔和衰減）
    const beatPulse = this.state.reducedMotion ? 0.2 : Math.pow(1 - beatPhase, 2.4);

    ctx.save();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);

    // 套用震屏與鏡頭視差偏移
    const shake = this.particles.getShakeOffset();
    const camX = this.cameraShiftX + shake.x;
    const camY = this.cameraShiftY + shake.y;

    // 1. 夜店背景漸層 ＋ 節奏呼吸光暈
    this.drawNightclubBackdrop(ctx, width, height, beatPulse);

    ctx.save();
    ctx.translate(camX * 0.35, camY * 0.25);
    // 2. 遠牆酒瓶架剪影與微弱彩色背光
    this.drawBottleShelves(ctx, width, height, beatPulse);
    // 3. 遠方霓虹招牌（BAR / CHAMPION）
    this.drawNeonSign(ctx, width, height, budget.enableBloom);
    ctx.restore();

    // 4. 空氣感漂浮微塵／煙霧粒子
    this.drawDustHaze(ctx, width, height);

    // 5. 進入吧台主舞台座標（含完整鏡頭追蹤）
    ctx.save();
    ctx.translate(camX, camY);
    const geom = this.getBarGeometry();

    // 亮面吧台、水痕、高光、青色霓虹邊條
    this.drawBarCountertop(ctx, geom, beatPulse, budget.enableBloom);

    // 吧台滑行濕痕
    this.drawWetTrails(ctx, geom);

    // 目標杯墊（含酒瓶接近光暈增強）
    const targetDistance =
      this.state.roundResult?.targetDistance ??
      this.state.roundConfig?.targetDistance ??
      BOTTLE_PUSH_CONFIG.initialTargetDistance;
    const proximityBoost = this.computeCoasterProximityBoost(targetDistance);
    this.drawTargetCoaster(ctx, geom, targetDistance, proximityBoost, budget.enableBloom);

    // 停點標記（光點＋虛線量測線＋距離標籤）
    if (
      (this.state.phase === 'resolving' || this.state.phase === 'round_end') &&
      this.measureDashProgress > 0.01
    ) {
      this.drawStopPointMarkers(ctx, geom, targetDistance);
    }

    // 推瓶瞄準方向導引微光（僅在玩家可推且拖曳時）
    if (this.state.phase === 'pushing' && this.state.canPush && this.drag.active) {
      this.drawAimGuide(ctx, geom);
    }

    // 玻璃酒瓶（含倒影、慣性晃動酒液與掉落傾倒）
    this.drawBottles(ctx, geom, budget.enableReflections, budget.enableBloom);

    // 吧台內層特效：漣漪、火花、酒液飛濺、碎杯玻璃、Perfect 沖天光柱
    this.drawRipples(ctx);
    this.drawSparks(ctx);
    this.drawSplashes(ctx);
    this.drawShards(ctx);
    this.drawPerfectBeams(ctx, height);

    ctx.restore();

    // 頂層前景特效：速度線、彩帶雨、螢幕邊緣霓虹閃光
    this.drawSpeedLines(ctx, width, height);
    this.drawConfetti(ctx);
    this.drawEdgeFlash(ctx, width, height);

    ctx.restore();
  }

  /** 圖層 1：深藍紫近黑漸層夜店背景 ＋ 音樂節奏呼吸光暈。 */
  private drawNightclubBackdrop(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    beatPulse: number,
  ): void {
    const bg = ctx.createLinearGradient(0, 0, 0, height);
    bg.addColorStop(0, '#070511');
    bg.addColorStop(0.36, '#120d23');
    bg.addColorStop(0.7, '#1a1131');
    bg.addColorStop(1, '#090712');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, width, height);

    // 隨音樂節奏柔和脈動的粉紫與青色氛圍光團
    const pinkAlpha = 0.1 + beatPulse * 0.11;
    const pinkGlow = ctx.createRadialGradient(
      width * 0.5,
      height * 0.16,
      10,
      width * 0.5,
      height * 0.16,
      width * 0.72,
    );
    pinkGlow.addColorStop(0, `rgba(251, 113, 133, ${pinkAlpha.toFixed(3)})`);
    pinkGlow.addColorStop(0.45, `rgba(168, 85, 247, ${(pinkAlpha * 0.55).toFixed(3)})`);
    pinkGlow.addColorStop(1, 'rgba(8, 7, 13, 0)');
    ctx.fillStyle = pinkGlow;
    ctx.fillRect(0, 0, width, height * 0.65);

    const cyanAlpha = 0.07 + beatPulse * 0.08;
    const cyanGlow = ctx.createRadialGradient(
      width * 0.5,
      height * 0.74,
      16,
      width * 0.5,
      height * 0.74,
      width * 0.78,
    );
    cyanGlow.addColorStop(0, `rgba(34, 211, 238, ${cyanAlpha.toFixed(3)})`);
    cyanGlow.addColorStop(1, 'rgba(8, 7, 13, 0)');
    ctx.fillStyle = cyanGlow;
    ctx.fillRect(0, height * 0.3, width, height * 0.7);
  }

  /** 圖層 2：遠牆酒瓶架剪影與微弱彩色背光。 */
  private drawBottleShelves(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    beatPulse: number,
  ): void {
    const shelfYs = [height * 0.18, height * 0.255];

    // 繪製兩層極細微發光層板
    for (const sy of shelfYs) {
      ctx.fillStyle = 'rgba(168, 85, 247, 0.14)';
      ctx.fillRect(width * 0.03, sy, width * 0.28, 2);
      ctx.fillRect(width * 0.69, sy, width * 0.28, 2);
    }

    for (const b of SHELF_SILHOUETTES) {
      const sy = shelfYs[b.shelfRow] ?? height * 0.2;
      const bx = b.xRatio * width;
      const bw = b.widthRatio * width;
      const bh = b.heightRatio * height;
      const neckH = bh * b.neckRatio;
      const neckW = bw * 0.38;

      // 微弱彩色背光光暈
      const backGlow = ctx.createRadialGradient(
        bx,
        sy - bh * 0.48,
        2,
        bx,
        sy - bh * 0.48,
        bw * 1.9,
      );
      backGlow.addColorStop(0, hexToRgba(b.glowColor, 0.2 + beatPulse * 0.09));
      backGlow.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = backGlow;
      ctx.fillRect(bx - bw * 2, sy - bh * 1.35, bw * 4, bh * 1.45);

      // 深色瓶身剪影
      ctx.fillStyle = '#0c0916';
      ctx.beginPath();
      ctx.roundRect(bx - bw / 2, sy - (bh - neckH), bw, bh - neckH, [4, 4, 1, 1]);
      ctx.fill();
      ctx.fillRect(bx - neckW / 2, sy - bh, neckW, neckH + 2);

      // 細微輪廓背光邊緣
      ctx.strokeStyle = hexToRgba(b.glowColor, 0.24);
      ctx.lineWidth = 1;
      ctx.strokeRect(bx - bw / 2, sy - (bh - neckH), bw, bh - neckH);
    }
  }

  /** 圖層 3：遠方霓虹招牌（平時顯示 `BAR`，冠軍結算切換為閃爍 `CHAMPION`）。 */
  private drawNeonSign(
    ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
    enableBloom: boolean,
  ): void {
    const isChampion = this.state.phase === 'champion';
    const text = isChampion ? 'CHAMPION' : 'BAR';
    const signX = width * 0.5;
    const signY = height * 0.145;

    // 正弦呼吸光暈 ＋ 偶發霓虹燈管閃爍故障（flicker）
    const breath = 0.78 + 0.22 * Math.sin(this.clockSec * (isChampion ? 6.2 : 2.1));
    let flickerMul = 1;
    if (this.flickerRemainingSec > 0) {
      flickerMul = Math.sin(this.clockSec * 95) > 0.15 ? 0.32 : 0.92;
    }
    const intensity = breath * flickerMul;

    const primaryColor = isChampion ? '#fbbf24' : '#ff3ea5';
    const innerColor = isChampion ? '#fef08a' : '#ffd1ec';
    const fontSize = isChampion
      ? Math.round(clamp(width * 0.072, 22, 34))
      : Math.round(clamp(width * 0.092, 28, 42));

    ctx.save();
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = `900 ${fontSize}px "Noto Sans TC", "Segoe UI", system-ui, sans-serif`;

    // 外框霓虹燈管框
    const boxW = isChampion ? Math.min(width * 0.72, 270) : Math.min(width * 0.36, 138);
    const boxH = fontSize * 1.48;
    ctx.strokeStyle = hexToRgba(primaryColor, 0.45 * intensity);
    ctx.lineWidth = 2;
    if (enableBloom) {
      ctx.shadowColor = primaryColor;
      ctx.shadowBlur = 18 * intensity;
    }
    ctx.beginPath();
    ctx.roundRect(signX - boxW / 2, signY - boxH / 2, boxW, boxH, 10);
    ctx.stroke();

    // 霓虹文字外暈與燈管核心
    ctx.fillStyle = hexToRgba(primaryColor, 0.92 * intensity);
    if (enableBloom) {
      ctx.shadowColor = primaryColor;
      ctx.shadowBlur = (isChampion ? 28 : 22) * intensity;
    }
    ctx.fillText(text, signX, signY + 1);

    ctx.shadowBlur = enableBloom ? 6 * intensity : 0;
    ctx.fillStyle = hexToRgba(innerColor, 0.95 * intensity);
    ctx.fillText(text, signX, signY + 1);
    ctx.restore();
  }

  /** 圖層 4：空氣感漂浮微塵與夜店霧氣粒子。 */
  private drawDustHaze(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    ctx.save();
    for (const p of this.particles.dust) {
      const shimmer = 0.65 + 0.35 * Math.sin(p.phase);
      ctx.fillStyle = hexToRgba(p.color, p.alpha * shimmer);
      ctx.beginPath();
      ctx.arc(p.x * width, p.y * height, p.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 圖層 5 & 6：深色亮面透視吧台、水痕高光、倒影底光與青色霓虹燈條。 */
  private drawBarCountertop(
    ctx: CanvasRenderingContext2D,
    geom: BarGeometry,
    beatPulse: number,
    enableBloom: boolean,
  ): void {
    const { centerX, nearY, farY, nearHalfW, farHalfW, width } = geom;

    // 吧台暗面梯形主體
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(centerX - farHalfW, farY);
    ctx.lineTo(centerX + farHalfW, farY);
    ctx.lineTo(centerX + nearHalfW, nearY + 26);
    ctx.lineTo(centerX - nearHalfW, nearY + 26);
    ctx.closePath();

    const surfaceGrad = ctx.createLinearGradient(0, farY, 0, nearY + 26);
    surfaceGrad.addColorStop(0, '#0b0916');
    surfaceGrad.addColorStop(0.35, '#130f24');
    surfaceGrad.addColorStop(0.75, '#1a1430');
    surfaceGrad.addColorStop(1, '#100c1e');
    ctx.fillStyle = surfaceGrad;
    ctx.fill();

    // 裁剪於檯面內繪製亮面高光、遠方招牌倒影與水痕
    ctx.save();
    ctx.clip();

    // 亮面反光直向高光帶
    const sheen = ctx.createLinearGradient(centerX - nearHalfW, 0, centerX + nearHalfW, 0);
    sheen.addColorStop(0, 'rgba(34, 211, 238, 0.08)');
    sheen.addColorStop(0.24, 'rgba(255, 255, 255, 0.02)');
    sheen.addColorStop(0.5, 'rgba(251, 113, 133, 0.06)');
    sheen.addColorStop(0.76, 'rgba(255, 255, 255, 0.025)');
    sheen.addColorStop(1, 'rgba(34, 211, 238, 0.08)');
    ctx.fillStyle = sheen;
    ctx.fillRect(centerX - nearHalfW, farY, nearHalfW * 2, nearY - farY + 30);

    // 遠方 BAR 招牌在亮面吧台上的模糊倒影光斑
    const signRefl = ctx.createRadialGradient(
      centerX,
      farY + (nearY - farY) * 0.16,
      6,
      centerX,
      farY + (nearY - farY) * 0.16,
      farHalfW * 1.15,
    );
    const reflColor = this.state.phase === 'champion' ? '251, 191, 36' : '255, 62, 165';
    signRefl.addColorStop(0, `rgba(${reflColor}, ${(0.12 + beatPulse * 0.06).toFixed(3)})`);
    signRefl.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = signRefl;
    ctx.fillRect(centerX - nearHalfW, farY, nearHalfW * 2, (nearY - farY) * 0.45);

    // 細微吧台水痕與杯環印記
    const waterMarks = [
      { pos: 0.28, lane: -0.45, rx: 14, ry: 6 },
      { pos: 0.46, lane: 0.52, rx: 11, ry: 5 },
      { pos: 0.71, lane: -0.35, rx: 9, ry: 4 },
      { pos: 0.84, lane: 0.4, rx: 8, ry: 3.5 },
    ];
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.075)';
    ctx.lineWidth = 1.1;
    for (const mark of waterMarks) {
      const mp = this.barToScreen(mark.pos, mark.lane, geom);
      ctx.beginPath();
      ctx.ellipse(mp.x, mp.y, mark.rx * mp.scale, mark.ry * mp.scale, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // 距離輔助微光刻度線（25% / 50% / 75%）與起點線
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.05)';
    ctx.lineWidth = 1;
    for (const tick of [0.25, 0.5, 0.75]) {
      const tp = this.barToScreen(tick, 0, geom);
      ctx.beginPath();
      ctx.moveTo(centerX - tp.halfWidth * 0.88, tp.y);
      ctx.lineTo(centerX + tp.halfWidth * 0.88, tp.y);
      ctx.stroke();
    }

    // 吧台遠端危險掉落邊界紅粉警示微光
    const dangerGrad = ctx.createLinearGradient(0, farY, 0, farY + 26);
    dangerGrad.addColorStop(0, 'rgba(255, 59, 92, 0.24)');
    dangerGrad.addColorStop(1, 'rgba(255, 59, 92, 0)');
    ctx.fillStyle = dangerGrad;
    ctx.fillRect(centerX - farHalfW, farY, farHalfW * 2, 26);

    ctx.restore();

    // 吧台左右側青色霓虹邊條
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.75)';
    ctx.lineWidth = 2.2;
    if (enableBloom) {
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 14;
    }
    ctx.beginPath();
    ctx.moveTo(centerX - farHalfW, farY);
    ctx.lineTo(centerX - nearHalfW, nearY + 26);
    ctx.moveTo(centerX + farHalfW, farY);
    ctx.lineTo(centerX + nearHalfW, nearY + 26);
    ctx.stroke();

    // 吧台遠端邊緣細光條
    ctx.strokeStyle = 'rgba(251, 113, 133, 0.65)';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(centerX - farHalfW, farY);
    ctx.lineTo(centerX + farHalfW, farY);
    ctx.stroke();

    // 吧台前緣青色霓虹燈條（向畫面左右兩側延伸至畫面外，帶 Bloom 溢出感）
    const frontStripY = nearY + 12;
    ctx.save();
    if (enableBloom) {
      ctx.shadowColor = '#22d3ee';
      ctx.shadowBlur = 24;
    }
    ctx.strokeStyle = 'rgba(34, 211, 238, 0.88)';
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(-40, frontStripY);
    ctx.lineTo(width + 40, frontStripY);
    ctx.stroke();

    // 燈條亮白青內芯
    ctx.shadowBlur = enableBloom ? 8 : 0;
    ctx.strokeStyle = '#a5f3fc';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.moveTo(-40, frontStripY);
    ctx.lineTo(width + 40, frontStripY);
    ctx.stroke();
    ctx.restore();

    ctx.restore();
  }

  /** 圖層 5b：滑行後留在亮面吧台上的淡出濕痕軌跡。 */
  private drawWetTrails(ctx: CanvasRenderingContext2D, geom: BarGeometry): void {
    if (this.particles.wetTrails.length === 0) {
      return;
    }
    ctx.save();
    for (const seg of this.particles.wetTrails) {
      const alpha = clamp(seg.life / seg.maxLife, 0, 1) * 0.24;
      const pt = this.barToScreen(seg.barPos, seg.laneOffset, geom);
      ctx.fillStyle = hexToRgba(seg.color, alpha);
      ctx.beginPath();
      ctx.ellipse(
        pt.x,
        pt.y + 2,
        12 * pt.scale * seg.widthFactor,
        5 * pt.scale,
        0,
        0,
        Math.PI * 2,
      );
      ctx.fill();
    }
    ctx.restore();
  }

  /** 計算所有移動中酒瓶與目標杯墊的最短距離，用於酒瓶接近時增強杯墊光暈。 */
  private computeCoasterProximityBoost(targetDistance: number): number {
    let minGap = 1;
    if (this.state.phase === 'resolving' || this.state.phase === 'round_end') {
      for (const tracker of this.replayTrackers) {
        const sample = sampleSlideAtTime(tracker.sim, this.replayElapsedSec);
        if (!sample.hasFallen) {
          minGap = Math.min(minGap, Math.abs(sample.position - targetDistance));
        }
      }
    } else if (this.state.phase === 'pushing' && this.localPreviewSim) {
      const sample = sampleSlideAtTime(this.localPreviewSim, this.localPreviewElapsedSec);
      if (!sample.hasFallen) {
        minGap = Math.min(minGap, Math.abs(sample.position - targetDistance));
      }
    }
    return clamp(1 - minGap / 0.22, 0, 1);
  }

  /** 圖層 7：目標杯墊（粉紅霓虹外環＋白色中心點＋中心微光十字準星＋呼吸／接近增強光暈）。 */
  private drawTargetCoaster(
    ctx: CanvasRenderingContext2D,
    geom: BarGeometry,
    targetDistance: number,
    proximityBoost: number,
    enableBloom: boolean,
  ): void {
    const pt = this.barToScreen(targetDistance, 0, geom);
    const rx = 38 * pt.scale;
    const ry = 17 * pt.scale;
    const breath = 0.72 + 0.28 * Math.sin(this.clockSec * 3.1);
    const glowStrength = clamp(breath + proximityBoost * 0.65, 0.5, 1.5);

    ctx.save();

    // 底部漫射粉紅暈光
    const floorGlow = ctx.createRadialGradient(pt.x, pt.y, 4, pt.x, pt.y, rx * 1.9);
    floorGlow.addColorStop(0, `rgba(255, 46, 147, ${(0.24 * glowStrength).toFixed(3)})`);
    floorGlow.addColorStop(0.55, `rgba(251, 113, 133, ${(0.1 * glowStrength).toFixed(3)})`);
    floorGlow.addColorStop(1, 'rgba(251, 113, 133, 0)');
    ctx.fillStyle = floorGlow;
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y, rx * 1.9, ry * 2.1, 0, 0, Math.PI * 2);
    ctx.fill();

    // 杯墊外環（霓虹粉紅）
    if (enableBloom) {
      ctx.shadowColor = '#ff2e93';
      ctx.shadowBlur = (16 + proximityBoost * 16) * glowStrength;
    }
    ctx.strokeStyle = proximityBoost > 0.45 ? '#fda4af' : '#ff2e93';
    ctx.lineWidth = 3.2 * pt.scale + proximityBoost * 1.2;
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y, rx, ry, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 內環 Perfect 區域參考微圈
    ctx.shadowBlur = enableBloom ? 8 : 0;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.35 + proximityBoost * 0.35).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y, rx * 0.44, ry * 0.44, 0, 0, Math.PI * 2);
    ctx.stroke();

    // 中心微光十字準星
    const crossX = rx * 0.68;
    const crossY = ry * 0.68;
    ctx.strokeStyle = `rgba(255, 255, 255, ${(0.45 + proximityBoost * 0.35).toFixed(3)})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(pt.x - crossX, pt.y);
    ctx.lineTo(pt.x + crossX, pt.y);
    ctx.moveTo(pt.x, pt.y - crossY);
    ctx.lineTo(pt.x, pt.y + crossY);
    ctx.stroke();

    // 白色中心圓點
    ctx.fillStyle = '#ffffff';
    if (enableBloom) {
      ctx.shadowColor = '#ffffff';
      ctx.shadowBlur = 10;
    }
    ctx.beginPath();
    ctx.ellipse(pt.x, pt.y, 4.2 * pt.scale, 2.4 * pt.scale, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.restore();
  }

  /** 圖層 8：停點標記（玩家代表色光點＋動畫虛線量測線＋距離標籤）。 */
  private drawStopPointMarkers(
    ctx: CanvasRenderingContext2D,
    geom: BarGeometry,
    targetDistance: number,
  ): void {
    const coasterPt = this.barToScreen(targetDistance, 0, geom);
    const dashProgress = this.measureDashProgress;

    ctx.save();
    for (const tracker of this.replayTrackers) {
      if (tracker.sim.fellOff) {
        continue;
      }
      const stopPt = this.barToScreen(tracker.sim.stopPosition, tracker.laneOffset, geom);
      const endX = stopPt.x + (coasterPt.x - stopPt.x) * dashProgress;
      const endY = stopPt.y + (coasterPt.y - stopPt.y) * dashProgress;

      // 動畫延伸虛線連接停點與杯墊中心
      ctx.save();
      ctx.strokeStyle = hexToRgba(tracker.color, 0.85);
      ctx.lineWidth = 1.8;
      ctx.setLineDash([5, 4]);
      ctx.lineDashOffset = -this.clockSec * 18;
      ctx.beginPath();
      ctx.moveTo(stopPt.x, stopPt.y);
      ctx.lineTo(endX, endY);
      ctx.stroke();
      ctx.restore();

      // 停點玩家代表色光點
      ctx.fillStyle = tracker.color;
      ctx.beginPath();
      ctx.arc(stopPt.x, stopPt.y, 4.5 * stopPt.scale, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.2;
      ctx.stroke();

      // 距離標籤膠囊
      if (dashProgress > 0.45) {
        const labelAlpha = clamp((dashProgress - 0.45) / 0.55, 0, 1);
        const distText = tracker.sim.isPerfect
          ? `${tracker.nickname} · Perfect`
          : `${tracker.nickname} · ${formatRelativeDistanceCm(tracker.sim.distanceToTarget)}`;
        ctx.save();
        ctx.globalAlpha = labelAlpha;
        ctx.font = '700 11px "Noto Sans TC", system-ui, sans-serif';
        const textW = ctx.measureText(distText).width;
        const pillW = textW + 14;
        const pillH = 20;
        const midX = (stopPt.x + coasterPt.x) * 0.5;
        const pillX = clamp(midX - pillW / 2, 10, geom.width - pillW - 10);
        const pillY = stopPt.y + 10;

        ctx.fillStyle = 'rgba(10, 8, 20, 0.86)';
        ctx.strokeStyle = hexToRgba(tracker.color, 0.8);
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.roundRect(pillX, pillY, pillW, pillH, 999);
        ctx.fill();
        ctx.stroke();

        ctx.fillStyle = tracker.sim.isPerfect ? '#fde047' : '#f5f3ff';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(distText, pillX + pillW / 2, pillY + pillH / 2 + 0.5);
        ctx.restore();
      }
    }
    ctx.restore();
  }

  /** 推瓶拖曳時的瞄準微光與力道方向導引。 */
  private drawAimGuide(ctx: CanvasRenderingContext2D, geom: BarGeometry): void {
    const startPt = this.barToScreen(BOTTLE_START_POS, 0, geom);
    const localPlayer = this.state.players.find((p) => p.id === this.state.localPlayerId);
    const color = localPlayer?.color ?? '#22d3ee';
    const power = clamp(this.drag.upwardRatio * 2.2, 0, 1);
    if (power <= 0.03) {
      return;
    }

    const previewEndPos = BOTTLE_START_POS + power * 0.34;
    const endPt = this.barToScreen(previewEndPos, this.drag.dxRatio * 0.25, geom);

    ctx.save();
    const grad = ctx.createLinearGradient(startPt.x, startPt.y, endPt.x, endPt.y);
    grad.addColorStop(0, hexToRgba(color, 0.65));
    grad.addColorStop(1, hexToRgba(color, 0));
    ctx.strokeStyle = grad;
    ctx.lineWidth = 3 + power * 3;
    ctx.lineCap = 'round';
    ctx.setLineDash([7, 7]);
    ctx.lineDashOffset = -this.clockSec * 55;
    ctx.beginPath();
    ctx.moveTo(startPt.x, startPt.y - 8);
    ctx.lineTo(endPt.x, endPt.y);
    ctx.stroke();
    ctx.restore();
  }

  /** 圖層 9：繪製所有場上玻璃酒瓶（支援待機、本地預演與全體同步滑行回放）。 */
  private drawBottles(
    ctx: CanvasRenderingContext2D,
    geom: BarGeometry,
    enableReflections: boolean,
    enableBloom: boolean,
  ): void {
    interface BottleDrawJob {
      readonly position: number;
      readonly laneOffset: number;
      readonly color: string;
      readonly velocity: number;
      readonly acceleration: number;
      readonly elapsedSinceStop: number;
      readonly hasFallen: boolean;
      readonly fallProgress: number;
      readonly dragGlow: number;
      readonly label: string;
    }

    const jobs: BottleDrawJob[] = [];

    if (
      (this.state.phase === 'resolving' || this.state.phase === 'round_end') &&
      this.replayTrackers.length > 0
    ) {
      for (const tracker of this.replayTrackers) {
        const sample = sampleSlideAtTime(tracker.sim, this.replayElapsedSec);
        // 碎杯完成後不再繪製瓶身
        if (sample.hasFallen && sample.fallProgress >= 0.78) {
          continue;
        }
        const elapsedSinceStop =
          sample.isStopped && tracker.stopTimestampSec !== null
            ? Math.max(0, this.replayElapsedSec - tracker.stopTimestampSec)
            : 0;
        jobs.push({
          position: sample.position,
          laneOffset: tracker.laneOffset,
          color: tracker.color,
          velocity: sample.velocity,
          acceleration: sample.acceleration,
          elapsedSinceStop,
          hasFallen: sample.hasFallen,
          fallProgress: sample.fallProgress,
          dragGlow: 0,
          label: tracker.nickname,
        });
      }
    } else if (this.state.phase === 'pushing' && this.localPreviewSim) {
      const sample = sampleSlideAtTime(this.localPreviewSim, this.localPreviewElapsedSec);
      const localPlayer = this.state.players.find((p) => p.id === this.state.localPlayerId);
      if (!(sample.hasFallen && sample.fallProgress >= 0.78)) {
        jobs.push({
          position: sample.position,
          laneOffset: 0,
          color: localPlayer?.color ?? '#22d3ee',
          velocity: sample.velocity,
          acceleration: sample.acceleration,
          elapsedSinceStop: sample.isStopped
            ? Math.max(0, this.localPreviewElapsedSec - this.localPreviewSim.travelTimeSec)
            : 0,
          hasFallen: sample.hasFallen,
          fallProgress: sample.fallProgress,
          dragGlow: 0,
          label: localPlayer?.nickname ?? '你',
        });
      }
    } else {
      // 大廳、等待室、回合進場、準備推瓶：顯示本機玩家待推酒瓶
      const localPlayer =
        this.state.players.find((p) => p.id === this.state.localPlayerId) ?? this.state.players[0];
      const dragPullPos =
        this.state.phase === 'pushing' && this.state.canPush && this.drag.active
          ? BOTTLE_START_POS + clamp(this.drag.upwardRatio * 0.08, 0, 0.05)
          : BOTTLE_START_POS;
      jobs.push({
        position: dragPullPos,
        laneOffset: this.drag.active ? clamp(this.drag.dxRatio * 0.14, -0.15, 0.15) : 0,
        color: localPlayer?.color ?? '#22d3ee',
        velocity: 0,
        acceleration: this.drag.active ? this.drag.upwardRatio * 0.55 : 0,
        elapsedSinceStop: 10,
        hasFallen: false,
        fallProgress: 0,
        dragGlow: this.state.canPush ? (this.drag.active ? 1 : 0.45) : 0.15,
        label: localPlayer?.nickname ?? '',
      });
    }

    // 依透視遠近排序（越遠先畫，近景覆蓋遠景）
    jobs.sort((a, b) => b.position - a.position);

    for (const job of jobs) {
      const pt = this.barToScreen(job.position, job.laneOffset, geom);
      this.drawSingleGlassBottle(ctx, pt.x, pt.y, pt.scale, job, enableReflections, enableBloom);
    }
  }

  /** 繪製單支高細節玻璃酒瓶（霓虹描邊、內部慣性酒液、速度搖晃、吧台倒影與掉落傾倒）。 */
  private drawSingleGlassBottle(
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    scale: number,
    job: {
      readonly color: string;
      readonly velocity: number;
      readonly acceleration: number;
      readonly elapsedSinceStop: number;
      readonly hasFallen: boolean;
      readonly fallProgress: number;
      readonly dragGlow: number;
    },
    enableReflections: boolean,
    enableBloom: boolean,
  ): void {
    const bw = 34 * scale;
    const bh = 86 * scale;
    const liquid = computeLiquidTilt(job.acceleration, job.velocity, job.elapsedSinceStop);

    // 滑行時的細微搖晃與微旋（隨速度變化）
    const speedRatio = clamp(job.velocity / BOTTLE_PUSH_CONFIG.maxInitialVelocity, 0, 1);
    const wobbleAngle =
      !this.state.reducedMotion && speedRatio > 0.02
        ? Math.sin(this.clockSec * (14 + speedRatio * 14)) * (0.045 * speedRatio)
        : 0;

    // 越過吧台遠端邊界後的傾倒與墜落變形
    let fallOffsetY = 0;
    let fallTilt = 0;
    let fallScale = 1;
    let fallAlpha = 1;
    if (job.hasFallen) {
      const fp = clamp(job.fallProgress, 0, 1);
      fallOffsetY = fp * fp * 54 * scale - Math.sin(fp * Math.PI) * 14 * scale;
      fallTilt = fp * 1.42;
      fallScale = 1 - fp * 0.28;
      fallAlpha = clamp(1 - Math.max(0, (fp - 0.55) / 0.25), 0, 1);
    }

    // 1. 吧台亮面上的模糊酒瓶倒影
    if (enableReflections && !job.hasFallen) {
      ctx.save();
      ctx.translate(x, y + 6 * scale);
      ctx.scale(1, -0.42);
      ctx.globalAlpha = 0.22;
      this.traceBottlePath(ctx, bw, bh);
      const refGrad = ctx.createLinearGradient(0, -bh, 0, 0);
      refGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
      refGrad.addColorStop(1, hexToRgba(job.color, 0.72));
      ctx.fillStyle = refGrad;
      ctx.fill();
      ctx.restore();
    }

    // 2. 瓶底霓虹接觸陰影與待推呼吸圈
    if (!job.hasFallen) {
      ctx.save();
      const shadowAlpha = 0.35 + job.dragGlow * 0.25;
      ctx.fillStyle = hexToRgba(job.color, shadowAlpha);
      ctx.beginPath();
      ctx.ellipse(x, y + 3 * scale, bw * 0.62, 6.5 * scale, 0, 0, Math.PI * 2);
      ctx.fill();

      // 可推瓶時在瓶底顯示柔和霓虹引導環
      if (job.dragGlow > 0.3) {
        const pulse = 0.7 + 0.3 * Math.sin(this.clockSec * 3.8);
        ctx.strokeStyle = hexToRgba(job.color, 0.45 * pulse * job.dragGlow);
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.ellipse(
          x,
          y + 3 * scale,
          bw * (0.85 + pulse * 0.16),
          9 * scale * (0.9 + pulse * 0.12),
          0,
          0,
          Math.PI * 2,
        );
        ctx.stroke();
      }
      ctx.restore();
    }

    // 3. 酒瓶本體
    ctx.save();
    ctx.globalAlpha = fallAlpha;
    ctx.translate(x, y + fallOffsetY);
    ctx.rotate(wobbleAngle + fallTilt);
    ctx.scale(fallScale, fallScale);

    // 內部裁剪繪製半透明玻璃與晃動酒液
    ctx.save();
    this.traceBottlePath(ctx, bw, bh);
    ctx.clip();

    // 玻璃瓶體微透底色
    const glassBg = ctx.createLinearGradient(-bw / 2, -bh, bw / 2, 0);
    glassBg.addColorStop(0, 'rgba(255, 255, 255, 0.16)');
    glassBg.addColorStop(0.35, hexToRgba(job.color, 0.14));
    glassBg.addColorStop(0.75, 'rgba(12, 10, 26, 0.45)');
    glassBg.addColorStop(1, hexToRgba(job.color, 0.22));
    ctx.fillStyle = glassBg;
    ctx.fillRect(-bw, -bh - 6, bw * 2, bh + 12);

    // 瓶內酒液（依慣性傾斜角與波紋振幅動態變形）
    const liquidLevelY = -bh * 0.44;
    const tiltSlope = Math.tan(liquid.angleRad) * bw * 0.55;
    const wave =
      Math.sin(this.clockSec * 11.5) * liquid.waveAmplitude * 4.5 * scale;

    const liqGrad = ctx.createLinearGradient(0, liquidLevelY - 10, 0, 0);
    liqGrad.addColorStop(0, hexToRgba(job.color, 0.82));
    liqGrad.addColorStop(0.55, hexToRgba(job.color, 0.56));
    liqGrad.addColorStop(1, 'rgba(16, 12, 34, 0.78)');

    ctx.fillStyle = liqGrad;
    ctx.beginPath();
    ctx.moveTo(-bw, 4);
    ctx.lineTo(-bw, liquidLevelY - tiltSlope);
    ctx.quadraticCurveTo(
      -bw * 0.25,
      liquidLevelY - tiltSlope * 0.4 - wave,
      0,
      liquidLevelY + wave * 0.5,
    );
    ctx.quadraticCurveTo(
      bw * 0.25,
      liquidLevelY + tiltSlope * 0.4 + wave,
      bw,
      liquidLevelY + tiltSlope,
    );
    ctx.lineTo(bw, 4);
    ctx.closePath();
    ctx.fill();

    // 液面高光反光線
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.62)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(-bw * 0.46, liquidLevelY - tiltSlope * 0.48);
    ctx.quadraticCurveTo(0, liquidLevelY + wave * 0.55, bw * 0.46, liquidLevelY + tiltSlope * 0.48);
    ctx.stroke();

    // 左側玻璃反光條
    ctx.fillStyle = 'rgba(255, 255, 255, 0.26)';
    ctx.beginPath();
    ctx.roundRect(-bw * 0.34, -bh * 0.58, bw * 0.12, bh * 0.48, 3);
    ctx.fill();

    // 簡潔霓虹酒標貼紙感
    ctx.fillStyle = 'rgba(8, 7, 18, 0.55)';
    ctx.strokeStyle = hexToRgba(job.color, 0.5);
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-bw * 0.34, -bh * 0.42, bw * 0.68, bh * 0.22, 3);
    ctx.fill();
    ctx.stroke();

    ctx.restore();

    // 玻璃瓶身霓虹描邊（依玩家代表色）
    if (enableBloom) {
      ctx.shadowColor = job.color;
      ctx.shadowBlur = 12 + job.dragGlow * 8;
    }
    ctx.strokeStyle = job.color;
    ctx.lineWidth = 2.1 * Math.max(0.75, scale);
    this.traceBottlePath(ctx, bw, bh);
    ctx.stroke();

    // 瓶口金屬封環高光
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.moveTo(-bw * 0.16, -bh * 0.94);
    ctx.lineTo(bw * 0.16, -bh * 0.94);
    ctx.stroke();

    ctx.restore();
  }

  /** 描繪標準長頸玻璃酒瓶輪廓路徑（原點於瓶底中心，向上延伸至 -bh）。 */
  private traceBottlePath(ctx: CanvasRenderingContext2D, bw: number, bh: number): void {
    const halfBody = bw * 0.5;
    const halfNeck = bw * 0.17;
    const shoulderBottomY = -bh * 0.56;
    const neckBottomY = -bh * 0.72;
    const topY = -bh;

    ctx.beginPath();
    ctx.moveTo(-halfBody + 4, 0);
    ctx.lineTo(halfBody - 4, 0);
    ctx.quadraticCurveTo(halfBody, 0, halfBody, -5);
    ctx.lineTo(halfBody, shoulderBottomY);
    ctx.bezierCurveTo(halfBody, neckBottomY + 4, halfNeck, shoulderBottomY - 4, halfNeck, neckBottomY);
    ctx.lineTo(halfNeck, topY + 3);
    ctx.quadraticCurveTo(halfNeck, topY, halfNeck - 2, topY);
    ctx.lineTo(-halfNeck + 2, topY);
    ctx.quadraticCurveTo(-halfNeck, topY, -halfNeck, topY + 3);
    ctx.lineTo(-halfNeck, neckBottomY);
    ctx.bezierCurveTo(-halfNeck, shoulderBottomY - 4, -halfBody, neckBottomY + 4, -halfBody, shoulderBottomY);
    ctx.lineTo(-halfBody, -5);
    ctx.quadraticCurveTo(-halfBody, 0, -halfBody + 4, 0);
    ctx.closePath();
  }

  /** 繪製擴散漣漪與衝擊波光環。 */
  private drawRipples(ctx: CanvasRenderingContext2D): void {
    if (this.particles.ripples.length === 0) return;
    ctx.save();
    for (const r of this.particles.ripples) {
      const alpha = clamp(r.life / r.maxLife, 0, 1);
      ctx.strokeStyle = hexToRgba(r.color, alpha * 0.85);
      ctx.lineWidth = r.lineWidth * alpha;
      ctx.beginPath();
      ctx.ellipse(r.x, r.y, r.radius, r.radius * r.perspectiveY, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 繪製瓶底摩擦火花與拖尾光絲。 */
  private drawSparks(ctx: CanvasRenderingContext2D): void {
    if (this.particles.sparks.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (const p of this.particles.sparks) {
      const alpha = clamp(p.life / p.maxLife, 0, 1);
      ctx.strokeStyle = hexToRgba(p.color, alpha * 0.92);
      ctx.lineWidth = 2 * alpha;
      ctx.beginPath();
      ctx.moveTo(p.x, p.y);
      ctx.lineTo(p.x - p.vx * 0.035, p.y - p.length * alpha);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 繪製瓶口酒液飛濺液滴。 */
  private drawSplashes(ctx: CanvasRenderingContext2D): void {
    if (this.particles.splashes.length === 0) return;
    ctx.save();
    for (const s of this.particles.splashes) {
      const alpha = clamp(s.life / s.maxLife, 0, 1);
      ctx.fillStyle = hexToRgba(s.color, alpha * 0.88);
      ctx.beginPath();
      ctx.arc(s.x, s.y, s.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  /** 繪製掉落碎杯的玻璃碎片與霓虹碎光。 */
  private drawShards(ctx: CanvasRenderingContext2D): void {
    if (this.particles.shards.length === 0) return;
    ctx.save();
    for (const sh of this.particles.shards) {
      const alpha = clamp(sh.life / sh.maxLife, 0, 1);
      ctx.save();
      ctx.translate(sh.x, sh.y);
      ctx.rotate(sh.angle);
      ctx.fillStyle = hexToRgba(sh.color, alpha * (sh.isNeonFlash ? 0.95 : 0.72));
      ctx.beginPath();
      ctx.moveTo(0, -sh.size);
      ctx.lineTo(sh.size * 0.75, sh.size * 0.45);
      ctx.lineTo(-sh.size * 0.6, sh.size * 0.75);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }
    ctx.restore();
  }

  /** 繪製 Perfect 命中的沖天霓虹光柱。 */
  private drawPerfectBeams(ctx: CanvasRenderingContext2D, height: number): void {
    if (this.particles.perfectBeams.length === 0) return;
    ctx.save();
    for (const beam of this.particles.perfectBeams) {
      const t = clamp(beam.life / beam.maxLife, 0, 1);
      const beamW = 46 * (0.4 + 0.6 * t);
      const grad = ctx.createLinearGradient(beam.x - beamW, 0, beam.x + beamW, 0);
      grad.addColorStop(0, 'rgba(255, 46, 147, 0)');
      grad.addColorStop(0.35, hexToRgba(beam.color, 0.35 * t));
      grad.addColorStop(0.5, `rgba(255, 255, 255, ${(0.82 * t).toFixed(3)})`);
      grad.addColorStop(0.65, hexToRgba('#fb7185', 0.35 * t));
      grad.addColorStop(1, 'rgba(255, 46, 147, 0)');

      ctx.fillStyle = grad;
      ctx.fillRect(beam.x - beamW, -height * 0.2, beamW * 2, beam.y + height * 0.22);
    }
    ctx.restore();
  }

  /** 繪製推瓶時畫面兩側的速度線。 */
  private drawSpeedLines(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    if (this.particles.speedLines.length === 0) return;
    ctx.save();
    ctx.lineCap = 'round';
    for (const sl of this.particles.speedLines) {
      const alpha = clamp(sl.life / sl.maxLife, 0, 1) * 0.45;
      ctx.strokeStyle = hexToRgba(sl.color, alpha);
      ctx.lineWidth = 1.6;
      const sx = sl.x * width;
      const sy = sl.y * height;
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(sx, sy + sl.length);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 繪製 Perfect 炸裂與冠軍彩帶星光雨。 */
  private drawConfetti(ctx: CanvasRenderingContext2D): void {
    if (this.particles.confetti.length === 0) return;
    ctx.save();
    for (const c of this.particles.confetti) {
      const alpha = clamp(c.life / Math.min(c.maxLife, 0.8), 0, 1);
      ctx.save();
      ctx.translate(c.x, c.y);
      ctx.rotate(c.angle);
      ctx.fillStyle = hexToRgba(c.color, alpha * 0.92);
      if (c.isStar) {
        ctx.beginPath();
        const r = c.width * 0.65;
        ctx.moveTo(0, -r);
        ctx.lineTo(r * 0.32, -r * 0.32);
        ctx.lineTo(r, 0);
        ctx.lineTo(r * 0.32, r * 0.32);
        ctx.lineTo(0, r);
        ctx.lineTo(-r * 0.32, r * 0.32);
        ctx.lineTo(-r, 0);
        ctx.lineTo(-r * 0.32, -r * 0.32);
        ctx.closePath();
        ctx.fill();
      } else {
        ctx.fillRect(-c.width / 2, -c.height / 2, c.width, c.height);
      }
      ctx.restore();
    }
    ctx.restore();
  }

  /** 繪製 Perfect 命中或碎杯時的螢幕邊緣霓虹閃光。 */
  private drawEdgeFlash(ctx: CanvasRenderingContext2D, width: number, height: number): void {
    const alpha = this.particles.edgeFlashAlpha;
    if (alpha <= 0.01) return;

    ctx.save();
    const borderGrad = ctx.createRadialGradient(
      width * 0.5,
      height * 0.5,
      Math.min(width, height) * 0.32,
      width * 0.5,
      height * 0.5,
      Math.max(width, height) * 0.68,
    );
    borderGrad.addColorStop(0, 'rgba(0, 0, 0, 0)');
    borderGrad.addColorStop(1, hexToRgba(this.particles.edgeFlashColor, alpha * 0.72));
    ctx.fillStyle = borderGrad;
    ctx.fillRect(0, 0, width, height);
    ctx.restore();
  }
}

/** 將 #RRGGBB 色碼安全轉換為 rgba 字串。 */
function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '');
  if (clean.length !== 6) {
    return `rgba(34, 211, 238, ${alpha.toFixed(3)})`;
  }
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) {
    return `rgba(34, 211, 238, ${alpha.toFixed(3)})`;
  }
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}
