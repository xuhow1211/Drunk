/**
 * 3D 酒吧牌桌 5 態鏡頭編排與阻尼狀態機（cameraChoreography.ts）的單元測試。
 */
import { describe, expect, it } from 'vitest';
import type { SceneChoreographyState } from './types';
import {
  clampSafeDragOffset,
  CLOSE_UP_FOV,
  CLOSE_UP_FRAME_HALF_EXTENT,
  computeCloseUpDistance,
  dampCameraPose,
  getTargetCameraPose,
  MAX_CAMERA_DT_SEC,
  MAX_DRAG_PITCH_RAD,
  MAX_DRAG_YAW_RAD,
  MIN_DRAG_PITCH_RAD,
  PEEK_OPEN_THRESHOLD,
  resolveChoreographyState,
  SLAM_MICRO_SHAKE_DURATION_SEC,
  type CameraPose,
} from './cameraChoreography';

function measureElevationDeg(pose: CameraPose): number {
  const dx = pose.position.x - pose.lookAt.x;
  const dy = pose.position.y - pose.lookAt.y;
  const dz = pose.position.z - pose.lookAt.z;
  const horiz = Math.hypot(dx, dz);
  return (Math.atan2(dy, horiz) * 180) / Math.PI;
}

function measureDistance(pose: CameraPose): number {
  return Math.hypot(
    pose.position.x - pose.lookAt.x,
    pose.position.y - pose.lookAt.y,
    pose.position.z - pose.lookAt.z,
  );
}

function visibleHalfWidthAtLookAt(pose: CameraPose, aspect: number): number {
  const dist = measureDistance(pose);
  const halfFovRad = ((pose.fov * Math.PI) / 180) / 2;
  return dist * Math.tan(halfFovRad) * aspect;
}

