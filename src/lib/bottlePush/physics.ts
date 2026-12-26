/**
 * 推酒瓶（Bottle Push）決定性物理運動學模組。
 *
 * 特性：
 * - 100% 純函式、零 DOM 相依，前後端與測試環境可共用同一套計算結果。
 * - 所有座標採用吧台相對單位 `[0, 1]`，確保不同螢幕解析度下物理結果完全一致。
 * - 採用線性速度衰減模型 `v(t) = max(0, v0 - μt)` 與數值穩定的 Citardauq 求根公式，
 *   避免高速滑出時產生浮點相消誤差或 `NaN`。
 */

import { BAR_END, BAR_START, BOTTLE_PUSH_CONFIG, BOTTLE_START_POS } from './config';
import type {
  LiquidTiltState,
  SimulateSlideOptions,
  SlideFrameSample,
  SlideSimulation,
  SwipeSample,
} from './types';

/**
 * 將數值安全夾限於 `[min, max]` 區間內。
 *
 * 處理非有限數值：`+Infinity` 回傳 `max`，`NaN` 與 `-Infinity` 回傳 `min`。
 */
export function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) {
    return value > 0 ? max : min;
  }
  if (value < min) {
    return min;
  }
  if (value > max) {
    return max;
  }
  return value;
}

/**
 * 計算酒瓶停點距離目標杯墊中心的絕對誤差。
 *
 * 若已掉落吧台或輸入非有限數值，一律回傳 `Infinity`（代表最差名次）。
 */
export function distanceToTarget(
  stopPosition: number,
  targetDistance: number,
  fellOff = false,
): number {
  if (fellOff || !Number.isFinite(stopPosition) || !Number.isFinite(targetDistance)) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.abs(stopPosition - targetDistance);
}

/**
 * 判斷與目標杯墊中心的誤差是否落於 Perfect 命中容差內。
 */
export function isPerfectHit(
  distance: number,
  perfectThreshold: number = BOTTLE_PUSH_CONFIG.perfectThreshold,
): boolean {
  const safeThreshold =
    Number.isFinite(perfectThreshold) && perfectThreshold >= 0
      ? perfectThreshold
      : BOTTLE_PUSH_CONFIG.perfectThreshold;
  return Number.isFinite(distance) && distance >= 0 && distance <= safeThreshold;
}

/**
 * 依推瓶初速度、本回合動摩擦減速度與目標杯墊距離，計算完整的解析滑行模擬結果。
 *
 * 運動方程式：
 * - `v(t) = max(0, v0 - μ * t)`
 * - `x(t) = x0 + v0 * t - 0.5 * μ * t^2`
 * - `x_stop = x0 + v0^2 / (2 * μ)`
 *
 * 越界掉落時刻（`x_stop > barEnd`）：
 * 解 `0.5 * μ * t^2 - v0 * t + (barEnd - x0) = 0` 的較小正根，
 * 採用有理化 Citardauq 形式 `2 * span / (v0 + sqrt(max(0, v0^2 - 2 * μ * span)))`，
 * 確保高速下無災難性相消誤差且邊界處連續無 `NaN`。
 */
