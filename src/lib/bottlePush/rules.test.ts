/**
 * 推酒瓶規則引擎（rules.ts）與色票設定（config.ts）單元測試。
 */

import { describe, expect, it } from 'vitest';
import {
  BOTTLE_PUSH_CONFIG,
  BOTTLE_START_POS,
  PLAYER_NEON_PALETTE,
  ROOM_CODE_PATTERN,
  getPlayerNeonColor,
} from './config';
import {
  buildMatchStandings,
  createRoundConfig,
  evaluateRoundOutcome,
  generateRoomCode,
  normalizeRoomCode,
  validateRoomCode,
} from './rules';
import type { BottlePushPlayer, PlayerSubmission, RoundConfig } from './types';

function makePlayer(
  id: string,
  nickname: string,
  colorIndex: number,
  overrides?: Partial<BottlePushPlayer>,
): BottlePushPlayer {
  return {
    id,
    nickname,
    color: getPlayerNeonColor(colorIndex).hex,
    colorIndex,
    isHost: colorIndex === 0,
    isBot: colorIndex > 0,
    isAlive: true,
    isConnected: true,
    eliminatedRound: null,
    ...overrides,
  };
}

/** 依預期停點位置反推所需初速度（方便在測試中精準控制落點）。 */
function velocityForStop(stopPos: number, friction: number): number {
  return Math.sqrt(2 * friction * Math.max(0, stopPos - BOTTLE_START_POS));
}

describe('房間代碼工具（generateRoomCode / normalizeRoomCode / validateRoomCode）', () => {
  it('generateRoomCode 預設產生 4 碼安全字元，支援 4～6 碼並自動夾限超範圍長度', () => {
    let tick = 0;
    const seqRng = () => {
      const v = (tick * 0.17) % 1;
      tick += 1;
      return v;
    };

    const code4 = generateRoomCode(undefined, seqRng);
    const code5 = generateRoomCode(5, seqRng);
    const code6 = generateRoomCode(6, seqRng);
    const clampedLow = generateRoomCode(2, seqRng);
    const clampedHigh = generateRoomCode(10, seqRng);

    expect(code4).toHaveLength(4);
    expect(code5).toHaveLength(5);
    expect(code6).toHaveLength(6);
    expect(clampedLow).toHaveLength(4);
    expect(clampedHigh).toHaveLength(6);

    for (const c of [code4, code5, code6, clampedLow, clampedHigh]) {
      expect(ROOM_CODE_PATTERN.test(c)).toBe(true);
      expect(/[ILO01]/.test(c)).toBe(false);
    }
  });

  it('normalizeRoomCode 轉大寫並清除空白與連字號，但不靜默截斷超過 6 碼的輸入', () => {
    expect(normalizeRoomCode(' ab-cd ')).toBe('ABCD');
    expect(normalizeRoomCode('k7 m2 9p')).toBe('K7M29P');
    expect(normalizeRoomCode('abcdefg')).toBe('ABCDEFG');
  });

  it('validateRoomCode 接受合法 4～6 碼，並精確拒絕空字串、過短、過長、符號與混淆字元', () => {
    expect(validateRoomCode('k7m2')).toEqual({ valid: true, code: 'K7M2' });
    expect(validateRoomCode(' ab-345 ')).toEqual({ valid: true, code: 'AB345' });
    expect(validateRoomCode('ABCD23')).toEqual({ valid: true, code: 'ABCD23' });

    expect(validateRoomCode('').valid).toBe(false);
    expect(validateRoomCode('   ').valid).toBe(false);
    expect(validateRoomCode('AB2').valid).toBe(false);
    // 超過 6 碼必須被明確拒絕，不能截斷成 6 碼後通過
    const tooLong = validateRoomCode('ABCDEFG');
    expect(tooLong.valid).toBe(false);
    expect(tooLong.code).toBe('ABCDEFG');
    expect(tooLong.error).toContain('4～6');

    expect(validateRoomCode('AB@2').valid).toBe(false);
    for (const ambiguous of ['ABCI', 'ABCL', 'ABCO', 'ABC0', 'ABC1']) {
      const res = validateRoomCode(ambiguous);
      expect(res.valid).toBe(false);
      expect(res.error).toContain('I、L、O、0、1');
    }
  });
});

