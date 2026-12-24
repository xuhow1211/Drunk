/**
 * 原生 Three.js 吹牛骰子 3D 舞台主控制器。
 *
 * 職責：
 * - 管理 `WebGLRenderer`（DPR 上限 1.5/2、ACESFilmic 色調映射、`ResizeObserver`、context lost/restored）
 * - 按需省電渲染迴圈（動畫/拖曳/最後 5 秒/勝利環繞跑 60fps；靜止降頻 ~20fps；分頁隱藏或捲出畫面立即暫停）
 * - 整合 M1 純數學模組（`seatLayout`、`dicePose`、`revealHighlight`、`cameraChoreography`）與 M2 `diceAudio`
 * - 驅動 5 態編排：`SHAKE_SLAM`、`PEEK_IDLE`/`PEEK_OPEN`、`BID_PULSE`、`REVEAL_ALL`、`GAME_OVER_ORBIT`
 * - 支援 `<React.StrictMode>` 雙重掛載安全釋放（`dispose()` 清除所有資源與監聽器）
 */
import {
  ACESFilmicToneMapping,
  Group,
  PerspectiveCamera,
  PointLight,
  Scene,
  Vector3,
  WebGLRenderer,
} from 'three';
import type { DiceAudioEngine } from '../../lib/games/diceAudio';
import {
  clampSafeDragOffset,
  dampCameraPose,
  getTargetCameraPose,
  resolveChoreographyState,
  type CameraPose,
  type DragOffset,
} from '../../lib/games/scene3d/cameraChoreography';
import {
  DEFAULT_CUP_INNER_RADIUS,
  DEFAULT_DIE_SIZE,
  layoutDiceInCup,
} from '../../lib/games/scene3d/dicePose';
import { analyzeReveal, type RevealAnalysis } from '../../lib/games/scene3d/revealHighlight';
import { computeSeatLayout, type SeatTransform } from '../../lib/games/scene3d/seatLayout';
import type {
  DiceSceneSnapshot,
  SceneChoreographyState,
} from '../../lib/games/scene3d/types';
import { getSeatColor } from '../../lib/games/seatColors';
import { createBarTable, type BarTableRig } from './meshes/createBarTable';
import {
  createDiceCupRig,
  createSharedCupGeometries,
  type DiceCupRig,
  type SharedCupGeometries,
} from './meshes/createDiceCup';
import {
  createDieShatterEffect,
  createSeatDiceGroup,
  createSharedDieGeometry,
  createSharedDieMaterials,
  type DieInstanceConfig,
  type DieShatterEffect,
  type SeatDiceGroup,
  type SharedDieMaterials,
} from './meshes/createDiceMesh';
import {
  createProceduralTextureBundle,
  type ProceduralTextureBundle,
} from './textures/proceduralTextures';

/** 開盅掃描計數回呼資料（驅動舞台上方即時跳字）。 */
export interface RevealScanProgress {
  readonly matchedSoFar: number;
  readonly totalMatched: number;
  readonly bidCount: number | null;
  readonly bidFace: number | null;
  readonly focusPlayerName?: string | null;
}

/** 控制器建構參數。 */
export interface DiceSceneControllerOptions {
  readonly container: HTMLElement;
  readonly canvas: HTMLCanvasElement;
  readonly audio: DiceAudioEngine;
  readonly onStateChange?: (state: SceneChoreographyState) => void;
  readonly onRevealScanUpdate?: (progress: RevealScanProgress | null) => void;
  readonly onWebglFallback: (reason: string) => void;
}

interface SeatEntity {
  readonly userId: string;
  readonly wrapper: Group;
  readonly cup: DiceCupRig;
  readonly diceGroup: SeatDiceGroup;
}

const SHAKE_TOTAL_SEC = 0.92;
const SHAKE_PHASE_SEC = 0.62;
const BID_PULSE_SEC = 0.78;
const REVEAL_DIM_END = 0.35;
const REVEAL_LIFT_END = 0.95;
/** 逐席特寫巡視起點（第一席提早 0.25s 開始移鏡，抬盅結束時正好到位）。 */
const REVEAL_TOUR_START = REVEAL_LIFT_END;
const REVEAL_TOUR_LEAD_SEC = 0.25;
/** 每席特寫停留時間（鏡頭約 0.3s 到位後留 ~0.6s 讀點數）。 */
const REVEAL_TOUR_PER_SEAT_SEC = 0.95;
/** 鏡頭抵達後才點亮該席命中高光，確保玩家看得到「亮起」瞬間。 */
const REVEAL_TOUR_HIGHLIGHT_DELAY_SEC = 0.3;
/** 巡視完成後特寫輸家席位的時間與裂解觸發點。 */
const REVEAL_LOSER_FOCUS_SEC = 1.4;
const REVEAL_LOSER_SHATTER_DELAY_SEC = 0.45;
/** 減少動態效果模式直接跳到時間軸終點（無巡視、無裂解延遲）。 */
const REVEAL_REDUCED_MOTION_ELAPSED = 999;
const REVEAL_STAGGER_SEC = 0.09;
const REVEAL_STAGGER_CAP_SEC = 0.54;
const IDLE_FRAME_INTERVAL_MS = 50; // ~20fps 輕微呼吸省電

