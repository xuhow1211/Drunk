/**
 * 開盅高亮分類與勝負統計（純函式模組，不含 Three.js 依賴）。
 *
 * 與以下兩處裁判邏輯維持 100% 三方一致：
 * 1. `supabase/game-core.sql` `_open_pot`（權威開盅計數與輸家判定）
 * 2. `src/lib/games/bidRules.ts` `matchingCount`（前端萬用 1 點計數）
 *
 * 規則重點：
 * - 喊 2～6 點時：同點數為 `match`（霓虹青微懸浮）、1 點為 `wild`（琥珀金＋「萬用」微標＋更高微懸浮）、其餘壓暗至 45%
 * - 喊 1 點時：僅 1 點為 `match`（絕不標記為 `wild`、絕不重複計數），2～6 點一律壓暗至 45%
 * - 總命中數 >= 喊牌數量 → 喊牌成立（質疑者落敗）；總命中數 < 喊牌數量 → 喊牌失敗（喊牌者落敗）
 */
import type { RevealEntry } from '../gameTypes';
import { BID_FACE_RANGE } from '../bidRules';

/** 開盅時單顆骰子的視覺高亮分類。 */
export type DieHighlightKind = 'match' | 'wild' | 'dim';

/** 開盅時單顆骰子的視覺呈現參數。 */
export interface DieRevealVisual {
  /** 骰子原始點數。 */
  readonly value: number;
  /** 高亮分類（直接命中／萬用 1 點／未命中壓暗）。 */
  readonly kind: DieHighlightKind;
  /** 材質明度倍數（命中與萬用為 1.0，未命中壓暗至 0.45）。 */
  readonly brightness: number;
  /** 開盅掃描時的懸浮抬升高度（世界單位；未命中為 0）。 */
  readonly hoverY: number;
  /** 是否顯示「萬用」微標（僅在喊 2～6 點且骰面為 1 時為 true）。 */
  readonly showWildBadge: boolean;
}

/** 單一玩家在開盅檢視中的骰子高亮與命中彙總。 */
export interface SeatRevealSummary {
  /** 玩家 userId（對應 RevealEntry.user_id）。 */
  readonly userId: string;
  /** 該玩家每顆骰子的高亮視覺描述。 */
  readonly dice: readonly DieRevealVisual[];
  /** 該玩家對本輪喊牌貢獻的命中數（與 matchingCount 完全一致）。 */
  readonly matchedCount: number;
}

/** 整桌開盅分析結果（驅動 3D 掃描計數、輸家骰子裂解與落敗提示）。 */
export interface RevealAnalysis {
  /** 依輸入席位順序排列的各玩家開盅摘要。 */
  readonly seats: readonly SeatRevealSummary[];
  /** 全場符合喊牌條件的總骰子數。 */
  readonly totalMatched: number;
  /** 喊牌是否成立（totalMatched >= bidCount；無合法喊牌時為 false）。 */
  readonly bidSucceeded: boolean;
  /** 本輪扣一顆骰子的落敗玩家 userId（無法判定時為 null）。 */
  readonly loserUserId: string | null;
}

/** 命中／萬用骰的標準亮度倍數。 */
export const REVEAL_BRIGHTNESS_HIGHLIGHT = 1.0;

/** 未命中骰子的壓暗亮度倍數（對應規格 45%）。 */
export const REVEAL_BRIGHTNESS_DIM = 0.45;

/** 直接命中骰子的懸浮抬升高度（對應 dieSize = 0.155 的比例視覺高度）。 */
export const REVEAL_HOVER_Y_MATCH = 0.12;

/** 萬用 1 點骰子的懸浮抬升高度（略高於直接命中，強化視覺區辨）。 */
export const REVEAL_HOVER_Y_WILD = 0.16;

function isValidDieFace(face: number): boolean {
  return Number.isInteger(face) && face >= BID_FACE_RANGE.min && face <= BID_FACE_RANGE.max;
}

function makeDimVisual(value: number): DieRevealVisual {
  const safeValue = Number.isFinite(value) ? (value === 0 ? 0 : value) : 0;
  return {
    value: safeValue,
    kind: 'dim',
    brightness: REVEAL_BRIGHTNESS_DIM,
    hoverY: 0,
    showWildBadge: false,
  };
}

/**
 * 依當輪喊牌點數分類單顆骰子的開盅高亮視覺。
 *
 * @param value 該顆骰子的點數（1～6）
 * @param bidFace 本輪喊牌的點數（1～6）
 */
export function classifyDieForReveal(value: number, bidFace: number): DieRevealVisual {
  if (!isValidDieFace(bidFace)) {
    return makeDimVisual(value);
  }
  if (value === bidFace) {
    return {
      value,
      kind: 'match',
      brightness: REVEAL_BRIGHTNESS_HIGHLIGHT,
      hoverY: REVEAL_HOVER_Y_MATCH,
      showWildBadge: false,
    };
  }
  if (bidFace !== BID_FACE_RANGE.min && value === BID_FACE_RANGE.min) {
    return {
      value,
      kind: 'wild',
      brightness: REVEAL_BRIGHTNESS_HIGHLIGHT,
      hoverY: REVEAL_HOVER_Y_WILD,
      showWildBadge: true,
    };
  }
  return makeDimVisual(value);
}

/**
 * 分析整桌開盅結果：計算各座位高亮、總命中數、喊牌是否成立與落敗者 userId。
 *
 * 不會修改傳入的 `entries` 或其內部的 `dice` 陣列。
 *
 * @param entries 伺服端開盅公開的全員骰子列
 * @param bidCount 本輪喊牌數量（無前喊或無效時傳 null）
 * @param bidFace 本輪喊牌點數（無前喊或無效時傳 null）
 * @param bidUser 本輪最後喊牌者 userId
 * @param challengerUserId 質疑者（或逾時開盅者）userId
 */
export function analyzeReveal(
  entries: readonly RevealEntry[],
  bidCount: number | null,
  bidFace: number | null,
  bidUser: string | null,
  challengerUserId: string | null,
): RevealAnalysis {
  const validBidFace = bidFace !== null && isValidDieFace(bidFace) ? bidFace : null;
  const validBidCount =
    bidCount !== null && Number.isInteger(bidCount) && bidCount >= 1 ? bidCount : null;
  const hasValidBid = validBidFace !== null && validBidCount !== null;

  let totalMatched = 0;
  const seats: SeatRevealSummary[] = entries.map((entry): SeatRevealSummary => {
    if (validBidFace === null) {
      return {
        userId: entry.user_id,
        dice: entry.dice.map(makeDimVisual),
        matchedCount: 0,
      };
    }

    const dice = entry.dice.map((value) => classifyDieForReveal(value, validBidFace));
    let matchedCount = 0;
    for (const die of dice) {
      if (die.kind !== 'dim') {
        matchedCount += 1;
      }
    }
    totalMatched += matchedCount;

    return {
      userId: entry.user_id,
      dice,
      matchedCount,
    };
  });

  const normalizedBidUser = bidUser !== null && bidUser.length > 0 ? bidUser : null;
  const normalizedChallenger =
    challengerUserId !== null && challengerUserId.length > 0 ? challengerUserId : null;
  const bidSucceeded = hasValidBid && totalMatched >= validBidCount;
  const loserUserId = hasValidBid
    ? bidSucceeded
      ? normalizedChallenger
      : normalizedBidUser
    : null;

  return {
    seats,
    totalMatched,
    bidSucceeded,
    loserUserId,
  };
}