describe('createRoundConfig — 難度遞增、隨機摩擦與平手加賽保留距離', () => {
  it('每回合依序遞增目標距離並於 maxTargetDistance 封頂', () => {
    const r1 = createRoundConfig(1, false, ['p1', 'p2'], undefined, () => 0.5);
    const r2 = createRoundConfig(2, false, ['p1', 'p2'], undefined, () => 0.5);
    const r3 = createRoundConfig(3, false, ['p1', 'p2'], undefined, () => 0.5);
    const r20 = createRoundConfig(20, false, ['p1', 'p2'], undefined, () => 0.5);

    expect(r1.targetDistance).toBeCloseTo(0.52, 10);
    expect(r2.targetDistance).toBeCloseTo(0.58, 10);
    expect(r3.targetDistance).toBeCloseTo(0.64, 10);
    expect(r20.targetDistance).toBe(BOTTLE_PUSH_CONFIG.maxTargetDistance);
    expect(r1.timeLimitSec).toBe(BOTTLE_PUSH_CONFIG.roundTimeLimitSec);
    expect(r1.tieBreakerAttempt).toBe(0);
  });

  it('每回合動摩擦減速度落於 baseFriction * (1 ± frictionVariance) 區間', () => {
    const low = createRoundConfig(1, false, ['p1', 'p2'], undefined, () => 0);
    const mid = createRoundConfig(1, false, ['p1', 'p2'], undefined, () => 0.5);
    const high = createRoundConfig(1, false, ['p1', 'p2'], undefined, () => 1);

    const minExpected = BOTTLE_PUSH_CONFIG.baseFriction * (1 - BOTTLE_PUSH_CONFIG.frictionVariance);
    const maxExpected = BOTTLE_PUSH_CONFIG.baseFriction * (1 + BOTTLE_PUSH_CONFIG.frictionVariance);

    expect(low.friction).toBeCloseTo(minExpected, 10);
    expect(mid.friction).toBeCloseTo(BOTTLE_PUSH_CONFIG.baseFriction, 10);
    expect(high.friction).toBeCloseTo(maxExpected, 10);
  });

  it('平手加賽保留原目標距離不加遠，並去除重複玩家 ID', () => {
    const tb = createRoundConfig(3, true, ['p2', 'p3', 'p2'], 0.64, () => 0.5, 2);
    expect(tb.isTieBreaker).toBe(true);
    expect(tb.tieBreakerAttempt).toBe(2);
    expect(tb.targetDistance).toBeCloseTo(0.64, 10);
    expect(tb.activePlayerIds).toEqual(['p2', 'p3']);
  });
});

