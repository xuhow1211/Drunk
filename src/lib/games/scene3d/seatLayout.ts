/**
 * 3D 酒吧牌桌多人座位環形配置（2～8 人純數學計算，不含 Three.js 依賴）。
 *
 * 採用 Three.js 右手座標系 XZ 平面（+X 朝右、+Y 朝上、+Z 朝向 6 點鐘自己）：
 * - 自己永遠鎖定於正下方 6 點鐘位（angleRad = π/2，位置 (0, +rz)）
 * - 其餘 1～7 位對手依相對席位順時針展開（2 人對坐、3～5 人圓弧、6～8 人橢圓馬蹄形）
 * - 支援中離／踢人造成的不連續席位編號，以及觀戰者（selfUserId 不在陣列中）
 */
import type { PlayerView } from '../gameTypes';

/** 預設座位橢圓長半軸（X 軸，配合外緣 Rx ≈ 3.60 的酒吧桌與半徑 0.48 的六角杯墊）。 */
export const DEFAULT_SEAT_RADIUS_X = 2.4;

/** 預設座位橢圓短半軸（Z 軸，配合外緣 Rz ≈ 3.05 的酒吧桌與桌心 1 = WILD 徽章）。 */
export const DEFAULT_SEAT_RADIUS_Z = 1.9;

/** 單一座位在 3D 酒吧桌上的轉換參數。 */
export interface SeatTransform {
  /** 玩家 userId。 */
  readonly userId: string;
  /** 顯示名稱（null 或空白自動補為「座位 N」）。 */
  readonly displayName: string;
  /** 正規化後的 1-based 席位編號。 */
  readonly seat: number;
  /** 相對視覺排序索引（0 固定位於 6 點鐘位，依序順時針遞增）。 */
  readonly relativeIndex: number;
  /** 是否為本地玩家本人。 */
  readonly isSelf: boolean;
  /** 世界座標 X。 */
  readonly x: number;
  /** 世界座標 Z。 */
  readonly z: number;
  /** 橢圓參數角（弳度；π/2 為 6 點鐘 +Z，遞增方向為俯視順時針）。 */
  readonly angleRad: number;
  /** Three.js Object3D.rotation.y（使座位局部 +Z 朝向桌心 (0, 0)）。 */
  readonly facingAngle: number;
  /** 對應 SEAT_PALETTE / SEAT_COLORS 的 0..7 索引。 */
  readonly colorIndex: number;
}

/** 座位橢圓半軸覆寫選項。 */
export interface SeatLayoutOptions {
  /** 自訂 X 軸半徑（須為正有限數，否則回退至 DEFAULT_SEAT_RADIUS_X）。 */
  readonly rx?: number;
  /** 自訂 Z 軸半徑（須為正有限數，否則回退至 DEFAULT_SEAT_RADIUS_Z）。 */
  readonly rz?: number;
}

const SEAT_PALETTE_COUNT = 8;
const ZERO_EPSILON = 1e-12;

/**
 * 3～8 人時對手群以 12 點鐘（3π/2）為中心對稱展開的半展開角（弳度）：
 * - 3～5 人：上半圓弧（z <= 0），保留自己兩側開闊視野
 * - 6～8 人：橢圓馬蹄形，順暢延伸至兩側並維持高杯墊間距
 */
const UPPER_ARC_AND_HORSESHOE_HALF_SPAN: Readonly<Record<number, number>> = {
  3: Math.PI / 3,
  4: (4 * Math.PI) / 9,
  5: Math.PI / 2,
  6: (2 * Math.PI) / 3,
  7: (5 * Math.PI) / 7,
  8: (3 * Math.PI) / 4,
};

function cleanZero(value: number): number {
  return Math.abs(value) < ZERO_EPSILON ? 0 : value;
}

function normalizeSeatNumber(seat: number): number {
  const truncated = Number.isFinite(seat) ? Math.trunc(seat) : 1;
  return truncated === 0 ? 0 : truncated;
}

function computeSeatAngleRad(count: number, relativeIndex: number): number {
  if (count <= 1 || relativeIndex === 0) {
    return Math.PI / 2;
  }
  if (count === 2) {
    return (3 * Math.PI) / 2;
  }
  const opponents = count - 1;
  const halfSpan =
    UPPER_ARC_AND_HORSESHOE_HALF_SPAN[count] ?? (Math.PI * (count - 2)) / count;
  const start = (3 * Math.PI) / 2 - halfSpan;
  const step = (2 * halfSpan) / (opponents - 1);
  return start + (relativeIndex - 1) * step;
}

/**
 * 計算每位玩家在 3D 酒吧桌上的相對環形座位座標與朝向。
 *
 * - 不修改傳入的 `players` 陣列。
 * - 先依席位升冪排序（同席位以 `userId` 字典序穩定拆平），再以自己（或觀戰時的最小席位）
 *   為起點順時針旋轉，確保輪轉順序與後端 `_next_alive_seat` 1:1 吻合。
 *
 * @param players 玩家列表（僅需 userId、seat、displayName）
 * @param selfUserId 本地玩家 userId（觀戰或未登入傳 null）
 * @param options 橢圓長短半軸覆寫（預設 rx=2.4, rz=1.9）
 */
export function computeSeatLayout(
  players: readonly Pick<PlayerView, 'userId' | 'seat' | 'displayName'>[],
  selfUserId: string | null,
  options?: SeatLayoutOptions,
): SeatTransform[] {
  if (players.length === 0) {
    return [];
  }

  const rx =
    options?.rx !== undefined && Number.isFinite(options.rx) && options.rx > 0
      ? options.rx
      : DEFAULT_SEAT_RADIUS_X;
  const rz =
    options?.rz !== undefined && Number.isFinite(options.rz) && options.rz > 0
      ? options.rz
      : DEFAULT_SEAT_RADIUS_Z;

  const normalized = players.map((player) => ({
    player,
    safeSeat: normalizeSeatNumber(player.seat),
  }));

  normalized.sort(
    (a, b) => a.safeSeat - b.safeSeat || a.player.userId.localeCompare(b.player.userId),
  );

  const selfIndex =
    selfUserId !== null
      ? normalized.findIndex((entry) => entry.player.userId === selfUserId)
      : -1;
  const anchorIndex = selfIndex >= 0 ? selfIndex : 0;
  const ordered = [...normalized.slice(anchorIndex), ...normalized.slice(0, anchorIndex)];
  const count = ordered.length;

  return ordered.map((entry, relativeIndex): SeatTransform => {
    const { player, safeSeat } = entry;
    const angleRad = computeSeatAngleRad(count, relativeIndex);
    const x = cleanZero(rx * Math.cos(angleRad));
    const z = cleanZero(rz * Math.sin(angleRad));
    const rawFacing =
      x === 0 && z === 0 ? 0 : Math.atan2(x === 0 ? 0 : -x, z === 0 ? 0 : -z);
    const facingAngle = cleanZero(rawFacing);
    const rawColorIndex =
      (((safeSeat - 1) % SEAT_PALETTE_COUNT) + SEAT_PALETTE_COUNT) % SEAT_PALETTE_COUNT;
    const colorIndex = rawColorIndex === 0 ? 0 : rawColorIndex;
    const trimmedName = player.displayName?.trim();
    const displayName =
      trimmedName && trimmedName.length > 0 ? trimmedName : `座位 ${safeSeat}`;

    return {
      userId: player.userId,
      displayName,
      seat: safeSeat,
      relativeIndex,
      isSelf: selfIndex >= 0 && relativeIndex === 0,
      x,
      z,
      angleRad,
      facingAngle,
      colorIndex,
    };
  });
}
