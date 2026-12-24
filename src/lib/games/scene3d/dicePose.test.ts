/**
 * 3D 骰子決定性朝向與盅內防重疊散佈（dicePose.ts）的單元測試。
 */
import { describe, expect, it } from 'vitest';
import type { DieFace } from './types';
import {
  composeDieQuaternion,
  DEFAULT_CUP_INNER_RADIUS,
  DEFAULT_DIE_SIZE,
  DICE_FACE_NORMALS,
  DICE_MATERIAL_FACE_ORDER,
  FACE_UP_QUATERNION,
  layoutDiceInCup,
  normalizeDieFace,
  type QuatTuple,
} from './dicePose';

const ALL_FACES: readonly DieFace[] = [1, 2, 3, 4, 5, 6];

/** 以純四元數三明治積 q * (v, 0) * q⁻¹ 旋轉 3D 向量（不依賴 Three.js）。 */
function rotateVecByQuat(
  v: readonly [number, number, number],
  q: QuatTuple,
): [number, number, number] {
  const [vx, vy, vz] = v;
  const { x: qx, y: qy, z: qz, w: qw } = q;

  // t = 2 * cross(q.xyz, v)
  const tx = 2 * (qy * vz - qz * vy);
  const ty = 2 * (qz * vx - qx * vz);
  const tz = 2 * (qx * vy - qy * vx);

  // v' = v + qw * t + cross(q.xyz, t)
  return [
    vx + qw * tx + (qy * tz - qz * ty),
    vy + qw * ty + (qz * tx - qx * tz),
    vz + qw * tz + (qx * ty - qy * tx),
  ];
}

function quatLength(q: QuatTuple): number {
  return Math.hypot(q.x, q.y, q.z, q.w);
}

describe('DICE_MATERIAL_FACE_ORDER 與 DICE_FACE_NORMALS：對面和為 7', () => {
  it('6 面材質順序對應 BoxGeometry (+X, -X, +Y, -Y, +Z, -Z) 且對面和恆為 7', () => {
    expect(DICE_MATERIAL_FACE_ORDER).toEqual([3, 4, 1, 6, 2, 5]);
    expect(DICE_MATERIAL_FACE_ORDER[0] + DICE_MATERIAL_FACE_ORDER[1]).toBe(7);
    expect(DICE_MATERIAL_FACE_ORDER[2] + DICE_MATERIAL_FACE_ORDER[3]).toBe(7);
    expect(DICE_MATERIAL_FACE_ORDER[4] + DICE_MATERIAL_FACE_ORDER[5]).toBe(7);

    for (const face of ALL_FACES) {
      const opp = (7 - face) as DieFace;
      const n = DICE_FACE_NORMALS[face];
      const nOpp = DICE_FACE_NORMALS[opp];
      expect(n[0] + nOpp[0]).toBe(0);
      expect(n[1] + nOpp[1]).toBe(0);
      expect(n[2] + nOpp[2]).toBe(0);
    }
  });
});

