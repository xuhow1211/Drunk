/**
 * 推酒瓶（Bottle Push）動態效能降級與粒子特效池系統。
 *
 * 負責管理夜店空氣微塵、滑行摩擦火花、推瓶漣漪與 Perfect 衝擊波、
 * 瓶口酒液飛濺、碎杯玻璃碎片與霓虹閃片、彩帶星光雨、吧台濕痕軌跡、
 * 推瓶速度線與震屏衰減，並透過滑動平均 FPS 自動調整粒子預算分級。
 */

import { ADAPTIVE_FPS_CONFIG, PARTICLE_BUDGET_TIERS, PLAYER_NEON_HEX_LIST } from '../../lib/bottlePush';
import type { ParticleBudgetSpec, ParticleBudgetTier } from '../../lib/bottlePush';

/** 空氣微塵／夜店霧氣粒子。 */
export interface DustParticle {
  /** 正規化水平位置（0～1）。 */
  x: number;
  /** 正規化垂直位置（0～1）。 */
  y: number;
  /** 水平飄移速度（正規化座標 / 秒）。 */
  vx: number;
  /** 垂直飄移速度（正規化座標 / 秒）。 */
  vy: number;
  /** 粒子半徑（CSS 像素）。 */
  radius: number;
  /** 基礎透明度（0.05～0.18）。 */
  alpha: number;
  /** 閃爍相位（弧度）。 */
  phase: number;
  /** 柔光色碼。 */
  color: string;
}

/** 瓶底摩擦火花與光點粒子。 */
export interface SparkParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  length: number;
  life: number;
  maxLife: number;
  color: string;
}

/** 擴散漣漪與衝擊波光環。 */
export interface RippleEffect {
  x: number;
  y: number;
  radius: number;
  maxRadius: number;
  lineWidth: number;
  life: number;
  maxLife: number;
  color: string;
  /** 是否為橢圓透視光環（貼合吧台平面）。 */
  perspectiveY: number;
}

/** 推瓶瞬間瓶口飛濺的酒液液滴。 */
export interface SplashParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  radius: number;
  life: number;
  maxLife: number;
  color: string;
}

/** 酒瓶掉落碎裂的玻璃碎片與霓虹碎光。 */
export interface ShardParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  size: number;
  angle: number;
  angularVel: number;
  life: number;
  maxLife: number;
  color: string;
  isNeonFlash: boolean;
}

/** Perfect 命中或奪冠的彩帶／星光粒子。 */
export interface ConfettiParticle {
  x: number;
  y: number;
  vx: number;
  vy: number;
  width: number;
  height: number;
  angle: number;
  angularVel: number;
  life: number;
  maxLife: number;
  color: string;
  isStar: boolean;
}

/** 滑行後留在吧台亮面上的淡出濕痕段落。 */
export interface WetTrailSegment {
  /** 吧台相對軸位置（0～1）。 */
  barPos: number;
  /** 橫向偏移比例（-1～1）。 */
  laneOffset: number;
  /** 濕痕寬度係數。 */
  widthFactor: number;
  /** 剩餘存活時間（秒）。 */
  life: number;
  maxLife: number;
  color: string;
}

/** 推瓶時酒瓶兩側飛過的速度線。 */
export interface SpeedLineParticle {
  /** 正規化水平位置（0～1）。 */
  x: number;
  /** 正規化垂直位置（0～1）。 */
  y: number;
  /** 線段長度（CSS 像素）。 */
  length: number;
  /** 向下飛掠速度（像素 / 秒）。 */
  speedPx: number;
  life: number;
  maxLife: number;
  color: string;
}

/** Perfect 命中時沖天霓虹光柱特效。 */
export interface PerfectBeamEffect {
  x: number;
  y: number;
  life: number;
  maxLife: number;
  color: string;
}

/** 效能降級順序（由高至低）。 */
const TIER_ORDER: readonly ParticleBudgetTier[] = ['high', 'medium', 'low', 'reduced'];

/** 空氣微塵低飽和夜店霧氣色票。 */
const DUST_COLORS = ['#dcd2ff', '#a5f3fc', '#fbcfe8', '#c4b5fd'] as const;