/** 建立 3D 酒吧牌桌主控制器。 */
export class DiceSceneController {
  private readonly container: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly audio: DiceAudioEngine;
  private readonly onStateChange?: (state: SceneChoreographyState) => void;
  private readonly onRevealScanUpdate?: (progress: RevealScanProgress | null) => void;
  private readonly onWebglFallback: (reason: string) => void;

  private readonly renderer: WebGLRenderer;
  private readonly scene: Scene;
  private readonly camera: PerspectiveCamera;
  private readonly textures: ProceduralTextureBundle;
  private readonly barTable: BarTableRig;
  private readonly sharedCupGeos: SharedCupGeometries;
  private readonly sharedDieGeo: ReturnType<typeof createSharedDieGeometry>;
  private readonly sharedDieMaterials: SharedDieMaterials;
  private readonly shatterFx: DieShatterEffect;
  private readonly localPeekLight: PointLight;

  private readonly seats = new Map<string, SeatEntity>();
  private seatTransforms: SeatTransform[] = [];
  private snapshot: DiceSceneSnapshot | null = null;
  private currentRevealAnalysis: RevealAnalysis | null = null;

  private resizeObserver: ResizeObserver | null = null;
  private intersectionObserver: IntersectionObserver | null = null;
  private rafId: number | null = null;
  private lastFrameMs = 0;
  private lastIdleDrawMs = 0;
  private elapsedSec = 0;
  private aspect = 16 / 9;
  private isVisible = true;
  private isIntersecting = true;
  private disposed = false;
  private contextLost = false;
  private needsRender = true;

  // 動畫與事件追蹤狀態
  private lastShakeNonce = -1;
  private shakeTimerSec = -1;
  private slamPlayedForShake = false;

  private lastBidSeq = -1;
  private lastBidRoundNo = -1;
  private bidPulseTimerSec = -1;

  private lastRevealKey = '';
  private revealElapsedSec = 0;
  private revealCupLiftSoundPlayed = false;
  private revealShatterPlayed = false;
  private revealHitsPlayed = 0;
  private lastEmittedMatched = -1;
  private lastEmittedFocusName: string | null = null;
  /** 使用者於開盅期間手動拖曳後即停止自動巡視，改回自由總覽。 */
  private revealTourCancelled = false;
  /** 鏡頭阻尼或掀盅動畫尚未收斂，期間維持 60fps 更新。 */
  private cameraMoving = false;

  private victoryFanfarePlayed = false;
  private lastCountdownTickSec = -1;
  private lastCountdownRoundKey = '';

  private peekAmount = 0;
  private swipePeekAmount = 0;
  private wasPeekOpen = false;
  private dragOffset: DragOffset = { yawOffset: 0, pitchOffset: 0 };
  private orbitAngleRad = 0;

  private currentCameraPose: CameraPose;
  private lastChoreographyState: SceneChoreographyState = 'PEEK_IDLE';
  private readonly tmpVec = new Vector3();

  constructor(options: DiceSceneControllerOptions) {
    this.container = options.container;
    this.canvas = options.canvas;
    this.audio = options.audio;
    this.onStateChange = options.onStateChange;
    this.onRevealScanUpdate = options.onRevealScanUpdate;
    this.onWebglFallback = options.onWebglFallback;

    const renderer = new WebGLRenderer({
      canvas: this.canvas,
      antialias: true,
      alpha: true,
      powerPreference: 'default',
    });
    renderer.toneMapping = ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.1;
    renderer.setClearColor(0x000000, 0);
    this.renderer = renderer;

    const scene = new Scene();
    this.scene = scene;

    const camera = new PerspectiveCamera(44, 16 / 9, 0.1, 60);
    this.camera = camera;

    this.textures = createProceduralTextureBundle();

    this.barTable = createBarTable(this.textures);
    scene.add(this.barTable.group);

    this.sharedCupGeos = createSharedCupGeometries();
    this.sharedDieGeo = createSharedDieGeometry();
    this.sharedDieMaterials = createSharedDieMaterials(this.textures);

    this.shatterFx = createDieShatterEffect();
    scene.add(this.shatterFx.group);

    // 全場固定單一偷看補光（總 PointLight 數永遠固定為 3，避免著色器隨人數重編）
    this.localPeekLight = new PointLight('#fef3c7', 0, 3.2, 1.5);
    this.localPeekLight.position.set(0, 0.36, 1.9);
    scene.add(this.localPeekLight);

    this.currentCameraPose = getTargetCameraPose({
      state: 'PEEK_IDLE',
      aspect: this.aspect,
      peekAmount: 0,
      reducedMotion: false,
    });
    this.applyCameraPose(this.currentCameraPose);

    this.handleResize();
    this.bindEvents();
    this.startLoop();
  }