describe('evaluateRoundOutcome — 排名、淘汰、平手加賽與冠軍判定', () => {
  const friction = 0.85;
  const target = 0.52;

  function makeRound(activeIds: string[], isTieBreaker = false): RoundConfig {
    return {
      roundNumber: 1,
      isTieBreaker,
      tieBreakerAttempt: isTieBreaker ? 1 : 0,
      targetDistance: target,
      friction,
      timeLimitSec: 10,
      activePlayerIds: activeIds,
    };
  }

  it('標準 4 人回合依距離升冪排名、正確標記 Perfect 並淘汰最遠者', () => {
    const players = [
      makePlayer('p1', '玩家一', 0),
      makePlayer('p2', '玩家二', 1),
      makePlayer('p3', '玩家三', 2),
      makePlayer('p4', '玩家四', 3),
    ];
    const submissions: PlayerSubmission[] = [
      { playerId: 'p1', initialVelocity: velocityForStop(0.525, friction) }, // 差 0.005 (Perfect)
      { playerId: 'p2', initialVelocity: velocityForStop(0.58, friction) }, // 差 0.06
      { playerId: 'p3', initialVelocity: velocityForStop(0.4, friction) }, // 差 0.12
      { playerId: 'p4', initialVelocity: velocityForStop(0.22, friction) }, // 差 0.30 (最遠)
    ];

    const outcome = evaluateRoundOutcome(makeRound(['p1', 'p2', 'p3', 'p4']), submissions, players);
    expect(outcome.results.map((r) => r.playerId)).toEqual(['p1', 'p2', 'p3', 'p4']);
    expect(outcome.results.map((r) => r.rank)).toEqual([1, 2, 3, 4]);
    expect(outcome.results[0]?.status).toBe('perfect');
    expect(outcome.results[0]?.isPerfect).toBe(true);
    expect(outcome.eliminatedPlayerId).toBe('p4');
    expect(outcome.eliminationReason).toBe('farthest');
    expect(outcome.isTieBreakerNext).toBe(false);
    expect(outcome.tiedPlayerIds).toEqual([]);
    expect(outcome.championPlayerId).toBeNull();
    expect(outcome.remainingAliveIds).toEqual(['p1', 'p2', 'p3']);
  });

  it('單一玩家滑出吧台掉落時，即使他人偏離很遠仍淘汰掉落者', () => {
    const players = [
      makePlayer('p1', '一號', 0),
      makePlayer('p2', '二號', 1),
      makePlayer('p3', '三號', 2),
    ];
    const submissions: PlayerSubmission[] = [
      { playerId: 'p1', initialVelocity: velocityForStop(0.2, friction) },
      { playerId: 'p2', initialVelocity: 2.0 }, // 滑出掉落
      { playerId: 'p3', initialVelocity: velocityForStop(0.5, friction) },
    ];

    const outcome = evaluateRoundOutcome(makeRound(['p1', 'p2', 'p3']), submissions, players);
    expect(outcome.eliminatedPlayerId).toBe('p2');
    expect(outcome.eliminationReason).toBe('fell_off');
    const p2Result = outcome.results.find((r) => r.playerId === 'p2');
    expect(p2Result?.status).toBe('fell_off');
    expect(p2Result?.fellOff).toBe(true);
    expect(p2Result?.distanceToTarget).toBe(Number.POSITIVE_INFINITY);
  });

  it('單一玩家逾時或斷線棄權時淘汰棄權者', () => {
    const players = [
      makePlayer('p1', '一號', 0),
      makePlayer('p2', '二號', 1),
      makePlayer('p3', '三號', 2),
    ];
    const submissions: PlayerSubmission[] = [
      { playerId: 'p1', initialVelocity: velocityForStop(0.5, friction) },
      { playerId: 'p2', initialVelocity: velocityForStop(0.3, friction) },
      // p3 缺少提交 → 自動視為逾時棄權
    ];

    const outcome = evaluateRoundOutcome(makeRound(['p1', 'p2', 'p3']), submissions, players);
    expect(outcome.eliminatedPlayerId).toBe('p3');
    expect(outcome.eliminationReason).toBe('forfeit');
    const p3Result = outcome.results.find((r) => r.playerId === 'p3');
    expect(p3Result?.status).toBe('forfeit');
    expect(p3Result?.simulation).toBeNull();
    expect(p3Result?.stopPosition).toBeNull();
  });

  it('多人滑出、多人棄權、或掉落與棄權並存時，皆觸發平手加賽且只納入最差平手者', () => {
    const players = [
      makePlayer('p1', '一號', 0),
      makePlayer('p2', '二號', 1),
      makePlayer('p3', '三號', 2),
      makePlayer('p4', '四號', 3),
    ];

    // 2 人掉落
    const multiFall = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'p3', 'p4']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.6, friction) },
        { playerId: 'p3', initialVelocity: 2.0 },
        { playerId: 'p4', initialVelocity: 2.1 },
      ],
      players,
    );
    expect(multiFall.eliminatedPlayerId).toBeNull();
    expect(multiFall.isTieBreakerNext).toBe(true);
    expect(multiFall.tiedPlayerIds).toEqual(['p3', 'p4']);

    // 1 掉落 + 1 棄權並列最差
    const mixedFail = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'p3', 'p4']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.6, friction) },
        { playerId: 'p3', initialVelocity: 2.0 },
        { playerId: 'p4', initialVelocity: null, forfeited: true, forfeitReason: 'timeout' },
      ],
      players,
    );
    expect(mixedFail.eliminatedPlayerId).toBeNull();
    expect(mixedFail.isTieBreakerNext).toBe(true);
    expect(mixedFail.tiedPlayerIds).toEqual(['p3', 'p4']);
  });

  it('全體玩家皆掉落或棄權時絕不清零存活者，改為全員平手加賽', () => {
    const players = [makePlayer('p1', '一號', 0), makePlayer('p2', '二號', 1)];
    const outcome = evaluateRoundOutcome(
      makeRound(['p1', 'p2']),
      [
        { playerId: 'p1', initialVelocity: null, forfeited: true },
        { playerId: 'p2', initialVelocity: 2.1 },
      ],
      players,
    );

    expect(outcome.eliminatedPlayerId).toBeNull();
    expect(outcome.isTieBreakerNext).toBe(true);
    expect(outcome.tiedPlayerIds).toHaveLength(2);
    expect(outcome.remainingAliveIds).toEqual(['p1', 'p2']);
    expect(outcome.championPlayerId).toBeNull();
  });

  it('有效停點最遠距離在 tieEpsilon 容差內觸發平手加賽，超出容差則淘汰較遠者', () => {
    const players = [
      makePlayer('p1', '一號', 0),
      makePlayer('p2', '二號', 1),
      makePlayer('p3', '三號', 2),
    ];

    // p2 與 p3 皆距 target=0.52 恰約 0.10（對稱於左右兩側，誤差在 tieEpsilon 內）
    const tied = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'p3']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.42, friction) },
        { playerId: 'p3', initialVelocity: velocityForStop(0.62, friction) },
      ],
      players,
    );
    expect(tied.isTieBreakerNext).toBe(true);
    expect(tied.eliminatedPlayerId).toBeNull();
    expect(tied.tiedPlayerIds).toHaveLength(2);
    expect([...tied.tiedPlayerIds].sort()).toEqual(['p2', 'p3']);
    expect(tied.results.map((r) => r.rank)).toEqual([1, 2, 2]);

    // p3 多偏移 0.001（大於 tieEpsilon = 1e-4）→ 淘汰 p3
    const distinct = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'p3']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.42, friction) },
        { playerId: 'p3', initialVelocity: velocityForStop(0.621, friction) },
      ],
      players,
    );
    expect(distinct.isTieBreakerNext).toBe(false);
    expect(distinct.eliminatedPlayerId).toBe('p3');
  });

  it('第一名並列但最差名次唯一時，共享名次 1 且正常淘汰唯一最差者', () => {
    const players = [
      makePlayer('p1', '一號', 0),
      makePlayer('p2', '二號', 1),
      makePlayer('p3', '三號', 2),
    ];
    const outcome = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'p3']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p3', initialVelocity: velocityForStop(0.35, friction) },
      ],
      players,
    );

    expect(outcome.results.map((r) => r.rank)).toEqual([1, 1, 3]);
    expect(outcome.isTieBreakerNext).toBe(false);
    expect(outcome.eliminatedPlayerId).toBe('p3');
  });

  it('平手加賽僅結算參賽平手者，未參賽的安全玩家維持存活且不出現在結果清單', () => {
    const players = [
      makePlayer('p1', '安全玩家', 0),
      makePlayer('p2', '加賽甲', 1),
      makePlayer('p3', '加賽乙', 2),
    ];
    const outcome = evaluateRoundOutcome(
      makeRound(['p2', 'p3'], true),
      [
        { playerId: 'p2', initialVelocity: velocityForStop(0.5, friction) },
        { playerId: 'p3', initialVelocity: velocityForStop(0.3, friction) },
      ],
      players,
    );

    expect(outcome.results.map((r) => r.playerId)).toEqual(['p2', 'p3']);
    expect(outcome.eliminatedPlayerId).toBe('p3');
    expect(outcome.remainingAliveIds).toEqual(['p1', 'p2']);
    expect(outcome.championPlayerId).toBeNull();
  });

  it('最後兩人決戰淘汰一人後正確判定冠軍，且忽略重複提交', () => {
    const players = [
      makePlayer('p1', '決賽甲', 0),
      makePlayer('p2', '決賽乙', 1),
      makePlayer('p3', '早退觀戰', 2, { isAlive: false, eliminatedRound: 1 }),
    ];
    const outcome = evaluateRoundOutcome(
      makeRound(['p1', 'p2']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        // p1 重複提交一個糟糕的推力應被忽略
        { playerId: 'p1', initialVelocity: 2.1 },
        { playerId: 'p2', initialVelocity: velocityForStop(0.35, friction) },
      ],
      players,
    );

    expect(outcome.eliminatedPlayerId).toBe('p2');
    expect(outcome.remainingAliveIds).toEqual(['p1']);
    expect(outcome.championPlayerId).toBe('p1');
  });

  it('連鎖容差距離下排序嚴格具傳遞性、對所有排列完全不變，且名次與最差群組完全一致', () => {
    const players = [
      makePlayer('a', '玩家A', 0),
      makePlayer('b', '玩家B', 1),
      makePlayer('c', '玩家C', 2),
    ];
    const submissions: PlayerSubmission[] = [
      { playerId: 'c', initialVelocity: velocityForStop(target + 0.1, friction) }, // 最近（安全）
      { playerId: 'b', initialVelocity: velocityForStop(target + 0.10008, friction) }, // 中段（與 a 差 8e-5 <= 1e-4）
      { playerId: 'a', initialVelocity: velocityForStop(target + 0.10016, friction) }, // 最遠
    ];

    const permutations: string[][] = [
      ['a', 'b', 'c'],
      ['a', 'c', 'b'],
      ['b', 'a', 'c'],
      ['b', 'c', 'a'],
      ['c', 'a', 'b'],
      ['c', 'b', 'a'],
    ];

    for (const perm of permutations) {
      const outcome = evaluateRoundOutcome(makeRound(perm), submissions, players);
      expect(outcome.results.map((r) => r.playerId)).toEqual(['c', 'b', 'a']);
      expect(outcome.results.map((r) => r.rank)).toEqual([1, 2, 2]);
      expect(outcome.eliminatedPlayerId).toBeNull();
      expect(outcome.isTieBreakerNext).toBe(true);
      expect(outcome.tiedPlayerIds).toEqual(['b', 'a']);
    }

    // 遞增 ID 亦須保證最差群組全員共享同一最差名次，不與第 1 名安全玩家並列
    const ascendingSubs: PlayerSubmission[] = [
      { playerId: 'a', initialVelocity: velocityForStop(target + 0.2, friction) },
      { playerId: 'b', initialVelocity: velocityForStop(target + 0.20008, friction) },
      { playerId: 'c', initialVelocity: velocityForStop(target + 0.20016, friction) },
    ];
    const ascOutcome = evaluateRoundOutcome(makeRound(['a', 'b', 'c']), ascendingSubs, players);
    expect(ascOutcome.results.map((r) => r.playerId)).toEqual(['a', 'b', 'c']);
    expect(ascOutcome.results.map((r) => r.rank)).toEqual([1, 2, 2]);
    expect(ascOutcome.tiedPlayerIds).toEqual(['b', 'c']);
  });

  it('排除不存在於 allPlayers 的幽靈 ID，並去重重複 allPlayers 絕不產生單人平手加賽', () => {
    const realPlayers = [makePlayer('p1', '玩家一', 0), makePlayer('p2', '玩家二', 1)];
    const ghostOutcome = evaluateRoundOutcome(
      makeRound(['p1', 'p2', 'ghost']),
      [
        { playerId: 'p1', initialVelocity: velocityForStop(0.52, friction) },
        { playerId: 'p2', initialVelocity: velocityForStop(0.3, friction) },
      ],
      realPlayers,
    );
    expect(ghostOutcome.results.map((r) => r.playerId)).toEqual(['p1', 'p2']);
    expect(ghostOutcome.eliminatedPlayerId).toBe('p2');
    expect(ghostOutcome.remainingAliveIds).toEqual(['p1']);
    expect(ghostOutcome.championPlayerId).toBe('p1');

    // 重複的 allPlayers 條目加上幽靈參賽者，絕不可產生 tiedPlayerIds.length === 1 的無效平手加賽
    const dupPlayers = [makePlayer('p1', '玩家一', 0), makePlayer('p1', '玩家一重複', 1)];
    const dupOutcome = evaluateRoundOutcome(
      makeRound(['p1', 'ghost']),
      [
        { playerId: 'p1', initialVelocity: null, forfeited: true },
        { playerId: 'ghost', initialVelocity: 0.8 },
      ],
      dupPlayers,
    );
    expect(dupOutcome.results.map((r) => r.playerId)).toEqual(['p1']);
    expect(dupOutcome.isTieBreakerNext).toBe(false);
    expect(dupOutcome.tiedPlayerIds).toEqual([]);
    expect(dupOutcome.remainingAliveIds).toEqual(['p1']);
    expect(dupOutcome.championPlayerId).toBe('p1');
  });
});