/**
 * 動態效能追蹤與粒子池管理器。
 *
 * 所有粒子陣列皆受當前 `ParticleBudgetSpec.maxParticles` 上限約束，
 * 避免低階行動裝置或長時間遊玩造成記憶體成長或掉幀。
 */
export class BottleParticleSystem {
  private tier: ParticleBudgetTier;
  private reducedMotion: boolean;
  private emaFps: number = ADAPTIVE_FPS_CONFIG.targetFps;
  private lowFpsDurationSec = 0;
  private highFpsDurationSec = 0;

  public dust: DustParticle[] = [];
  public sparks: SparkParticle[] = [];
  public ripples: RippleEffect[] = [];
  public splashes: SplashParticle[] = [];
  public shards: ShardParticle[] = [];
  public confetti: ConfettiParticle[] = [];
  public wetTrails: WetTrailSegment[] = [];
  public speedLines: SpeedLineParticle[] = [];
  public perfectBeams: PerfectBeamEffect[] = [];

  /** 畫面邊緣霓虹閃光強度（0～1）。 */
  public edgeFlashAlpha = 0;
  /** 畫面邊緣霓虹閃光色碼。 */
  public edgeFlashColor = '#fb7185';

  /** 碎杯震屏剩餘振幅（CSS 像素）。 */
  public shakeAmplitude = 0;
  /** 震屏相位累計。 */
  private shakePhase = 0;

  constructor(reducedMotion = false) {
    this.reducedMotion = reducedMotion;
    this.tier = reducedMotion ? 'reduced' : 'high';
    this.syncDustCount();
  }

  /** 取得目前動態效能分級。 */
  public getTier(): ParticleBudgetTier {
    return this.tier;
  }

  /** 取得目前分級對應的粒子預算表。 */
  public getBudget(): ParticleBudgetSpec {
    return PARTICLE_BUDGET_TIERS[this.tier];
  }

  /** 更新使用者的減少動態偏好設定。 */
  public setReducedMotion(reduced: boolean): void {
    this.reducedMotion = reduced;
    if (reduced) {
      this.tier = 'reduced';
      this.lowFpsDurationSec = 0;
      this.highFpsDurationSec = 0;
    } else if (this.tier === 'reduced') {
      this.tier = 'high';
      this.emaFps = ADAPTIVE_FPS_CONFIG.targetFps;
    }
    this.syncDustCount();
    this.trimToBudget();
  }

  /** 取得當前作用中的動態粒子總數（不含背景微塵）。 */
  public getActiveEffectCount(): number {
    return (
      this.sparks.length +
      this.splashes.length +
      this.shards.length +
      this.confetti.length +
      this.speedLines.length
    );
  }

  /** 計算震屏位移偏移量（已衰減完畢時嚴格回傳 0, 0）。 */
  public getShakeOffset(): { x: number; y: number } {
    if (this.reducedMotion || this.shakeAmplitude < 0.15) {
      return { x: 0, y: 0 };
    }
    return {
      x: Math.sin(this.shakePhase * 37.3) * this.shakeAmplitude,
      y: Math.cos(this.shakePhase * 43.7) * this.shakeAmplitude * 0.72,
    };
  }

  /** 清空回合瞬間特效（保留空氣微塵以維持場景連貫）。 */
  public clearTransientEffects(): void {
    this.sparks.length = 0;
    this.ripples.length = 0;
    this.splashes.length = 0;
    this.shards.length = 0;
    this.confetti.length = 0;
    this.wetTrails.length = 0;
    this.speedLines.length = 0;
    this.perfectBeams.length = 0;
    this.edgeFlashAlpha = 0;
    this.shakeAmplitude = 0;
  }