  /** 接收最新回合快照（單向同步，不觸發 React 重渲染循環）。 */
  updateSnapshot(next: DiceSceneSnapshot): void {
    if (this.disposed) return;
    const prev = this.snapshot;
    this.snapshot = next;

    // 1. 偵測新回合 shakeNonce 遞增 → 啟動 SHAKE_SLAM
    if (this.lastShakeNonce === -1) {
      this.lastShakeNonce = next.shakeNonce;
      if (next.shakeNonce > 0 && next.roundStatus === 'bidding' && !next.reveal) {
        this.triggerShakeSlam(next.reducedMotion);
      }
    } else if (next.shakeNonce > this.lastShakeNonce) {
      this.lastShakeNonce = next.shakeNonce;
      this.triggerShakeSlam(next.reducedMotion);
    }

    // 2. 偵測新喊牌 bidSeq 遞增 → 啟動 BID_PULSE + 飛行光球 + 波紋
    if (prev === null || next.roundNo !== this.lastBidRoundNo) {
      this.lastBidRoundNo = next.roundNo;
      this.lastBidSeq = next.bidSeq;
      if (next.roundNo !== prev?.roundNo) {
        this.swipePeekAmount = 0;
        this.dragOffset = { yawOffset: 0, pitchOffset: 0 };
      }
    } else if (next.bidSeq > this.lastBidSeq) {
      this.lastBidSeq = next.bidSeq;
      this.triggerBidPulse(next);
    }

    // 3. 偵測開盅事件
    const revealKey = next.reveal ? `${next.reveal.roundNo}:${next.reveal.note}` : '';
    if (revealKey && revealKey !== this.lastRevealKey) {
      this.lastRevealKey = revealKey;
      this.revealElapsedSec = next.reducedMotion ? REVEAL_REDUCED_MOTION_ELAPSED : 0;
      this.revealTourCancelled = false;
      this.revealCupLiftSoundPlayed = false;
      this.revealShatterPlayed = false;
      this.revealHitsPlayed = 0;
      this.lastEmittedMatched = -1;
      this.lastEmittedFocusName = null;
      this.dragOffset = { yawOffset: 0, pitchOffset: 0 };

      const challenger =
        next.reveal?.challengerSeat !== null && next.reveal?.challengerSeat !== undefined
          ? next.players.find((p) => p.seat === next.reveal!.challengerSeat)?.userId ?? null
          : null;
      this.currentRevealAnalysis = next.reveal
        ? analyzeReveal(
            next.reveal.entries,
            next.reveal.bidCount,
            next.reveal.bidFace,
            next.reveal.bidUser,
            challenger,
          )
        : null;
      if (next.reducedMotion && this.currentRevealAnalysis && next.reveal) {
        this.onRevealScanUpdate?.({
          matchedSoFar: this.currentRevealAnalysis.totalMatched,
          totalMatched: this.currentRevealAnalysis.totalMatched,
          bidCount: next.reveal.bidCount,
          bidFace: next.reveal.bidFace,
          focusPlayerName: null,
        });
      }
    } else if (!revealKey && this.lastRevealKey) {
      this.lastRevealKey = '';
      this.currentRevealAnalysis = null;
      this.lastEmittedMatched = -1;
      this.lastEmittedFocusName = null;
      this.onRevealScanUpdate?.(null);
    }

    // 4. 倒數最後 3 秒低鼓提示
    if (next.roundStatus === 'bidding' && next.deadlineAt && !next.reveal && !next.winnerUserId) {
      const secs = Math.max(0, Math.ceil((Date.parse(next.deadlineAt) - next.nowMs) / 1000));
      const roundKey = `${next.roundNo}:${next.bidSeq}`;
      if (roundKey !== this.lastCountdownRoundKey) {
        this.lastCountdownRoundKey = roundKey;
        this.lastCountdownTickSec = -1;
      }
      if (secs >= 1 && secs <= 3 && secs !== this.lastCountdownTickSec) {
        this.lastCountdownTickSec = secs;
        this.audio.playCountdownTick(secs, next.reducedMotion);
      }
    }

    // 5. 勝者結算音效（每局一次）
    if (next.winnerUserId && !this.victoryFanfarePlayed) {
      this.victoryFanfarePlayed = true;
      this.audio.playVictoryFanfare(next.reducedMotion);
    } else if (!next.winnerUserId) {
      this.victoryFanfarePlayed = false;
    }

    // 6. 重建 / 更新座位配置
    this.syncSeats(next);
    this.needsRender = true;
  }

  /** 設定手指上滑偷看進度（0～1）。 */
  setSwipePeekAmount(amount: number): void {
    const clamped = Number.isFinite(amount) ? Math.max(0, Math.min(1, amount)) : 0;
    if (Math.abs(clamped - this.swipePeekAmount) > 0.002) {
      this.swipePeekAmount = clamped;
      this.needsRender = true;
    }
  }

  /** 開盅檢視期手動拖曳相機偏移。 */
  addDragOffset(deltaYawRad: number, deltaPitchRad: number): void {
    if (this.snapshot?.reveal) {
      this.revealTourCancelled = true;
    }
    this.dragOffset = clampSafeDragOffset({
      yawOffset: this.dragOffset.yawOffset + deltaYawRad,
      pitchOffset: this.dragOffset.pitchOffset + deltaPitchRad,
    });
    this.needsRender = true;
  }

