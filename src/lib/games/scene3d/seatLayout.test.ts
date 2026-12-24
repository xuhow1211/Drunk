/**
 * 3D 酒吧牌桌多人座位環形配置（seatLayout.ts）的單元測試。
 */
import { describe, expect, it } from 'vitest';
import {
  computeSeatLayout,
  DEFAULT_SEAT_RADIUS_X,
  DEFAULT_SEAT_RADIUS_Z,
} from './seatLayout';

function makePlayers(seats: readonly number[]) {
  return seats.map((seat) => ({
    userId: `u-${seat}`,
    seat,
    displayName: `玩家${seat}`,
  }));
}

describe('computeSeatLayout：空陣列與單人邊界', () => {
  it('空玩家陣列回傳空陣列', () => {
    expect(computeSeatLayout([], null)).toEqual([]);
    expect(computeSeatLayout([], 'u-1')).toEqual([]);
  });

  it('單人時鎖定於正下方 6 點鐘位且無 -0', () => {
    const seats = computeSeatLayout(makePlayers([3]), 'u-3');
    expect(seats).toHaveLength(1);
    const self = seats[0];
    expect(self).toBeDefined();
    if (!self) return;

    expect(self.userId).toBe('u-3');
    expect(self.seat).toBe(3);
    expect(self.relativeIndex).toBe(0);
    expect(self.isSelf).toBe(true);
    expect(self.angleRad).toBeCloseTo(Math.PI / 2, 12);
    expect(self.x).toBe(0);
    expect(Object.is(self.x, -0)).toBe(false);
    expect(self.z).toBeCloseTo(DEFAULT_SEAT_RADIUS_Z, 12);
    expect(self.facingAngle).toBeCloseTo(Math.PI, 12);
    expect(self.colorIndex).toBe(2);
  });
});

describe('computeSeatLayout：2～8 人幾何構圖與不變量', () => {
  it('2 人為正對坐（6 點鐘對 12 點鐘）', () => {
    const seats = computeSeatLayout(makePlayers([1, 2]), 'u-1');
    expect(seats).toHaveLength(2);
    const [self, opp] = seats;
    expect(self).toBeDefined();
    expect(opp).toBeDefined();
    if (!self || !opp) return;

    expect(self.angleRad).toBeCloseTo(Math.PI / 2, 12);
    expect(self.x).toBe(0);
    expect(self.z).toBeCloseTo(DEFAULT_SEAT_RADIUS_Z, 12);
    expect(self.facingAngle).toBeCloseTo(Math.PI, 12);

    expect(opp.angleRad).toBeCloseTo((3 * Math.PI) / 2, 12);
    expect(opp.x).toBe(0);
    expect(opp.z).toBeCloseTo(-DEFAULT_SEAT_RADIUS_Z, 12);
    expect(opp.facingAngle).toBe(0);
  });

  it('3～5 人對手全部布於上半圓弧（z <= 0），保留自己兩側視野', () => {
    for (const count of [3, 4, 5]) {
      const players = makePlayers(Array.from({ length: count }, (_, i) => i + 1));
      const seats = computeSeatLayout(players, 'u-1');
      expect(seats).toHaveLength(count);
      for (let i = 1; i < seats.length; i += 1) {
        const opp = seats[i];
        expect(opp).toBeDefined();
        if (!opp) continue;
        expect(opp.z).toBeLessThanOrEqual(1e-12);
      }
    }
  });

  it('6～8 人展開為橢圓馬蹄形，8 人精準命中每 45° 節點', () => {
    for (const count of [6, 7, 8]) {
      const players = makePlayers(Array.from({ length: count }, (_, i) => i + 1));
      const seats = computeSeatLayout(players, 'u-1');
      expect(seats).toHaveLength(count);
      // 6～8 人兩端對手應越過中線進入下半場側翼（z > 0）
      expect(seats[1]?.z).toBeGreaterThan(0);
      expect(seats[count - 1]?.z).toBeGreaterThan(0);
    }

    const eightSeats = computeSeatLayout(makePlayers([1, 2, 3, 4, 5, 6, 7, 8]), 'u-1');
    const expectedDegs = [90, 135, 180, 225, 270, 315, 360, 405];
    eightSeats.forEach((seat, idx) => {
      const expected = expectedDegs[idx];
      expect(expected).toBeDefined();
      if (expected === undefined) return;
      expect((seat.angleRad * 180) / Math.PI).toBeCloseTo(expected, 10);
    });
  });

  it('2～8 人全程維持：嚴格順時針遞增、左右鏡像對稱、局部 +Z 精準指向桌心、杯墊間距 >= 1.50', () => {
    for (let count = 2; count <= 8; count += 1) {
      const players = makePlayers(Array.from({ length: count }, (_, i) => i + 1));
      const seats = computeSeatLayout(players, 'u-1');

      expect(seats[0]?.isSelf).toBe(true);
      expect(seats[0]?.relativeIndex).toBe(0);

      // 順時針單調遞增與 mirror symmetry around 3π/2
      for (let i = 1; i < seats.length; i += 1) {
        const prev = seats[i - 1];
        const cur = seats[i];
        const mirror = seats[count - i];
        expect(prev).toBeDefined();
        expect(cur).toBeDefined();
        expect(mirror).toBeDefined();
        if (!prev || !cur || !mirror) continue;

        expect(cur.isSelf).toBe(false);
        expect(cur.relativeIndex).toBe(i);
        expect(cur.angleRad).toBeGreaterThan(prev.angleRad);
        expect(cur.angleRad + mirror.angleRad).toBeCloseTo(3 * Math.PI, 10);
      }

      // facingAngle 使 Three.js Object3D 局部 +Z = (sin α, 0, cos α) 精準指向 (-x, 0, -z)
      for (const seat of seats) {
        const dist = Math.hypot(seat.x, seat.z);
        expect(dist).toBeGreaterThan(0);
        const targetX = -seat.x / dist;
        const targetZ = -seat.z / dist;
        const forwardX = Math.sin(seat.facingAngle);
        const forwardZ = Math.cos(seat.facingAngle);
        const dot = forwardX * targetX + forwardZ * targetZ;
        expect(dot).toBeCloseTo(1, 12);
      }

      // 任意兩席杯墊中心距 >= 1.50（遠大於直徑 0.96，絕不重疊）
      let minDist = Number.POSITIVE_INFINITY;
      for (let i = 0; i < seats.length; i += 1) {
        for (let j = i + 1; j < seats.length; j += 1) {
          const a = seats[i];
          const b = seats[j];
          if (!a || !b) continue;
          minDist = Math.min(minDist, Math.hypot(a.x - b.x, a.z - b.z));
        }
      }
      expect(minDist).toBeGreaterThanOrEqual(1.5);
    }
  });
});