describe('resolveChoreographyState：完整優先序與 await_ack 防護', () => {
  it('非空 winnerUserId 或 ended 狀態最高優先進入 GAME_OVER_ORBIT', () => {
    expect(
      resolveChoreographyState({
        winnerUserId: 'winner-1',
        hasActiveReveal: true,
        roundStatus: 'resolving',
        isShaking: true,
        isBidPulsing: true,
        peekAmount: 1,
        selfEliminated: false,
      }),
    ).toBe('GAME_OVER_ORBIT');

    expect(
      resolveChoreographyState({
        winnerUserId: null,
        hasActiveReveal: false,
        roundStatus: 'ended',
        isShaking: false,
        isBidPulsing: false,
        peekAmount: 0,
        selfEliminated: false,
      }),
    ).toBe('GAME_OVER_ORBIT');

    // 空字串不視為已有勝者
    expect(
      resolveChoreographyState({
        winnerUserId: '',
        hasActiveReveal: false,
        roundStatus: 'bidding',
        isShaking: false,
        isBidPulsing: false,
        peekAmount: 0,
        selfEliminated: false,
      }),
    ).toBe('PEEK_IDLE');
  });

  it('hasActiveReveal / resolving / round_end 優先於搖骰、喊牌與偷看進入 REVEAL_ALL', () => {
    for (const override of [
      { hasActiveReveal: true, roundStatus: 'bidding' as const },
      { hasActiveReveal: false, roundStatus: 'resolving' as const },
      { hasActiveReveal: false, roundStatus: 'round_end' as const },
    ]) {
      expect(
        resolveChoreographyState({
          winnerUserId: null,
          ...override,
          isShaking: true,
          isBidPulsing: true,
          peekAmount: 1,
          selfEliminated: false,
        }),
      ).toBe('REVEAL_ALL');
    }
  });

  it('await_ack 期間：未關閉開盅條維持 REVEAL_ALL；已關閉開盅條必鎖定 PEEK_IDLE（不提前搖骰或拉近偷看）', () => {
    expect(
      resolveChoreographyState({
        winnerUserId: null,
        hasActiveReveal: true,
        roundStatus: 'await_ack',
        isShaking: false,
        isBidPulsing: false,
        peekAmount: 0,
        selfEliminated: false,
      }),
    ).toBe('REVEAL_ALL');

    expect(
      resolveChoreographyState({
        winnerUserId: null,
        hasActiveReveal: false,
        roundStatus: 'await_ack',
        isShaking: true,
        isBidPulsing: true,
        peekAmount: 1,
        selfEliminated: false,
      }),
    ).toBe('PEEK_IDLE');
  });

  it('bidding 優先序：SHAKE_SLAM > BID_PULSE > 未淘汰且超過門檻的 PEEK_OPEN > PEEK_IDLE', () => {
    const base = {
      winnerUserId: null,
      hasActiveReveal: false,
      roundStatus: 'bidding' as const,
      isShaking: false,
      isBidPulsing: false,
      peekAmount: 0,
      selfEliminated: false,
    };

    expect(
      resolveChoreographyState({ ...base, isShaking: true, isBidPulsing: true, peekAmount: 1 }),
    ).toBe('SHAKE_SLAM');
    expect(resolveChoreographyState({ ...base, isBidPulsing: true, peekAmount: 1 })).toBe(
      'BID_PULSE',
    );
    expect(
      resolveChoreographyState({ ...base, peekAmount: PEEK_OPEN_THRESHOLD + 0.01 }),
    ).toBe('PEEK_OPEN');
    expect(resolveChoreographyState({ ...base, peekAmount: 1 })).toBe('PEEK_OPEN');

    // 門檻以下、NaN 與已淘汰皆維持 PEEK_IDLE
    expect(resolveChoreographyState({ ...base, peekAmount: PEEK_OPEN_THRESHOLD })).toBe(
      'PEEK_IDLE',
    );
    expect(resolveChoreographyState({ ...base, peekAmount: -0.2 })).toBe('PEEK_IDLE');
    expect(resolveChoreographyState({ ...base, peekAmount: Number.NaN })).toBe('PEEK_IDLE');
    expect(
      resolveChoreographyState({ ...base, peekAmount: 1, selfEliminated: true }),
    ).toBe('PEEK_IDLE');
  });
});

describe('clampSafeDragOffset：拖曳安全夾限', () => {
  it('範圍內保留原值，越界夾限至 ±MAX_DRAG_YAW_RAD 與 [MIN_DRAG_PITCH_RAD, MAX_DRAG_PITCH_RAD]', () => {
    expect(clampSafeDragOffset({ yawOffset: 0.3, pitchOffset: -0.1 })).toEqual({
      yawOffset: 0.3,
      pitchOffset: -0.1,
    });

    expect(clampSafeDragOffset({ yawOffset: 100, pitchOffset: 100 })).toEqual({
      yawOffset: MAX_DRAG_YAW_RAD,
      pitchOffset: MAX_DRAG_PITCH_RAD,
    });

    expect(clampSafeDragOffset({ yawOffset: -100, pitchOffset: -100 })).toEqual({
      yawOffset: -MAX_DRAG_YAW_RAD,
      pitchOffset: MIN_DRAG_PITCH_RAD,
    });
  });

  it('非有限值安全重設為 +0（無 -0）', () => {
    const clean = clampSafeDragOffset({
      yawOffset: Number.NaN,
      pitchOffset: Number.POSITIVE_INFINITY,
    });
    expect(clean).toEqual({ yawOffset: 0, pitchOffset: 0 });

    const negZero = clampSafeDragOffset({ yawOffset: -0, pitchOffset: -0 });
    expect(Object.is(negZero.yawOffset, -0)).toBe(false);
    expect(Object.is(negZero.pitchOffset, -0)).toBe(false);
  });
});