describe('buildMatchStandings 與 getPlayerNeonColor', () => {
  it('buildMatchStandings 依冠軍優先、淘汰回合數由高至低排列名次', () => {
    const players = [
      makePlayer('p1', '早早喝掉', 0, { isAlive: false, eliminatedRound: 1 }),
      makePlayer('p2', '亞軍選手', 1, { isAlive: false, eliminatedRound: 3 }),
      makePlayer('p3', '本場冠軍', 2, { isAlive: true, eliminatedRound: null }),
      makePlayer('p4', '季軍選手', 3, { isAlive: false, eliminatedRound: 2 }),
    ];

    const standings = buildMatchStandings(players, 'p3');
    expect(standings.map((s) => s.playerId)).toEqual(['p3', 'p2', 'p4', 'p1']);
    expect(standings.map((s) => s.rank)).toEqual([1, 2, 3, 4]);
    expect(standings[0]?.isChampion).toBe(true);
    expect(standings[0]?.eliminatedRound).toBeNull();
  });

  it('getPlayerNeonColor 對負數、溢位與 NaN 索引皆安全回傳色票', () => {
    expect(PLAYER_NEON_PALETTE).toHaveLength(8);
    expect(getPlayerNeonColor(0).hex).toBe('#22d3ee');
    expect(getPlayerNeonColor(8).hex).toBe('#22d3ee');
    expect(getPlayerNeonColor(-1).hex).toBe(PLAYER_NEON_PALETTE[7].hex);
    expect(getPlayerNeonColor(Number.NaN).hex).toBe(PLAYER_NEON_PALETTE[0].hex);
  });
});