describe('FACE_UP_QUATERNION 與 composeDieQuaternion：決定性朝向精度', () => {
  it('6 個基礎四元數皆為單位長度，且將目標面精準轉至 +Y、對面轉至 -Y（誤差 < 1e-6）', () => {
    for (const face of ALL_FACES) {
      const q = FACE_UP_QUATERNION[face];
      expect(quatLength(q)).toBeCloseTo(1, 12);

      const rotatedTop = rotateVecByQuat(DICE_FACE_NORMALS[face], q);
      expect(Math.hypot(rotatedTop[0], rotatedTop[1] - 1, rotatedTop[2])).toBeLessThan(1e-6);

      const oppFace = (7 - face) as DieFace;
      const rotatedBottom = rotateVecByQuat(DICE_FACE_NORMALS[oppFace], q);
      expect(Math.hypot(rotatedBottom[0], rotatedBottom[1] + 1, rotatedBottom[2])).toBeLessThan(
        1e-6,
      );
    }
  });

  it('composeDieQuaternion 左乘任意水平偏航角後，目標面法向量仍鎖定 +Y 且側面實際繞 +Y 旋轉', () => {
    const yawSamples = [0, Math.PI / 6, Math.PI / 2, Math.PI, -Math.PI / 3, -2.3, 4.7, 10];
    for (const face of ALL_FACES) {
      const baseQ = FACE_UP_QUATERNION[face];
      // 挑選一條與目標面正交的側面法向量驗證水平偏航確實生效
      const sideFace: DieFace = face === 1 || face === 6 ? 2 : 1;
      const baseSideWorld = rotateVecByQuat(DICE_FACE_NORMALS[sideFace], baseQ);

      for (const yaw of yawSamples) {
        const q = composeDieQuaternion(face, yaw);
        expect(quatLength(q)).toBeCloseTo(1, 12);

        const top = rotateVecByQuat(DICE_FACE_NORMALS[face], q);
        expect(Math.hypot(top[0], top[1] - 1, top[2])).toBeLessThan(1e-6);

        // 驗證側面向量確實繞世界 +Y 轉動了 yaw（cos/sin 變換）
        const side = rotateVecByQuat(DICE_FACE_NORMALS[sideFace], q);
        const expectedSideX = baseSideWorld[0] * Math.cos(yaw) + baseSideWorld[2] * Math.sin(yaw);
        const expectedSideZ = -baseSideWorld[0] * Math.sin(yaw) + baseSideWorld[2] * Math.cos(yaw);
        expect(Math.hypot(side[0] - expectedSideX, side[1], side[2] - expectedSideZ)).toBeLessThan(
          1e-6,
        );
      }
    }
  });

  it('normalizeDieFace 與 composeDieQuaternion 安全處理越界或非有限參數', () => {
    expect(normalizeDieFace(0)).toBe(1);
    expect(normalizeDieFace(-5)).toBe(1);
    expect(normalizeDieFace(7)).toBe(6);
    expect(normalizeDieFace(2.6)).toBe(3);
    expect(normalizeDieFace(Number.NaN)).toBe(1);
    expect(normalizeDieFace(Number.POSITIVE_INFINITY)).toBe(1);

    const qFallback = composeDieQuaternion(Number.NaN, Number.NaN);
    expect(quatLength(qFallback)).toBeCloseTo(1, 12);
    const top = rotateVecByQuat(DICE_FACE_NORMALS[1], qFallback);
    expect(Math.hypot(top[0], top[1] - 1, top[2])).toBeLessThan(1e-6);
  });
});

