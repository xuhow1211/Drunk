/**
 * 3D 酒吧牌桌 5 態鏡頭編排與平順阻尼狀態機（純數學模組，不含 Three.js 依賴）。
 *
 * 對應共用酒吧桌世界尺度：
 * - 座位環半軸 DEFAULT_SEAT_RADIUS_X = 2.4, DEFAULT_SEAT_RADIUS_Z = 1.9
 * - 牌桌木質外緣 Rx ≈ 3.60, Rz ≈ 3.05；本地玩家 6 點鐘骰盅位於 (0, 0, +1.9)
 * - `REVEAL_ALL` 基礎俯視仰角精準維持 58.0°（跨桌機／手機直向視窗比例不變），
 *   並於手動拖曳檢視時安全夾限在偏航 ±60°、仰角 [38°, 78°]
 * - 嚴格遵守 `prefers-reduced-motion`（關閉微震、喊牌偏鏡與自動環繞，阻尼直接瞬移到位）
 * - `dampCameraPose` 強制夾限 `dtSec <= 0.05`，避免背景分頁恢復造成畫面瞬飛或過衝
 */
import type { GameRoundStatus } from '../gameTypes';
import type { SceneChoreographyState } from './types';

/** 三維座標向量（右手座標系：+X 右、+Y 上、+Z 朝向 6 點鐘）。 */
export interface Vec3Tuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 透視相機姿勢快照（位置、注視點與垂直視場角）。 */
export interface CameraPose {
  /** 相機世界位置。 */
  readonly position: Vec3Tuple;
  /** 相機注視目標點。 */
  readonly lookAt: Vec3Tuple;
  /** 垂直視場角（度）。 */
  readonly fov: number;
}

/** 開盅檢視期手動拖曳偏移角（弳度）。 */
export interface DragOffset {
  /** 水平偏航偏移角（弳度，安全範圍 ±π/3）。 */
  readonly yawOffset: number;
  /** 垂直仰角偏移角（弳度，安全範圍 ±π/9，使開盅仰角恆在 38°～78°）。 */
  readonly pitchOffset: number;
}

/** 進入 PEEK_OPEN 的偷看幅度門檻（過濾極微小指標抖動）。 */
export const PEEK_OPEN_THRESHOLD = 0.05;

/** 開盅拖曳水平偏航上限（±60°）。 */
export const MAX_DRAG_YAW_RAD = Math.PI / 3;

/** 開盅拖曳仰角下限偏移（-20° → 最低 38°，確保高於桌面與骰盅）。 */
export const MIN_DRAG_PITCH_RAD = -Math.PI / 9;

/** 開盅拖曳仰角上限偏移（+20° → 最高 78°，距天頂極點保留 12° 避免萬向鎖翻轉）。 */
export const MAX_DRAG_PITCH_RAD = Math.PI / 9;

/** 開盅總覽基礎仰角（精準 58°）。 */
export const REVEAL_BASE_ELEVATION_RAD = (58 * Math.PI) / 180;

/** 搖骰扣桌後的微震持續時間（80ms）。 */
export const SLAM_MICRO_SHAKE_DURATION_SEC = 0.08;

/** 阻尼積分單幀時間上限（50ms），防背景分頁恢復大跳格。 */
export const MAX_CAMERA_DT_SEC = 0.05;

/** 幀率無關指數阻尼係數（s⁻¹；約 290ms 達 90%、580ms 達 99%）。 */
export const CAMERA_DAMP_LAMBDA = 8;

const DEG_TO_RAD = Math.PI / 180;
const DEFAULT_ASPECT = 16 / 9;
const MIN_ASPECT = 0.45;
const MAX_ASPECT = 3.0;
const PORTRAIT_REF_ASPECT = 1.35;
const PORTRAIT_MIN_RAMP_ASPECT = 0.55;
const PORTRAIT_MAX_FOV_BOOST = 8;
const PORTRAIT_MAX_DIST_SCALE = 1.85;
const TABLE_SEAT_BOUND = 3.6;

const PEEK_IDLE_LOOK_AT: Vec3Tuple = { x: 0, y: 0.12, z: 0.12 };
const PEEK_IDLE_BASE_DIST = 7.8;
const PEEK_IDLE_ELEVATION_RAD = 38 * DEG_TO_RAD;
const PEEK_IDLE_BASE_FOV = 44;

