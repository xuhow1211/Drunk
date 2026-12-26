/**
 * 推酒瓶（Bottle Push）集中化參數與視覺常數設定。
 *
 * 所有難度曲線、物理摩擦係數、滑動手勢靈敏度、房間代碼規則、
 * 玩家霓虹色票與動態效能降級門檻皆統一集中於本檔，
 * 方便後續單點調整手感與平衡性。
 */

import type {
  ParticleBudgetSpec,
  ParticleBudgetTier,
  PlayerNeonColor,
} from './types';

/** 吧台近端起點（玩家握瓶側邊緣，相對單位）。 */
export const BAR_START = 0.0;

/** 每回合酒瓶靜止放置的起始中心位置（相對吧台總長度）。 */
export const BOTTLE_START_POS = 0.12;

/** 吧台遠端掉落邊緣（停點超過此值即判定滑出吧台碎杯）。 */
export const BAR_END = 1.0;

/** 目標杯墊位置的安全下限（至少保留 0.15 相對距離作為滑行空間）。 */
export const MIN_TARGET_DISTANCE = 0.27;

/** 房間代碼安全字元集（排除易混淆的 I、L、O、0、1，共 31 字元）。 */
export const ROOM_CODE_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

/** 房間代碼最短長度。 */
export const ROOM_CODE_MIN_LENGTH = 4;

/** 房間代碼最長長度。 */
export const ROOM_CODE_MAX_LENGTH = 6;

/** 建立房間預設產生的代碼長度。 */
export const ROOM_CODE_DEFAULT_LENGTH = 4;

/** 驗證合法 4～6 碼安全房間代碼的正則表達式。 */
export const ROOM_CODE_PATTERN = /^[A-HJKMNP-Z2-9]{4,6}$/;

/**
 * 玩家霓虹代表色票（8 組高對比夜店霓虹色，對應最多 8 人同房）。
 *
 * 明確宣告為 8 元唯讀 Tuple，確保在 noUncheckedIndexedAccess 下
 * 取用索引 0 時不會出現 undefined 型別風險。
 */
export const PLAYER_NEON_PALETTE: readonly [
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
  PlayerNeonColor,
] = [
  {
    id: 'cyan',
    name: '霓虹青',
    hex: '#22d3ee',
    glowHex: '#67e8f9',
    bgClass: 'bg-neon-cyan/25',
    borderClass: 'border-neon-cyan',
    textClass: 'text-neon-cyan',
  },
  {
    id: 'pink',
    name: '桃紅霓虹',
    hex: '#fb7185',
    glowHex: '#fda4af',
    bgClass: 'bg-neon-pink/25',
    borderClass: 'border-neon-pink',
    textClass: 'text-neon-pink',
  },
  {
    id: 'gold',
    name: '琥珀金',
    hex: '#fbbf24',
    glowHex: '#fde047',
    bgClass: 'bg-neon-gold/25',
    borderClass: 'border-neon-gold',
    textClass: 'text-neon-gold',
  },
  {
    id: 'green',
    name: '薄荷綠',
    hex: '#34d399',
    glowHex: '#6ee7b7',
    bgClass: 'bg-neon-green/25',
    borderClass: 'border-neon-green',
    textClass: 'text-neon-green',
  },
  {
    id: 'purple',
    name: '電光紫',
    hex: '#a855f7',
    glowHex: '#c084fc',
    bgClass: 'bg-neon-purple/25',
    borderClass: 'border-neon-purple',
    textClass: 'text-neon-purple',
  },
  {
    id: 'orange',
    name: '霓虹橘',
    hex: '#fb923c',
    glowHex: '#fdba74',
    bgClass: 'bg-orange-400/25',
    borderClass: 'border-orange-400',
    textClass: 'text-orange-300',
  },
  {
    id: 'sky',
    name: '冰藍',
    hex: '#38bdf8',
    glowHex: '#7dd3fc',
    bgClass: 'bg-sky-400/25',
    borderClass: 'border-sky-400',
    textClass: 'text-sky-300',
  },
  {
    id: 'lime',
    name: '萊姆綠',
    hex: '#a3e635',
    glowHex: '#bef264',
    bgClass: 'bg-lime-400/25',
    borderClass: 'border-lime-400',
    textClass: 'text-lime-300',
  },
] as const;

