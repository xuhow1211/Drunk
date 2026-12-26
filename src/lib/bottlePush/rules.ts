/**
 * 推酒瓶（Bottle Push）核心遊戲規則引擎。
 *
 * 涵蓋：
 * - 4～6 碼安全房間代碼產生、正規化與格式驗證
 * - 每回合難度遞增（目標杯墊漸遠）與微幅隨機摩擦設定
 * - 競爭排名、淘汰判定、最差名次平手加賽（Sudden Death）與冠軍判定
 * - 整場結算排行榜建置
 */

import {
  BOTTLE_PUSH_CONFIG,
  MIN_TARGET_DISTANCE,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_DEFAULT_LENGTH,
  ROOM_CODE_MAX_LENGTH,
  ROOM_CODE_MIN_LENGTH,
  ROOM_CODE_PATTERN,
  getPlayerNeonColor,
} from './config';
import { clamp, simulateSlide } from './physics';
import type {
  BottlePushPlayer,
  EliminationReason,
  MatchStandingEntry,
  PlayerPushResult,
  PlayerPushStatus,
  PlayerSubmission,
  RoomCodeValidationResult,
  RoundConfig,
  RoundResult,
} from './types';

/**
 * 產生指定長度（4～6 碼）的安全隨機大寫房間代碼（不含 I、L、O、0、1）。
 *
 * 支援注入決定性 `rng` 函式以便單元測試驗證。
 */
export function generateRoomCode(
  length: number = BOTTLE_PUSH_CONFIG.roomCodeLength,
  rng: () => number = Math.random,
): string {
  const safeLength = Number.isFinite(length)
    ? Math.trunc(clamp(length, ROOM_CODE_MIN_LENGTH, ROOM_CODE_MAX_LENGTH))
    : ROOM_CODE_DEFAULT_LENGTH;

  let code = '';
  for (let i = 0; i < safeLength; i += 1) {
    const raw = rng();
    const normalized = Number.isFinite(raw) ? clamp(raw, 0, 0.999999999) : 0;
    const idx = Math.floor(normalized * ROOM_CODE_ALPHABET.length);
    code += ROOM_CODE_ALPHABET[idx] ?? 'A';
  }
  return code;
}

/**
 * 正規化使用者輸入的房間代碼：去除前後空白、轉為大寫，並移除內部空白與連字號。
 *
 * 注意：刻意不在此階段截斷超過 6 碼的字串，確保 `validateRoomCode` 能明確回報
 * 長度超限錯誤，而非將 7 碼以上輸入靜默截斷成 6 碼並誤判通過。
 */
export function normalizeRoomCode(raw: string): string {
  return raw.trim().toUpperCase().replace(/[\s-]+/g, '');
}

/**
 * 驗證使用者輸入的房間代碼是否符合 4～6 碼安全英數字規格。
 */
export function validateRoomCode(raw: string): RoomCodeValidationResult {
  const code = normalizeRoomCode(raw);

  if (code.length === 0) {
    return {
      valid: false,
      code: '',
      error: '請輸入 4～6 碼房間代碼。',
    };
  }

  if (/[^A-Z0-9]/.test(code)) {
    return {
      valid: false,
      code,
      error: '房間代碼只能包含英文字母與數字。',
    };
  }

  if (code.length < ROOM_CODE_MIN_LENGTH || code.length > ROOM_CODE_MAX_LENGTH) {
    return {
      valid: false,
      code,
      error: '房間代碼需為 4～6 碼，請確認後再輸入。',
    };
  }

  if (!ROOM_CODE_PATTERN.test(code)) {
    return {
      valid: false,
      code,
      error: '房間代碼含有不支援的字元（不含 I、L、O、0、1）。',
    };
  }

  return {
    valid: true,
    code,
  };
}

/**
 * 建立新回合或平手加賽的難度與摩擦係數設定。
 *
 * 規則：
 * - 正常回合隨 `roundNumber` 遞增目標杯墊距離，並安全夾限於 `maxTargetDistance`（0.86）內。
 * - 平手加賽若傳入 `baseTargetDistance`，會沿用原平手回合的目標距離而不額外加遠。
 * - 每回合動摩擦減速度於 `baseFriction * (1 ± frictionVariance)` 間微幅隨機浮動。
 */