/** 本地玩家 6 點鐘骰盅預設世界座標（未傳入 `selfSeatPos` 時使用）。 */
const DEFAULT_SELF_SEAT_POS = { x: 0, z: 1.9 } as const;

/** 特寫鏡頭注視高度（盅內骰子頂面附近）。 */
const CLOSE_UP_LOOK_AT_Y = 0.1;
/** 特寫鏡頭固定垂直視場角（不做直向 FOV 放大，避免骰子變小）。 */
export const CLOSE_UP_FOV = 40;
/** 特寫需完整框入的骰盅半寬（盅內半徑 0.38 + 骰子與邊緣餘裕）。 */
export const CLOSE_UP_FRAME_HALF_EXTENT = 0.54;
/** 特寫相機距離夾限（避免穿入骰盅或在極窄螢幕過遠）。 */
const CLOSE_UP_MIN_DIST = 1.35;
const CLOSE_UP_MAX_DIST = 3.6;

/** 本地偷看特寫仰角（由玩家側斜上方看入後傾的盅口）。 */
const PEEK_OPEN_ELEVATION_RAD = 58 * DEG_TO_RAD;
/** 開盅逐席巡視特寫仰角（接近俯視，骰子頂面點數最清楚）。 */
const REVEAL_FOCUS_ELEVATION_RAD = 66 * DEG_TO_RAD;
/** 開盅巡視時相機朝左右席位方向的最大偏航（輕微環繞，不翻轉到桌子對面）。 */
const REVEAL_FOCUS_MAX_YAW_RAD = 24 * DEG_TO_RAD;
/** 座位環水平半軸（對應 seatLayout DEFAULT_SEAT_RADIUS_X）。 */
const SEAT_RADIUS_X_REF = 2.4;

const SHAKE_SLAM_LOOK_AT: Vec3Tuple = { x: 0, y: 0.22, z: 0.08 };
const SHAKE_SLAM_BASE_DIST = 8.2;
const SHAKE_SLAM_ELEVATION_RAD = 36 * DEG_TO_RAD;
const SHAKE_SLAM_BASE_FOV = 45;

const REVEAL_ALL_LOOK_AT: Vec3Tuple = { x: 0, y: 0.08, z: 0 };
const REVEAL_ALL_BASE_DIST = 8.0;
const REVEAL_ALL_BASE_FOV = 45;

const GAME_OVER_DEFAULT_LOOK_AT: Vec3Tuple = { x: 0, y: 0.32, z: 0 };
const GAME_OVER_BASE_DIST = 7.8;
const GAME_OVER_ELEVATION_RAD = 32 * DEG_TO_RAD;
const GAME_OVER_BASE_FOV = 44;
const GAME_OVER_STATIC_AZIMUTH_RAD = 0.35;

function clampFinite(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) {
    return fallback;
  }
  const clamped = Math.min(max, Math.max(min, value));
  return clamped === 0 ? 0 : clamped;
}

function clamp01(value: number): number {
  return clampFinite(value, 0, 1, 0);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * 依據視窗寬高比平滑調整 FOV 與相機距離，使桌機寬螢幕與手機直向舞台
 * 皆能完整框入外緣 Rx ≈ 3.60 的 8 人酒吧桌，且不改變基礎俯視仰角。
 */
function adaptForAspect(
  baseFov: number,
  aspect: number,
): { readonly fov: number; readonly distScale: number } {
  const safeAspect =
    Number.isFinite(aspect) && aspect > 0
      ? Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, aspect))
      : DEFAULT_ASPECT;
  const portraitT = clamp01(
    (PORTRAIT_REF_ASPECT - safeAspect) / (PORTRAIT_REF_ASPECT - PORTRAIT_MIN_RAMP_ASPECT),
  );
  const fov = baseFov + portraitT * PORTRAIT_MAX_FOV_BOOST;

  if (safeAspect >= PORTRAIT_REF_ASPECT) {
    return { fov, distScale: 1.0 };
  }

  const refTanHalf = Math.tan((baseFov * DEG_TO_RAD) / 2) * PORTRAIT_REF_ASPECT;
  const curTanHalf = Math.tan((fov * DEG_TO_RAD) / 2) * safeAspect;
  const distScale = Math.min(PORTRAIT_MAX_DIST_SCALE, Math.max(1.0, refTanHalf / curTanHalf));
  return { fov, distScale };
}