  /** 依當前幀間隔更新滑動平均 FPS，並自動升降粒子預算分級。 */
  public recordFrameTiming(dtSec: number): void {
    if (this.reducedMotion || dtSec <= 0.0005 || dtSec > 0.25) {
      return;
    }
    const instantFps = Math.min(120, 1 / dtSec);
    const alpha = 2 / (ADAPTIVE_FPS_CONFIG.sampleWindowFrames + 1);
    const holdSec = ADAPTIVE_FPS_CONFIG.sampleWindowFrames / ADAPTIVE_FPS_CONFIG.targetFps;
    this.emaFps = this.emaFps * (1 - alpha) + instantFps * alpha;

    if (this.emaFps < ADAPTIVE_FPS_CONFIG.downgradeFps) {
      this.lowFpsDurationSec += dtSec;
      this.highFpsDurationSec = 0;
      if (this.lowFpsDurationSec >= holdSec) {
        this.stepTier(1);
        this.lowFpsDurationSec = 0;
      }
    } else if (this.emaFps >= ADAPTIVE_FPS_CONFIG.upgradeFps) {
      this.highFpsDurationSec += dtSec;
      this.lowFpsDurationSec = 0;
      if (this.highFpsDurationSec >= holdSec * 3) {
        this.stepTier(-1);
        this.highFpsDurationSec = 0;
      }
    } else {
      this.lowFpsDurationSec = Math.max(0, this.lowFpsDurationSec - dtSec * 0.5);
      this.highFpsDurationSec = Math.max(0, this.highFpsDurationSec - dtSec * 0.5);
    }
  }

  /** 產生推瓶離手瞬間的擴散漣漪與酒液飛濺。 */
  public spawnPushRelease(
    x: number,
    y: number,
    mouthY: number,
    forceRatio: number,
    color: string,
  ): void {
    const clampedForce = Math.max(0.15, Math.min(1, forceRatio));
    this.ripples.push({
      x,
      y,
      radius: 10,
      maxRadius: 48 + clampedForce * 42,
      lineWidth: 2.5,
      life: 0.48,
      maxLife: 0.48,
      color,
      perspectiveY: 0.52,
    });

    const budget = this.getBudget();
    const count = Math.max(2, Math.round(budget.splashCount * (0.45 + clampedForce * 0.75)));
    for (let i = 0; i < count; i += 1) {
      if (this.getActiveEffectCount() >= budget.maxParticles) {
        break;
      }
      const spreadAngle = -Math.PI / 2 + (Math.random() - 0.5) * 1.15;
      const speed = (65 + Math.random() * 140) * (0.55 + clampedForce * 0.8);
      this.splashes.push({
        x: x + (Math.random() - 0.5) * 8,
        y: mouthY,
        vx: Math.cos(spreadAngle) * speed,
        vy: Math.sin(spreadAngle) * speed,
        radius: 1.8 + Math.random() * 2.4,
        life: 0.42 + Math.random() * 0.28,
        maxLife: 0.7,
        color,
      });
    }
  }

  /** 依滑行速度在瓶底產生摩擦火花與霓虹光點。 */
  public spawnFrictionSparks(
    x: number,
    y: number,
    normalizedSpeed: number,
    color: string,
    dtSec: number,
  ): void {
    if (normalizedSpeed <= 0.04) {
      return;
    }
    const budget = this.getBudget();
    const expected = normalizedSpeed * 52 * budget.sparkRate * dtSec;
    const count = Math.floor(expected) + (Math.random() < expected - Math.floor(expected) ? 1 : 0);

    for (let i = 0; i < count; i += 1) {
      if (this.getActiveEffectCount() >= budget.maxParticles) {
        break;
      }
      const lateral = (Math.random() - 0.5) * 54;
      const downward = 40 + normalizedSpeed * 120 + Math.random() * 60;
      const maxLife = 0.18 + Math.random() * 0.22;
      this.sparks.push({
        x: x + (Math.random() - 0.5) * 16,
        y: y + (Math.random() - 0.5) * 4,
        vx: lateral,
        vy: downward,
        length: 5 + normalizedSpeed * 14,
        life: maxLife,
        maxLife,
        color: Math.random() < 0.35 ? '#ffffff' : color,
      });
    }
  }

  /** 留下隨時間淡出的吧台滑行濕痕。 */
  public spawnWetTrail(barPos: number, laneOffset: number, color: string): void {
    const maxTrails = this.reducedMotion ? 16 : 64;
    if (this.wetTrails.length >= maxTrails) {
      this.wetTrails.shift();
    }
    this.wetTrails.push({
      barPos,
      laneOffset,
      widthFactor: 0.9 + Math.random() * 0.25,
      life: 2.2,
      maxLife: 2.2,
      color,
    });
  }