export function createRoundConfig(
  roundNumber: number,
  isTieBreaker: boolean,
  activePlayerIds: readonly string[],
  baseTargetDistance?: number,
  rng: () => number = Math.random,
  tieBreakerAttempt?: number,
): RoundConfig {
  const safeRound = Number.isFinite(roundNumber) ? Math.max(1, Math.trunc(roundNumber)) : 1;

  let targetDistance: number;
  if (isTieBreaker && baseTargetDistance !== undefined && Number.isFinite(baseTargetDistance)) {
    targetDistance = clamp(
      baseTargetDistance,
      MIN_TARGET_DISTANCE,
      BOTTLE_PUSH_CONFIG.maxTargetDistance,
    );
  } else {
    const anchor =
      baseTargetDistance !== undefined && Number.isFinite(baseTargetDistance)
        ? baseTargetDistance
        : BOTTLE_PUSH_CONFIG.initialTargetDistance;
    targetDistance = clamp(
      anchor + (safeRound - 1) * BOTTLE_PUSH_CONFIG.targetDistanceStep,
      MIN_TARGET_DISTANCE,
      BOTTLE_PUSH_CONFIG.maxTargetDistance,
    );
  }

  const rawRng = rng();
  const unitRng = Number.isFinite(rawRng) ? clamp(rawRng, 0, 1) : 0.5;
  const frictionDelta = (unitRng * 2 - 1) * BOTTLE_PUSH_CONFIG.frictionVariance;
  const friction = Math.max(
    BOTTLE_PUSH_CONFIG.minSafeFriction,
    BOTTLE_PUSH_CONFIG.baseFriction * (1 + frictionDelta),
  );

  // 去除重複 ID 並保留原始順序
  const deduplicatedActiveIds = Array.from(new Set(activePlayerIds));

  const resolvedAttempt = isTieBreaker
    ? Math.max(1, Math.trunc(tieBreakerAttempt !== undefined && Number.isFinite(tieBreakerAttempt) ? tieBreakerAttempt : 1))
    : 0;

  return {
    roundNumber: safeRound,
    isTieBreaker,
    tieBreakerAttempt: resolvedAttempt,
    targetDistance,
    friction,
    timeLimitSec: BOTTLE_PUSH_CONFIG.roundTimeLimitSec,
    activePlayerIds: deduplicatedActiveIds,
  };
}

/**
 * 判斷兩個距離在比較名次時是否視為並列平手。
 */
function areDistancesTied(a: number, b: number): boolean {
  const aFinite = Number.isFinite(a);
  const bFinite = Number.isFinite(b);
  if (!aFinite && !bFinite) {
    return true;
  }
  if (!aFinite || !bFinite) {
    return false;
  }
  return Math.abs(a - b) <= BOTTLE_PUSH_CONFIG.tieEpsilon;
}

/**
 * 依所有參賽者的推瓶初速度結算本回合名次、淘汰結果、平手加賽與冠軍判定。
 *
 * 不變量保證：
 * - 同一玩家重複提交僅採計第一筆有效紀錄（防止重送洗分）。
 * - 掉出吧台（`fell_off`）與棄權（`forfeit`）誤差皆為 `Infinity`，嚴格劣於任何吧台內停點，
 *   且彼此之間並列最差名次（多人掉落或掉落與棄權並存時觸發平手加賽）。
 * - 絕不將所有存活玩家一次淘汰至 0 人；若全體參賽者並列最差，進入平手加賽。
 * - 平手加賽期間未參賽的安全存活玩家不列入 `results`，也不會被誤淘汰。
 */