function poseFromSpherical(
  lookAt: Vec3Tuple,
  baseDist: number,
  elevationRad: number,
  azimuthRad: number,
  baseFov: number,
  aspect: number,
): CameraPose {
  const { fov, distScale } = adaptForAspect(baseFov, aspect);
  const dist = baseDist * distScale;
  const horiz = dist * Math.cos(elevationRad);

  return {
    position: {
      x: normalizeZero(lookAt.x + horiz * Math.sin(azimuthRad)),
      y: normalizeZero(lookAt.y + dist * Math.sin(elevationRad)),
      z: normalizeZero(lookAt.z + horiz * Math.cos(azimuthRad)),
    },
    lookAt: {
      x: normalizeZero(lookAt.x),
      y: normalizeZero(lookAt.y),
      z: normalizeZero(lookAt.z),
    },
    fov,
  };
}

function sanitizeSeatPos(
  pos: { x: number; z: number } | null | undefined,
): { x: number; z: number } | null {
  if (pos == null || !Number.isFinite(pos.x) || !Number.isFinite(pos.z)) {
    return null;
  }
  return {
    x: clampFinite(pos.x, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0),
    z: clampFinite(pos.z, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0),
  };
}

/**
 * 計算單一骰盅特寫距離：依視窗寬高比反推相機距離，使半寬
 * `CLOSE_UP_FRAME_HALF_EXTENT` 的骰盅在較窄的那一軸也能完整入鏡且盡量放大。
 */
export function computeCloseUpDistance(aspect: number): number {
  const safeAspect =
    Number.isFinite(aspect) && aspect > 0
      ? Math.min(MAX_ASPECT, Math.max(MIN_ASPECT, aspect))
      : DEFAULT_ASPECT;
  const tanHalf = Math.tan((CLOSE_UP_FOV * DEG_TO_RAD) / 2);
  const narrowScale = Math.min(1, safeAspect);
  const dist = CLOSE_UP_FRAME_HALF_EXTENT / (tanHalf * narrowScale);
  return Math.min(CLOSE_UP_MAX_DIST, Math.max(CLOSE_UP_MIN_DIST, dist));
}

/** 對準指定席位骰盅的特寫相機姿勢。 */
function closeUpPose(
  seatPos: { x: number; z: number },
  elevationRad: number,
  azimuthRad: number,
  aspect: number,
): CameraPose {
  const dist = computeCloseUpDistance(aspect);
  const horiz = dist * Math.cos(elevationRad);
  return {
    position: {
      x: normalizeZero(seatPos.x + horiz * Math.sin(azimuthRad)),
      y: normalizeZero(CLOSE_UP_LOOK_AT_Y + dist * Math.sin(elevationRad)),
      z: normalizeZero(seatPos.z + horiz * Math.cos(azimuthRad)),
    },
    lookAt: {
      x: normalizeZero(seatPos.x),
      y: CLOSE_UP_LOOK_AT_Y,
      z: normalizeZero(seatPos.z),
    },
    fov: CLOSE_UP_FOV,
  };
}

function lerpPose(a: CameraPose, b: CameraPose, t: number): CameraPose {
  return {
    position: {
      x: normalizeZero(lerp(a.position.x, b.position.x, t)),
      y: normalizeZero(lerp(a.position.y, b.position.y, t)),
      z: normalizeZero(lerp(a.position.z, b.position.z, t)),
    },
    lookAt: {
      x: normalizeZero(lerp(a.lookAt.x, b.lookAt.x, t)),
      y: normalizeZero(lerp(a.lookAt.y, b.lookAt.y, t)),
      z: normalizeZero(lerp(a.lookAt.z, b.lookAt.z, t)),
    },
    fov: lerp(a.fov, b.fov, t),
  };
}

/**
 * 依回合與互動旗標解析當下應處於的 3D 舞台編排狀態。
 *
 * 優先順序（由高至低）：
 * 1. `GAME_OVER_ORBIT`（已有非空勝者或回合狀態為 `ended`）
 * 2. `REVEAL_ALL`（正在檢視開盅結果，或處於 `resolving` / `round_end`）
 * 3. `await_ack` 且已關閉開盅面板 → `PEEK_IDLE`（封鎖提前搖骰或偷看拉近，方便看各席確認環）
 * 4. `bidding` 期間：`SHAKE_SLAM` > `BID_PULSE` > 未淘汰且偷看幅度 > 門檻之 `PEEK_OPEN` > `PEEK_IDLE`
 */