export function simulateSlide(
  initialVelocity: number,
  friction: number,
  targetDistance: number,
  options?: SimulateSlideOptions,
): SlideSimulation {
  const rawBarEnd = options?.barEnd;
  const barEnd =
    rawBarEnd !== undefined && Number.isFinite(rawBarEnd) && rawBarEnd > BAR_START
      ? rawBarEnd
      : BAR_END;

  const rawStartPos = options?.startPos;
  const startPos =
    rawStartPos !== undefined && Number.isFinite(rawStartPos)
      ? clamp(rawStartPos, BAR_START, barEnd)
      : clamp(BOTTLE_START_POS, BAR_START, barEnd);

  const rawPerfectThreshold = options?.perfectThreshold;
  const perfectThreshold =
    rawPerfectThreshold !== undefined &&
    Number.isFinite(rawPerfectThreshold) &&
    rawPerfectThreshold >= 0
      ? rawPerfectThreshold
      : BOTTLE_PUSH_CONFIG.perfectThreshold;

  // 防禦異常初速度：負值、NaN、-Infinity 退化為 0；+Infinity 夾限至最大允許初速度
  let safeV0: number;
  if (Number.isFinite(initialVelocity)) {
    safeV0 = Math.max(0, initialVelocity);
  } else if (initialVelocity === Number.POSITIVE_INFINITY) {
    safeV0 = BOTTLE_PUSH_CONFIG.maxInitialVelocity;
  } else {
    safeV0 = 0;
  }

  // 防禦非正值或非有限摩擦係數，避免除以 0
  const safeFriction =
    Number.isFinite(friction) && friction > 0
      ? Math.max(friction, BOTTLE_PUSH_CONFIG.minSafeFriction)
      : BOTTLE_PUSH_CONFIG.baseFriction;

  const safeTarget = Number.isFinite(targetDistance)
    ? clamp(targetDistance, BAR_START, barEnd)
    : clamp(BOTTLE_PUSH_CONFIG.initialTargetDistance, BAR_START, barEnd);

  const stopTimeFull = safeV0 / safeFriction;
  const displacement = 0.5 * safeV0 * stopTimeFull;
  const rawStopPos = startPos + displacement;
  const stopPosition = Number.isNaN(rawStopPos) ? Number.POSITIVE_INFINITY : rawStopPos;
  const fellOff = stopPosition > barEnd;

  let fallTimeSec: number | null = null;
  if (fellOff) {
    const span = barEnd - startPos;
    if (span <= 0) {
      fallTimeSec = 0;
    } else {
      // 提出 safeV0 因數避免極大初速度時 safeV0 * safeV0 溢位成 Infinity 或 NaN
      const ratio = (2 * (safeFriction / safeV0) * span) / safeV0;
      const sqrtTerm = Math.sqrt(Math.max(0, 1 - (Number.isFinite(ratio) ? ratio : 1)));
      const denom = safeV0 * (1 + sqrtTerm);
      let computedFall =
        denom > 0 && Number.isFinite(denom)
          ? (2 * span) / denom
          : (2 / (1 + sqrtTerm)) * (span / safeV0);
      if (!Number.isFinite(computedFall) || computedFall <= 0) {
        computedFall = span / safeV0;
      }
      fallTimeSec = computedFall;
    }
  }

  const travelTimeSec = fellOff && fallTimeSec !== null ? fallTimeSec : stopTimeFull;
  const dist = distanceToTarget(stopPosition, safeTarget, fellOff);
  const isPerfect = !fellOff && isPerfectHit(dist, perfectThreshold);

  return {
    initialVelocity: safeV0,
    friction: safeFriction,
    startPos,
    barEnd,
    stopPosition,
    travelTimeSec,
    fellOff,
    fallTimeSec,
    distanceToTarget: dist,
    isPerfect,
  };
}

/**
 * 針對已算出的 `SlideSimulation`，取樣任意經過時間 `elapsedSec` 的位置、速度與狀態。
 *
 * 嚴格遵守 `sim.barEnd`（而非寫死常數），確保自訂吧台邊界時渲染與結算完全一致。
 * 越過邊界後 `isStopped` 維持 `false` 而 `hasFallen` 為 `true`，
 * 讓渲染層與音效層能正確區分「平穩停下」與「滑出碎杯」。
 */