describe('computeSeatLayout：相對排序、不連續席位、觀戰者與異常值防禦', () => {
  it('不連續席位與未排序輸入依相對順時針旋轉，且絕不修改原陣列', () => {
    const input = makePlayers([5, 1, 3]);
    const snapshot = input.map((p) => ({ ...p }));

    const seats = computeSeatLayout(input, 'u-3');
    expect(input).toEqual(snapshot);
    expect(seats.map((s) => s.seat)).toEqual([3, 5, 1]);
    expect(seats.map((s) => s.isSelf)).toEqual([true, false, false]);

    const seats2 = computeSeatLayout(makePlayers([8, 2, 7]), 'u-7');
    expect(seats2.map((s) => s.seat)).toEqual([7, 8, 2]);
  });

  it('觀戰者（selfUserId 為 null 或不在玩家列中）以最小席位錨定 6 點鐘，且無人 isSelf', () => {
    const players = makePlayers([6, 2, 4]);

    const asNull = computeSeatLayout(players, null);
    expect(asNull.map((s) => s.seat)).toEqual([2, 4, 6]);
    expect(asNull.every((s) => !s.isSelf)).toBe(true);

    const asSpectator = computeSeatLayout(players, 'spectator-99');
    expect(asSpectator.map((s) => s.seat)).toEqual([2, 4, 6]);
    expect(asSpectator.every((s) => !s.isSelf)).toBe(true);
  });

  it('displayName 為 null 或空白時自動補成「座位 N」，有值時去前後空白', () => {
    const seats = computeSeatLayout(
      [
        { userId: 'a', seat: 1, displayName: null },
        { userId: 'b', seat: 2, displayName: '   ' },
        { userId: 'c', seat: 3, displayName: '  阿明  ' },
      ],
      'a',
    );
    expect(seats.map((s) => s.displayName)).toEqual(['座位 1', '座位 2', '阿明']);
  });

  it('colorIndex 安全對應 0..7，且非有限 seat 值不會破壞排序或產生 NaN', () => {
    const seats = computeSeatLayout(
      [
        { userId: 'u-nan', seat: Number.NaN, displayName: null },
        { userId: 'u-neg', seat: -3, displayName: '負席' },
        { userId: 'u-zero', seat: 0, displayName: '零席' },
        { userId: 'u-nine', seat: 9, displayName: '九席' },
      ],
      null,
    );

    expect(seats).toHaveLength(4);
    for (const s of seats) {
      expect(Number.isFinite(s.seat)).toBe(true);
      expect(Number.isFinite(s.x)).toBe(true);
      expect(Number.isFinite(s.z)).toBe(true);
      expect(Number.isFinite(s.facingAngle)).toBe(true);
      expect(s.colorIndex).toBeGreaterThanOrEqual(0);
      expect(s.colorIndex).toBeLessThanOrEqual(7);
      expect(Object.is(s.colorIndex, -0)).toBe(false);
    }

    const byId = new Map(seats.map((s) => [s.userId, s]));
    expect(byId.get('u-nan')?.seat).toBe(1);
    expect(byId.get('u-nan')?.colorIndex).toBe(0);
    expect(byId.get('u-zero')?.colorIndex).toBe(7);
    expect(byId.get('u-neg')?.colorIndex).toBe(4);
    expect(byId.get('u-nine')?.colorIndex).toBe(0);
  });

  it('自訂 rx / rz 生效，非法半徑回退至預設值；超過 8 人仍能穩定排布', () => {
    const custom = computeSeatLayout(makePlayers([1, 2, 3, 4]), 'u-1', { rx: 4, rz: 3 });
    expect(custom[0]?.z).toBeCloseTo(3, 12);

    const invalidOpt = computeSeatLayout(makePlayers([1, 2]), 'u-1', {
      rx: Number.NaN,
      rz: -5,
    });
    expect(invalidOpt[0]?.z).toBeCloseTo(DEFAULT_SEAT_RADIUS_Z, 12);
    expect(DEFAULT_SEAT_RADIUS_X).toBe(2.4);

    const tenPlayers = makePlayers(Array.from({ length: 10 }, (_, i) => i + 1));
    const tenSeats = computeSeatLayout(tenPlayers, 'u-1');
    expect(tenSeats).toHaveLength(10);
    for (let i = 1; i < tenSeats.length; i += 1) {
      expect(tenSeats[i]?.angleRad).toBeGreaterThan(tenSeats[i - 1]?.angleRad ?? 0);
    }
  });
});
