/**
 * 開盅高亮與勝負統計（revealHighlight.ts）的單元測試。
 *
 * 完整驗證 6×6 點數真值表、與 bidRules.matchingCount 及 SQL _open_pot 的三方一致、
 * 喊 1 點不重複計數、以及 null / 空陣列 / 非法數值防禦。
 */
import { describe, expect, it } from 'vitest';
import { matchingCount } from '../bidRules';
import type { RevealEntry } from '../gameTypes';
import {
  analyzeReveal,
  classifyDieForReveal,
  REVEAL_BRIGHTNESS_DIM,
  REVEAL_BRIGHTNESS_HIGHLIGHT,
  REVEAL_HOVER_Y_MATCH,
  REVEAL_HOVER_Y_WILD,
} from './revealHighlight';

describe('classifyDieForReveal：完整 6×6 點數分類真值表', () => {
  it('喊 2～6 點時：同點為 match、1 點為 wild（含萬用微標且更高懸浮）、其餘壓暗至 45%', () => {
    expect(REVEAL_BRIGHTNESS_HIGHLIGHT).toBe(1.0);
    expect(REVEAL_BRIGHTNESS_DIM).toBe(0.45);
    expect(REVEAL_HOVER_Y_MATCH).toBeGreaterThan(0);
    expect(REVEAL_HOVER_Y_WILD).toBeGreaterThan(REVEAL_HOVER_Y_MATCH);

    for (let bidFace = 2; bidFace <= 6; bidFace += 1) {
      for (let value = 1; value <= 6; value += 1) {
        const result = classifyDieForReveal(value, bidFace);
        expect(result.value).toBe(value);

        if (value === bidFace) {
          expect(result).toEqual({
            value,
            kind: 'match',
            brightness: REVEAL_BRIGHTNESS_HIGHLIGHT,
            hoverY: REVEAL_HOVER_Y_MATCH,
            showWildBadge: false,
          });
        } else if (value === 1) {
          expect(result).toEqual({
            value,
            kind: 'wild',
            brightness: REVEAL_BRIGHTNESS_HIGHLIGHT,
            hoverY: REVEAL_HOVER_Y_WILD,
            showWildBadge: true,
          });
        } else {
          expect(result).toEqual({
            value,
            kind: 'dim',
            brightness: REVEAL_BRIGHTNESS_DIM,
            hoverY: 0,
            showWildBadge: false,
          });
        }
      }
    }
  });

  it('喊 1 點時：1 點永遠歸為 match（絕不標記 wild 或 showWildBadge），2～6 點皆為 dim', () => {
    const one = classifyDieForReveal(1, 1);
    expect(one).toEqual({
      value: 1,
      kind: 'match',
      brightness: REVEAL_BRIGHTNESS_HIGHLIGHT,
      hoverY: REVEAL_HOVER_Y_MATCH,
      showWildBadge: false,
    });

    for (let value = 2; value <= 6; value += 1) {
      expect(classifyDieForReveal(value, 1)).toEqual({
        value,
        kind: 'dim',
        brightness: REVEAL_BRIGHTNESS_DIM,
        hoverY: 0,
        showWildBadge: false,
      });
    }
  });

  it('非法 bidFace 或非法 value 一律壓暗，特別是 bidFace=0 時 1 點絕不能誤判為 wild', () => {
    for (const badBidFace of [0, 7, -1, 2.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(classifyDieForReveal(1, badBidFace)).toEqual({
        value: 1,
        kind: 'dim',
        brightness: REVEAL_BRIGHTNESS_DIM,
        hoverY: 0,
        showWildBadge: false,
      });
    }
    for (const badValue of [0, 7, -2, 1.5]) {
      const res = classifyDieForReveal(badValue, 5);
      expect(res.value).toBe(badValue);
      expect(res.kind).toBe('dim');
      expect(res.brightness).toBe(REVEAL_BRIGHTNESS_DIM);
      expect(res.hoverY).toBe(0);
      expect(res.showWildBadge).toBe(false);
    }

    for (const nonFiniteOrNegZero of [
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      -0,
    ]) {
      for (const bidFace of [5, 0]) {
        const res = classifyDieForReveal(nonFiniteOrNegZero, bidFace);
        expect(Number.isFinite(res.value)).toBe(true);
        expect(res.value).toBe(0);
        expect(Object.is(res.value, -0)).toBe(false);
        expect(res.kind).toBe('dim');
        expect(res.brightness).toBe(REVEAL_BRIGHTNESS_DIM);
        expect(res.hoverY).toBe(0);
        expect(res.showWildBadge).toBe(false);
      }
    }
  });
});

describe('analyzeReveal：與 matchingCount / SQL _open_pot 100% 三方一致', () => {
  it('2 人、4 人與最大密度 8 人×5 顆（40 顆）於所有 1～6 點數皆與 matchingCount 完全相等', () => {
    const scenarios: readonly (readonly RevealEntry[])[] = [
      [
        { user_id: 'u1', dice: [1, 5, 5, 2, 3] },
        { user_id: 'u2', dice: [6, 4, 1, 5, 2] },
      ],
      [
        { user_id: 'u1', dice: [1, 1, 2, 3, 4] },
        { user_id: 'u2', dice: [5, 6, 1, 2, 2] },
        { user_id: 'u3', dice: [3, 3, 3, 6, 6] },
        { user_id: 'u4', dice: [4, 5, 5, 1, 6] },
      ],
      Array.from({ length: 8 }, (_, idx) => ({
        user_id: `p-${idx + 1}`,
        dice: Array.from({ length: 5 }, (__, d) => ((idx * 3 + d) % 6) + 1),
      })),
    ];

    for (const entries of scenarios) {
      const allDice = entries.flatMap((e) => e.dice);
      for (let bidFace = 1; bidFace <= 6; bidFace += 1) {
        const analysis = analyzeReveal(entries, 5, bidFace, 'p-1', 'p-2');
        expect(analysis.seats).toHaveLength(entries.length);

        entries.forEach((entry, idx) => {
          const seat = analysis.seats[idx];
          expect(seat?.userId).toBe(entry.user_id);
          expect(seat?.matchedCount).toBe(matchingCount([...entry.dice], bidFace));
        });

        expect(analysis.totalMatched).toBe(matchingCount(allDice, bidFace));
      }
    }
  });

  it('40 顆全 1 點且喊 1 點時，總命中數精確為 40（絕不重複計數、無任何 wild 標記）', () => {
    const entries: RevealEntry[] = Array.from({ length: 8 }, (_, idx) => ({
      user_id: `u-${idx + 1}`,
      dice: [1, 1, 1, 1, 1],
    }));

    const analysis = analyzeReveal(entries, 40, 1, 'u-1', 'u-2');
    expect(analysis.totalMatched).toBe(40);
    expect(analysis.bidSucceeded).toBe(true);
    expect(analysis.loserUserId).toBe('u-2');

    for (const seat of analysis.seats) {
      expect(seat.matchedCount).toBe(5);
      expect(seat.dice.every((d) => d.kind === 'match' && !d.showWildBadge)).toBe(true);
    }
  });

  it('質疑輸贏臨界點（相等、超過、差一顆、萬用 1 點補齊、喊 1 點不足）精準吻合 SQL 判定', () => {
    const entries: RevealEntry[] = [
      { user_id: 'bidder', dice: [5, 1, 2] }, // 2 hits for face 5 (5 + wild 1)
      { user_id: 'challenger', dice: [5, 3, 4] }, // 1 hit for face 5
    ];

    // totalMatched === 3 === bidCount → 喊牌成立，質疑者落敗
    const exact = analyzeReveal(entries, 3, 5, 'bidder', 'challenger');
    expect(exact.totalMatched).toBe(3);
    expect(exact.bidSucceeded).toBe(true);
    expect(exact.loserUserId).toBe('challenger');

    // totalMatched === 3 > bidCount (2) → 喊牌成立，質疑者落敗
    const over = analyzeReveal(entries, 2, 5, 'bidder', 'challenger');
    expect(over.bidSucceeded).toBe(true);
    expect(over.loserUserId).toBe('challenger');

    // totalMatched === 3 < bidCount (4) → 喊牌失敗，喊牌者落敗
    const short = analyzeReveal(entries, 4, 5, 'bidder', 'challenger');
    expect(short.bidSucceeded).toBe(false);
    expect(short.loserUserId).toBe('bidder');

    // 喊 1 點：[1, 1, 6, 6] 喊 3 個 1 → 只有 2 個，喊牌失敗
    const faceOneShort = analyzeReveal(
      [
        { user_id: 'bidder', dice: [1, 6] },
        { user_id: 'challenger', dice: [1, 6] },
      ],
      3,
      1,
      'bidder',
      'challenger',
    );
    expect(faceOneShort.totalMatched).toBe(2);
    expect(faceOneShort.bidSucceeded).toBe(false);
    expect(faceOneShort.loserUserId).toBe('bidder');
  });
});

describe('analyzeReveal：null、空陣列、非有限參數與不可變性', () => {
  it('bidCount 為 null 但 bidFace 合法時，仍正確高亮與累計命中，但不判定勝負', () => {
    const entries: RevealEntry[] = [{ user_id: 'u1', dice: [1, 4, 2] }];
    const res = analyzeReveal(entries, null, 4, 'u1', 'u2');
    expect(res.totalMatched).toBe(2);
    expect(res.seats[0]?.dice.map((d) => d.kind)).toEqual(['wild', 'match', 'dim']);
    expect(res.bidSucceeded).toBe(false);
    expect(res.loserUserId).toBeNull();
  });

  it('bidFace 為 null（或兩者皆 null）時全部壓暗且不判定勝負', () => {
    const entries: RevealEntry[] = [{ user_id: 'u1', dice: [1, 4, 6] }];
    for (const bidCount of [3, null]) {
      const res = analyzeReveal(entries, bidCount, null, 'u1', 'u2');
      expect(res.totalMatched).toBe(0);
      expect(res.seats[0]?.matchedCount).toBe(0);
      expect(res.seats[0]?.dice.every((d) => d.kind === 'dim')).toBe(true);
      expect(res.bidSucceeded).toBe(false);
      expect(res.loserUserId).toBeNull();
    }
  });

  it('空 entries、含空 dice 座位、缺 bidder/challenger 與非法 bidCount 皆安全運作且不修改輸入', () => {
    // entries 為空但喊牌合法：0 < 2 → bidUser 落敗
    const emptyEntriesValidBid = analyzeReveal([], 2, 4, 'bidder', 'challenger');
    expect(emptyEntriesValidBid).toEqual({
      seats: [],
      totalMatched: 0,
      bidSucceeded: false,
      loserUserId: 'bidder',
    });

    // entries 為空且無喊牌
    const emptyBoth = analyzeReveal([], null, null, null, null);
    expect(emptyBoth).toEqual({
      seats: [],
      totalMatched: 0,
      bidSucceeded: false,
      loserUserId: null,
    });

    // 混合空骰子座位與缺失 challenger / bidUser
    const mixed: RevealEntry[] = [
      { user_id: 'alive', dice: [6, 1] },
      { user_id: 'empty', dice: [] },
    ];
    const mixedSnapshot = mixed.map((e) => ({ user_id: e.user_id, dice: [...e.dice] }));

    const missingChallenger = analyzeReveal(mixed, 2, 6, 'alive', null);
    expect(missingChallenger.bidSucceeded).toBe(true);
    expect(missingChallenger.loserUserId).toBeNull();
    expect(missingChallenger.seats[1]).toEqual({ userId: 'empty', dice: [], matchedCount: 0 });

    const missingBidder = analyzeReveal(mixed, 5, 6, null, 'challenger');
    expect(missingBidder.bidSucceeded).toBe(false);
    expect(missingBidder.loserUserId).toBeNull();

    // 非法 bidCount（0、負數、小數、NaN、Infinity）
    for (const badCount of [0, -3, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      const badRes = analyzeReveal(mixed, badCount, 6, 'alive', 'challenger');
      expect(badRes.bidSucceeded).toBe(false);
      expect(badRes.loserUserId).toBeNull();
    }

    // 輸入未被修改
    expect(mixed).toEqual(mixedSnapshot);
  });

  it('非有限／-0 骰值淨化為 +0（保留有限越界值），空字串 bidUser／challengerUserId 正規化為 null', () => {
    const corruptedEntries: RevealEntry[] = [
      {
        user_id: 'u1',
        dice: [
          0,
          7,
          Number.NaN,
          -1,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
          -0,
        ],
      },
    ];

    for (const bidFace of [5, null]) {
      const res = analyzeReveal(corruptedEntries, 1, bidFace, 'u1', 'u2');
      expect(res.totalMatched).toBe(0);
      const visuals = res.seats[0]?.dice ?? [];
      expect(visuals.map((d) => d.value)).toEqual([0, 7, 0, -1, 0, 0, 0]);
      for (const die of visuals) {
        expect(Number.isFinite(die.value)).toBe(true);
        expect(Object.is(die.value, -0)).toBe(false);
        expect(die.kind).toBe('dim');
      }
    }

    // 空字串 bidUser（喊牌失敗）與空字串 challengerUserId（喊牌成立）皆正規化為 null
    const emptyBidder = analyzeReveal([{ user_id: 'u1', dice: [2, 3] }], 3, 5, '', 'u2');
    expect(emptyBidder.bidSucceeded).toBe(false);
    expect(emptyBidder.loserUserId).toBeNull();

    const emptyChallenger = analyzeReveal([{ user_id: 'u1', dice: [5, 5, 5] }], 3, 5, 'u1', '');
    expect(emptyChallenger.bidSucceeded).toBe(true);
    expect(emptyChallenger.loserUserId).toBeNull();
  });
});