export function evaluateRoundOutcome(
  round: RoundConfig,
  submissions: readonly PlayerSubmission[],
  allPlayers: readonly BottlePushPlayer[],
): RoundResult {
  // 依玩家 ID 去重（保留首筆），同步建置存活名單避免重複 ID 汙染名次與淘汰判定
  const playerMap = new Map<string, BottlePushPlayer>();
  const currentAliveIds: string[] = [];
  for (const player of allPlayers) {
    if (playerMap.has(player.id)) {
      continue;
    }
    playerMap.set(player.id, player);
    if (player.isAlive) {
      currentAliveIds.push(player.id);
    }
  }

  // 每位玩家僅保留第一筆提交，忽略重複送出
  const submissionMap = new Map<string, PlayerSubmission>();
  for (const sub of submissions) {
    if (!submissionMap.has(sub.playerId)) {
      submissionMap.set(sub.playerId, sub);
    }
  }

  // 僅評估存在於房間名單中且尚未被淘汰的存活玩家，排除幽靈 ID
  const eligibleIds: string[] = [];
  const seenEligible = new Set<string>();
  for (const id of round.activePlayerIds) {
    if (seenEligible.has(id)) {
      continue;
    }
    const player = playerMap.get(id);
    if (!player || !player.isAlive) {
      continue;
    }
    seenEligible.add(id);
    eligibleIds.push(id);
  }

  // 逐一計算物理模擬結果
  interface DraftResult {
    playerId: string;
    nickname: string;
    color: string;
    status: PlayerPushStatus;
    initialVelocity: number | null;
    stopPosition: number | null;
    distanceToTarget: number;
    isPerfect: boolean;
    fellOff: boolean;
    simulation: PlayerPushResult['simulation'];
    forfeitReason?: PlayerPushResult['forfeitReason'];
  }

  const drafts: DraftResult[] = eligibleIds.map((playerId, index) => {
    const player = playerMap.get(playerId);
    const nickname = player?.nickname ?? playerId;
    const color = player?.color ?? getPlayerNeonColor(index).hex;
    const sub = submissionMap.get(playerId);

    const isForfeit =
      !sub ||
      sub.forfeited === true ||
      sub.initialVelocity === null ||
      !Number.isFinite(sub.initialVelocity) ||
      sub.initialVelocity <= 0;

    if (isForfeit) {
      const forfeitReason = sub?.forfeitReason ?? 'timeout';
      return {
        playerId,
        nickname,
        color,
        status: 'forfeit',
        initialVelocity: null,
        stopPosition: null,
        distanceToTarget: Number.POSITIVE_INFINITY,
        isPerfect: false,
        fellOff: false,
        simulation: null,
        forfeitReason,
      };
    }

    const velocity = sub.initialVelocity;
    const simulation = simulateSlide(velocity, round.friction, round.targetDistance);
    const status: PlayerPushStatus = simulation.fellOff
      ? 'fell_off'
      : simulation.isPerfect
        ? 'perfect'
        : 'stopped';

    return {
      playerId,
      nickname,
      color,
      status,
      initialVelocity: simulation.initialVelocity,
      stopPosition: simulation.stopPosition,
      distanceToTarget: simulation.distanceToTarget,
      isPerfect: simulation.isPerfect,
      fellOff: simulation.fellOff,
      simulation,
    };
  });

  // 嚴格全序排序：有限距離嚴格優於非有限（Infinity），僅距離完全相等時才以 playerId 破平，
  // 確保排序具完全傳遞性且結果與 activePlayerIds 輸入順序 100% 無關
  drafts.sort((a, b) => {
    const aFinite = Number.isFinite(a.distanceToTarget);
    const bFinite = Number.isFinite(b.distanceToTarget);

    if (aFinite && bFinite) {
      if (a.distanceToTarget !== b.distanceToTarget) {
        return a.distanceToTarget - b.distanceToTarget;
      }
      return a.playerId.localeCompare(b.playerId);
    }

    if (aFinite && !bFinite) {
      return -1;
    }
    if (!aFinite && bFinite) {
      return 1;
    }

    // 兩者皆為最差 Infinity：顯示順序讓掉落排在棄權前，同狀態依 ID 排序
    if (a.status !== b.status) {
      return a.status === 'fell_off' ? -1 : 1;
    }
    return a.playerId.localeCompare(b.playerId);
  });

  // 先識別最差名次群組（因已依距離嚴格升冪排序，最差群組必然構成陣列尾端連續區間）
  let nonWorstCount = drafts.length;
  if (drafts.length > 0) {
    const firstNonFiniteIdx = drafts.findIndex((d) => !Number.isFinite(d.distanceToTarget));
    if (firstNonFiniteIdx >= 0) {
      nonWorstCount = firstNonFiniteIdx;
    } else {
      const worstDraft = drafts[drafts.length - 1];
      const maxDist = worstDraft ? worstDraft.distanceToTarget : 0;
      const firstWorstIdx = drafts.findIndex(
        (d) => Math.abs(maxDist - d.distanceToTarget) <= BOTTLE_PUSH_CONFIG.tieEpsilon,
      );
      nonWorstCount = firstWorstIdx >= 0 ? firstWorstIdx : drafts.length;
    }
  }

  const toPushResult = (item: DraftResult, rank: number): PlayerPushResult =>
    item.forfeitReason !== undefined
      ? {
          playerId: item.playerId,
          nickname: item.nickname,
          color: item.color,
          status: item.status,
          initialVelocity: item.initialVelocity,
          stopPosition: item.stopPosition,
          distanceToTarget: item.distanceToTarget,
          isPerfect: item.isPerfect,
          fellOff: item.fellOff,
          rank,
          simulation: item.simulation,
          forfeitReason: item.forfeitReason,
        }
      : {
          playerId: item.playerId,
          nickname: item.nickname,
          color: item.color,
          status: item.status,
          initialVelocity: item.initialVelocity,
          stopPosition: item.stopPosition,
          distanceToTarget: item.distanceToTarget,
          isPerfect: item.isPerfect,
          fellOff: item.fellOff,
          rank,
          simulation: item.simulation,
        };

  // 計算 1 起算競爭名次並與 worstGroup 嚴格對齊：
  // - 非最差群組依錨點容差自第 1 名升冪排名
  // - 最差群組所有成員統一共享最差競爭名次（nonWorstCount + 1），絕不與安全玩家並列同級
  const ranked: PlayerPushResult[] = [];
  let currentRank = 1;
  let anchorDistance: number | null = null;

  for (let i = 0; i < nonWorstCount; i += 1) {
    const item = drafts[i];
    if (!item) {
      continue;
    }
    if (i === 0) {
      currentRank = 1;
      anchorDistance = item.distanceToTarget;
    } else if (anchorDistance !== null && !areDistancesTied(anchorDistance, item.distanceToTarget)) {
      currentRank = i + 1;
      anchorDistance = item.distanceToTarget;
    }
    ranked.push(toPushResult(item, currentRank));
  }

  const worstRank = nonWorstCount + 1;
  const worstGroup: PlayerPushResult[] = [];
  for (let i = nonWorstCount; i < drafts.length; i += 1) {
    const item = drafts[i];
    if (!item) {
      continue;
    }
    const entry = toPushResult(item, worstRank);
    ranked.push(entry);
    worstGroup.push(entry);
  }

  // 防呆：場上已不足 2 人或參賽不足 2 人時不執行淘汰，避免清空至 0 名存活者
  if (ranked.length < 2 || currentAliveIds.length <= 1) {
    return {
      roundNumber: round.roundNumber,
      isTieBreaker: round.isTieBreaker,
      tieBreakerAttempt: round.tieBreakerAttempt,
      targetDistance: round.targetDistance,
      friction: round.friction,
      results: ranked,
      eliminatedPlayerId: null,
      eliminationReason: null,
      isTieBreakerNext: false,
      tiedPlayerIds: [],
      championPlayerId: currentAliveIds.length === 1 ? (currentAliveIds[0] ?? null) : null,
      remainingAliveIds: currentAliveIds,
    };
  }

  // 唯一最差者 → 直接淘汰
  if (worstGroup.length === 1) {
    const loser = worstGroup[0];
    if (loser) {
      const remainingAliveIds = currentAliveIds.filter((id) => id !== loser.playerId);

      // 額外零存活者保護：若淘汰後無人存活，改為不淘汰
      if (remainingAliveIds.length > 0) {
        const eliminationReason: EliminationReason =
          loser.status === 'fell_off'
            ? 'fell_off'
            : loser.status === 'forfeit'
              ? 'forfeit'
              : 'farthest';

        return {
          roundNumber: round.roundNumber,
          isTieBreaker: round.isTieBreaker,
          tieBreakerAttempt: round.tieBreakerAttempt,
          targetDistance: round.targetDistance,
          friction: round.friction,
          results: ranked,
          eliminatedPlayerId: loser.playerId,
          eliminationReason,
          isTieBreakerNext: false,
          tiedPlayerIds: [],
          championPlayerId: remainingAliveIds.length === 1 ? (remainingAliveIds[0] ?? null) : null,
          remainingAliveIds,
        };
      }
    }
  }

  // 僅當兩名以上並列最差時才觸發平手加賽（由最差平手者參與）
  const tiedPlayerIds = worstGroup.map((r) => r.playerId);
  const isTieBreakerNext = tiedPlayerIds.length >= 2;

  return {
    roundNumber: round.roundNumber,
    isTieBreaker: round.isTieBreaker,
    tieBreakerAttempt: round.tieBreakerAttempt,
    targetDistance: round.targetDistance,
    friction: round.friction,
    results: ranked,
    eliminatedPlayerId: null,
    eliminationReason: null,
    isTieBreakerNext,
    tiedPlayerIds: isTieBreakerNext ? tiedPlayerIds : [],
    championPlayerId: currentAliveIds.length === 1 ? (currentAliveIds[0] ?? null) : null,
    remainingAliveIds: currentAliveIds,
  };
}