export function sampleSlideAtTime(
  sim: SlideSimulation,
  elapsedSec: number,
  fallDurationSec: number = BOTTLE_PUSH_CONFIG.fallAnimationDurationSec,
): SlideFrameSample {
  const edge = Number.isFinite(sim.barEnd) && sim.barEnd > BAR_START ? sim.barEnd : BAR_END;
  const safeFallDuration =
    Number.isFinite(fallDurationSec) && fallDurationSec > 0
      ? fallDurationSec
      : BOTTLE_PUSH_CONFIG.fallAnimationDurationSec;

  // 1. 正無窮時間直接對齊最終靜止或完全掉落狀態
  if (elapsedSec === Number.POSITIVE_INFINITY) {
    if (sim.fellOff) {
      return {
        position: edge,
        velocity: 0,
        acceleration: 0,
        progress: 1,
        isStopped: false,
        hasFallen: true,
        fallProgress: 1,
      };
    }
    return {
      position: sim.stopPosition,
      velocity: 0,
      acceleration: 0,
      progress: 1,
      isStopped: true,
      hasFallen: false,
      fallProgress: 0,
    };
  }

  // 2. 初速度為 0 時立即靜止於起點
  if (sim.initialVelocity <= 0) {
    return {
      position: sim.startPos,
      velocity: 0,
      acceleration: 0,
      progress: 1,
      isStopped: true,
      hasFallen: false,
      fallProgress: 0,
    };
  }

  // 3. NaN、-Infinity 或負時間一律回到起步前初始影格（即使 startPos === barEnd 亦不誤報已停下）
  if (!Number.isFinite(elapsedSec) || elapsedSec < 0) {
    return {
      position: sim.startPos,
      velocity: sim.initialVelocity,
      acceleration: -sim.friction,
      progress: 0,
      isStopped: false,
      hasFallen: false,
      fallProgress: 0,
    };
  }

  // 4. 已越過或抵達吧台遠端邊界：進入傾倒掉落動畫
  const fallTime = sim.fallTimeSec ?? sim.travelTimeSec;
  if (sim.fellOff && elapsedSec >= fallTime) {
    const fallProgress = clamp((elapsedSec - fallTime) / safeFallDuration, 0, 1);
    const exitVelocity = Math.max(0, sim.initialVelocity - sim.friction * fallTime);

    return {
      position: edge,
      velocity: exitVelocity * (1 - fallProgress),
      acceleration: 0,
      progress: 1,
      isStopped: false,
      hasFallen: true,
      fallProgress,
    };
  }

  // 5. 恰為 0 秒且尚未掉落時回傳初始起步影格
  if (elapsedSec === 0) {
    return {
      position: sim.startPos,
      velocity: sim.initialVelocity,
      acceleration: -sim.friction,
      progress: 0,
      isStopped: false,
      hasFallen: false,
      fallProgress: 0,
    };
  }

  // 6. 未掉落且已達停止時間（或極端摩擦使 travelTimeSec 下溢為 0）：平穩停於吧台內
  if (!sim.fellOff && (sim.travelTimeSec <= 0 || elapsedSec >= sim.travelTimeSec)) {
    return {
      position: sim.stopPosition,
      velocity: 0,
      acceleration: 0,
      progress: 1,
      isStopped: true,
      hasFallen: false,
      fallProgress: 0,
    };
  }

  // 7. 仍在吧台表面滑行中：採用 Horner 形式避免大數相減溢位成 NaN
  const upperBound = sim.fellOff ? edge : sim.stopPosition;
  const rawPos = sim.startPos + elapsedSec * (sim.initialVelocity - 0.5 * sim.friction * elapsedSec);
  const position = Number.isFinite(rawPos)
    ? clamp(rawPos, sim.startPos, upperBound)
    : upperBound;
  const velocity = Math.max(0, sim.initialVelocity - sim.friction * elapsedSec);
  const progress = sim.travelTimeSec > 0 ? clamp(elapsedSec / sim.travelTimeSec, 0, 1) : 1;

  return {
    position,
    velocity,
    acceleration: -sim.friction,
    progress,
    isStopped: false,
    hasFallen: false,
    fallProgress: 0,
  };
}