/** 玩家代表色 Hex 陣列（供快速比對與預設配對使用）。 */
export const PLAYER_NEON_HEX_LIST: readonly string[] = PLAYER_NEON_PALETTE.map((c) => c.hex);

/**
 * 推酒瓶核心可調難度與物理常數集中表。
 *
 * 調參參考：
 * - 第 1 回合目標距離 0.52（淨距 0.40）、基準摩擦 1.65 → 理想初速度約 1.15、滑行約 0.70 秒。
 * - 上限目標距離 0.86（淨距 0.74）、基準摩擦 1.65 → 理想初速度約 1.56、滑行約 0.95 秒。
 * - 吧台邊緣 1.00（淨距 0.88）、最高摩擦 1.848 → 掉落門檻初速度約 1.80，小於上限 2.6，
 *   正常滑動可穩定控力停在吧台上，蓄力快滑仍可觸發滑出碎杯。
 */
export const BOTTLE_PUSH_CONFIG = {
  /** 吧台近端起點（相對單位）。 */
  barStart: BAR_START,
  /** 每回合酒瓶靜止起始位置（相對單位）。 */
  bottleStartPos: BOTTLE_START_POS,
  /** 吧台遠端掉落邊界（相對單位）。 */
  barEnd: BAR_END,
  /** 每回合推瓶倒數秒數（固定 10 秒，逾時自動棄權）。 */
  roundTimeLimitSec: 10,
  /** 倒數進入紅色警戒與心跳音效的秒數門檻（最後 3 秒）。 */
  urgentCountdownSec: 3,
  /** 開始遊戲與再來一局所需的最低玩家數。 */
  minPlayers: 2,
  /** 單一房間的人數上限。 */
  maxPlayers: 8,
  /** 建立房間預設產生的代碼長度（4 碼）。 */
  roomCodeLength: ROOM_CODE_DEFAULT_LENGTH,
  /** 加入房間可接受的最短代碼長度。 */
  roomCodeMinLength: ROOM_CODE_MIN_LENGTH,
  /** 加入房間可接受的最長代碼長度。 */
  roomCodeMaxLength: ROOM_CODE_MAX_LENGTH,
  /** 基準動摩擦減速度 μ（相對單位 / 秒²；較高阻尼以提升手機滑動控力精準度）。 */
  baseFriction: 1.65,
  /** 每回合摩擦係數隨機浮動比例（±12%，有效區間 [1.452, 1.848]）。 */
  frictionVariance: 0.12,
  /** 摩擦係數安全下限，防止除以 0 或非正值異常。 */
  minSafeFriction: 0.01,
  /** 第 1 回合目標杯墊的相對距離。 */
  initialTargetDistance: 0.52,
  /** 每經過一個正常回合增加的杯墊距離。 */
  targetDistanceStep: 0.06,
  /** 目標杯墊距離上限（距吧台邊緣保留 0.14 緩衝區）。 */
  maxTargetDistance: 0.86,
  /** 判定 Perfect 命中的最大中心誤差（相對單位）。 */
  perfectThreshold: 0.025,
  /** 判定最差名次平手（觸發平手加賽）的浮點容差。 */
  tieEpsilon: 1e-4,
  /** 過濾誤觸點擊的最小有效上滑距離比例（相對於舞台高度）。 */
  minSwipeDistanceRatio: 0.04,
  /** 計算離手瞬時速度的滑動取樣時間視窗（毫秒）。 */
  swipeWindowMs: 85,
  /** 計算速度時的最小時間差下限（毫秒），防止單幀極短時間造成速度暴衝。 */
  minSwipeDtMs: 8,
  /** 通過死區後的最低推瓶初速度（相對單位 / 秒）。 */
  minInitialVelocity: 0.25,
  /** 推瓶初速度上限（相對單位 / 秒）。 */
  maxInitialVelocity: 2.6,
  /** 相對滑速（舞台高度 / 秒）換算為物理初速度的倍率。 */
  swipeVelocityScale: 0.62,
  /** 酒瓶越過吧台邊緣後的傾倒掉落動畫時長（秒）。 */
  fallAnimationDurationSec: 0.65,
  /** 瓶內酒液最大慣性傾斜角（弧度，約 24 度）。 */
  maxLiquidTiltRad: 0.42,
  /** 加減速度轉換為酒液傾斜角的增益係數。 */
  liquidTiltAccelGain: 0.34,
  /** 酒瓶停止後酒液阻尼回穩的時間常數 τ（秒）。 */
  liquidSettleHalfLifeSec: 0.45,
  /** 停止後酒液左右晃動的角頻率 ω（rad/s）。 */
  liquidSettleAngularFreq: 10.5,
  /** 吧台全長顯示換算基準（公尺；用於介面距離標籤換算，例如 3.0 m = 300 cm）。 */
  barDisplayMeters: 3.0,
  /** 玩家霓虹色 Hex 清單。 */
  playerColors: PLAYER_NEON_HEX_LIST,
} as const;