describe('getTargetCameraPose：6 狀態姿態、直橫自適應與 reducedMotion', () => {
  const ALL_STATES: readonly SceneChoreographyState[] = [
    'SHAKE_SLAM',
    'PEEK_IDLE',
    'PEEK_OPEN',
    'BID_PULSE',
    'REVEAL_ALL',
    'GAME_OVER_ORBIT',
  ];

  it('所有 6 狀態在桌機、手機與極窄 9:16 比例下皆回傳有限座標、y > 0 且合理 FOV', () => {
    for (const state of ALL_STATES) {
      for (const aspect of [16 / 9, 1.35, 375 / 400, 9 / 16]) {
        const pose = getTargetCameraPose({
          state,
          aspect,
          peekAmount: 0.8,
          bidSeatPos: { x: 2.4, z: 0 },
          winnerSeatPos: { x: -2.4, z: 0 },
          orbitAngleRad: 0.5,
          shakeElapsedSec: 0.02,
          reducedMotion: false,
        });

        expect(Number.isFinite(pose.position.x)).toBe(true);
        expect(Number.isFinite(pose.position.y)).toBe(true);
        expect(Number.isFinite(pose.position.z)).toBe(true);
        expect(pose.position.y).toBeGreaterThan(0);
        expect(Number.isFinite(pose.lookAt.x)).toBe(true);
        expect(Number.isFinite(pose.lookAt.y)).toBe(true);
        expect(Number.isFinite(pose.lookAt.z)).toBe(true);
        expect(pose.fov).toBeGreaterThanOrEqual(30);
        expect(pose.fov).toBeLessThanOrEqual(65);
      }
    }
  });

  it('手機直向平滑放大 FOV 並拉遠距離，讓 Rx=3.60 的 8 人桌在所有比例完整入鏡；異常 aspect 不出 NaN', () => {
    const desktop = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 16 / 9,
      peekAmount: 0,
      reducedMotion: false,
    });
    const mobile = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 375 / 400,
      peekAmount: 0,
      reducedMotion: false,
    });
    const tallPhone = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 9 / 16,
      peekAmount: 0,
      reducedMotion: false,
    });

    expect(mobile.fov).toBeGreaterThan(desktop.fov);
    expect(tallPhone.fov).toBeGreaterThan(mobile.fov);
    expect(measureDistance(mobile)).toBeGreaterThan(measureDistance(desktop));
    expect(measureDistance(tallPhone)).toBeGreaterThan(measureDistance(mobile));

    // 外緣 Rx ≈ 3.60 須完整落入水平可視半寬內
    expect(visibleHalfWidthAtLookAt(desktop, 16 / 9)).toBeGreaterThan(3.6);
    expect(visibleHalfWidthAtLookAt(mobile, 375 / 400)).toBeGreaterThan(3.6);
    expect(visibleHalfWidthAtLookAt(tallPhone, 9 / 16)).toBeGreaterThan(3.6);

    for (const badAspect of [0, -1, Number.NaN, Number.POSITIVE_INFINITY, 0.01, 50]) {
      const p = getTargetCameraPose({
        state: 'PEEK_IDLE',
        aspect: badAspect,
        peekAmount: 0,
        reducedMotion: false,
      });
      expect(Number.isFinite(p.position.y)).toBe(true);
      expect(Number.isFinite(p.fov)).toBe(true);
    }
  });

  it('REVEAL_ALL 基礎仰角跨直橫比例精準維持 58.0°；極端拖曳嚴格受限於 [38°, 78°] 且 y > 0', () => {
    for (const aspect of [16 / 9, 375 / 400, 9 / 16]) {
      const neutral = getTargetCameraPose({
        state: 'REVEAL_ALL',
        aspect,
        peekAmount: 0,
        reducedMotion: false,
      });
      expect(measureElevationDeg(neutral)).toBeCloseTo(58, 5);
    }

    const lowDrag = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 16 / 9,
      peekAmount: 0,
      dragOffset: { yawOffset: -100, pitchOffset: -100 },
      reducedMotion: false,
    });
    const highDrag = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 16 / 9,
      peekAmount: 0,
      dragOffset: { yawOffset: 100, pitchOffset: 100 },
      reducedMotion: false,
    });

    expect(measureElevationDeg(lowDrag)).toBeCloseTo(38, 5);
    expect(measureElevationDeg(highDrag)).toBeCloseTo(78, 5);
    expect(lowDrag.position.y).toBeGreaterThan(0);
    expect(highDrag.position.y).toBeGreaterThan(0);
  });

  it('PEEK_OPEN 隨 peekAmount 平滑向 6 點鐘本地骰盅拉近，PEEK_IDLE 忽略殘留 peekAmount', () => {
    const idle0 = getTargetCameraPose({
      state: 'PEEK_IDLE',
      aspect: 16 / 9,
      peekAmount: 0,
      reducedMotion: false,
    });
    const idleStray = getTargetCameraPose({
      state: 'PEEK_IDLE',
      aspect: 16 / 9,
      peekAmount: 1,
      reducedMotion: false,
    });
    expect(idleStray).toEqual(idle0);

    const openHalf = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: 0.5,
      reducedMotion: false,
    });
    const openFull = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: 1,
      reducedMotion: false,
    });

    expect(measureDistance(openFull)).toBeLessThan(measureDistance(openHalf));
    expect(measureDistance(openHalf)).toBeLessThan(measureDistance(idle0));
    expect(openFull.lookAt.z).toBeGreaterThan(openHalf.lookAt.z);
    expect(openHalf.lookAt.z).toBeGreaterThan(idle0.lookAt.z);

    // 越界 / NaN peekAmount 安全夾限
    const openOver = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: 9,
      reducedMotion: false,
    });
    const openNan = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: Number.NaN,
      reducedMotion: false,
    });
    expect(openOver).toEqual(openFull);
    expect(openNan).toEqual(idle0);
  });

  it('PEEK_OPEN 滿開特寫鎖定本地骰盅，桌機與直向手機皆近距清晰且不裁切骰子', () => {
    for (const aspect of [16 / 9, 375 / 400, 9 / 16]) {
      const pose = getTargetCameraPose({
        state: 'PEEK_OPEN',
        aspect,
        peekAmount: 1,
        selfSeatPos: { x: 0, z: 1.9 },
        reducedMotion: false,
      });
      const expectedDist = computeCloseUpDistance(aspect);
      const halfFovRad = ((pose.fov * Math.PI) / 180) / 2;
      const halfHeight = expectedDist * Math.tan(halfFovRad);
      const halfWidth = visibleHalfWidthAtLookAt(pose, aspect);

      expect(pose.lookAt.x).toBeCloseTo(0, 5);
      expect(pose.lookAt.z).toBeCloseTo(1.9, 5);
      expect(pose.fov).toBeCloseTo(CLOSE_UP_FOV, 5);
      expect(measureDistance(pose)).toBeCloseTo(expectedDist, 5);
      expect(measureElevationDeg(pose)).toBeCloseTo(58, 5);
      // 完整框住骰盅半寬，同時維持緊湊特寫距離
      expect(halfWidth).toBeGreaterThanOrEqual(CLOSE_UP_FRAME_HALF_EXTENT - 1e-6);
      expect(halfHeight).toBeGreaterThanOrEqual(CLOSE_UP_FRAME_HALF_EXTENT - 1e-6);
    }

    // 桌機與 375px 手機舞台皆大幅拉近（< 2.2 世界單位）
    const desktop = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: 1,
      reducedMotion: false,
    });
    const mobile = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 375 / 400,
      peekAmount: 1,
      reducedMotion: false,
    });
    expect(measureDistance(desktop)).toBeLessThan(2.2);
    expect(measureDistance(mobile)).toBeLessThan(2.2);

    // 支援自訂自我座位座標
    const custom = getTargetCameraPose({
      state: 'PEEK_OPEN',
      aspect: 16 / 9,
      peekAmount: 1,
      selfSeatPos: { x: 0.4, z: 1.75 },
      reducedMotion: false,
    });
    expect(custom.lookAt.x).toBeCloseTo(0.4, 5);
    expect(custom.lookAt.z).toBeCloseTo(1.75, 5);
  });

  it('REVEAL_ALL 傳入 focusSeatPos 時切至近距俯視特寫並維持安全偏航，無效座標回退總覽', () => {
    const overview = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 16 / 9,
      peekAmount: 0,
      reducedMotion: false,
    });
    const seats = [
      { x: 0, z: 1.9 },
      { x: 0, z: -1.9 },
      { x: 2.4, z: 0 },
      { x: -2.4, z: 0 },
    ];
    for (const seat of seats) {
      const focused = getTargetCameraPose({
        state: 'REVEAL_ALL',
        aspect: 16 / 9,
        peekAmount: 0,
        focusSeatPos: seat,
        reducedMotion: false,
      });
      const dx = focused.position.x - focused.lookAt.x;
      const dz = focused.position.z - focused.lookAt.z;
      const yawDeg = (Math.atan2(dx, dz) * 180) / Math.PI;

      expect(focused.lookAt.x).toBeCloseTo(seat.x, 5);
      expect(focused.lookAt.z).toBeCloseTo(seat.z, 5);
      expect(measureDistance(focused)).toBeLessThan(measureDistance(overview) * 0.35);
      expect(measureElevationDeg(focused)).toBeCloseTo(66, 5);
      expect(Math.abs(yawDeg)).toBeLessThanOrEqual(24.001);
      expect(focused.position.y).toBeGreaterThan(0);
    }

    const fallback = getTargetCameraPose({
      state: 'REVEAL_ALL',
      aspect: 16 / 9,
      peekAmount: 0,
      focusSeatPos: { x: Number.NaN, z: 0 },
      reducedMotion: false,
    });
    expect(fallback).toEqual(overview);
    expect(measureElevationDeg(fallback)).toBeCloseTo(58, 5);
  });

  it('SHAKE_SLAM 在 0..0.08s 內有有界微震；逾時、負值或 reducedMotion 時微震歸零', () => {
    const base = getTargetCameraPose({
      state: 'SHAKE_SLAM',
      aspect: 16 / 9,
      peekAmount: 0,
      reducedMotion: false,
    });
    const atZero = getTargetCameraPose({
      state: 'SHAKE_SLAM',
      aspect: 16 / 9,
      peekAmount: 0,
      shakeElapsedSec: 0,
      reducedMotion: false,
    });
    const atMid = getTargetCameraPose({
      state: 'SHAKE_SLAM',
      aspect: 16 / 9,
      peekAmount: 0,
      shakeElapsedSec: 0.02,
      reducedMotion: false,
    });

    expect(atZero.position).not.toEqual(base.position);
    expect(atMid.position).not.toEqual(base.position);
    expect(Math.abs(atZero.position.y - base.position.y)).toBeLessThanOrEqual(0.15);

    for (const elapsed of [SLAM_MICRO_SHAKE_DURATION_SEC, 0.2, -0.01, Number.NaN]) {
      expect(
        getTargetCameraPose({
          state: 'SHAKE_SLAM',
          aspect: 16 / 9,
          peekAmount: 0,
          shakeElapsedSec: elapsed,
          reducedMotion: false,
        }),
      ).toEqual(base);
    }

    expect(
      getTargetCameraPose({
        state: 'SHAKE_SLAM',
        aspect: 16 / 9,
        peekAmount: 0,
        shakeElapsedSec: 0,
        reducedMotion: true,
      }),
    ).toEqual(base);
  });

  it('BID_PULSE 對稱偏鏡向喊牌席位；reducedMotion 或無效席位座標時維持居中無偏移', () => {
    const rightBid = getTargetCameraPose({
      state: 'BID_PULSE',
      aspect: 16 / 9,
      peekAmount: 0,
      bidSeatPos: { x: 2.4, z: 0 },
      reducedMotion: false,
    });
    const leftBid = getTargetCameraPose({
      state: 'BID_PULSE',
      aspect: 16 / 9,
      peekAmount: 0,
      bidSeatPos: { x: -2.4, z: 0 },
      reducedMotion: false,
    });

    expect(rightBid.position.x).toBeGreaterThan(0);
    expect(rightBid.lookAt.x).toBeGreaterThan(0);
    expect(leftBid.position.x).toBeCloseTo(-rightBid.position.x, 12);
    expect(leftBid.lookAt.x).toBeCloseTo(-rightBid.lookAt.x, 12);

    const reducedBid = getTargetCameraPose({
      state: 'BID_PULSE',
      aspect: 16 / 9,
      peekAmount: 0,
      bidSeatPos: { x: 2.4, z: -1.9 },
      reducedMotion: true,
    });
    const idle = getTargetCameraPose({
      state: 'PEEK_IDLE',
      aspect: 16 / 9,
      peekAmount: 0,
      reducedMotion: true,
    });
    expect(reducedBid).toEqual(idle);
  });

  it('GAME_OVER_ORBIT 正常模式等距環繞勝者；reducedMotion 鎖死靜態英雄角', () => {
    const orbit0 = getTargetCameraPose({
      state: 'GAME_OVER_ORBIT',
      aspect: 16 / 9,
      peekAmount: 0,
      winnerSeatPos: { x: 2.4, z: -1.9 },
      orbitAngleRad: 0,
      reducedMotion: false,
    });
    const orbit1 = getTargetCameraPose({
      state: 'GAME_OVER_ORBIT',
      aspect: 16 / 9,
      peekAmount: 0,
      winnerSeatPos: { x: 2.4, z: -1.9 },
      orbitAngleRad: Math.PI / 2,
      reducedMotion: false,
    });

    expect(orbit0.lookAt.x).toBeGreaterThan(0);
    expect(orbit0.lookAt.z).toBeLessThan(0);
    expect(orbit1.position).not.toEqual(orbit0.position);
    expect(measureDistance(orbit1)).toBeCloseTo(measureDistance(orbit0), 10);
    expect(orbit1.position.y).toBeCloseTo(orbit0.position.y, 10);

    const staticA = getTargetCameraPose({
      state: 'GAME_OVER_ORBIT',
      aspect: 16 / 9,
      peekAmount: 0,
      winnerSeatPos: { x: 2.4, z: -1.9 },
      orbitAngleRad: 0,
      reducedMotion: true,
    });
    const staticB = getTargetCameraPose({
      state: 'GAME_OVER_ORBIT',
      aspect: 16 / 9,
      peekAmount: 0,
      winnerSeatPos: { x: 2.4, z: -1.9 },
      orbitAngleRad: 2.5,
      reducedMotion: true,
    });
    expect(staticB).toEqual(staticA);
  });
});