  /** 推瓶與滑行初段產生兩側速度線。 */
  public spawnSpeedLines(intensity: number, color: string, dtSec: number): void {
    if (this.reducedMotion || intensity <= 0.1) {
      return;
    }
    const budget = this.getBudget();
    const rate = intensity * 26 * budget.sparkRate * dtSec;
    const count = Math.floor(rate) + (Math.random() < rate - Math.floor(rate) ? 1 : 0);
    for (let i = 0; i < count; i += 1) {
      if (this.speedLines.length >= 24) {
        break;
      }
      const leftSide = Math.random() < 0.5;
      const x = leftSide ? 0.04 + Math.random() * 0.16 : 0.8 + Math.random() * 0.16;
      const maxLife = 0.24 + Math.random() * 0.16;
      this.speedLines.push({
        x,
        y: 0.12 + Math.random() * 0.52,
        length: 28 + intensity * 68 + Math.random() * 28,
        speedPx: 320 + intensity * 460,
        life: maxLife,
        maxLife,
        color,
      });
    }
  }

  /** 酒瓶掉出吧台落地時觸發碎杯玻璃碎片、霓虹閃片與小幅震屏。 */
  public spawnGlassShatter(x: number, y: number, color: string): void {
    const budget = this.getBudget();
    const count = budget.shatterShards;
    for (let i = 0; i < count; i += 1) {
      if (this.getActiveEffectCount() >= budget.maxParticles) {
        break;
      }
      const angle = Math.random() * Math.PI * 2;
      const speed = 75 + Math.random() * 210;
      const isNeonFlash = i % 3 === 0;
      const maxLife = 0.55 + Math.random() * 0.45;
      this.shards.push({
        x: x + (Math.random() - 0.5) * 14,
        y: y + (Math.random() - 0.5) * 10,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 65,
        size: 3.5 + Math.random() * 6.5,
        angle: Math.random() * Math.PI * 2,
        angularVel: (Math.random() - 0.5) * 16,
        life: maxLife,
        maxLife,
        color: isNeonFlash ? color : '#e2f1ff',
        isNeonFlash,
      });
    }

    this.ripples.push({
      x,
      y,
      radius: 8,
      maxRadius: 68,
      lineWidth: 2.5,
      life: 0.42,
      maxLife: 0.42,
      color: '#ff3b5c',
      perspectiveY: 0.6,
    });

    if (!this.reducedMotion) {
      this.shakeAmplitude = Math.max(this.shakeAmplitude, 7.5);
    }
    this.edgeFlashColor = '#ff3b5c';
    this.edgeFlashAlpha = Math.max(this.edgeFlashAlpha, 0.35);
  }

  /** 命中 Perfect：沖天霓虹光柱、擴散衝擊波、星光彩帶炸裂與螢幕邊緣閃光。 */
  public spawnPerfectBurst(x: number, y: number, color: string): void {
    this.perfectBeams.push({
      x,
      y,
      life: 0.95,
      maxLife: 0.95,
      color,
    });

    this.ripples.push({
      x,
      y,
      radius: 12,
      maxRadius: 150,
      lineWidth: 4,
      life: 0.68,
      maxLife: 0.68,
      color: '#fb7185',
      perspectiveY: 0.56,
    });

    this.ripples.push({
      x,
      y,
      radius: 6,
      maxRadius: 110,
      lineWidth: 2.5,
      life: 0.56,
      maxLife: 0.56,
      color: '#ffffff',
      perspectiveY: 0.56,
    });

    const budget = this.getBudget();
    const count = Math.min(budget.confettiCount, 48);
    const palette = [color, '#fb7185', '#fbbf24', '#22d3ee', '#ffffff'];
    for (let i = 0; i < count; i += 1) {
      if (this.getActiveEffectCount() >= budget.maxParticles) {
        break;
      }
      const angle = Math.random() * Math.PI * 2;
      const speed = 90 + Math.random() * 240;
      const maxLife = 0.85 + Math.random() * 0.7;
      const pick = palette[i % palette.length] ?? '#fbbf24';
      this.confetti.push({
        x,
        y,
        vx: Math.cos(angle) * speed,
        vy: Math.sin(angle) * speed - 95,
        width: 4 + Math.random() * 4,
        height: 6 + Math.random() * 5,
        angle: Math.random() * Math.PI * 2,
        angularVel: (Math.random() - 0.5) * 14,
        life: maxLife,
        maxLife,
        color: pick,
        isStar: i % 3 === 0,
      });
    }

    this.edgeFlashColor = '#fb7185';
    this.edgeFlashAlpha = 0.68;
  }