export function resolveChoreographyState(input: {
  winnerUserId: string | null;
  hasActiveReveal: boolean;
  roundStatus: GameRoundStatus;
  isShaking: boolean;
  isBidPulsing: boolean;
  peekAmount: number;
  selfEliminated: boolean;
}): SceneChoreographyState {
  if (
    (input.winnerUserId !== null && input.winnerUserId.length > 0) ||
    input.roundStatus === 'ended'
  ) {
    return 'GAME_OVER_ORBIT';
  }

  if (
    input.hasActiveReveal ||
    input.roundStatus === 'resolving' ||
    input.roundStatus === 'round_end'
  ) {
    return 'REVEAL_ALL';
  }

  if (input.roundStatus === 'await_ack') {
    return 'PEEK_IDLE';
  }

  if (input.isShaking) {
    return 'SHAKE_SLAM';
  }

  if (input.isBidPulsing) {
    return 'BID_PULSE';
  }

  if (
    !input.selfEliminated &&
    Number.isFinite(input.peekAmount) &&
    input.peekAmount > PEEK_OPEN_THRESHOLD
  ) {
    return 'PEEK_OPEN';
  }

  return 'PEEK_IDLE';
}

/**
 * 將開盅拖曳檢視偏移夾限於安全範圍（偏航 ±60°、仰角偏移 ±20°），
 * 非有限數值會重設為 0 並消除 `-0`。
 */
export function clampSafeDragOffset(offset: DragOffset): DragOffset {
  return {
    yawOffset: clampFinite(offset.yawOffset, -MAX_DRAG_YAW_RAD, MAX_DRAG_YAW_RAD, 0),
    pitchOffset: clampFinite(offset.pitchOffset, MIN_DRAG_PITCH_RAD, MAX_DRAG_PITCH_RAD, 0),
  };
}

/**
 * 計算指定編排狀態下的目標相機姿勢（支援桌機／手機直向自適應、拖曳檢視、
 * 扣桌 80ms 微震、喊牌微偏鏡與減少動態效果模式）。
 *
 * - `PEEK_OPEN`：依 `peekAmount` 由總覽平滑推近到本地骰盅（`selfSeatPos`，預設 (0, 1.9)）特寫，
 *   掀到底時骰盅填滿畫面較窄軸約 80%，點數清晰可讀。
 * - `REVEAL_ALL`：若傳入 `focusSeatPos` 則對該席位骰子做近俯視特寫（開盅逐席巡視），
 *   否則回到可拖曳的總覽視角。
 */
