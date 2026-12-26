/**
 * 推酒瓶（Bottle Push）粒子系統與動態效能降級單元測試。
 */

import { describe, expect, it } from 'vitest';
import { PARTICLE_BUDGET_TIERS } from '../../lib/bottlePush';
import { BottleParticleSystem } from './particles';

describe('BottleParticleSystem', () => {
  it('初始化時依 reducedMotion 選擇正確分級與微塵數量', () => {
    const highSys = new BottleParticleSystem(false);
    expect(highSys.getTier()).toBe('high');
    expect(highSys.dust.length).toBe(PARTICLE_BUDGET_TIERS.high.dustCount);

    const reducedSys = new BottleParticleSystem(true);
    expect(reducedSys.getTier()).toBe('reduced');
    expect(reducedSys.dust.length).toBe(PARTICLE_BUDGET_TIERS.reduced.dustCount);
  });

  it('持續低 FPS 時會自動降級粒子預算分級', () => {
    const sys = new BottleParticleSystem(false);
    expect(sys.getTier()).toBe('high');

    // 模擬持續 ~30fps（dt = 1/30s）達 2 秒以上，觸發自動降級
    for (let i = 0; i < 90; i += 1) {
      sys.update(1 / 30, 800);
    }
    expect(sys.getTier()).not.toBe('high');
    expect(sys.dust.length).toBe(PARTICLE_BUDGET_TIERS[sys.getTier()].dustCount);
  });

  it('碎杯與 Perfect 特效遵守上限且震屏能平滑衰減歸零', () => {
    const sys = new BottleParticleSystem(false);
    sys.spawnGlassShatter(180, 220, '#22d3ee');
    expect(sys.shards.length).toBeGreaterThan(0);
    expect(sys.shakeAmplitude).toBeGreaterThan(0);

    sys.spawnPerfectBurst(180, 300, '#fb7185');
    expect(sys.perfectBeams.length).toBe(1);
    expect(sys.confetti.length).toBeGreaterThan(0);
    expect(sys.getActiveEffectCount()).toBeLessThanOrEqual(PARTICLE_BUDGET_TIERS.high.maxParticles);

    // 推進 2 秒後震屏應完全衰減歸零
    for (let i = 0; i < 120; i += 1) {
      sys.update(1 / 60, 800);
    }
    expect(sys.getShakeOffset()).toEqual({ x: 0, y: 0 });
  });
});
