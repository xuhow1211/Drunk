/**
 * 3D 骰子決定性朝向與盅內防重疊散佈演算法（純數學模組，不含 Three.js 依賴）。
 *
 * 伺服端 Postgres `_roll_many` 已權威決定每顆骰子的點數（1～6），
 * 本模組提供：
 * 1. 與 Three.js BoxGeometry / RoundedBoxGeometry 6 面材質群組（+X, -X, +Y, -Y, +Z, -Z）
 *    嚴格對齊的局部法向量與單位四元數 `FACE_UP_QUATERNION[1..6]`（對面點數和恆為 7）
 * 2. 左乘水平偏航合成 `composeDieQuaternion(face, yawRad) = qYaw * qFace`，
 *    保證任意水平轉角下指定點數面法向量恆精準朝向世界 +Y
 * 3. 基於三角不等式認證安全包絡的 `layoutDiceInCup`，確保 1～5 顆骰子
 *    即使旋轉 45° 也絕不互相穿插或穿出骰盅內壁，且同一種子完全可重現
 */
import type { DieFace } from './types';

/** 單位四元數資料結構（對齊 Three.js Quaternion 分量順序）。 */
export interface QuatTuple {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

/** 單顆骰子在所屬骰盅局部座標系中的落地姿勢（y 由 3D 網格固定於 dieSize / 2）。 */
export interface DieLocalPose {
  /** 盅內局部 X 座標。 */
  readonly x: number;
  /** 盅內局部 Z 座標。 */
  readonly z: number;
  /** 繞世界 +Y 的水平偏航角（弳度，[-π, π]）。 */
  readonly yaw: number;
  /** 正規化後的朝上點數（1～6）。 */
  readonly face: DieFace;
  /** 讓 `face` 精準朝向 +Y 且套用 `yaw` 的單位四元數。 */
  readonly quaternion: QuatTuple;
}

/** 共用世界尺度建議值：骰盅內徑（搭配外徑 0.42、杯墊半徑 0.48）。 */
export const DEFAULT_CUP_INNER_RADIUS = 0.38;

/** 共用世界尺度建議值：導角骰子邊長（cupInnerRadius / dieSize ≈ 2.45，5 顆仍有充裕間隙）。 */
export const DEFAULT_DIE_SIZE = 0.155;

/**
 * Three.js BoxGeometry / RoundedBoxGeometry 的 6 面材質群組點數順序：
 * - index 0 (+X) = 3 點
 * - index 1 (-X) = 4 點
 * - index 2 (+Y) = 1 點
 * - index 3 (-Y) = 6 點
 * - index 4 (+Z) = 2 點
 * - index 5 (-Z) = 5 點
 * 對面點數和為 7（1↔6、2↔5、3↔4），且 (+Y × +Z) · (+X) = +1 符合標準西方骰子手性。
 */
export const DICE_MATERIAL_FACE_ORDER: readonly [
  DieFace,
  DieFace,
  DieFace,
  DieFace,
  DieFace,
  DieFace,
] = [3, 4, 1, 6, 2, 5] as const;

/** 各點數面在未旋轉骰子局部空間中的單位法向量。 */
export const DICE_FACE_NORMALS: Record<DieFace, readonly [number, number, number]> = {
  1: [0, 1, 0],
  2: [0, 0, 1],
  3: [1, 0, 0],
  4: [-1, 0, 0],
  5: [0, 0, -1],
  6: [0, -1, 0],
};

const SQRT1_2 = Math.SQRT1_2;

/**
 * 將指定點數面轉至世界正上方 +Y = (0, 1, 0) 的精確單位四元數表：
 * - 1 (+Y): 單位元 0°
 * - 2 (+Z): 繞 +X 旋轉 -90°
 * - 3 (+X): 繞 +Z 旋轉 +90°
 * - 4 (-X): 繞 +Z 旋轉 -90°
 * - 5 (-Z): 繞 +X 旋轉 +90°
 * - 6 (-Y): 繞 +X 旋轉 180°
 */
export const FACE_UP_QUATERNION: Record<DieFace, QuatTuple> = {
  1: { x: 0, y: 0, z: 0, w: 1 },
  2: { x: -SQRT1_2, y: 0, z: 0, w: SQRT1_2 },
  3: { x: 0, y: 0, z: SQRT1_2, w: SQRT1_2 },
  4: { x: 0, y: 0, z: -SQRT1_2, w: SQRT1_2 },
  5: { x: SQRT1_2, y: 0, z: 0, w: SQRT1_2 },
  6: { x: 1, y: 0, z: 0, w: 0 },
};

function normalizeZero(value: number): number {
  return value === 0 ? 0 : value;
}

/**
 * 將任意數值安全正規化為合法骰面（1～6）；非有限值回退為 1。
 *
 * @param face 原始骰面數值
 */
export function normalizeDieFace(face: number): DieFace {
  if (!Number.isFinite(face)) {
    return 1;
  }
  const clamped = Math.min(6, Math.max(1, Math.round(face)));
  return clamped as DieFace;
}

/**
 * 合成決定性骰子姿態四元數：`q = qYaw(yawRad) * FACE_UP_QUATERNION[face]`。
 *
 * 採用左乘順序：先將指定點數面轉正朝向 +Y，再繞世界 +Y 旋轉水平偏航角，
 * 因此不論 `yawRad` 為何值，目標點數面法向量永遠鎖定於 (0, 1, 0)。
 *
 * @param face 欲朝上的點數（1～6，越界或非有限值會自動安全夾限）
 * @param yawRad 繞世界 +Y 的水平偏航角（弳度；非有限值視為 0）
 */
export function composeDieQuaternion(face: number, yawRad: number): QuatTuple {
  const safeFace = normalizeDieFace(face);
  const base = FACE_UP_QUATERNION[safeFace];
  const safeYaw = Number.isFinite(yawRad) ? yawRad : 0;
  const half = safeYaw * 0.5;
  const sy = Math.sin(half);
  const cy = Math.cos(half);

  // Hamilton 乘積 (0, sy, 0, cy) * (bx, by, bz, bw)
  const rawX = cy * base.x + sy * base.z;
  const rawY = cy * base.y + sy * base.w;
  const rawZ = cy * base.z - sy * base.x;
  const rawW = cy * base.w - sy * base.y;
  const length = Math.hypot(rawX, rawY, rawZ, rawW) || 1;

  return {
    x: normalizeZero(rawX / length),
    y: normalizeZero(rawY / length),
    z: normalizeZero(rawZ / length),
    w: normalizeZero(rawW / length),
  };
}

/** FNV-1a 32-bit 雜湊，穩定接受字串與數字種子（並正規化 -0 / NaN / Infinity）。 */
function hashSeed(seed: string | number): number {
  const text =
    typeof seed === 'number'
      ? `n:${Number.isFinite(seed) ? (Object.is(seed, -0) ? 0 : seed) : 0}`
      : `s:${seed}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** Mulberry32 決定性偽亂數產生器，回傳 [0, 1) 均勻分布浮點數。 */
function createPrng(seed: string | number): () => number {
  let state = hashSeed(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildPose(x: number, z: number, rawFace: number, prng: () => number): DieLocalPose {
  const face = normalizeDieFace(rawFace);
  const yaw = normalizeZero((prng() * 2 - 1) * Math.PI);
  return {
    x: normalizeZero(x),
    z: normalizeZero(z),
    yaw,
    face,
    quaternion: composeDieQuaternion(face, yaw),
  };
}

/**
 * 計算骰盅內 1～5 顆（亦安全支援 0 或 >5 顆）骰子的決定性防重疊落地姿勢。
 *
 * 對於可行範圍內（`cupInnerRadius >= rDie + minRingR`）的 2～5 顆骰子，
 * 以旋轉正 k 邊形搭配三角不等式認證的安全圓盤擾動半徑 `jMax` 配置：
 * - 每顆中心半徑恆滿足 `hypot(x, z) <= cupInnerRadius - dieSize * √2 / 2`（絕不穿壁）
 * - 任兩顆中心距離恆滿足 `hypot(dx, dz) >= dieSize * √2`（任意水平轉角皆不穿插）
 * - 遇到不可能容納的極窄半徑或無效參數時，平穩降級為有限對稱分布，不拋錯、無 NaN。
 *
 * @param dice 伺服端回傳的該玩家骰子點數陣列
 * @param cupInnerRadius 骰盅底盤內徑
 * @param dieSize 單顆骰子邊長
 * @param seed 決定性種子（建議使用 `${sessionId}:${roundNo}:${userId}`）
 */
export function layoutDiceInCup(
  dice: readonly number[],
  cupInnerRadius: number,
  dieSize: number,
  seed: string | number,
): DieLocalPose[] {
  const count = dice.length;
  if (count === 0) {
    return [];
  }

  const prng = createPrng(seed);
  const safeCupR = Number.isFinite(cupInnerRadius) && cupInnerRadius > 0 ? cupInnerRadius : 0;
  const safeDie = Number.isFinite(dieSize) && dieSize > 0 ? dieSize : 0;
  const rDie = safeDie * SQRT1_2;
  const minCenterDist = safeDie * Math.SQRT2;
  const maxCenterR = Math.max(0, safeCupR - rDie);
  const baseAngle = prng() * Math.PI * 2;

  if (count === 1) {
    const face = dice[0] ?? 1;
    const wallMargin = Math.min(safeDie * 0.08, maxCenterR * 0.25);
    const usableR = Math.max(0, maxCenterR - wallMargin);
    const radial = Math.sqrt(prng()) * Math.min(usableR, safeDie * 0.3);
    const x = radial * Math.cos(baseAngle);
    const z = radial * Math.sin(baseAngle);
    return [buildPose(x, z, face, prng)];
  }

  if (count <= 5) {
    const chordFactor = 2 * Math.sin(Math.PI / count);
    const minRingR = minCenterDist / chordFactor;
    const poses: DieLocalPose[] = [];

    if (safeDie > 0 && maxCenterR >= minRingR) {
      const slack = maxCenterR - minRingR;
      const wallMargin = Math.min(safeDie * 0.04, slack * 0.2);
      const remainingSlack = Math.max(0, maxCenterR - wallMargin - minRingR);
      const pairMargin = Math.min(safeDie * 0.06, remainingSlack * chordFactor * 0.3);

      const rOuter = maxCenterR - wallMargin;
      const dTarget = minCenterDist + pairMargin;
      const rFloor = dTarget / chordFactor;
      const rCap = Math.max(rFloor, Math.min(rOuter, minRingR + safeDie * 0.6));

      const denom = 2 + chordFactor;
      const rOpt = (2 / denom) * rCap + (1 / denom) * dTarget;
      const jRaw = Math.max(0, (chordFactor / denom) * rCap - (1 / denom) * dTarget);
      const jMax = Math.min(safeDie * 0.22, jRaw * 0.98);

      for (let i = 0; i < count; i += 1) {
        const theta = baseAngle + (i * Math.PI * 2) / count;
        const jAngle = prng() * Math.PI * 2;
        const jMag = Math.sqrt(prng()) * jMax;
        const x = rOpt * Math.cos(theta) + jMag * Math.cos(jAngle);
        const z = rOpt * Math.sin(theta) + jMag * Math.sin(jAngle);
        poses.push(buildPose(x, z, dice[i] ?? 1, prng));
      }
      return poses;
    }

    // 無法容納或邊長為 0 時的平穩對稱退路（絕不超出盅壁且無 NaN）
    const rFallback = maxCenterR > 0 ? maxCenterR : safeCupR * 0.45;
    for (let i = 0; i < count; i += 1) {
      const theta = baseAngle + (i * Math.PI * 2) / count;
      const x = rFallback * Math.cos(theta);
      const z = rFallback * Math.sin(theta);
      poses.push(buildPose(x, z, dice[i] ?? 1, prng));
    }
    return poses;
  }

  // 防禦性分支（>5 顆）：中心 1 顆 + 外環 (count - 1) 顆
  const ringCount = count - 1;
  const ringChordFactor = 2 * Math.sin(Math.PI / ringCount);
  const minRingR = Math.max(minCenterDist, minCenterDist / ringChordFactor);
  const rRing =
    safeDie > 0 && maxCenterR >= minRingR
      ? Math.min(
          maxCenterR - Math.min(safeDie * 0.02, (maxCenterR - minRingR) * 0.2),
          Math.max(minRingR, (minRingR + maxCenterR) * 0.5),
        )
      : maxCenterR > 0
        ? maxCenterR
        : safeCupR * 0.45;

  const poses: DieLocalPose[] = [buildPose(0, 0, dice[0] ?? 1, prng)];
  for (let i = 1; i < count; i += 1) {
    const theta = baseAngle + ((i - 1) * Math.PI * 2) / ringCount;
    const x = rRing * Math.cos(theta);
    const z = rRing * Math.sin(theta);
    poses.push(buildPose(x, z, dice[i] ?? 1, prng));
  }
  return poses;
}