export function getTargetCameraPose(input: {
  state: SceneChoreographyState;
  aspect: number;
  peekAmount: number;
  bidSeatPos?: { x: number; z: number } | null;
  winnerSeatPos?: { x: number; z: number } | null;
  selfSeatPos?: { x: number; z: number } | null;
  focusSeatPos?: { x: number; z: number } | null;
  dragOffset?: DragOffset;
  orbitAngleRad?: number;
  shakeElapsedSec?: number;
  reducedMotion: boolean;
}): CameraPose {
  switch (input.state) {
    case 'PEEK_IDLE': {
      return poseFromSpherical(
        PEEK_IDLE_LOOK_AT,
        PEEK_IDLE_BASE_DIST,
        PEEK_IDLE_ELEVATION_RAD,
        0,
        PEEK_IDLE_BASE_FOV,
        input.aspect,
      );
    }

    case 'PEEK_OPEN': {
      const t = clamp01(input.peekAmount);
      // smoothstep：剛掀起時慢慢推近，接近全開時穩定停在特寫
      const eased = t * t * (3 - 2 * t);
      const idle = poseFromSpherical(
        PEEK_IDLE_LOOK_AT,
        PEEK_IDLE_BASE_DIST,
        PEEK_IDLE_ELEVATION_RAD,
        0,
        PEEK_IDLE_BASE_FOV,
        input.aspect,
      );
      const selfPos = sanitizeSeatPos(input.selfSeatPos) ?? DEFAULT_SELF_SEAT_POS;
      const close = closeUpPose(selfPos, PEEK_OPEN_ELEVATION_RAD, 0, input.aspect);
      return lerpPose(idle, close, eased);
    }

    case 'SHAKE_SLAM': {
      const base = poseFromSpherical(
        SHAKE_SLAM_LOOK_AT,
        SHAKE_SLAM_BASE_DIST,
        SHAKE_SLAM_ELEVATION_RAD,
        0,
        SHAKE_SLAM_BASE_FOV,
        input.aspect,
      );

      if (
        !input.reducedMotion &&
        input.shakeElapsedSec !== undefined &&
        Number.isFinite(input.shakeElapsedSec) &&
        input.shakeElapsedSec >= 0 &&
        input.shakeElapsedSec < SLAM_MICRO_SHAKE_DURATION_SEC
      ) {
        const decay = 1 - input.shakeElapsedSec / SLAM_MICRO_SHAKE_DURATION_SEC;
        const amp = decay * decay;
        const phase = input.shakeElapsedSec * Math.PI * 2 * 38;
        const shakeX = 0.08 * amp * Math.sin(phase + 0.9);
        const shakeY = -0.1 * amp * Math.cos(phase);

        return {
          position: {
            x: normalizeZero(base.position.x + shakeX),
            y: normalizeZero(base.position.y + shakeY),
            z: base.position.z,
          },
          lookAt: {
            x: normalizeZero(base.lookAt.x + shakeX * 0.3),
            y: normalizeZero(base.lookAt.y + shakeY * 0.3),
            z: base.lookAt.z,
          },
          fov: base.fov,
        };
      }

      return base;
    }

    case 'BID_PULSE': {
      const baseFov = input.reducedMotion ? PEEK_IDLE_BASE_FOV : PEEK_IDLE_BASE_FOV - 1;
      const base = poseFromSpherical(
        PEEK_IDLE_LOOK_AT,
        PEEK_IDLE_BASE_DIST,
        PEEK_IDLE_ELEVATION_RAD,
        0,
        baseFov,
        input.aspect,
      );

      if (
        !input.reducedMotion &&
        input.bidSeatPos != null &&
        Number.isFinite(input.bidSeatPos.x) &&
        Number.isFinite(input.bidSeatPos.z)
      ) {
        const bx = clampFinite(input.bidSeatPos.x, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0);
        const bz = clampFinite(input.bidSeatPos.z, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0);

        return {
          position: {
            x: normalizeZero(base.position.x + bx * 0.24),
            y: base.position.y,
            z: normalizeZero(base.position.z + bz * 0.06),
          },
          lookAt: {
            x: normalizeZero(base.lookAt.x + bx * 0.16),
            y: base.lookAt.y,
            z: normalizeZero(base.lookAt.z + bz * 0.12),
          },
          fov: base.fov,
        };
      }

      return base;
    }

    case 'REVEAL_ALL': {
      const focus = sanitizeSeatPos(input.focusSeatPos);
      if (focus) {
        // 相機留在桌心外側往該席看，僅輕微朝席位方向偏航，巡視過程不會翻到桌子對面
        const azimuth =
          clampFinite(focus.x / SEAT_RADIUS_X_REF, -1, 1, 0) * REVEAL_FOCUS_MAX_YAW_RAD;
        return closeUpPose(focus, REVEAL_FOCUS_ELEVATION_RAD, azimuth, input.aspect);
      }
      const safeDrag = clampSafeDragOffset(
        input.dragOffset ?? { yawOffset: 0, pitchOffset: 0 },
      );
      const elevation = REVEAL_BASE_ELEVATION_RAD + safeDrag.pitchOffset;
      return poseFromSpherical(
        REVEAL_ALL_LOOK_AT,
        REVEAL_ALL_BASE_DIST,
        elevation,
        safeDrag.yawOffset,
        REVEAL_ALL_BASE_FOV,
        input.aspect,
      );
    }

    case 'GAME_OVER_ORBIT': {
      const lookAt: Vec3Tuple =
        input.winnerSeatPos != null &&
        Number.isFinite(input.winnerSeatPos.x) &&
        Number.isFinite(input.winnerSeatPos.z)
          ? {
              x:
                clampFinite(input.winnerSeatPos.x, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0) *
                0.45,
              y: 0.4,
              z:
                clampFinite(input.winnerSeatPos.z, -TABLE_SEAT_BOUND, TABLE_SEAT_BOUND, 0) *
                0.45,
            }
          : GAME_OVER_DEFAULT_LOOK_AT;

      const orbitOffset =
        !input.reducedMotion &&
        input.orbitAngleRad !== undefined &&
        Number.isFinite(input.orbitAngleRad)
          ? input.orbitAngleRad
          : 0;
      const azimuth = GAME_OVER_STATIC_AZIMUTH_RAD + orbitOffset;

      return poseFromSpherical(
        lookAt,
        GAME_OVER_BASE_DIST,
        GAME_OVER_ELEVATION_RAD,
        azimuth,
        GAME_OVER_BASE_FOV,
        input.aspect,
      );
    }
  }
}