describe('layoutDiceInCup：決定性、防穿壁與防重疊驗證', () => {
  it('相同輸入與種子產出完全一致的結果；不同種子產出不同散佈', () => {
    const dice = [1, 3, 5, 2, 6];
    const runA = layoutDiceInCup(dice, DEFAULT_CUP_INNER_RADIUS, DEFAULT_DIE_SIZE, 'session-1:r1:u1');
    const runB = layoutDiceInCup(dice, DEFAULT_CUP_INNER_RADIUS, DEFAULT_DIE_SIZE, 'session-1:r1:u1');
    const runC = layoutDiceInCup(dice, DEFAULT_CUP_INNER_RADIUS, DEFAULT_DIE_SIZE, 'session-1:r2:u1');

    expect(runA).toEqual(runB);
    expect(runA).not.toEqual(runC);

    // 數字種子正規化 -0 與 0
    expect(layoutDiceInCup(dice, 0.38, 0.155, -0)).toEqual(
      layoutDiceInCup(dice, 0.38, 0.155, 0),
    );
  });

  it('1～5 顆骰子在多種種子與不同杯徑比下，0 穿壁、0 重疊且朝上點數 100% 吻合輸入', () => {
    const configs: readonly { readonly cupR: number; readonly dieSize: number }[] = [
      { cupR: DEFAULT_CUP_INNER_RADIUS, dieSize: DEFAULT_DIE_SIZE }, // 預設比例 2.45x
      { cupR: DEFAULT_DIE_SIZE * 2.0, dieSize: DEFAULT_DIE_SIZE }, // 緊湊可行比例 2.0x (> 1.9101)
      { cupR: 1.2, dieSize: DEFAULT_DIE_SIZE }, // 大杯寬鬆比例
    ];

    for (const { cupR, dieSize } of configs) {
      const maxCenterR = cupR - dieSize * Math.SQRT1_2;
      const minPairDist = dieSize * Math.SQRT2;

      for (let count = 1; count <= 5; count += 1) {
        const dice = Array.from({ length: count }, (_, i) => ((i * 2) % 6) + 1);

        for (let seedIdx = 0; seedIdx < 50; seedIdx += 1) {
          const seed = seedIdx % 2 === 0 ? `seed-${count}-${seedIdx}` : seedIdx * 97 + count;
          const poses = layoutDiceInCup(dice, cupR, dieSize, seed);
          expect(poses).toHaveLength(count);

          for (let i = 0; i < poses.length; i += 1) {
            const p = poses[i];
            expect(p).toBeDefined();
            if (!p) continue;

            // 點數與四元數 +Y 朝向檢查
            expect(p.face).toBe(dice[i]);
            expect(quatLength(p.quaternion)).toBeCloseTo(1, 12);
            const up = rotateVecByQuat(DICE_FACE_NORMALS[p.face], p.quaternion);
            expect(Math.hypot(up[0], up[1] - 1, up[2])).toBeLessThan(1e-6);

            // 盅壁內界檢查
            expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(maxCenterR + 1e-9);

            // 任兩顆不重疊檢查（即使各自旋轉 45°）
            for (let j = i + 1; j < poses.length; j += 1) {
              const q = poses[j];
              if (!q) continue;
              expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThanOrEqual(minPairDist - 1e-9);
            }
          }
        }
      }
    }
  });

  it('邊界與對抗輸入（空陣列、越界點數、極窄杯徑、0/NaN 尺寸與 >5 顆）皆有限無 NaN', () => {
    expect(layoutDiceInCup([], 0.38, 0.155, 'empty')).toEqual([]);

    // 越界與 NaN 點數自動夾限
    const clamped = layoutDiceInCup([0, 7, Number.NaN], 0.38, 0.155, 'bad-faces');
    expect(clamped.map((p) => p.face)).toEqual([1, 6, 1]);

    // 不可能容納的極窄杯徑（5 顆塞入 R=0.10, s=0.16）
    const tight = layoutDiceInCup([1, 2, 3, 4, 5], 0.1, 0.16, 'impossible-tight');
    expect(tight).toHaveLength(5);
    for (const p of tight) {
      expect(Number.isFinite(p.x)).toBe(true);
      expect(Number.isFinite(p.z)).toBe(true);
      expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(0.1 + 1e-9);
    }

    // 0 / 負數 / NaN 尺寸
    const degenerate = layoutDiceInCup([4, 2], -1, Number.NaN, Number.NaN);
    expect(degenerate).toHaveLength(2);
    for (const p of degenerate) {
      expect(p.x).toBe(0);
      expect(p.z).toBe(0);
      expect(quatLength(p.quaternion)).toBeCloseTo(1, 12);
    }

    // >5 顆防禦分支（6 顆與 7 顆於預設尺寸 0.38 / 0.155 仍滿足 0 穿壁 0 重疊）
    for (const extraCount of [6, 7]) {
      const dice = Array.from({ length: extraCount }, (_, i) => (i % 6) + 1);
      const poses = layoutDiceInCup(dice, DEFAULT_CUP_INNER_RADIUS, DEFAULT_DIE_SIZE, `extra-${extraCount}`);
      expect(poses).toHaveLength(extraCount);
      const maxCenterR = DEFAULT_CUP_INNER_RADIUS - DEFAULT_DIE_SIZE * Math.SQRT1_2;
      const minPairDist = DEFAULT_DIE_SIZE * Math.SQRT2;
      for (let i = 0; i < poses.length; i += 1) {
        const p = poses[i];
        if (!p) continue;
        expect(Math.hypot(p.x, p.z)).toBeLessThanOrEqual(maxCenterR + 1e-9);
        for (let j = i + 1; j < poses.length; j += 1) {
          const q = poses[j];
          if (!q) continue;
          expect(Math.hypot(p.x - q.x, p.z - q.z)).toBeGreaterThanOrEqual(minPairDist - 1e-9);
        }
      }
    }

    // 極端有限半徑（逼近 Number.MAX_VALUE）亦絕不因中間項溢位產生 NaN / ±Infinity
    for (const [cupR, dieSize] of [
      [1e308, 3e307],
      [1e308, 6e307],
    ] as const) {
      for (let count = 1; count <= 5; count += 1) {
        const dice = Array.from({ length: count }, (_, i) => (i % 6) + 1);
        const poses = layoutDiceInCup(dice, cupR, dieSize, `extreme-${cupR}-${count}`);
        expect(poses).toHaveLength(count);
        for (const p of poses) {
          expect(Number.isFinite(p.x)).toBe(true);
          expect(Number.isFinite(p.z)).toBe(true);
          expect(Number.isFinite(p.yaw)).toBe(true);
          expect(quatLength(p.quaternion)).toBeCloseTo(1, 12);
        }
      }
    }
  });
});