  /** 冠軍慶祝彩帶雨（持續由畫面頂端落下）。 */
  public spawnChampionConfettiRain(width: number, dtSec: number): void {
    const budget = this.getBudget();
    const targetRate = budget.confettiCount * 0.45 * dtSec;
    const count =
      Math.floor(targetRate) + (Math.random() < targetRate - Math.floor(targetRate) ? 1 : 0);

    for (let i = 0; i < count; i += 1) {
      if (this.confetti.length >= budget.confettiCount) {
        break;
      }
      const color =
        PLAYER_NEON_HEX_LIST[Math.floor(Math.random() * PLAYER_NEON_HEX_LIST.length)] ?? '#fbbf24';
      const maxLife = 2.4 + Math.random() * 1.4;
      this.confetti.push({
        x: Math.random() * width,
        y: -14,
        vx: (Math.random() - 0.5) * 55,
        vy: 90 + Math.random() * 115,
        width: 5 + Math.random() * 4,
        height: 8 + Math.random() * 5,
        angle: Math.random() * Math.PI * 2,
        angularVel: (Math.random() - 0.5) * 10,
        life: maxLife,
        maxLife,
        color,
        isStar: Math.random() < 0.28,
      });
    }
  }

  /** 推進所有粒子與視覺特效一幀（以安全 dtSec 避免分頁背景化暴衝）。 */
  public update(dtSec: number, stageHeightPx: number): void {
    const dt = Math.min(Math.max(dtSec, 0), 0.05);
    this.recordFrameTiming(dt);

    // 1. 空氣微塵緩慢漂浮
    for (const p of this.dust) {
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.phase += dt * 1.3;
      if (p.x < -0.05) p.x = 1.05;
      if (p.x > 1.05) p.x = -0.05;
      if (p.y < -0.05) p.y = 1.05;
      if (p.y > 1.05) p.y = -0.05;
    }

    // 2. 摩擦火花
    for (let i = this.sparks.length - 1; i >= 0; i -= 1) {
      const p = this.sparks[i];
      if (!p) continue;
      p.life -= dt;
      if (p.life <= 0) {
        this.sparks.splice(i, 1);
        continue;
      }
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      p.vx *= 0.94;
      p.vy *= 0.96;
    }

    // 3. 擴散漣漪與衝擊波
    for (let i = this.ripples.length - 1; i >= 0; i -= 1) {
      const r = this.ripples[i];
      if (!r) continue;
      r.life -= dt;
      if (r.life <= 0) {
        this.ripples.splice(i, 1);
        continue;
      }
      const t = 1 - r.life / r.maxLife;
      // ease-out 擴散曲線
      const eased = 1 - (1 - t) * (1 - t);
      r.radius = 8 + (r.maxRadius - 8) * eased;
    }

    // 4. 酒液飛濺液滴（受重力落下）
    for (let i = this.splashes.length - 1; i >= 0; i -= 1) {
      const s = this.splashes[i];
      if (!s) continue;
      s.life -= dt;
      if (s.life <= 0) {
        this.splashes.splice(i, 1);
        continue;
      }
      s.x += s.vx * dt;
      s.y += s.vy * dt;
      s.vy += 420 * dt;
    }

    // 5. 碎杯玻璃碎片
    for (let i = this.shards.length - 1; i >= 0; i -= 1) {
      const sh = this.shards[i];
      if (!sh) continue;
      sh.life -= dt;
      if (sh.life <= 0) {
        this.shards.splice(i, 1);
        continue;
      }
      sh.x += sh.vx * dt;
      sh.y += sh.vy * dt;
      sh.vy += 520 * dt;
      sh.vx *= 0.985;
      sh.angle += sh.angularVel * dt;
    }

    // 6. 彩帶與星光粒子
    for (let i = this.confetti.length - 1; i >= 0; i -= 1) {
      const c = this.confetti[i];
      if (!c) continue;
      c.life -= dt;
      if (c.life <= 0 || c.y > stageHeightPx + 40) {
        this.confetti.splice(i, 1);
        continue;
      }
      c.x += c.vx * dt + Math.sin(c.angle * 1.8) * 18 * dt;
      c.y += c.vy * dt;
      c.vy += 170 * dt;
      c.vx *= 0.99;
      c.angle += c.angularVel * dt;
    }

    // 7. 吧台濕痕淡出
    for (let i = this.wetTrails.length - 1; i >= 0; i -= 1) {
      const w = this.wetTrails[i];
      if (!w) continue;
      w.life -= dt;
      if (w.life <= 0) {
        this.wetTrails.splice(i, 1);
      }
    }

    // 8. 速度線
    for (let i = this.speedLines.length - 1; i >= 0; i -= 1) {
      const sl = this.speedLines[i];
      if (!sl) continue;
      sl.life -= dt;
      if (sl.life <= 0) {
        this.speedLines.splice(i, 1);
        continue;
      }
      sl.y += (sl.speedPx / Math.max(200, stageHeightPx)) * dt;
    }

    // 9. Perfect 沖天光柱
    for (let i = this.perfectBeams.length - 1; i >= 0; i -= 1) {
      const beam = this.perfectBeams[i];
      if (!beam) continue;
      beam.life -= dt;
      if (beam.life <= 0) {
        this.perfectBeams.splice(i, 1);
      }
    }

    // 10. 螢幕邊緣閃光與震屏平滑衰減
    if (this.edgeFlashAlpha > 0) {
      this.edgeFlashAlpha = Math.max(0, this.edgeFlashAlpha - dt * 1.45);
    }
    if (this.shakeAmplitude > 0) {
      this.shakePhase += dt;
      this.shakeAmplitude *= Math.exp(-dt * 9.5);
      if (this.shakeAmplitude < 0.15) {
        this.shakeAmplitude = 0;
      }
    }
  }