/**
 * 將指標／觸控滑動取樣點轉換為與螢幕解析度無關的標準化推瓶初速度。
 *
 * 設計重點：
 * - 以 `stageHeightPx` 標準化位移比例，因此 375px 手機與 1440px 桌機只要等比例滑動，
 *   就會得到完全一致的推力手感。
 * - 過濾誤觸點擊（總上滑距離小於 `minSwipeDistanceRatio`）、向下反滑與離手前折返。
 * - 使用離手前 `swipeWindowMs`（85ms）時間視窗估算瞬時滑速，並自動跳過瀏覽器在
 *   `pointerup` 時常產生的重複零時差取樣點。
 *
 * @returns 合法推瓶初速度（夾限於 `[minInitialVelocity, maxInitialVelocity]`），無效手勢回傳 `null`。
 */
export function computeInitialVelocityFromSwipe(
  samples: readonly SwipeSample[],
  stageHeightPx: number,
): number | null {
  if (!Number.isFinite(stageHeightPx) || stageHeightPx <= 0) {
    return null;
  }

  // 過濾出數值皆有限的有效取樣點
  const valid: SwipeSample[] = [];
  for (const sample of samples) {
    if (
      Number.isFinite(sample.x) &&
      Number.isFinite(sample.y) &&
      Number.isFinite(sample.timeMs)
    ) {
      valid.push(sample);
    }
  }

  if (valid.length < 2) {
    return null;
  }

  const first = valid[0];
  const last = valid[valid.length - 1];
  if (!first || !last) {
    return null;
  }

  // 拒絕時間倒流（dt < 0）或零時差（dt === 0）的異常軌跡，避免暴衝至最大初速度
  if (last.timeMs <= first.timeMs) {
    return null;
  }

  // 檢查總體上滑淨距是否通過防誤觸死區（直向舞台向上滑動代表 y 遞減）
  const totalUpwardRatio = (first.y - last.y) / stageHeightPx;
  if (totalUpwardRatio < BOTTLE_PUSH_CONFIG.minSwipeDistanceRatio) {
    return null;
  }

  // 完整往回掃描所有候選點，尋找離手時間視窗內最適錨點（不因中段亂序時間戳提早 break）
  const windowStartMs = last.timeMs - BOTTLE_PUSH_CONFIG.swipeWindowMs;
  let bestInWindow: SwipeSample | null = null;
  let fallbackPrior: SwipeSample | null = null;
  let anyPositiveDt: SwipeSample | null = null;

  for (let i = valid.length - 2; i >= 0; i -= 1) {
    const candidate = valid[i];
    if (!candidate) {
      continue;
    }
    const dtMs = last.timeMs - candidate.timeMs;
    if (dtMs <= 0) {
      // 跳過與終點重複或亂序的未來時間戳
      continue;
    }

    if (!anyPositiveDt || candidate.timeMs < anyPositiveDt.timeMs) {
      anyPositiveDt = candidate;
    }

    if (dtMs < BOTTLE_PUSH_CONFIG.minSwipeDtMs) {
      continue;
    }

    if (candidate.timeMs >= windowStartMs) {
      // 偏好視窗內最早（timeMs 最小）且滿足最小時差的點，兼顧平順度與離手瞬時感
      if (!bestInWindow || candidate.timeMs < bestInWindow.timeMs) {
        bestInWindow = candidate;
      }
    } else {
      // 視窗內無可用點時，退而取視窗外最晚（timeMs 最大）的鄰近點
      if (!fallbackPrior || candidate.timeMs > fallbackPrior.timeMs) {
        fallbackPrior = candidate;
      }
    }
  }

  const anchor = bestInWindow ?? fallbackPrior ?? anyPositiveDt;
  if (!anchor || last.timeMs - anchor.timeMs <= 0) {
    return null;
  }

  const windowUpwardPx = anchor.y - last.y;
  if (windowUpwardPx <= 0) {
    // 玩家在離手前反轉向下滑動，不觸發誤推
    return null;
  }

  const dtSec = Math.max(BOTTLE_PUSH_CONFIG.minSwipeDtMs, last.timeMs - anchor.timeMs) / 1000;
  const normalizedSwipeSpeed = windowUpwardPx / stageHeightPx / dtSec;
  const rawVelocity = normalizedSwipeSpeed * BOTTLE_PUSH_CONFIG.swipeVelocityScale;

  return clamp(
    rawVelocity,
    BOTTLE_PUSH_CONFIG.minInitialVelocity,
    BOTTLE_PUSH_CONFIG.maxInitialVelocity,
  );
}