const SAFE_DEFAULT_CAMERA_Y =
  PEEK_IDLE_LOOK_AT.y + PEEK_IDLE_BASE_DIST * Math.sin(PEEK_IDLE_ELEVATION_RAD);
const SAFE_DEFAULT_CAMERA_FOV = PEEK_IDLE_BASE_FOV;

function pickFinite(primary: number, secondary: number, fallback: number): number {
  if (Number.isFinite(primary)) {
    return normalizeZero(primary);
  }
  if (Number.isFinite(secondary)) {
    return normalizeZero(secondary);
  }
  return normalizeZero(fallback);
}

function dampScalar(
  current: number,
  target: number,
  alpha: number,
  fallback: number,
): number {
  if (!Number.isFinite(target)) {
    return Number.isFinite(current) ? normalizeZero(current) : normalizeZero(fallback);
  }
  if (!Number.isFinite(current)) {
    return normalizeZero(target);
  }
  const delta = target - current;
  const next = Number.isFinite(delta)
    ? current + delta * alpha
    : current * (1 - alpha) + target * alpha;
  return Number.isFinite(next) ? normalizeZero(next) : normalizeZero(fallback);
}

/**
 * 幀率無關指數相機阻尼插值：
 * - `reducedMotion` 為 true 時直接回傳目標姿勢副本（無過渡動畫；非有限欄位自癒至當前值或安全預設值）
 * - `dtSec <= 0` 或非有限值時維持原姿勢副本不變（非有限欄位自癒至目標值或安全預設值）
 * - `dtSec > MAX_CAMERA_DT_SEC (0.05)` 自動夾限至 0.05 秒，防止掉幀過衝
 * - 任一欄位絕不輸出 `NaN`、`±Infinity` 或 `-0`；`position.y` 與 `fov` 雙非有限時回退為正安全預設值
 */
export function dampCameraPose(
  current: CameraPose,
  target: CameraPose,
  dtSec: number,
  reducedMotion: boolean,
): CameraPose {
  if (reducedMotion) {
    return {
      position: {
        x: pickFinite(target.position.x, current.position.x, 0),
        y: pickFinite(target.position.y, current.position.y, SAFE_DEFAULT_CAMERA_Y),
        z: pickFinite(target.position.z, current.position.z, 0),
      },
      lookAt: {
        x: pickFinite(target.lookAt.x, current.lookAt.x, 0),
        y: pickFinite(target.lookAt.y, current.lookAt.y, 0),
        z: pickFinite(target.lookAt.z, current.lookAt.z, 0),
      },
      fov: pickFinite(target.fov, current.fov, SAFE_DEFAULT_CAMERA_FOV),
    };
  }

  if (!Number.isFinite(dtSec) || dtSec <= 0) {
    return {
      position: {
        x: pickFinite(current.position.x, target.position.x, 0),
        y: pickFinite(current.position.y, target.position.y, SAFE_DEFAULT_CAMERA_Y),
        z: pickFinite(current.position.z, target.position.z, 0),
      },
      lookAt: {
        x: pickFinite(current.lookAt.x, target.lookAt.x, 0),
        y: pickFinite(current.lookAt.y, target.lookAt.y, 0),
        z: pickFinite(current.lookAt.z, target.lookAt.z, 0),
      },
      fov: pickFinite(current.fov, target.fov, SAFE_DEFAULT_CAMERA_FOV),
    };
  }

  const clampedDt = Math.min(dtSec, MAX_CAMERA_DT_SEC);
  const alpha = 1 - Math.exp(-CAMERA_DAMP_LAMBDA * clampedDt);

  return {
    position: {
      x: dampScalar(current.position.x, target.position.x, alpha, 0),
      y: dampScalar(current.position.y, target.position.y, alpha, SAFE_DEFAULT_CAMERA_Y),
      z: dampScalar(current.position.z, target.position.z, alpha, 0),
    },
    lookAt: {
      x: dampScalar(current.lookAt.x, target.lookAt.x, alpha, 0),
      y: dampScalar(current.lookAt.y, target.lookAt.y, alpha, 0),
      z: dampScalar(current.lookAt.z, target.lookAt.z, alpha, 0),
    },
    fov: dampScalar(current.fov, target.fov, alpha, SAFE_DEFAULT_CAMERA_FOV),
  };
}