  /** 調整效能分級（+1 降級、-1 升級）。 */
  private stepTier(delta: 1 | -1): void {
    const idx = TIER_ORDER.indexOf(this.tier);
    const maxIdx = this.reducedMotion ? TIER_ORDER.length - 1 : TIER_ORDER.length - 2;
    const nextIdx = Math.max(0, Math.min(maxIdx, idx + delta));
    const nextTier = TIER_ORDER[nextIdx];
    if (nextTier && nextTier !== this.tier) {
      this.tier = nextTier;
      this.syncDustCount();
      this.trimToBudget();
    }
  }

  /** 讓背景微塵數量符合目前效能分級預算。 */
  private syncDustCount(): void {
    const target = this.getBudget().dustCount;
    while (this.dust.length > target) {
      this.dust.pop();
    }
    while (this.dust.length < target) {
      const color = DUST_COLORS[this.dust.length % DUST_COLORS.length] ?? '#dcd2ff';
      this.dust.push({
        x: Math.random(),
        y: Math.random(),
        vx: (Math.random() - 0.5) * 0.014,
        vy: -0.005 - Math.random() * 0.012,
        radius: 1.4 + Math.random() * 4.2,
        alpha: 0.05 + Math.random() * 0.13,
        phase: Math.random() * Math.PI * 2,
        color,
      });
    }
  }

  /** 若效能降級後現有粒子超出上限，裁減較舊粒子。 */
  private trimToBudget(): void {
    const cap = this.getBudget().maxParticles;
    while (this.getActiveEffectCount() > cap) {
      if (this.sparks.length > 0) {
        this.sparks.shift();
      } else if (this.confetti.length > 0) {
        this.confetti.shift();
      } else if (this.shards.length > 0) {
        this.shards.shift();
      } else if (this.splashes.length > 0) {
        this.splashes.shift();
      } else if (this.speedLines.length > 0) {
        this.speedLines.shift();
      } else {
        break;
      }
    }
  }
}