describe('dampCameraPose：幀率無關阻尼、dt 夾限與 reducedMotion 瞬移', () => {
  const startPose: CameraPose = {
    position: { x: 0, y: 5, z: 7 },
    lookAt: { x: 0, y: 0.1, z: 0.2 },
    fov: 44,
  };
  const targetPose: CameraPose = {
    position: { x: 2, y: 7, z: 4 },
    lookAt: { x: 0.5, y: 0.2, z: 0.85 },
    fov: 48,
  };

  it('reducedMotion 為 true 時即使 dt=0 也直接瞬移至目標且不共享參考', () => {
    const snapped = dampCameraPose(startPose, targetPose, 0, true);
    expect(snapped).toEqual(targetPose);
    expect(snapped).not.toBe(targetPose);
    expect(snapped.position).not.toBe(targetPose.position);
  });

  it('60fps 下單調收斂至目標且絕不過衝', () => {
    let cur = startPose;
    let prevDist = Math.hypot(
      cur.position.x - targetPose.position.x,
      cur.position.y - targetPose.position.y,
      cur.position.z - targetPose.position.z,
    );

    for (let frame = 0; frame < 120; frame += 1) {
      cur = dampCameraPose(cur, targetPose, 1 / 60, false);
      const dist = Math.hypot(
        cur.position.x - targetPose.position.x,
        cur.position.y - targetPose.position.y,
        cur.position.z - targetPose.position.z,
      );
      expect(dist).toBeLessThanOrEqual(prevDist + 1e-12);
      expect(cur.position.x).toBeGreaterThanOrEqual(startPose.position.x);
      expect(cur.position.x).toBeLessThanOrEqual(targetPose.position.x + 1e-12);
      prevDist = dist;
    }

    expect(prevDist).toBeLessThan(1e-5);
    expect(cur.fov).toBeCloseTo(targetPose.fov, 5);
  });

  it('嚴格幀率無關：兩次 1/120s 步進等價於一次 1/60s 步進', () => {
    const oneStep = dampCameraPose(startPose, targetPose, 1 / 60, false);
    const halfStep = dampCameraPose(startPose, targetPose, 1 / 120, false);
    const twoSteps = dampCameraPose(halfStep, targetPose, 1 / 120, false);

    expect(twoSteps.position.x).toBeCloseTo(oneStep.position.x, 10);
    expect(twoSteps.position.y).toBeCloseTo(oneStep.position.y, 10);
    expect(twoSteps.position.z).toBeCloseTo(oneStep.position.z, 10);
    expect(twoSteps.lookAt.x).toBeCloseTo(oneStep.lookAt.x, 10);
    expect(twoSteps.fov).toBeCloseTo(oneStep.fov, 10);
  });

  it('超大 dt 跳格嚴格夾限於 MAX_CAMERA_DT_SEC (0.05s)，非正／NaN dt 維持原狀且自癒壞值', () => {
    const spike = dampCameraPose(startPose, targetPose, 10, false);
    const maxStep = dampCameraPose(startPose, targetPose, MAX_CAMERA_DT_SEC, false);
    expect(spike).toEqual(maxStep);

    for (const badDt of [0, -0.016, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      expect(dampCameraPose(startPose, targetPose, badDt, false)).toEqual(startPose);
    }

    // 當前姿勢若不慎汙染 NaN，可平滑自癒為有限目標值
    const corrupted: CameraPose = {
      position: { x: Number.NaN, y: 5, z: 7 },
      lookAt: { x: 0, y: 0.1, z: 0.2 },
      fov: Number.NaN,
    };
    const healed = dampCameraPose(corrupted, targetPose, 1 / 60, false);
    expect(healed.position.x).toBe(targetPose.position.x);
    expect(healed.fov).toBe(targetPose.fov);
  });

  it('非有限輸入防禦：reducedMotion、dtSec<=0/NaN 與雙邊壞值皆自癒且絕不回傳 NaN、±Infinity、-0、fov<=0 或 position.y<=0', () => {
    const assertFinitePose = (pose: CameraPose) => {
      for (const scalar of [
        pose.position.x,
        pose.position.y,
        pose.position.z,
        pose.lookAt.x,
        pose.lookAt.y,
        pose.lookAt.z,
        pose.fov,
      ]) {
        expect(Number.isFinite(scalar)).toBe(true);
        expect(Object.is(scalar, -0)).toBe(false);
      }
      expect(pose.position.y).toBeGreaterThan(0);
      expect(pose.fov).toBeGreaterThan(0);
    };

    const nanPose: CameraPose = {
      position: { x: Number.NaN, y: Number.NaN, z: 4 },
      lookAt: { x: 0, y: 0.2, z: 0 },
      fov: Number.NaN,
    };
    const infPose: CameraPose = {
      position: { x: Number.POSITIVE_INFINITY, y: Number.NEGATIVE_INFINITY, z: -0 },
      lookAt: { x: Number.NaN, y: Number.POSITIVE_INFINITY, z: Number.NEGATIVE_INFINITY },
      fov: Number.POSITIVE_INFINITY,
    };

    // Case 1a: reducedMotion=true + target 汙染 NaN/±Infinity + 合法 current → 以 current 自癒壞欄位
    for (const dt of [1 / 60, 0, Number.NaN]) {
      const snappedNan = dampCameraPose(startPose, nanPose, dt, true);
      expect(snappedNan).toEqual({
        position: { x: 0, y: 5, z: 4 },
        lookAt: { x: 0, y: 0.2, z: 0 },
        fov: 44,
      });
      expect(snappedNan).not.toBe(startPose);
      expect(snappedNan).not.toBe(nanPose);
      assertFinitePose(snappedNan);

      const snappedInf = dampCameraPose(startPose, infPose, dt, true);
      expect(snappedInf).toEqual({
        position: { x: 0, y: 5, z: 0 },
        lookAt: { x: 0, y: 0.1, z: 0.2 },
        fov: 44,
      });
      assertFinitePose(snappedInf);
    }

    // Case 1b: dtSec <= 0 / 非有限 + current 汙染 NaN/±Infinity + 合法 target → 以 target 自癒壞欄位
    for (const badDt of [0, -0.016, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const heldNan = dampCameraPose(nanPose, targetPose, badDt, false);
      expect(heldNan).toEqual({
        position: { x: 2, y: 7, z: 4 },
        lookAt: { x: 0, y: 0.2, z: 0 },
        fov: 48,
      });
      expect(heldNan).not.toBe(nanPose);
      expect(heldNan).not.toBe(targetPose);
      assertFinitePose(heldNan);

      const heldInf = dampCameraPose(infPose, targetPose, badDt, false);
      expect(heldInf).toEqual({
        position: { x: 2, y: 7, z: 0 },
        lookAt: { x: 0.5, y: 0.2, z: 0.85 },
        fov: 48,
      });
      assertFinitePose(heldInf);
    }

    // Case 1c: current 與 target 雙邊皆非有限 → 所有路徑回退為嚴格有限且 position.y > 0、fov > 0
    for (const [dt, reduced] of [
      [1 / 60, false],
      [0, false],
      [-0.5, false],
      [Number.NaN, false],
      [1 / 60, true],
      [0, true],
    ] as const) {
      const bothNan = dampCameraPose(nanPose, nanPose, dt, reduced);
      assertFinitePose(bothNan);
      expect(bothNan.position.x).toBe(0);
      expect(bothNan.position.z).toBe(4);
      expect(bothNan.fov).toBe(44);

      const bothInf = dampCameraPose(infPose, infPose, dt, reduced);
      assertFinitePose(bothInf);
      expect(bothInf.position.x).toBe(0);
      expect(bothInf.position.z).toBe(0);
      expect(bothInf.lookAt).toEqual({ x: 0, y: 0, z: 0 });
      expect(bothInf.fov).toBe(44);
    }

    // 極端異號有限值（差值溢位 Infinity）在極小 dt 下亦絕不產生 NaN / Infinity
    const extremeNeg: CameraPose = {
      position: { x: -1e308, y: 5, z: -1e308 },
      lookAt: { x: 0, y: 0, z: 0 },
      fov: 44,
    };
    const extremePos: CameraPose = {
      position: { x: 1e308, y: 7, z: 1e308 },
      lookAt: { x: 0, y: 0, z: 0 },
      fov: 48,
    };
    assertFinitePose(dampCameraPose(extremeNeg, extremePos, 1e-20, false));
    assertFinitePose(dampCameraPose(extremeNeg, extremePos, 1 / 60, false));
  });
});