  /**
   * 開盅時間軸：抬盅 → 逐席特寫巡視（每席 0.95s）→ 特寫輸家裂解 → 回到可拖曳總覽。
   * `tourOrder` 為有骰子可看的席位索引（依 seatTransforms 順序，自己優先）。
   */
  private computeRevealTimeline(snap: DiceSceneSnapshot): {
    readonly tourOrder: readonly number[];
    readonly perSeatSec: number;
    readonly tourEnd: number;
    readonly loserIndex: number;
    readonly shatterTime: number;
    readonly end: number;
  } {
    const reveal = snap.reveal;
    const tourOrder: number[] = [];
    let loserIndex = -1;
    if (reveal) {
      const loserId = reveal.loserUserId ?? this.currentRevealAnalysis?.loserUserId ?? null;
      for (let i = 0; i < this.seatTransforms.length; i += 1) {
        const st = this.seatTransforms[i]!;
        const entry = reveal.entries.find((e) => e.user_id === st.userId);
        if (entry && entry.dice.length > 0) {
          tourOrder.push(i);
          if (st.userId === loserId) loserIndex = i;
        }
      }
    }
    const perSeatSec = tourOrder.length <= 4 ? REVEAL_TOUR_PER_SEAT_SEC : 0.78;
    const tourEnd = REVEAL_TOUR_START + tourOrder.length * perSeatSec;
    const shatterTime = tourEnd + REVEAL_LOSER_SHATTER_DELAY_SEC;
    const end = tourEnd + (loserIndex >= 0 ? REVEAL_LOSER_FOCUS_SEC : 0.2);
    return { tourOrder, perSeatSec, tourEnd, loserIndex, shatterTime, end };
  }

  /** 取得目前是否處於開盅可拖曳檢視狀態。 */
  canOrbitInspect(): boolean {
    if (!this.snapshot) return false;
    return Boolean(this.snapshot.reveal) || this.snapshot.roundStatus === 'await_ack';
  }

  private triggerShakeSlam(reducedMotion: boolean): void {
    if (reducedMotion) {
      this.shakeTimerSec = -1;
      this.slamPlayedForShake = true;
      this.audio.playSlam(true);
      return;
    }
    this.shakeTimerSec = 0;
    this.slamPlayedForShake = false;
    this.swipePeekAmount = 0;
    this.audio.playShake(false);
  }

  private triggerBidPulse(next: DiceSceneSnapshot): void {
    if (!next.reducedMotion) {
      this.bidPulseTimerSec = 0;
    }
    this.audio.playBidPulse(next.reducedMotion);
    const bidder = next.bidUser
      ? this.seatTransforms.find((s) => s.userId === next.bidUser)
      : undefined;
    if (bidder) {
      const color = getSeatColor(bidder.seat).hexNumber;
      this.barTable.triggerBidOrb(bidder.x, bidder.z, color);
      this.barTable.triggerShockwave(bidder.x, bidder.z, color, 1.3);
    }
  }

  private syncSeats(next: DiceSceneSnapshot): void {
    this.seatTransforms = computeSeatLayout(next.players, next.selfUserId);
    const activeIds = new Set(this.seatTransforms.map((s) => s.userId));

    // 移除已離場席位
    for (const [id, entity] of this.seats.entries()) {
      if (!activeIds.has(id)) {
        this.scene.remove(entity.wrapper);
        entity.cup.dispose();
        entity.diceGroup.dispose();
        this.seats.delete(id);
      }
    }

    // 新增或更新席位座標
    for (const st of this.seatTransforms) {
      let entity = this.seats.get(st.userId);
      if (!entity) {
        const wrapper = new Group();
        const cup = createDiceCupRig(st.seat, this.sharedCupGeos, this.textures);
        const diceGroup = createSeatDiceGroup(
          this.sharedDieGeo,
          this.sharedDieMaterials,
          this.textures,
          5,
        );
        cup.diceAnchor.add(diceGroup.group);
        wrapper.add(cup.root);
        this.scene.add(wrapper);
        entity = { userId: st.userId, wrapper, cup, diceGroup };
        this.seats.set(st.userId, entity);
      }
      entity.wrapper.position.set(st.x, 0, st.z);
      entity.wrapper.rotation.y = st.facingAngle;
    }
  }

  private bindEvents(): void {
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);

