/**
 * 推酒瓶物理運動學（physics.ts）單元測試。
 */

import { describe, expect, it } from 'vitest';
import { BAR_END, BOTTLE_PUSH_CONFIG, BOTTLE_START_POS } from './config';
import {
  clamp,
  computeInitialVelocityFromSwipe,
  computeLiquidTilt,
  distanceToTarget,
  formatRelativeDistanceCm,
  isPerfectHit,
  sampleSlideAtTime,
  simulateSlide,
} from './physics';
import type { SwipeSample } from './types';

describe('clamp 與基礎輔助函式', () => {
  it('將正常與非有限數值安全夾限於範圍內', () => {
    expect(clamp(0.5, 0, 1)).toBe(0.5);
    expect(clamp(-2, 0, 1)).toBe(0);
    expect(clamp(5, 0, 1)).toBe(1);
    expect(clamp(Number.NaN, 0.2, 0.8)).toBe(0.2);
    expect(clamp(Number.NEGATIVE_INFINITY, 0.2, 0.8)).toBe(0.2);
    expect(clamp(Number.POSITIVE_INFINITY, 0.2, 0.8)).toBe(0.8);
  });

  it('distanceToTarget 與 isPerfectHit 正確處理有效距離與掉落情形', () => {
    expect(distanceToTarget(0.54, 0.52, false)).toBeCloseTo(0.02, 10);
    expect(distanceToTarget(1.05, 0.52, true)).toBe(Number.POSITIVE_INFINITY);
    expect(distanceToTarget(Number.NaN, 0.52, false)).toBe(Number.POSITIVE_INFINITY);

    expect(isPerfectHit(0)).toBe(true);
    expect(isPerfectHit(BOTTLE_PUSH_CONFIG.perfectThreshold)).toBe(true);
    expect(isPerfectHit(BOTTLE_PUSH_CONFIG.perfectThreshold + 0.0001)).toBe(false);
    expect(isPerfectHit(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isPerfectHit(-0.01)).toBe(false);
  });

  it('formatRelativeDistanceCm 正確格式化公分、公尺與掉落文字', () => {
    expect(formatRelativeDistanceCm(0.025)).toBe('7.5 cm');
    expect(formatRelativeDistanceCm(0.52)).toBe('1.56 m');
    expect(formatRelativeDistanceCm(Number.POSITIVE_INFINITY)).toBe('掉落');
  });
});

describe('simulateSlide — 基本線性減速運動學', () => {
  it('符合解析停點 x0 + v0^2 / (2μ) 與滑行時間 v0 / μ', () => {
    const v0 = 0.85;
    const friction = 0.85;
    const target = 0.52;
    const sim = simulateSlide(v0, friction, target);

    const expectedStop = BOTTLE_START_POS + (v0 * v0) / (2 * friction);
    expect(sim.startPos).toBe(BOTTLE_START_POS);
    expect(sim.barEnd).toBe(BAR_END);
    expect(sim.stopPosition).toBeCloseTo(expectedStop, 12);
    expect(sim.travelTimeSec).toBeCloseTo(v0 / friction, 12);
    expect(sim.fellOff).toBe(false);
    expect(sim.fallTimeSec).toBeNull();
    expect(sim.distanceToTarget).toBeCloseTo(Math.abs(expectedStop - target), 12);
  });

  it('Perfect 邊界（0 與 exact threshold）判定精確', () => {
    const friction = 0.85;
    const target = 0.52;
    const exactV0 = Math.sqrt(2 * friction * (target - BOTTLE_START_POS));
    const exactSim = simulateSlide(exactV0, friction, target);
    expect(exactSim.distanceToTarget).toBeCloseTo(0, 12);
    expect(exactSim.isPerfect).toBe(true);

    // 距離恰為 0.025（含微小浮點向內偏移確保不超過容差）
    const edgeTarget = exactSim.stopPosition + BOTTLE_PUSH_CONFIG.perfectThreshold - 1e-12;
    expect(simulateSlide(exactV0, friction, edgeTarget).isPerfect).toBe(true);

    // 距離超過 0.025
    const outsideTarget = exactSim.stopPosition + BOTTLE_PUSH_CONFIG.perfectThreshold + 0.0001;
    expect(simulateSlide(exactV0, friction, outsideTarget).isPerfect).toBe(false);
  });

  it('初速度為 0 時原地靜止且不掉落', () => {
    const sim = simulateSlide(0, 0.85, 0.52);
    expect(sim.stopPosition).toBe(BOTTLE_START_POS);
    expect(sim.travelTimeSec).toBe(0);
    expect(sim.fellOff).toBe(false);
    expect(sim.fallTimeSec).toBeNull();
    expect(sim.distanceToTarget).toBeCloseTo(0.4, 12);
  });
});

describe('simulateSlide — 滑出吧台（Overshoot）與數值穩定性', () => {
  it('大力推出超出 BAR_END 時標記 fellOff 且誤差為 Infinity', () => {
    const sim = simulateSlide(2.0, 0.85, 0.8);
    expect(sim.fellOff).toBe(true);
    expect(sim.stopPosition).toBeGreaterThan(BAR_END);
    expect(sim.distanceToTarget).toBe(Number.POSITIVE_INFINITY);
    expect(sim.isPerfect).toBe(false);
    expect(sim.fallTimeSec).not.toBeNull();
    expect(sim.travelTimeSec).toBe(sim.fallTimeSec);
  });

  it('在微幅越界、一般高速與極高速（v0=1000）下，Citardauq 掉落時刻精確滿足運動方程式', () => {
    const friction = 0.85;
    const span = BAR_END - BOTTLE_START_POS;
    const barelyOverV0 = Math.sqrt(2 * friction * (span + 1e-9));

    for (const v0 of [barelyOverV0, 2.0, 1000]) {
      const sim = simulateSlide(v0, friction, 0.7);
      expect(sim.fellOff).toBe(true);
      expect(sim.fallTimeSec).not.toBeNull();
      const t = sim.fallTimeSec ?? 0;
      expect(Number.isFinite(t)).toBe(true);
      expect(t).toBeGreaterThan(0);

      const posAtFall = sim.startPos + sim.initialVelocity * t - 0.5 * sim.friction * t * t;
      expect(posAtFall).toBeCloseTo(BAR_END, 8);
    }
  });

  it('支援自訂 barEnd 與 startPos，且 sampleSlideAtTime 一致遵循 sim.barEnd', () => {
    const customBarEnd = 0.85;
    const sim = simulateSlide(1.6, 0.85, 0.6, { startPos: 0.1, barEnd: customBarEnd });
    expect(sim.barEnd).toBe(customBarEnd);
    expect(sim.fellOff).toBe(true);
    expect(sim.fallTimeSec).not.toBeNull();

    const atFall = sampleSlideAtTime(sim, (sim.fallTimeSec ?? 0) + 0.2);
    expect(atFall.hasFallen).toBe(true);
    expect(atFall.position).toBe(customBarEnd);
    expect(atFall.isStopped).toBe(false);

    const terminal = sampleSlideAtTime(sim, Number.POSITIVE_INFINITY);
    expect(terminal.position).toBe(customBarEnd);
    expect(terminal.fallProgress).toBe(1);
  });
});

describe('simulateSlide — 異常輸入防禦', () => {
  it('負初速度、NaN、-Infinity 安全退化為 0，不產生任何 NaN', () => {
    for (const badV0 of [-3.5, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const sim = simulateSlide(badV0, 0.85, 0.52);
      expect(sim.initialVelocity).toBe(0);
      expect(sim.stopPosition).toBe(BOTTLE_START_POS);
      expect(Number.isNaN(sim.travelTimeSec)).toBe(false);
      expect(Number.isNaN(sim.distanceToTarget)).toBe(false);
    }
  });

  it('+Infinity 初速度夾限至 maxInitialVelocity 並觸發有效掉落時刻', () => {
    const sim = simulateSlide(Number.POSITIVE_INFINITY, 0.85, 0.52);
    expect(sim.initialVelocity).toBe(BOTTLE_PUSH_CONFIG.maxInitialVelocity);
    expect(sim.fellOff).toBe(true);
    expect(sim.fallTimeSec).not.toBeNull();
    expect(Number.isFinite(sim.fallTimeSec)).toBe(true);
  });

  it('非正數或非有限摩擦係數自動退回安全正摩擦值', () => {
    for (const badFriction of [0, -0.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const sim = simulateSlide(0.9, badFriction, 0.52);
      expect(sim.friction).toBe(BOTTLE_PUSH_CONFIG.baseFriction);
      expect(Number.isFinite(sim.stopPosition)).toBe(true);
      expect(Number.isFinite(sim.travelTimeSec)).toBe(true);
    }
  });

  it('極大有限初速度與摩擦係數（如 1e155 / 1e308）絕不溢位成 NaN 或 fallTimeSec = 0', () => {
    const cases: Array<{ v0: number; friction: number }> = [
      { v0: 1e155, friction: 1e308 },
      { v0: 1e155, friction: 0.85 },
      { v0: Number.MAX_VALUE, friction: 0.85 },
    ];

    for (const { v0, friction } of cases) {
      const sim = simulateSlide(v0, friction, 0.52);
      expect(Number.isNaN(sim.stopPosition)).toBe(false);
      expect(sim.fellOff).toBe(true);
      expect(sim.fallTimeSec).not.toBeNull();
      const fallTime = sim.fallTimeSec ?? 0;
      expect(Number.isFinite(fallTime)).toBe(true);
      expect(fallTime).toBeGreaterThan(0);

      for (const t of [fallTime * 0.25, fallTime * 0.5, fallTime, fallTime + 0.1]) {
        const frame = sampleSlideAtTime(sim, t);
        expect(Number.isFinite(frame.position)).toBe(true);
        expect(Number.isFinite(frame.velocity)).toBe(true);
        expect(Number.isFinite(frame.progress)).toBe(true);
        expect(frame.position).toBeGreaterThanOrEqual(sim.startPos);
        expect(frame.position).toBeLessThanOrEqual(sim.barEnd);
      }
    }
  });
});

describe('sampleSlideAtTime — 逐幀取樣與邊界行為', () => {
  it('未掉落模擬於起點、中點與終點狀態精確一致', () => {
    const sim = simulateSlide(0.85, 0.85, 0.52);

    const t0 = sampleSlideAtTime(sim, 0);
    expect(t0.position).toBe(sim.startPos);
    expect(t0.velocity).toBe(sim.initialVelocity);
    expect(t0.acceleration).toBe(-sim.friction);
    expect(t0.progress).toBe(0);
    expect(t0.isStopped).toBe(false);
    expect(t0.hasFallen).toBe(false);
    expect(t0.fallProgress).toBe(0);

    // 均減速至中點時刻 t = T/2：速度為一半、位移為總位移的 3/4
    const tMid = sampleSlideAtTime(sim, sim.travelTimeSec * 0.5);
    expect(tMid.velocity).toBeCloseTo(sim.initialVelocity * 0.5, 10);
    expect(tMid.position).toBeCloseTo(
      sim.startPos + 0.75 * (sim.stopPosition - sim.startPos),
      10,
    );
    expect(tMid.progress).toBeCloseTo(0.5, 10);
    expect(tMid.isStopped).toBe(false);

    const tEnd = sampleSlideAtTime(sim, sim.travelTimeSec + 1.5);
    expect(tEnd.position).toBe(sim.stopPosition);
    expect(tEnd.velocity).toBe(0);
    expect(tEnd.acceleration).toBe(0);
    expect(tEnd.progress).toBe(1);
    expect(tEnd.isStopped).toBe(true);
    expect(tEnd.hasFallen).toBe(false);
  });

  it('掉落模擬在越過邊緣前後正確切換 hasFallen 與 fallProgress，且不標記 isStopped', () => {
    const sim = simulateSlide(1.9, 0.85, 0.6);
    const fallTime = sim.fallTimeSec ?? 0;
    const fallDur = 0.5;

    const before = sampleSlideAtTime(sim, fallTime * 0.5, fallDur);
    expect(before.hasFallen).toBe(false);
    expect(before.position).toBeLessThan(BAR_END);
    expect(before.fallProgress).toBe(0);

    const exact = sampleSlideAtTime(sim, fallTime, fallDur);
    expect(exact.hasFallen).toBe(true);
    expect(exact.isStopped).toBe(false);
    expect(exact.position).toBe(BAR_END);
    expect(exact.fallProgress).toBeCloseTo(0, 10);

    const halfFall = sampleSlideAtTime(sim, fallTime + fallDur * 0.5, fallDur);
    expect(halfFall.hasFallen).toBe(true);
    expect(halfFall.isStopped).toBe(false);
    expect(halfFall.fallProgress).toBeCloseTo(0.5, 10);

    const afterFall = sampleSlideAtTime(sim, fallTime + fallDur * 2, fallDur);
    expect(afterFall.hasFallen).toBe(true);
    expect(afterFall.isStopped).toBe(false);
    expect(afterFall.fallProgress).toBe(1);
    expect(afterFall.velocity).toBe(0);
  });

  it('負時間、NaN、-Infinity 回到起點影格；+Infinity 對齊最終影格', () => {
    const sim = simulateSlide(0.85, 0.85, 0.52);

    for (const badT of [-1, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const frame = sampleSlideAtTime(sim, badT);
      expect(frame.position).toBe(sim.startPos);
      expect(frame.progress).toBe(0);
    }

    const endFrame = sampleSlideAtTime(sim, Number.POSITIVE_INFINITY);
    expect(endFrame.position).toBe(sim.stopPosition);
    expect(endFrame.isStopped).toBe(true);
  });

  it('startPos === barEnd 且 v0 > 0 時，負時間、NaN、-Infinity 維持起步前影格不誤報已停下', () => {
    const sim = simulateSlide(0.25, 0.85, 0.52, { startPos: 1.0, barEnd: 1.0 });
    expect(sim.fellOff).toBe(true);
    expect(sim.fallTimeSec).toBe(0);

    for (const preStartT of [-10, -1e-9, Number.NaN, Number.NEGATIVE_INFINITY]) {
      const frame = sampleSlideAtTime(sim, preStartT);
      expect(frame.position).toBe(1.0);
      expect(frame.velocity).toBe(0.25);
      expect(frame.acceleration).toBe(-0.85);
      expect(frame.progress).toBe(0);
      expect(frame.isStopped).toBe(false);
      expect(frame.hasFallen).toBe(false);
      expect(frame.fallProgress).toBe(0);
    }

    // t >= 0 時立即進入掉落動畫而非靜止
    const atZero = sampleSlideAtTime(sim, 0);
    expect(atZero.hasFallen).toBe(true);
    expect(atZero.isStopped).toBe(false);
    expect(atZero.position).toBe(1.0);
    expect(atZero.fallProgress).toBe(0);
  });
});

describe('computeInitialVelocityFromSwipe — 跨螢幕一致手感與誤觸過濾', () => {
  it('不同舞台高度（375px / 667px / 812px / 1440px）等比例上滑產生完全相同初速度', () => {
    const heights = [375, 667, 812, 1440];
    const results = heights.map((h) => {
      const samples: SwipeSample[] = [
        { x: h * 0.5, y: h * 0.85, timeMs: 1000 },
        { x: h * 0.5, y: h * 0.7, timeMs: 1040 },
        { x: h * 0.5, y: h * 0.55, timeMs: 1080 },
      ];
      return computeInitialVelocityFromSwipe(samples, h);
    });

    const baseline = results[0];
    expect(baseline).not.toBeNull();
    for (const v of results) {
      expect(v).not.toBeNull();
      expect(v ?? 0).toBeCloseTo(baseline ?? 0, 10);
    }
  });

  it('快滑速度嚴格高於慢滑，且結果夾限於 [minInitialVelocity, maxInitialVelocity]', () => {
    const stageH = 800;
    const gentle: SwipeSample[] = [
      { x: 200, y: 700, timeMs: 0 },
      { x: 200, y: 650, timeMs: 180 },
    ];
    const medium: SwipeSample[] = [
      { x: 200, y: 700, timeMs: 0 },
      { x: 200, y: 520, timeMs: 80 },
    ];
    const superFast: SwipeSample[] = [
      { x: 200, y: 750, timeMs: 0 },
      { x: 200, y: 100, timeMs: 20 },
    ];

    const vGentle = computeInitialVelocityFromSwipe(gentle, stageH);
    const vMedium = computeInitialVelocityFromSwipe(medium, stageH);
    const vFast = computeInitialVelocityFromSwipe(superFast, stageH);

    expect(vGentle).toBe(BOTTLE_PUSH_CONFIG.minInitialVelocity);
    expect(vMedium).not.toBeNull();
    expect(vMedium ?? 0).toBeGreaterThan(vGentle ?? 0);
    expect(vMedium ?? 0).toBeLessThan(BOTTLE_PUSH_CONFIG.maxInitialVelocity);
    expect(vFast).toBe(BOTTLE_PUSH_CONFIG.maxInitialVelocity);
  });

  it('過濾誤觸點擊、低於死區微動、向下滑動與離手前反轉向下', () => {
    const stageH = 800;
    // 原地點擊
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 600, timeMs: 0 },
          { x: 100, y: 600, timeMs: 30 },
        ],
        stageH,
      ),
    ).toBeNull();

    // 低於 4% 死區（800 * 0.04 = 32px，僅滑 20px）
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 600, timeMs: 0 },
          { x: 100, y: 580, timeMs: 40 },
        ],
        stageH,
      ),
    ).toBeNull();

    // 向下反滑
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 400, timeMs: 0 },
          { x: 100, y: 620, timeMs: 50 },
        ],
        stageH,
      ),
    ).toBeNull();

    // 先上滑 150px，但在離手前最後 40ms 往回下拉
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 700, timeMs: 0 },
          { x: 100, y: 520, timeMs: 60 },
          { x: 100, y: 550, timeMs: 100 },
        ],
        stageH,
      ),
    ).toBeNull();
  });

  it('妥善處理 pointerup 重複零時差點與長間隔兩點拖曳', () => {
    const stageH = 800;
    // 模擬瀏覽器 pointerup 與最後一次 pointermove 相同時間戳
    const dupEnd: SwipeSample[] = [
      { x: 200, y: 700, timeMs: 1000 },
      { x: 200, y: 540, timeMs: 1060 },
      { x: 200, y: 540, timeMs: 1060 },
    ];
    const vDup = computeInitialVelocityFromSwipe(dupEnd, stageH);
    expect(vDup).not.toBeNull();
    expect(vDup ?? 0).toBeGreaterThan(BOTTLE_PUSH_CONFIG.minInitialVelocity);

    // 僅兩點且間隔超過 swipeWindowMs（85ms）
    const coarse: SwipeSample[] = [
      { x: 200, y: 700, timeMs: 0 },
      { x: 200, y: 400, timeMs: 200 },
    ];
    const vCoarse = computeInitialVelocityFromSwipe(coarse, stageH);
    expect(vCoarse).not.toBeNull();
    expect(vCoarse ?? 0).toBeGreaterThan(BOTTLE_PUSH_CONFIG.minInitialVelocity);
  });

  it('無效取樣或無效舞台高度回傳 null', () => {
    expect(computeInitialVelocityFromSwipe([], 800)).toBeNull();
    expect(computeInitialVelocityFromSwipe([{ x: 0, y: 500, timeMs: 0 }], 800)).toBeNull();
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 0, y: 600, timeMs: 0 },
          { x: 0, y: 400, timeMs: 50 },
        ],
        0,
      ),
    ).toBeNull();
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 0, y: Number.NaN, timeMs: 0 },
          { x: 0, y: 400, timeMs: 50 },
        ],
        800,
      ),
    ).toBeNull();
  });

  it('拒絕倒流（dt < 0）與零時差（dt === 0）時間戳，並正確處理中段亂序時間戳', () => {
    // 時間倒流（dt = -500ms）不得暴衝成 maxInitialVelocity
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 500, timeMs: 1000 },
          { x: 100, y: 300, timeMs: 500 },
        ],
        800,
      ),
    ).toBeNull();

    // 全程零時差（dt = 0ms）必須回傳 null
    expect(
      computeInitialVelocityFromSwipe(
        [
          { x: 100, y: 500, timeMs: 1000 },
          { x: 100, y: 300, timeMs: 1000 },
        ],
        800,
      ),
    ).toBeNull();

    // 中段插入亂序舊時間戳（t=10）不得提前 break 錯過視窗內合法錨點（t=220）
    const outOfOrderSamples: SwipeSample[] = [
      { x: 100, y: 700, timeMs: 0 },
      { x: 100, y: 600, timeMs: 220 },
      { x: 100, y: 500, timeMs: 10 },
      { x: 100, y: 400, timeMs: 295 },
      { x: 100, y: 395, timeMs: 300 },
    ];
    const vOutOfOrder = computeInitialVelocityFromSwipe(outOfOrderSamples, 800);
    const expectedFromT220 = ((600 - 395) / 800 / ((300 - 220) / 1000)) * BOTTLE_PUSH_CONFIG.swipeVelocityScale;
    expect(vOutOfOrder).not.toBeNull();
    expect(vOutOfOrder ?? 0).toBeCloseTo(expectedFromT220, 10);
  });
});