/**
 * 依裝置效能與減少動態偏好分級的粒子與特效預算表（供 Canvas 渲染器取用）。
 */
export const PARTICLE_BUDGET_TIERS: Readonly<Record<ParticleBudgetTier, ParticleBudgetSpec>> = {
  high: {
    maxParticles: 240,
    dustCount: 36,
    sparkRate: 1.0,
    splashCount: 16,
    shatterShards: 28,
    confettiCount: 90,
    enableBloom: true,
    enableReflections: true,
  },
  medium: {
    maxParticles: 140,
    dustCount: 22,
    sparkRate: 0.65,
    splashCount: 10,
    shatterShards: 18,
    confettiCount: 55,
    enableBloom: true,
    enableReflections: true,
  },
  low: {
    maxParticles: 70,
    dustCount: 10,
    sparkRate: 0.35,
    splashCount: 6,
    shatterShards: 10,
    confettiCount: 28,
    enableBloom: false,
    enableReflections: false,
  },
  reduced: {
    maxParticles: 24,
    dustCount: 4,
    sparkRate: 0.15,
    splashCount: 3,
    shatterShards: 6,
    confettiCount: 12,
    enableBloom: false,
    enableReflections: false,
  },
} as const;

/**
 * 畫面幀率監控與自動降級門檻設定。
 */
export const ADAPTIVE_FPS_CONFIG = {
  /** 目標流暢幀率。 */
  targetFps: 60,
  /** 滾動平均低於此值時自動降一級粒子預算。 */
  downgradeFps: 45,
  /** 滾動平均高於此值時可平順回升一級粒子預算。 */
  upgradeFps: 56,
  /** 計算滾動平均 FPS 的影格視窗長度。 */
  sampleWindowFrames: 30,
  /** 單幀時間步長安全上限（秒），防止分頁切換後時間差暴衝造成穿牆。 */
  maxFrameDtSec: 0.05,
} as const;

/**
 * 依索引安全取得玩家霓虹色票。
 *
 * 支援負數、超出上限或非有限數值索引，永遠回傳有效色彩而不會產生 undefined。
 */
export function getPlayerNeonColor(index: number): PlayerNeonColor {
  if (!Number.isFinite(index)) {
    return PLAYER_NEON_PALETTE[0];
  }
  const len = PLAYER_NEON_PALETTE.length;
  const safeIndex = ((Math.trunc(index) % len) + len) % len;
  return PLAYER_NEON_PALETTE[safeIndex] ?? PLAYER_NEON_PALETTE[0];
}