    if (typeof IntersectionObserver !== 'undefined') {
      this.intersectionObserver = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          this.isIntersecting = entry ? entry.isIntersecting : true;
          this.needsRender = true;
        },
        { threshold: 0.01 },
      );
      this.intersectionObserver.observe(this.container);
    }

    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    this.canvas.addEventListener('webglcontextlost', this.handleContextLost, false);
    this.canvas.addEventListener('webglcontextrestored', this.handleContextRestored, false);
  }

  private readonly handleVisibilityChange = (): void => {
    this.isVisible = document.visibilityState === 'visible';
    if (this.isVisible) {
      this.lastFrameMs = performance.now();
      this.needsRender = true;
    }
  };

  private readonly handleContextLost = (event: Event): void => {
    event.preventDefault();
    this.contextLost = true;
    this.onWebglFallback('WebGL 繪圖脈絡中斷，已自動切換為 2D 模式。');
  };

  private readonly handleContextRestored = (): void => {
    this.contextLost = false;
    this.needsRender = true;
  };

  private handleResize(): void {
    if (this.disposed) return;
    const width = Math.max(1, this.container.clientWidth || 320);
    const height = Math.max(1, this.container.clientHeight || 280);
    const isMobile = (typeof window !== 'undefined' ? window.innerWidth : width) < 768;
    const dprCap = isMobile ? 1.5 : 2;
    const dpr = Math.min(typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1, dprCap);

    this.aspect = width / height;
    this.camera.aspect = this.aspect;
    this.camera.updateProjectionMatrix();
    this.renderer.setPixelRatio(dpr);
    this.renderer.setSize(width, height, false);
    this.needsRender = true;
  }

  private startLoop(): void {
    this.lastFrameMs = performance.now();
    const tick = (nowMs: number) => {
      if (this.disposed) return;
      this.rafId = requestAnimationFrame(tick);

      if (this.contextLost || !this.isVisible || !this.isIntersecting) return;

      const snap = this.snapshot;
      if (!snap) return;

      const rawDt = (nowMs - this.lastFrameMs) / 1000;
      const dtSec = Math.max(0, Math.min(0.05, Number.isFinite(rawDt) ? rawDt : 0.016));
      this.lastFrameMs = nowMs;

      const secondsLeft =
        snap.roundStatus === 'bidding' && snap.deadlineAt
          ? Math.max(0, (Date.parse(snap.deadlineAt) - snap.nowMs) / 1000)
          : 0;

      const revealTimeline = snap.reveal ? this.computeRevealTimeline(snap) : null;
      const hasActiveMotion =
        this.shakeTimerSec >= 0 ||
        this.bidPulseTimerSec >= 0 ||
        this.cameraMoving ||
        Boolean(snap.reveal && revealTimeline && this.revealElapsedSec < revealTimeline.end + 1.0) ||
        Boolean(snap.winnerUserId && !snap.reducedMotion) ||
        (snap.roundStatus === 'bidding' && secondsLeft <= 5 && secondsLeft > 0) ||
        this.needsRender;

      if (!hasActiveMotion) {
        if (snap.reducedMotion) return;
        if (nowMs - this.lastIdleDrawMs < IDLE_FRAME_INTERVAL_MS) return;
      }

      this.lastIdleDrawMs = nowMs;
      this.needsRender = false;
      this.stepAndRender(snap, dtSec, secondsLeft);
    };
    this.rafId = requestAnimationFrame(tick);
  }

  private stepAndRender(snap: DiceSceneSnapshot, dtSec: number, secondsLeft: number): void {
    this.elapsedSec += dtSec;

    // --- 1. 更新 SHAKE_SLAM 動畫進度 ---
    let shakeIntensity = 0;
    let shakeElapsedAfterSlam: number | undefined;
    if (this.shakeTimerSec >= 0) {
      this.shakeTimerSec += dtSec;
      if (this.shakeTimerSec < SHAKE_PHASE_SEC) {
        shakeIntensity = Math.sin((this.shakeTimerSec / SHAKE_PHASE_SEC) * Math.PI);
      } else {
        if (!this.slamPlayedForShake) {
          this.slamPlayedForShake = true;
          this.audio.playSlam(snap.reducedMotion);
          this.barTable.triggerShockwave(0, 0, 0x22d3ee, 2.8);
          this.barTable.triggerShockwave(0, 0, 0xa855f7, 2.1);
        }
        shakeElapsedAfterSlam = this.shakeTimerSec - SHAKE_PHASE_SEC;
        if (this.shakeTimerSec >= SHAKE_TOTAL_SEC) {
          this.shakeTimerSec = -1;
        }
      }
    }

    // --- 2. 更新 BID_PULSE 動畫進度 ---
    let isBidPulsing = false;
    if (this.bidPulseTimerSec >= 0) {
      this.bidPulseTimerSec += dtSec;
      if (this.bidPulseTimerSec < BID_PULSE_SEC) {
        isBidPulsing = true;
      } else {
        this.bidPulseTimerSec = -1;
      }
    }

    // --- 3. 偷看程度平滑收斂（預設蓋緊，支援按住/上滑/常駐展開） ---
    const selfPlayer = snap.selfUserId
      ? snap.players.find((p) => p.userId === snap.selfUserId) ?? null
      : null;
    const selfEliminated = Boolean(selfPlayer?.eliminated);
    const targetPeek =
      selfEliminated || snap.reveal || snap.winnerUserId
        ? 0
        : snap.peekPinned
          ? 1
          : snap.peekHolding
            ? Math.max(0.96, this.swipePeekAmount)
            : this.swipePeekAmount;

    if (snap.reducedMotion) {
      this.peekAmount = targetPeek;
    } else {
      const peekAlpha = 1 - Math.exp(-14 * dtSec);
      this.peekAmount += (targetPeek - this.peekAmount) * peekAlpha;
      if (Math.abs(this.peekAmount) < 0.002) this.peekAmount = 0;
    }

    const peekOpenNow = this.peekAmount > 0.12 && !snap.reveal && !snap.winnerUserId;
    if (peekOpenNow && !this.wasPeekOpen) {
      this.audio.playCupLift(snap.reducedMotion);
    }
    this.wasPeekOpen = peekOpenNow;

    // --- 4. 開盅大戲時間軸與逐席特寫巡視 ---
    const hasReveal = Boolean(snap.reveal);
    const revealTimeline = hasReveal ? this.computeRevealTimeline(snap) : null;
    let scanProgress: number | null = null;
    let focusSeatTransform: SeatTransform | null = null;
    if (hasReveal && snap.reveal && revealTimeline) {
      if (!snap.reducedMotion) {
        this.revealElapsedSec += dtSec;
      }
      if (!this.revealCupLiftSoundPlayed && this.revealElapsedSec >= REVEAL_DIM_END) {
        this.revealCupLiftSoundPlayed = true;
        this.audio.playCupLift(snap.reducedMotion);
      }
      if (
        revealTimeline.tourEnd > REVEAL_TOUR_START &&
        this.revealElapsedSec >= REVEAL_TOUR_START &&
        this.revealElapsedSec <= revealTimeline.tourEnd
      ) {
        scanProgress =
          (this.revealElapsedSec - REVEAL_TOUR_START) /
          (revealTimeline.tourEnd - REVEAL_TOUR_START);
      }
      if (!snap.reducedMotion && !this.revealTourCancelled && revealTimeline.tourOrder.length > 0) {
        if (
          this.revealElapsedSec >= REVEAL_TOUR_START - REVEAL_TOUR_LEAD_SEC &&
          this.revealElapsedSec < revealTimeline.tourEnd
        ) {
          const tourIdx = Math.max(
            0,
            Math.min(
              revealTimeline.tourOrder.length - 1,
              Math.floor((this.revealElapsedSec - REVEAL_TOUR_START) / revealTimeline.perSeatSec),
            ),
          );
          focusSeatTransform = this.seatTransforms[revealTimeline.tourOrder[tourIdx]!] ?? null;
        } else if (
          this.revealElapsedSec >= revealTimeline.tourEnd &&
          this.revealElapsedSec < revealTimeline.end &&
          revealTimeline.loserIndex >= 0
        ) {
          focusSeatTransform = this.seatTransforms[revealTimeline.loserIndex] ?? null;
        }
      }
    }

    // --- 5. 解析鏡頭編排狀態 ---
    const choreographyState = resolveChoreographyState({
      winnerUserId: snap.winnerUserId,
      hasActiveReveal: hasReveal,
      roundStatus: snap.roundStatus,
      isShaking: this.shakeTimerSec >= 0,
      isBidPulsing,
      peekAmount: this.peekAmount,
      selfEliminated,
    });
    if (choreographyState !== this.lastChoreographyState) {
      this.lastChoreographyState = choreographyState;
      this.onStateChange?.(choreographyState);
    }

    if (choreographyState === 'GAME_OVER_ORBIT' && !snap.reducedMotion) {
      this.orbitAngleRad += dtSec * 0.24;
    }

    // --- 6. 聚光燈目標與相機阻尼 ---
    const winnerTransform = snap.winnerUserId
      ? this.seatTransforms.find((s) => s.userId === snap.winnerUserId) ?? null
      : null;
    const activeTransform =
      this.seatTransforms.find((s) => s.seat === snap.currentSeat) ?? null;
    const bidTransform = snap.bidUser
      ? this.seatTransforms.find((s) => s.userId === snap.bidUser) ?? null
      : null;
    const selfTransform = this.seatTransforms.find((s) => s.isSelf) ?? null;

    const targetPose = getTargetCameraPose({
      state: choreographyState,
      aspect: this.aspect,
      peekAmount: this.peekAmount,
      bidSeatPos: bidTransform ? { x: bidTransform.x, z: bidTransform.z } : null,
      winnerSeatPos: winnerTransform ? { x: winnerTransform.x, z: winnerTransform.z } : null,
      selfSeatPos: selfTransform ? { x: selfTransform.x, z: selfTransform.z } : null,
      focusSeatPos: focusSeatTransform ? { x: focusSeatTransform.x, z: focusSeatTransform.z } : null,
      dragOffset: this.dragOffset,
      orbitAngleRad: this.orbitAngleRad,
      shakeElapsedSec: shakeElapsedAfterSlam,
      reducedMotion: snap.reducedMotion,
    });

    this.currentCameraPose = dampCameraPose(
      this.currentCameraPose,
      targetPose,
      dtSec,
      snap.reducedMotion,
    );
    this.cameraMoving =
      !snap.reducedMotion &&
      (Math.abs(targetPeek - this.peekAmount) > 0.002 ||
        Math.abs(this.currentCameraPose.position.x - targetPose.position.x) > 0.003 ||
        Math.abs(this.currentCameraPose.position.y - targetPose.position.y) > 0.003 ||
        Math.abs(this.currentCameraPose.position.z - targetPose.position.z) > 0.003 ||
        Math.abs(this.currentCameraPose.lookAt.x - targetPose.lookAt.x) > 0.003 ||
        Math.abs(this.currentCameraPose.lookAt.y - targetPose.lookAt.y) > 0.003 ||
        Math.abs(this.currentCameraPose.lookAt.z - targetPose.lookAt.z) > 0.003 ||
        Math.abs(this.currentCameraPose.fov - targetPose.fov) > 0.003);
    this.applyCameraPose(this.currentCameraPose);

    // --- 7. 更新酒吧桌與燈光特效 ---
    const countdownRatio =
      snap.roundStatus === 'bidding' && snap.turnSeconds > 0
        ? Math.max(0, Math.min(1, secondsLeft / snap.turnSeconds))
        : 0;

    this.barTable.update({
      dtSec,
      elapsedSec: this.elapsedSec,
      countdownRatio,
      secondsLeft,
      isBidding: snap.roundStatus === 'bidding' && !hasReveal && !snap.winnerUserId,
      isRevealing: hasReveal,
      isGameOver: Boolean(snap.winnerUserId),
      spotlightTarget: winnerTransform
        ? { x: winnerTransform.x, z: winnerTransform.z }
        : focusSeatTransform
          ? { x: focusSeatTransform.x, z: focusSeatTransform.z }
          : activeTransform
            ? { x: activeTransform.x, z: activeTransform.z }
            : null,
      scanProgress,
      reducedMotion: snap.reducedMotion,
    });

    // --- 8. 更新各席位骰盅與骰子 ---
    let matchedCountSoFar = 0;
    const analysis = this.currentRevealAnalysis;
    const revealLoserId = snap.reveal?.loserUserId ?? analysis?.loserUserId ?? null;
    const shatterTime = revealTimeline?.shatterTime ?? REVEAL_TOUR_START;
    const triggerShatterNow =
      hasReveal && !this.revealShatterPlayed && this.revealElapsedSec >= shatterTime;

    if (focusSeatTransform) {
      this.localPeekLight.position.set(
        focusSeatTransform.x + 0.3,
        1.45,
        focusSeatTransform.z + 0.4,
      );
      this.localPeekLight.intensity = 0.95;
    } else {
      this.localPeekLight.intensity = 0;
    }

    for (let i = 0; i < this.seatTransforms.length; i += 1) {
      const st = this.seatTransforms[i]!;
      const player = snap.players.find((p) => p.userId === st.userId);
      const entity = this.seats.get(st.userId);
      if (!player || !entity) continue;

      if (!focusSeatTransform && st.isSelf && !player.eliminated && this.peekAmount > 0.001) {
        this.localPeekLight.position.set(st.x + 0.35, 1.35, st.z + 0.45);
        this.localPeekLight.intensity = this.peekAmount * 0.85;
      }

      const isAwaitingAck = snap.roundStatus === 'await_ack' && !hasReveal;
      const isAcked = player.ackRoundNo >= snap.roundNo;

      // 開盅抬升波浪延遲（90ms × 席位索引，上限 540ms）
      let revealLiftAmount = 0;
      if (hasReveal) {
        const delay = Math.min(i * REVEAL_STAGGER_SEC, REVEAL_STAGGER_CAP_SEC);
        const start = REVEAL_DIM_END + delay;
        const p = Math.max(0, Math.min(1, (this.revealElapsedSec - start) / 0.34));
        revealLiftAmount = 1 - (1 - p) * (1 - p);
      }

      const bidCallout =
        snap.bidUser === st.userId && snap.bidCount !== null && snap.bidFace !== null && !snap.winnerUserId
          ? { count: snap.bidCount, face: snap.bidFace }
          : null;

      entity.cup.update({
        seat: st.seat,
        displayName: st.displayName,
        isSelf: st.isSelf,
        diceLeft: player.diceLeft,
        eliminated: player.eliminated,
        isCurrentTurn: player.seat === snap.currentSeat && !player.eliminated,
        isAcked,
        isAwaitingAck,
        peekAmount: st.isSelf ? this.peekAmount : 0,
        revealLiftAmount,
        shakeIntensity: player.eliminated ? 0 : shakeIntensity,
        shakeTimeSec: this.shakeTimerSec >= 0 ? this.shakeTimerSec : 0,
        elapsedSec: this.elapsedSec,
        bidCallout,
        isCloseUp: Boolean(focusSeatTransform),
        reducedMotion: snap.reducedMotion,
      });

      // 骰子更新：開盅時顯示所有人；平時只有自己席位（且偷看時或準備就緒）擺放自己骰子
      const dieConfigs: DieInstanceConfig[] = [];
      if (hasReveal && snap.reveal) {
        const entry = snap.reveal.entries.find((e) => e.user_id === st.userId);
        const seatSummary = analysis?.seats.find((s) => s.userId === st.userId);
        if (entry && entry.dice.length > 0) {
          const poses = layoutDiceInCup(
            entry.dice,
            DEFAULT_CUP_INNER_RADIUS,
            DEFAULT_DIE_SIZE,
            `${snap.sessionId}:${snap.reveal.roundNo}:${st.userId}`,
          );
          const tourRank = revealTimeline ? revealTimeline.tourOrder.indexOf(i) : -1;
          const seatHighlightAlpha =
            snap.reducedMotion || this.revealTourCancelled
              ? 1
              : tourRank >= 0
                ? Math.max(
                    0,
                    Math.min(
                      1,
                      (this.revealElapsedSec -
                        (REVEAL_TOUR_START +
                          tourRank * revealTimeline!.perSeatSec +
                          REVEAL_TOUR_HIGHLIGHT_DELAY_SEC)) /
                        0.25,
                    ),
                  )
                : 0;

          for (let d = 0; d < poses.length; d += 1) {
            const pose = poses[d]!;
            const visual = seatSummary?.dice[d] ?? null;
            const isLoserLostDie =
              this.revealElapsedSec >= shatterTime &&
              revealLoserId === st.userId &&
              d === poses.length - 1;

            if (visual && visual.kind !== 'dim' && seatHighlightAlpha > 0.35) {
              matchedCountSoFar += 1;
            }

            dieConfigs.push({
              pose,
              reveal: visual,
              highlightAlpha: seatHighlightAlpha,
              shattered: isLoserLostDie,
            });
          }

          // 裂解粒子於輸家最後一顆骰子觸發
          if (triggerShatterNow && revealLoserId === st.userId) {
            this.revealShatterPlayed = true;
            if (entity.diceGroup.getDieWorldPosition(poses.length - 1, this.tmpVec)) {
              this.shatterFx.trigger(this.tmpVec, 0xfb7185);
              this.audio.playDieShatter(snap.reducedMotion);
            }
          }
        }
      } else if (st.isSelf && snap.myDice && snap.myDice.length > 0 && !player.eliminated) {
        // 蓋緊期間仍於盅內預置精準點數，掀開當下零延遲、零穿模
        const poses = layoutDiceInCup(
          snap.myDice,
          DEFAULT_CUP_INNER_RADIUS,
          DEFAULT_DIE_SIZE,
          `${snap.sessionId}:${snap.roundNo}:${st.userId}`,
        );
        for (const pose of poses) {
          dieConfigs.push({
            pose,
            reveal: null,
            highlightAlpha: 0,
            shattered: false,
          });
        }
      }

      entity.diceGroup.setDice(dieConfigs, this.elapsedSec, snap.reducedMotion);
    }

    // 觸發開盅掃描音效與即時跳字／焦點玩家更新
    if (hasReveal && snap.reveal && analysis) {
      if (matchedCountSoFar > this.revealHitsPlayed && this.revealElapsedSec >= REVEAL_TOUR_START) {
        this.audio.playRevealHit(
          this.revealHitsPlayed,
          snap.reveal.bidFace !== 1 && matchedCountSoFar > 0,
          snap.reducedMotion,
        );
        this.revealHitsPlayed = matchedCountSoFar;
      }
      const focusPlayerName = focusSeatTransform
        ? focusSeatTransform.isSelf
          ? `${focusSeatTransform.displayName}（你）`
          : focusSeatTransform.displayName
        : null;
      if (
        matchedCountSoFar !== this.lastEmittedMatched ||
        focusPlayerName !== this.lastEmittedFocusName
      ) {
        this.lastEmittedMatched = matchedCountSoFar;
        this.lastEmittedFocusName = focusPlayerName;
        this.onRevealScanUpdate?.({
          matchedSoFar: matchedCountSoFar,
          totalMatched: analysis.totalMatched,
          bidCount: snap.reveal.bidCount,
          bidFace: snap.reveal.bidFace,
          focusPlayerName,
        });
      }
    }

    this.shatterFx.update(dtSec, snap.reducedMotion);
    this.renderer.render(this.scene, this.camera);
  }

  private applyCameraPose(pose: CameraPose): void {
    this.camera.position.set(pose.position.x, pose.position.y, pose.position.z);
    if (Math.abs(this.camera.fov - pose.fov) > 0.01) {
      this.camera.fov = pose.fov;
      this.camera.updateProjectionMatrix();
    }
    this.camera.lookAt(pose.lookAt.x, pose.lookAt.y, pose.lookAt.z);
  }

  /** StrictMode 安全的完整資源釋放。 */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }

    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.intersectionObserver?.disconnect();
    this.intersectionObserver = null;

    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    this.canvas.removeEventListener('webglcontextlost', this.handleContextLost);
    this.canvas.removeEventListener('webglcontextrestored', this.handleContextRestored);

    for (const entity of this.seats.values()) {
      this.scene.remove(entity.wrapper);
      entity.cup.dispose();
      entity.diceGroup.dispose();
    }
    this.seats.clear();

    this.shatterFx.dispose();
    this.sharedCupGeos.dispose();
    this.sharedDieGeo.dispose();
    this.sharedDieMaterials.dispose();
    this.barTable.dispose();
    this.textures.dispose();
    this.scene.environment = null;
    this.renderer.dispose();
  }
}