describe('computeLiquidTilt — 酒液慣性傾斜與阻尼回穩', () => {
  it('滑行減速中產生有界正向傾斜與合法振幅，極端減速度亦不超出上限', () => {
    const sliding = computeLiquidTilt(-0.85, 1.1, 0);
    expect(sliding.angleRad).toBeGreaterThan(0);
    expect(Math.abs(sliding.angleRad)).toBeLessThanOrEqual(BOTTLE_PUSH_CONFIG.maxLiquidTiltRad);
    expect(sliding.waveAmplitude).toBeGreaterThan(0);
    expect(sliding.waveAmplitude).toBeLessThanOrEqual(1);

    const extreme = computeLiquidTilt(-1000, 10, 0);
    expect(extreme.angleRad).toBe(BOTTLE_PUSH_CONFIG.maxLiquidTiltRad);
    expect(extreme.waveAmplitude).toBe(1);
  });

  it('停止後隨時間阻尼衰減至完全平靜，且傳入 Infinity 立即歸零', () => {
    const justStopped = computeLiquidTilt(0, 0, 0);
    const later = computeLiquidTilt(0, 0, 1.2);
    const settled = computeLiquidTilt(0, 0, 10);
    const idle = computeLiquidTilt(0, 0, Number.POSITIVE_INFINITY);

    expect(justStopped.waveAmplitude).toBeGreaterThan(later.waveAmplitude);
    expect(settled.angleRad).toBe(0);
    expect(settled.waveAmplitude).toBe(0);
    expect(idle).toEqual({ angleRad: 0, waveAmplitude: 0 });
  });

  it('非有限數值輸入永遠回傳有限且有界的狀態', () => {
    const state = computeLiquidTilt(Number.NaN, Number.POSITIVE_INFINITY, Number.NaN);
    expect(Number.isFinite(state.angleRad)).toBe(true);
    expect(Number.isFinite(state.waveAmplitude)).toBe(true);
    expect(Math.abs(state.angleRad)).toBeLessThanOrEqual(BOTTLE_PUSH_CONFIG.maxLiquidTiltRad);
    expect(state.waveAmplitude).toBeGreaterThanOrEqual(0);
    expect(state.waveAmplitude).toBeLessThanOrEqual(1);
  });
});