/**
 * 依本場玩家淘汰紀錄建置最終名次排行榜（第 1 名為冠軍，其餘依存活回合數降冪排序）。
 */
export function buildMatchStandings(
  allPlayers: readonly BottlePushPlayer[],
  championPlayerId: string,
): MatchStandingEntry[] {
  // 依玩家 ID 去重（保留首筆），避免重複傳入造成名次錯亂
  const seenIds = new Set<string>();
  const uniquePlayers: BottlePushPlayer[] = [];
  for (const player of allPlayers) {
    if (!seenIds.has(player.id)) {
      seenIds.add(player.id);
      uniquePlayers.push(player);
    }
  }

  const normalizeElimRound = (value: number | null): number => {
    if (value === null) {
      return Number.POSITIVE_INFINITY;
    }
    return Number.isFinite(value) ? value : Number.NEGATIVE_INFINITY;
  };

  const ordered = uniquePlayers.sort((a, b) => {
    const aIsChamp = a.id === championPlayerId;
    const bIsChamp = b.id === championPlayerId;
    if (aIsChamp && !bIsChamp) {
      return -1;
    }
    if (!aIsChamp && bIsChamp) {
      return 1;
    }

    // 存活越久（eliminatedRound 越大）名次越前；未記錄淘汰者排在有淘汰紀錄者前
    const aRound = normalizeElimRound(a.eliminatedRound);
    const bRound = normalizeElimRound(b.eliminatedRound);
    if (aRound !== bRound) {
      return bRound - aRound;
    }

    const nickCompare = a.nickname.localeCompare(b.nickname, 'zh-Hant');
    if (nickCompare !== 0) {
      return nickCompare;
    }
    return a.id.localeCompare(b.id);
  });

  return ordered.map((player, index) => {
    const isChampion = player.id === championPlayerId;
    const sanitizedRound =
      player.eliminatedRound !== null && Number.isFinite(player.eliminatedRound)
        ? player.eliminatedRound
        : null;
    return {
      rank: index + 1,
      playerId: player.id,
      nickname: player.nickname,
      color: player.color,
      eliminatedRound: isChampion ? null : sanitizedRound,
      isChampion,
    };
  });
}