/**
 * 計算瓶內酒液受滑行加減速度與停穩後阻尼擺盪影響的傾斜角與波紋振幅。
 *
 * - 滑行減速中（`acceleration < 0`）：酒液因慣性向前傾（正角度），振幅與速度／減速度正相關。
 * - 靜止後（`velocity ≈ 0 && acceleration ≈ 0`）：依 `elapsedSinceStop` 進行阻尼簡諧回穩，
 *   傳入 `Infinity` 時直接回傳完全平靜 `{ angleRad: 0, waveAmplitude: 0 }`（適合開局靜置瓶）。
 */
export function computeLiquidTilt(
  acceleration: number,
  velocity: number,
  elapsedSinceStop: number,
): LiquidTiltState {
  const maxTilt = BOTTLE_PUSH_CONFIG.maxLiquidTiltRad;
  const safeAccel = Number.isFinite(acceleration) ? acceleration : 0;
  const safeVel = Number.isFinite(velocity) ? Math.max(0, velocity) : 0;

  // 靜止狀態：阻尼簡諧震盪回穩
  if (safeVel <= 1e-4 && Math.abs(safeAccel) <= 1e-4) {
    if (elapsedSinceStop === Number.POSITIVE_INFINITY) {
      return { angleRad: 0, waveAmplitude: 0 };
    }
    const safeElapsed = Number.isFinite(elapsedSinceStop) ? Math.max(0, elapsedSinceStop) : 0;
    const decay = Math.exp(-safeElapsed / BOTTLE_PUSH_CONFIG.liquidSettleHalfLifeSec);
    if (decay < 1e-3) {
      return { angleRad: 0, waveAmplitude: 0 };
    }

    const rawAngle =
      maxTilt * 0.65 * decay * Math.cos(BOTTLE_PUSH_CONFIG.liquidSettleAngularFreq * safeElapsed);
    return {
      angleRad: clamp(rawAngle, -maxTilt, maxTilt),
      waveAmplitude: clamp(decay * 0.55, 0, 1),
    };
  }

  // 滑行或推力加速中：依慣性方向產生液面傾斜
  const angleRad = clamp(-safeAccel * BOTTLE_PUSH_CONFIG.liquidTiltAccelGain, -maxTilt, maxTilt);
  const speedRatio = clamp(safeVel / BOTTLE_PUSH_CONFIG.maxInitialVelocity, 0, 1);
  const accelRatio = clamp(Math.abs(safeAccel) / 1.5, 0, 1);
  const waveAmplitude = clamp(speedRatio * 0.7 + accelRatio * 0.3, 0, 1);

  return { angleRad, waveAmplitude };
}

/**
 * 將相對距離換算為介面顯示用的公分／公尺文字（以 `barDisplayMeters = 3.0 m` 為基準）。
 */
export function formatRelativeDistanceCm(relativeDistance: number): string {
  if (!Number.isFinite(relativeDistance)) {
    return '掉落';
  }
  const cm = Math.max(0, relativeDistance) * BOTTLE_PUSH_CONFIG.barDisplayMeters * 100;
  if (cm < 100) {
    return `${cm.toFixed(1)} cm`;
  }
  return `${(cm / 100).toFixed(2)} m`;
}
