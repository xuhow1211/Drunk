/**
 * 推酒瓶（Bottle Push）本機 Mock 同步層（MockGameSync）。
 *
 * 在尚未接上真實多人後端前，提供完整離線可玩的單機對戰體驗：
 * - 內建多個性化繁體中文 AI 機器人（涵蓋精準命中、正常落點與偶發滑出碎杯）
 * - 完整執行建立／加入房間、等待室斷線移除與房主移交、10 秒倒數逾時棄權、
 *   平手加賽、淘汰觀戰、冠軍結算與同房間「再來一局」
 * - 支援固定 PRNG 種子、假計時器與測試控制句柄，確保單元測試零真實等待且 100% 可重現
 */

import {
  BAR_END,
  BOTTLE_PUSH_CONFIG,
  BOTTLE_START_POS,
  PLAYER_NEON_PALETTE,
  getPlayerNeonColor,
} from './config';
import { GameSyncError } from './gameSync';
import type { GameSync } from './gameSync';
import { clamp } from './physics';
import {
  buildMatchStandings,
  createRoundConfig,
  evaluateRoundOutcome,
  generateRoomCode,
  normalizeRoomCode,
  validateRoomCode,
} from './rules';
import type {
  BottlePushPlayer,
  ConnectionStatus,
  CreateRoomOptions,
  JoinRoomOptions,
  MatchEndSummary,
  MockGameSyncControls,
  MockGameSyncOptions,
  MockRoomPhase,
  PlayerEliminatedEvent,
  PlayerSubmission,
  RoomSessionInfo,
  RoundConfig,
  RoundResult,
  Unsubscribe,
} from './types';

/** 內建繁體中文 AI 機器人預設暱稱池（無任何表情符號）。 */
const DEFAULT_BOT_NICKNAMES: readonly string[] = [
  '調酒師阿凱',
  '微醺小美',
  '派對老王',
  '霓虹安娜',
  '冰塊大叔',
  '長島小魚',
  '夜貓阿哲',
  '杯墊殺手',
];

const DEFAULT_LOCAL_NICKNAME = '你';
const MAX_NICKNAME_LENGTH = 16;
const DEFAULT_BOT_COUNT = 3;
const DEFAULT_BOT_DELAY_RANGE_MS: readonly [number, number] = [400, 1200];
const FAST_BOT_DELAY_RANGE_MS: readonly [number, number] = [30, 120];
const DEFAULT_NEXT_ROUND_DELAY_MS = 4200;
const FAST_NEXT_ROUND_DELAY_MS = 400;

/**
 * Mulberry32 決定性 32-bit 偽亂數產生器，回傳 `[0, 1)` 浮點數。
 */
function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 清理並截斷玩家暱稱；空白時回傳預設值。 */
function sanitizeNickname(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length === 0) {
    return fallback;
  }
  return trimmed.slice(0, MAX_NICKNAME_LENGTH);
}

/** 深拷貝單一玩家物件，防止外部修改汙染內部狀態。 */
function clonePlayer(player: BottlePushPlayer): BottlePushPlayer {
  return { ...player };
}

/** 深拷貝玩家名單陣列。 */
function clonePlayers(players: readonly BottlePushPlayer[]): BottlePushPlayer[] {
  return players.map(clonePlayer);
}

/** 深拷貝回合設定快照。 */
function cloneRoundConfig(round: RoundConfig): RoundConfig {
  return {
    ...round,
    activePlayerIds: [...round.activePlayerIds],
  };
}

/** 深拷貝回合結算快照。 */
function cloneRoundResult(result: RoundResult): RoundResult {
  return {
    ...result,
    results: result.results.map((r) => ({
      ...r,
      simulation: r.simulation ? { ...r.simulation } : null,
    })),
    tiedPlayerIds: [...result.tiedPlayerIds],
    remainingAliveIds: [...result.remainingAliveIds],
  };
}

/** 深拷貝整場冠軍摘要快照。 */
function cloneMatchEndSummary(summary: MatchEndSummary): MatchEndSummary {
  return {
    ...summary,
    standings: summary.standings.map((s) => ({ ...s })),
  };
}

/** 房間紀錄（儲存同實例內已知房間狀態，用於模擬加入既有房與拒絕中途加入）。 */
interface KnownRoomRecord {
  code: string;
  phase: MockRoomPhase;
  players: BottlePushPlayer[];
}

/**
 * 建立附帶測試控制句柄的本機 MockGameSync 實例。
 *
 * 正式介面 `sync` 不外洩任何 Mock 專屬方法；
 * 單元測試可透過 `controls` 精準模擬斷線、動態加人與已開局房間。
 */
export function createControllableMockGameSync(options?: MockGameSyncOptions): {
  sync: GameSync;
  controls: MockGameSyncControls;
} {
  const rng: () => number =
    options?.rng ?? (options?.seed !== undefined ? createSeededRng(options.seed) : Math.random);

  const fastMode = options?.fastMode ?? false;
  const defaultBotCount = Math.trunc(
    clamp(options?.botCount ?? DEFAULT_BOT_COUNT, 0, BOTTLE_PUSH_CONFIG.maxPlayers - 1),
  );
  const roundTimeLimitMs =
    options?.roundTimeLimitMs !== undefined &&
    Number.isFinite(options.roundTimeLimitMs) &&
    options.roundTimeLimitMs > 0
      ? options.roundTimeLimitMs
      : BOTTLE_PUSH_CONFIG.roundTimeLimitSec * 1000;
  const botPushDelayRangeMs: readonly [number, number] =
    options?.botPushDelayRangeMs ??
    (fastMode ? FAST_BOT_DELAY_RANGE_MS : DEFAULT_BOT_DELAY_RANGE_MS);
  const nextRoundDelayMs =
    options?.nextRoundDelayMs !== undefined &&
    Number.isFinite(options.nextRoundDelayMs) &&
    options.nextRoundDelayMs >= 0
      ? options.nextRoundDelayMs
      : fastMode
        ? FAST_NEXT_ROUND_DELAY_MS
        : DEFAULT_NEXT_ROUND_DELAY_MS;
  const defaultRoomCodeLength = options?.roomCodeLength ?? BOTTLE_PUSH_CONFIG.roomCodeLength;
  const joinAsHost = options?.joinAsHost ?? true;
  const strictRoomLookup = options?.strictRoomLookup ?? false;
  const botVelocityOverride = options?.botVelocityOverride;

  // --- 監聽器集合 ---
  const playerListListeners = new Set<(players: BottlePushPlayer[]) => void>();
  const roundStartListeners = new Set<(round: RoundConfig) => void>();
  const roundResultListeners = new Set<(result: RoundResult) => void>();
  const playerEliminatedListeners = new Set<(event: PlayerEliminatedEvent) => void>();
  const matchEndListeners = new Set<(summary: MatchEndSummary) => void>();
  const connectionListeners = new Set<(status: ConnectionStatus) => void>();

  // --- 內部會話與房間狀態 ---
  let disposed = false;
  let sessionEpoch = 0;
  let connectionStatus: ConnectionStatus = 'disconnected';
  let phase: MockRoomPhase = 'idle';
  let currentRoomCode: string | null = null;
  let localPlayerId: string | null = null;
  let players: BottlePushPlayer[] = [];
  let botSequence = 0;
  let localSequence = 0;

  // --- 單回合進行狀態 ---
  let currentRound: RoundConfig | null = null;
  let roundLocked = false;
  const submissions = new Map<string, PlayerSubmission>();
  let lastRoundResult: RoundResult | null = null;
  let lastMatchEndSummary: MatchEndSummary | null = null;
  let lastLocalPlayerSnapshot: BottlePushPlayer | null = null;

  // --- 已知房間登記表（僅限本實例） ---
  const knownRooms = new Map<string, KnownRoomRecord>();

  // --- 集中計時器登錄表（避免 StrictMode 或 leaveRoom 後殘留計時器） ---
  let roundTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let nextRoundTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  const botTimers = new Map<string, ReturnType<typeof globalThis.setTimeout>>();

  function clearRoundTimers(): void {
    if (roundTimer !== null) {
      globalThis.clearTimeout(roundTimer);
      roundTimer = null;
    }
    for (const timer of botTimers.values()) {
      globalThis.clearTimeout(timer);
    }
    botTimers.clear();
  }

  function clearAllTimers(): void {
    clearRoundTimers();
    if (nextRoundTimer !== null) {
      globalThis.clearTimeout(nextRoundTimer);
      nextRoundTimer = null;
    }
  }

  function assertNotDisposed(): void {
    if (disposed) {
      throw new GameSyncError('DISPOSED', '同步連線已釋放，請重新進入遊戲。');
    }
  }

  function syncKnownRoomRecord(): void {
    if (!currentRoomCode) {
      return;
    }
    knownRooms.set(currentRoomCode, {
      code: currentRoomCode,
      phase,
      players: clonePlayers(players),
    });
  }

  function emitConnection(status: ConnectionStatus): void {
    connectionStatus = status;
    if (disposed) {
      return;
    }
    for (const listener of Array.from(connectionListeners)) {
      if (disposed || !connectionListeners.has(listener)) {
        continue;
      }
      listener(status);
    }
  }

  function emitPlayerList(): void {
    if (disposed) {
      return;
    }
    syncKnownRoomRecord();
    for (const listener of Array.from(playerListListeners)) {
      if (disposed || !playerListListeners.has(listener)) {
        continue;
      }
      listener(clonePlayers(players));
    }
  }

  function emitRoundStart(round: RoundConfig): void {
    if (disposed) {
      return;
    }
    for (const listener of Array.from(roundStartListeners)) {
      if (disposed || !roundStartListeners.has(listener)) {
        continue;
      }
      listener(cloneRoundConfig(round));
    }
  }

  function emitRoundResult(result: RoundResult): void {
    if (disposed) {
      return;
    }
    for (const listener of Array.from(roundResultListeners)) {
      if (disposed || !roundResultListeners.has(listener)) {
        continue;
      }
      listener(cloneRoundResult(result));
    }
  }

  function emitPlayerEliminated(event: PlayerEliminatedEvent): void {
    if (disposed) {
      return;
    }
    for (const listener of Array.from(playerEliminatedListeners)) {
      if (disposed || !playerEliminatedListeners.has(listener)) {
        continue;
      }
      listener({ ...event });
    }
  }

  function emitMatchEnd(summary: MatchEndSummary): void {
    if (disposed) {
      return;
    }
    for (const listener of Array.from(matchEndListeners)) {
      if (disposed || !matchEndListeners.has(listener)) {
        continue;
      }
      listener(cloneMatchEndSummary(summary));
    }
  }

  /** 依偏好色彩或尚未使用之霓虹色盤配置色彩與索引。 */
  function allocateColor(
    existingPlayers: readonly BottlePushPlayer[],
    preferredHex?: string,
  ): { color: string; colorIndex: number } {
    const trimmedPref = preferredHex?.trim();
    if (trimmedPref) {
      const matchedIdx = PLAYER_NEON_PALETTE.findIndex(
        (c) => c.hex.toLowerCase() === trimmedPref.toLowerCase(),
      );
      if (matchedIdx >= 0) {
        const entry = getPlayerNeonColor(matchedIdx);
        return { color: entry.hex, colorIndex: matchedIdx };
      }
      return { color: trimmedPref, colorIndex: 0 };
    }

    const usedHexes = new Set(existingPlayers.map((p) => p.color.toLowerCase()));
    for (let i = 0; i < PLAYER_NEON_PALETTE.length; i += 1) {
      const candidate = getPlayerNeonColor(i);
      if (!usedHexes.has(candidate.hex.toLowerCase())) {
        return { color: candidate.hex, colorIndex: i };
      }
    }
    const fallbackIdx = existingPlayers.length % PLAYER_NEON_PALETTE.length;
    return { color: getPlayerNeonColor(fallbackIdx).hex, colorIndex: fallbackIdx };
  }

  /** 建立一位新的 AI 機器人玩家資料。 */
  function createBotPlayer(
    existingPlayers: readonly BottlePushPlayer[],
    customNickname?: string,
  ): BottlePushPlayer {
    const usedNames = new Set(existingPlayers.map((p) => p.nickname));
    let nickname = customNickname?.trim() ?? '';
    if (!nickname) {
      for (let offset = 0; offset < DEFAULT_BOT_NICKNAMES.length; offset += 1) {
        const idx = (botSequence + offset) % DEFAULT_BOT_NICKNAMES.length;
        const candidate = DEFAULT_BOT_NICKNAMES[idx];
        if (candidate && !usedNames.has(candidate)) {
          nickname = candidate;
          break;
        }
      }
      if (!nickname) {
        nickname = `派對玩家 ${botSequence + 1}`;
      }
    }
    botSequence += 1;
    const { color, colorIndex } = allocateColor(existingPlayers);
    return {
      id: `bot-${botSequence}`,
      nickname: sanitizeNickname(nickname, `派對玩家 ${botSequence}`),
      color,
      colorIndex,
      isHost: false,
      isBot: true,
      isAlive: true,
      isConnected: true,
      hasPushed: false,
      eliminatedRound: null,
    };
  }

  /** 若目前無房主，依規則移交房主給第一位連線中玩家（優先真人玩家）。 */
  function ensureHostAssigned(): void {
    const connected = players.filter((p) => p.isConnected);
    if (connected.length === 0) {
      return;
    }
    if (connected.some((p) => p.isHost)) {
      return;
    }
    for (const p of players) {
      p.isHost = false;
    }
    const nextHost = connected.find((p) => !p.isBot) ?? connected[0];
    if (nextHost) {
      nextHost.isHost = true;
    }
  }

  /** 依目前回合參數與 AI 性格分佈計算機器人推瓶初速度。 */
  function computeBotVelocity(bot: BottlePushPlayer, round: RoundConfig): number | null {
    const netTargetSpan = Math.max(0.01, round.targetDistance - BOTTLE_START_POS);
    const idealVelocity = Math.sqrt(2 * round.friction * netTargetSpan);
    const edgeVelocity = Math.sqrt(2 * round.friction * Math.max(0.01, BAR_END - BOTTLE_START_POS));

    if (botVelocityOverride) {
      const overridden = botVelocityOverride({
        bot: clonePlayer(bot),
        round: cloneRoundConfig(round),
        idealVelocity,
      });
      if (overridden === null) {
        return null;
      }
      if (overridden !== undefined) {
        return clamp(
          overridden,
          BOTTLE_PUSH_CONFIG.minInitialVelocity,
          BOTTLE_PUSH_CONFIG.maxInitialVelocity,
        );
      }
    }

    const roll = rng();
    if (roll < 0.1) {
      // 約 10% 機率推出精準 Perfect 球
      const aimOffset = (rng() * 2 - 1) * BOTTLE_PUSH_CONFIG.perfectThreshold * 0.6;
      const aimPos = clamp(
        round.targetDistance + aimOffset,
        BOTTLE_START_POS + 0.02,
        BAR_END - 0.01,
      );
      const exactV = Math.sqrt(2 * round.friction * (aimPos - BOTTLE_START_POS));
      return clamp(
        exactV,
        BOTTLE_PUSH_CONFIG.minInitialVelocity,
        BOTTLE_PUSH_CONFIG.maxInitialVelocity,
      );
    }

    if (roll < 0.22) {
      // 約 12% 機率用力過猛滑出吧台碎杯
      const overshootV = edgeVelocity * (1.03 + 0.12 * rng());
      return clamp(
        overshootV,
        BOTTLE_PUSH_CONFIG.minInitialVelocity,
        BOTTLE_PUSH_CONFIG.maxInitialVelocity,
      );
    }

    // 其餘 78% 以三角分佈圍繞理想初速度自然波動
    const spread = (rng() + rng() - 1) * 0.2;
    const normalV = idealVelocity * (1 + spread);
    return clamp(
      normalV,
      BOTTLE_PUSH_CONFIG.minInitialVelocity,
      BOTTLE_PUSH_CONFIG.maxInitialVelocity,
    );
  }

  /** 檢查本回合所有參賽者是否皆已推瓶或棄權。 */
  function areAllActiveSubmitted(): boolean {
    if (!currentRound) {
      return false;
    }
    return currentRound.activePlayerIds.every((id) => submissions.has(id));
  }

  /** 啟動一個新回合（或平手加賽）。 */
  function beginRound(
    roundNumber: number,
    tieBreakerAttempt: number,
    isTieBreaker: boolean,
    activePlayerIds: readonly string[],
    baseTargetDistance?: number,
  ): void {
    if (disposed || !currentRoomCode) {
      return;
    }

    clearAllTimers();
    submissions.clear();
    roundLocked = false;
    lastRoundResult = null;

    for (const player of players) {
      player.hasPushed = false;
    }

    const baseRound = createRoundConfig(
      roundNumber,
      isTieBreaker,
      activePlayerIds,
      baseTargetDistance,
      rng,
      tieBreakerAttempt,
    );

    const startedAtMs = Date.now();
    const effectiveTimeLimitSec = roundTimeLimitMs / 1000;
    const round: RoundConfig = {
      ...baseRound,
      timeLimitSec: effectiveTimeLimitSec,
      startedAtMs,
      deadlineAtMs: startedAtMs + roundTimeLimitMs,
    };

    currentRound = round;
    phase = 'pushing';
    syncKnownRoomRecord();

    // 開局即已斷線的參賽者自動標記為斷線棄權
    let connectedActiveCount = 0;
    for (const id of round.activePlayerIds) {
      const p = players.find((item) => item.id === id);
      if (!p || !p.isConnected) {
        submissions.set(id, {
          playerId: id,
          initialVelocity: null,
          forfeited: true,
          forfeitReason: 'disconnected',
          submittedAtMs: startedAtMs,
        });
      } else {
        connectedActiveCount += 1;
      }
    }

    const epoch = sessionEpoch;
    emitRoundStart(round);

    // 若監聽器於 onRoundStart 內重入呼叫 dispose()、leaveRoom() 或切換房間，立即中止不再排程計時器
    if (
      disposed ||
      sessionEpoch !== epoch ||
      phase !== 'pushing' ||
      roundLocked ||
      currentRound !== round
    ) {
      return;
    }

    // 排程 10 秒倒數逾時結算（避免全部離線時同步無限遞迴，均交由計時器節奏收斂）
    roundTimer = globalThis.setTimeout(() => {
      if (
        disposed ||
        sessionEpoch !== epoch ||
        phase !== 'pushing' ||
        roundLocked ||
        currentRound !== round
      ) {
        return;
      }
      const now = Date.now();
      for (const id of round.activePlayerIds) {
        if (!submissions.has(id)) {
          submissions.set(id, {
            playerId: id,
            initialVelocity: null,
            forfeited: true,
            forfeitReason: 'timeout',
            submittedAtMs: now,
          });
        }
      }
      resolveCurrentRound();
    }, roundTimeLimitMs);

    if (connectedActiveCount === 0) {
      return;
    }

    // 排程每一位具參賽資格且連線中之 AI 機器人依延遲出拳
    const minDelay = Math.max(0, Math.min(botPushDelayRangeMs[0], botPushDelayRangeMs[1]));
    const maxDelay = Math.max(minDelay, Math.max(botPushDelayRangeMs[0], botPushDelayRangeMs[1]));

    for (const id of round.activePlayerIds) {
      const bot = players.find((item) => item.id === id && item.isBot && item.isConnected);
      if (!bot) {
        continue;
      }
      const rawDelay = minDelay + Math.floor(rng() * (maxDelay - minDelay + 1));
      // 確保機器人延遲早於回合逾時（若設定延遲大於等於逾時，讓逾時機制自然接管）
      const timer = globalThis.setTimeout(() => {
        botTimers.delete(bot.id);
        if (
          disposed ||
          sessionEpoch !== epoch ||
          phase !== 'pushing' ||
          roundLocked ||
          currentRound !== round
        ) {
          return;
        }
        if (!bot.isConnected || submissions.has(bot.id)) {
          return;
        }

        const velocity = computeBotVelocity(bot, round);
        if (velocity === null) {
          submissions.set(bot.id, {
            playerId: bot.id,
            initialVelocity: null,
            forfeited: true,
            forfeitReason: 'timeout',
            submittedAtMs: Date.now(),
          });
        } else {
          submissions.set(bot.id, {
            playerId: bot.id,
            initialVelocity: velocity,
            forfeited: false,
            submittedAtMs: Date.now(),
          });
        }
        bot.hasPushed = true;
        emitPlayerList();

        if (
          disposed ||
          sessionEpoch !== epoch ||
          phase !== 'pushing' ||
          roundLocked ||
          currentRound !== round
        ) {
          return;
        }

        if (areAllActiveSubmitted()) {
          resolveCurrentRound();
        }
      }, rawDelay);

      botTimers.set(bot.id, timer);
    }
  }

  /** 鎖定並結算當前進行中的回合，依標準順序廣播事件並排程下一階段。 */
  function resolveCurrentRound(): void {
    if (disposed || roundLocked || !currentRound || !currentRoomCode) {
      return;
    }

    roundLocked = true;
    clearRoundTimers();

    const activeRound = currentRound;
    const submissionList = Array.from(submissions.values());
    const result = evaluateRoundOutcome(activeRound, submissionList, players);

    lastRoundResult = result;
    phase = 'resolving_wait';

    // 若本回合有唯一淘汰者，先更新其存活狀態以備廣播
    let eliminatedEvent: PlayerEliminatedEvent | null = null;
    if (result.eliminatedPlayerId !== null && result.eliminationReason !== null) {
      const loser = players.find((p) => p.id === result.eliminatedPlayerId);
      const loserResult = result.results.find((r) => r.playerId === result.eliminatedPlayerId);
      if (loser) {
        loser.isAlive = false;
        loser.eliminatedRound = activeRound.roundNumber;
        eliminatedEvent = {
          playerId: loser.id,
          nickname: loser.nickname,
          color: loser.color,
          roundNumber: activeRound.roundNumber,
          reason: result.eliminationReason,
          distanceToTarget: loserResult?.distanceToTarget ?? Number.POSITIVE_INFINITY,
          remainingAliveCount: result.remainingAliveIds.length,
        };
      }
    }

    syncKnownRoomRecord();

    const epoch = sessionEpoch;
    const roomCodeAtResolution = currentRoomCode;

    // 1. 先發送回合結算結果（前端啟動所有酒瓶同步回放）
    emitRoundResult(result);
    if (disposed || sessionEpoch !== epoch) {
      return;
    }

    // 2. 若有人被淘汰，更新玩家名單並發送淘汰懲罰事件（每次發送後均防重入離房／釋放）
    if (eliminatedEvent !== null) {
      emitPlayerList();
      if (disposed || sessionEpoch !== epoch) {
        return;
      }
      emitPlayerEliminated(eliminatedEvent);
      if (disposed || sessionEpoch !== epoch) {
        return;
      }
    }

    // 3. 回放與懲罰展示視窗結束後，自動進入冠軍結算、平手加賽或下一回合
    nextRoundTimer = globalThis.setTimeout(() => {
      nextRoundTimer = null;
      if (
        disposed ||
        sessionEpoch !== epoch ||
        currentRoomCode !== roomCodeAtResolution ||
        phase !== 'resolving_wait'
      ) {
        return;
      }

      if (result.championPlayerId !== null) {
        const champion = players.find((p) => p.id === result.championPlayerId);
        const summary: MatchEndSummary = {
          roomCode: roomCodeAtResolution,
          championPlayerId: result.championPlayerId,
          championNickname: champion?.nickname ?? result.championPlayerId,
          totalRounds: activeRound.roundNumber,
          standings: buildMatchStandings(players, result.championPlayerId),
        };
        lastMatchEndSummary = summary;
        phase = 'champion';
        currentRound = null;
        syncKnownRoomRecord();
        emitMatchEnd(summary);
        return;
      }

      if (result.isTieBreakerNext && result.tiedPlayerIds.length >= 2) {
        beginRound(
          activeRound.roundNumber,
          activeRound.tieBreakerAttempt + 1,
          true,
          result.tiedPlayerIds,
          activeRound.targetDistance,
        );
        return;
      }

      const aliveIds = players.filter((p) => p.isAlive).map((p) => p.id);
      if (aliveIds.length <= 1) {
        const soleSurvivorId = aliveIds[0];
        if (soleSurvivorId) {
          const champion = players.find((p) => p.id === soleSurvivorId);
          const summary: MatchEndSummary = {
            roomCode: roomCodeAtResolution,
            championPlayerId: soleSurvivorId,
            championNickname: champion?.nickname ?? soleSurvivorId,
            totalRounds: activeRound.roundNumber,
            standings: buildMatchStandings(players, soleSurvivorId),
          };
          lastMatchEndSummary = summary;
          phase = 'champion';
          currentRound = null;
          syncKnownRoomRecord();
          emitMatchEnd(summary);
        }
        return;
      }

      beginRound(activeRound.roundNumber + 1, 0, false, aliveIds);
    }, nextRoundDelayMs);
  }

  /** 內部離房清理（不清空外部訂閱者）。 */
  function resetLocalSession(): void {
    sessionEpoch += 1;
    clearAllTimers();
    if (currentRoomCode && localPlayerId && (phase === 'waiting' || phase === 'champion')) {
      const remaining = players
        .filter((p) => p.id !== localPlayerId && p.isConnected)
        .map((p) => ({
          ...p,
          isAlive: true,
          hasPushed: false,
          eliminatedRound: null,
        }));
      players = remaining;
      ensureHostAssigned();
      if (phase === 'champion') {
        phase = 'waiting';
      }
      syncKnownRoomRecord();
    }
    currentRoomCode = null;
    localPlayerId = null;
    players = [];
    currentRound = null;
    roundLocked = false;
    submissions.clear();
    lastRoundResult = null;
    lastMatchEndSummary = null;
    lastLocalPlayerSnapshot = null;
    phase = 'idle';
  }

  /** 處理指定玩家斷線（等待室移除並移交房主；回合中視為當回合棄權）。 */
  function handlePlayerDisconnect(playerId: string): void {
    if (disposed || !currentRoomCode) {
      return;
    }

    const target = players.find((p) => p.id === playerId);
    if (!target) {
      return;
    }

    const epoch = sessionEpoch;
    const isLocal = playerId === localPlayerId;

    if (phase === 'waiting') {
      if (isLocal) {
        lastLocalPlayerSnapshot = clonePlayer(target);
      }
      players = players.filter((p) => p.id !== playerId);
      ensureHostAssigned();
      if (isLocal) {
        emitConnection('disconnected');
        if (disposed || sessionEpoch !== epoch) {
          return;
        }
      }
      emitPlayerList();
      return;
    }

    // 比賽進行中或結算中斷線：標記斷線，不移除名單以保留戰績與重連資格
    target.isConnected = false;
    if (isLocal) {
      emitConnection('disconnected');
      if (disposed || sessionEpoch !== epoch) {
        return;
      }
    }

    if (phase === 'pushing' && !roundLocked && currentRound) {
      const pendingBotTimer = botTimers.get(playerId);
      if (pendingBotTimer !== undefined) {
        globalThis.clearTimeout(pendingBotTimer);
        botTimers.delete(playerId);
      }

      // 依計畫書：回合中斷線若尚未送出推力，才視為當回合棄權（已鎖定的有效推力不覆寫）
      if (currentRound.activePlayerIds.includes(playerId) && !submissions.has(playerId)) {
        submissions.set(playerId, {
          playerId,
          initialVelocity: null,
          forfeited: true,
          forfeitReason: 'disconnected',
          submittedAtMs: Date.now(),
        });
      }
    }

    emitPlayerList();
    if (disposed || sessionEpoch !== epoch) {
      return;
    }

    if (phase === 'pushing' && !roundLocked && currentRound && areAllActiveSubmitted()) {
      resolveCurrentRound();
    }
  }

  // --- GameSync 介面實作 ---
  const sync: GameSync = {
    async createRoom(createOptions?: CreateRoomOptions): Promise<RoomSessionInfo> {
      assertNotDisposed();

      if (currentRoomCode) {
        resetLocalSession();
      } else {
        sessionEpoch += 1;
      }

      // 產生不與已知房間碰撞的安全 4～6 碼代碼
      let code = generateRoomCode(defaultRoomCodeLength, rng);
      for (let attempt = 0; attempt < 20 && knownRooms.has(code); attempt += 1) {
        code = generateRoomCode(defaultRoomCodeLength, rng);
      }

      localSequence += 1;
      const newLocalId = `player-local-${localSequence}`;
      const localColor = allocateColor([], createOptions?.preferredColor);
      const localPlayer: BottlePushPlayer = {
        id: newLocalId,
        nickname: sanitizeNickname(createOptions?.nickname, DEFAULT_LOCAL_NICKNAME),
        color: localColor.color,
        colorIndex: localColor.colorIndex,
        isHost: true,
        isBot: false,
        isAlive: true,
        isConnected: true,
        hasPushed: false,
        eliminatedRound: null,
      };

      const requestedBots = createOptions?.botCount ?? defaultBotCount;
      const safeBotCount = Math.trunc(
        clamp(requestedBots, 0, BOTTLE_PUSH_CONFIG.maxPlayers - 1),
      );

      const roster: BottlePushPlayer[] = [localPlayer];
      for (let i = 0; i < safeBotCount; i += 1) {
        roster.push(createBotPlayer(roster));
      }

      currentRoomCode = code;
      localPlayerId = newLocalId;
      players = roster;
      phase = 'waiting';
      currentRound = null;
      roundLocked = false;
      submissions.clear();
      lastRoundResult = null;
      lastMatchEndSummary = null;
      lastLocalPlayerSnapshot = clonePlayer(localPlayer);

      const epoch = sessionEpoch;
      const snapshot: RoomSessionInfo = {
        roomCode: code,
        localPlayerId: newLocalId,
        isHost: true,
        players: clonePlayers(players),
        mode: 'mock',
      };

      syncKnownRoomRecord();
      emitConnection('connected');
      if (!disposed && sessionEpoch === epoch) {
        emitPlayerList();
      }

      return snapshot;
    },

    async joinRoom(rawCode: string, joinOptions?: JoinRoomOptions): Promise<RoomSessionInfo> {
      assertNotDisposed();

      const validation = validateRoomCode(rawCode);
      if (!validation.valid) {
        throw new GameSyncError('INVALID_ROOM_CODE', validation.error ?? '房間代碼格式不正確。');
      }

      const code = validation.code;

      // 先檢查目標房間是否可加入，通過驗證後才清理舊會話，避免失敗時破壞既有房間
      const preExisting = knownRooms.get(code);
      if (preExisting) {
        if (preExisting.phase === 'pushing' || preExisting.phase === 'resolving_wait') {
          throw new GameSyncError('ROOM_ALREADY_STARTED', '該房間遊戲已開始，無法中途加入。');
        }
        const effectiveCount =
          preExisting.phase === 'champion'
            ? preExisting.players.filter(
                (p) => p.isConnected && !(code === currentRoomCode && p.id === localPlayerId),
              ).length
            : preExisting.players.filter(
                (p) => !(code === currentRoomCode && p.id === localPlayerId),
              ).length;
        if (effectiveCount >= BOTTLE_PUSH_CONFIG.maxPlayers) {
          throw new GameSyncError('ROOM_FULL', '該房間人數已滿（上限 8 人）。');
        }
      } else if (strictRoomLookup) {
        throw new GameSyncError('ROOM_NOT_FOUND', `找不到房間代碼 ${code}，請確認後再試。`);
      }

      if (currentRoomCode) {
        resetLocalSession();
      } else {
        sessionEpoch += 1;
      }

      const existing = knownRooms.get(code);
      if (existing) {
        // 若該房間先前已結束冠軍賽，重新加入前自動移除離線成員並重置所有留存玩家為全新存活狀態
        const existingClone =
          existing.phase === 'champion'
            ? existing.players
                .filter((p) => p.isConnected)
                .map((p) => ({
                  ...clonePlayer(p),
                  isAlive: true,
                  hasPushed: false,
                  eliminatedRound: null,
                }))
            : clonePlayers(existing.players);

        localSequence += 1;
        const newLocalId = `player-local-${localSequence}`;
        const allocated = allocateColor(existingClone, joinOptions?.preferredColor);
        const hasHost = existingClone.some((p) => p.isHost && p.isConnected);

        const localPlayer: BottlePushPlayer = {
          id: newLocalId,
          nickname: sanitizeNickname(joinOptions?.nickname, DEFAULT_LOCAL_NICKNAME),
          color: allocated.color,
          colorIndex: allocated.colorIndex,
          isHost: !hasHost || joinAsHost,
          isBot: false,
          isAlive: true,
          isConnected: true,
          hasPushed: false,
          eliminatedRound: null,
        };

        if (localPlayer.isHost) {
          for (const p of existingClone) {
            p.isHost = false;
          }
        }

        const roster = [...existingClone, localPlayer];
        currentRoomCode = code;
        localPlayerId = newLocalId;
        players = roster;
        phase = 'waiting';
        currentRound = null;
        roundLocked = false;
        submissions.clear();
        lastRoundResult = null;
        lastMatchEndSummary = null;
        lastLocalPlayerSnapshot = clonePlayer(localPlayer);

        const epoch = sessionEpoch;
        const snapshot: RoomSessionInfo = {
          roomCode: code,
          localPlayerId: newLocalId,
          isHost: localPlayer.isHost,
          players: clonePlayers(players),
          mode: 'mock',
        };

        syncKnownRoomRecord();
        emitConnection('connected');
        if (!disposed && sessionEpoch === epoch) {
          emitPlayerList();
        }

        return snapshot;
      }

      // 離線體驗模式：任意合法 4～6 碼自動建立模擬等待室
      localSequence += 1;
      const newLocalId = `player-local-${localSequence}`;
      const roster: BottlePushPlayer[] = [];

      const botCount = defaultBotCount;
      for (let i = 0; i < botCount; i += 1) {
        const bot = createBotPlayer(roster);
        if (!joinAsHost && i === 0) {
          bot.isHost = true;
        }
        roster.push(bot);
      }

      const localColor = allocateColor(roster, joinOptions?.preferredColor);
      const localPlayer: BottlePushPlayer = {
        id: newLocalId,
        nickname: sanitizeNickname(joinOptions?.nickname, DEFAULT_LOCAL_NICKNAME),
        color: localColor.color,
        colorIndex: localColor.colorIndex,
        isHost: joinAsHost || roster.length === 0,
        isBot: false,
        isAlive: true,
        isConnected: true,
        hasPushed: false,
        eliminatedRound: null,
      };
      roster.unshift(localPlayer);

      currentRoomCode = code;
      localPlayerId = newLocalId;
      players = roster;
      phase = 'waiting';
      currentRound = null;
      roundLocked = false;
      submissions.clear();
      lastRoundResult = null;
      lastMatchEndSummary = null;
      lastLocalPlayerSnapshot = clonePlayer(localPlayer);

      const epoch = sessionEpoch;
      const snapshot: RoomSessionInfo = {
        roomCode: code,
        localPlayerId: newLocalId,
        isHost: localPlayer.isHost,
        players: clonePlayers(players),
        mode: 'mock',
      };

      syncKnownRoomRecord();
      emitConnection('connected');
      if (!disposed && sessionEpoch === epoch) {
        emitPlayerList();
      }

      return snapshot;
    },

    onPlayerList(cb: (list: BottlePushPlayer[]) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      playerListListeners.add(cb);
      return () => {
        playerListListeners.delete(cb);
      };
    },

    async startGame(): Promise<void> {
      assertNotDisposed();

      if (!currentRoomCode || !localPlayerId) {
        throw new GameSyncError('NOT_IN_ROOM', '尚未加入任何房間。');
      }
      if (connectionStatus !== 'connected') {
        throw new GameSyncError('DISCONNECTED', '目前連線中斷，請先重新連線。');
      }

      const localPlayer = players.find((p) => p.id === localPlayerId);
      if (!localPlayer || !localPlayer.isHost) {
        throw new GameSyncError('NOT_HOST', '只有房主可以開始遊戲。');
      }

      if (phase !== 'waiting') {
        throw new GameSyncError('ROOM_ALREADY_STARTED', '遊戲已經開始。');
      }

      const connectedPlayers = players.filter((p) => p.isConnected);
      if (connectedPlayers.length < BOTTLE_PUSH_CONFIG.minPlayers) {
        throw new GameSyncError(
          'INSUFFICIENT_PLAYERS',
          `至少需要 ${BOTTLE_PUSH_CONFIG.minPlayers} 位玩家才能開始遊戲。`,
        );
      }

      // 先推進階段與 epoch 再廣播名單，避免監聽器重入 startGame 或在等待室分支誤刪玩家
      sessionEpoch += 1;
      const epoch = sessionEpoch;
      phase = 'pushing';
      players = connectedPlayers.map((p) => ({
        ...p,
        isAlive: true,
        hasPushed: false,
        eliminatedRound: null,
      }));
      lastMatchEndSummary = null;
      lastRoundResult = null;
      syncKnownRoomRecord();
      emitPlayerList();
      if (disposed || sessionEpoch !== epoch) {
        return;
      }

      beginRound(
        1,
        0,
        false,
        players.map((p) => p.id),
      );
    },

    async submitPush(initialVelocity: number): Promise<void> {
      assertNotDisposed();

      if (!currentRoomCode || !localPlayerId) {
        throw new GameSyncError('NOT_IN_ROOM', '尚未加入任何房間。');
      }
      if (connectionStatus !== 'connected') {
        throw new GameSyncError('DISCONNECTED', '目前已斷線，無法送出推瓶力道。');
      }
      if (phase !== 'pushing' || !currentRound) {
        throw new GameSyncError('ROUND_NOT_ACTIVE', '目前不在推瓶階段。');
      }
      if (roundLocked) {
        throw new GameSyncError('ROUND_EXPIRED', '本回合推瓶時間已結束。');
      }
      if (!currentRound.activePlayerIds.includes(localPlayerId)) {
        throw new GameSyncError('PLAYER_NOT_ELIGIBLE', '你目前為觀戰或安全狀態，本回合無須推瓶。');
      }
      if (submissions.has(localPlayerId)) {
        throw new GameSyncError('ALREADY_SUBMITTED', '你本回合已經送出過推瓶結果。');
      }
      if (!Number.isFinite(initialVelocity) || initialVelocity <= 0) {
        throw new GameSyncError('INVALID_VELOCITY', '推瓶初速度無效，請重新向上滑動。');
      }

      const clampedVelocity = clamp(
        initialVelocity,
        BOTTLE_PUSH_CONFIG.minInitialVelocity,
        BOTTLE_PUSH_CONFIG.maxInitialVelocity,
      );

      submissions.set(localPlayerId, {
        playerId: localPlayerId,
        initialVelocity: clampedVelocity,
        forfeited: false,
        submittedAtMs: Date.now(),
      });

      const epoch = sessionEpoch;
      const roundAtSubmit = currentRound;
      const localPlayer = players.find((p) => p.id === localPlayerId);
      if (localPlayer) {
        localPlayer.hasPushed = true;
      }
      emitPlayerList();
      if (
        disposed ||
        sessionEpoch !== epoch ||
        phase !== 'pushing' ||
        roundLocked ||
        currentRound !== roundAtSubmit
      ) {
        return;
      }

      if (areAllActiveSubmitted()) {
        resolveCurrentRound();
      }
    },

    onRoundResult(cb: (result: RoundResult) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      roundResultListeners.add(cb);
      return () => {
        roundResultListeners.delete(cb);
      };
    },

    onPlayerEliminated(cb: (event: PlayerEliminatedEvent) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      playerEliminatedListeners.add(cb);
      return () => {
        playerEliminatedListeners.delete(cb);
      };
    },

    onRoundStart(cb: (round: RoundConfig) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      roundStartListeners.add(cb);
      return () => {
        roundStartListeners.delete(cb);
      };
    },

    onMatchEnd(cb: (summary: MatchEndSummary) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      matchEndListeners.add(cb);
      return () => {
        matchEndListeners.delete(cb);
      };
    },

    onConnectionChange(cb: (status: ConnectionStatus) => void): Unsubscribe {
      if (disposed) {
        return () => {};
      }
      connectionListeners.add(cb);
      return () => {
        connectionListeners.delete(cb);
      };
    },

    async playAgain(): Promise<void> {
      assertNotDisposed();

      if (!currentRoomCode || !localPlayerId) {
        throw new GameSyncError('NOT_IN_ROOM', '尚未加入任何房間。');
      }
      if (connectionStatus !== 'connected') {
        throw new GameSyncError('DISCONNECTED', '目前連線中斷，請先重新連線。');
      }

      const localPlayer = players.find((p) => p.id === localPlayerId);
      if (!localPlayer || !localPlayer.isHost) {
        throw new GameSyncError('NOT_HOST', '只有房主可以發起再來一局。');
      }
      if (phase !== 'champion') {
        throw new GameSyncError('ROUND_NOT_ACTIVE', '請等待本場比賽產生冠軍後再重新開局。');
      }

      // 過濾掉已離線玩家後確認人數是否足夠
      const remainingConnected = players.filter((p) => p.isConnected);
      if (remainingConnected.length < BOTTLE_PUSH_CONFIG.minPlayers) {
        throw new GameSyncError(
          'INSUFFICIENT_PLAYERS',
          `連線玩家不足 ${BOTTLE_PUSH_CONFIG.minPlayers} 人，無法開始新的一局。`,
        );
      }

      sessionEpoch += 1;
      const epoch = sessionEpoch;
      phase = 'pushing';
      players = remainingConnected.map((p) => ({
        ...p,
        isAlive: true,
        hasPushed: false,
        eliminatedRound: null,
      }));
      ensureHostAssigned();
      lastRoundResult = null;
      lastMatchEndSummary = null;
      syncKnownRoomRecord();
      emitPlayerList();
      if (disposed || sessionEpoch !== epoch) {
        return;
      }

      beginRound(
        1,
        0,
        false,
        players.map((p) => p.id),
      );
    },

    async leaveRoom(): Promise<void> {
      assertNotDisposed();

      if (!currentRoomCode && phase === 'idle') {
        return;
      }

      resetLocalSession();
      const epoch = sessionEpoch;
      emitConnection('disconnected');
      if (!disposed && sessionEpoch === epoch) {
        emitPlayerList();
      }
    },

    async reconnect(): Promise<void> {
      assertNotDisposed();

      if (!currentRoomCode || !localPlayerId) {
        throw new GameSyncError('NOT_IN_ROOM', '沒有可重新連線的房間。');
      }

      const epoch = sessionEpoch;
      emitConnection('reconnecting');
      if (disposed || sessionEpoch !== epoch) {
        return;
      }

      const localInRoom = players.find((p) => p.id === localPlayerId);
      if (!localInRoom) {
        // 等待室斷線曾被自動移除：若房間仍在等待且未滿，重新加回
        if (phase !== 'waiting') {
          emitConnection('disconnected');
          throw new GameSyncError('ROOM_ALREADY_STARTED', '遊戲已開始，無法重新加入等待室。');
        }
        if (players.length >= BOTTLE_PUSH_CONFIG.maxPlayers) {
          emitConnection('disconnected');
          throw new GameSyncError('ROOM_FULL', '該房間人數已滿，無法重新加入。');
        }
        const restored: BottlePushPlayer = lastLocalPlayerSnapshot
          ? {
              ...clonePlayer(lastLocalPlayerSnapshot),
              isHost: !players.some((p) => p.isHost && p.isConnected),
              isConnected: true,
            }
          : {
              id: localPlayerId,
              nickname: DEFAULT_LOCAL_NICKNAME,
              color: getPlayerNeonColor(0).hex,
              colorIndex: 0,
              isHost: !players.some((p) => p.isHost && p.isConnected),
              isBot: false,
              isAlive: true,
              isConnected: true,
              hasPushed: false,
              eliminatedRound: null,
            };
        players = [restored, ...players];
      } else {
        // 回合中／結算中重連：恢復連線，保留當回合既有棄權紀錄
        localInRoom.isConnected = true;
      }

      syncKnownRoomRecord();
      emitConnection('connected');
      if (disposed || sessionEpoch !== epoch) {
        return;
      }
      emitPlayerList();
      if (disposed || sessionEpoch !== epoch) {
        return;
      }

      // 補發目前階段快照
      if (phase === 'pushing' && currentRound) {
        emitRoundStart(currentRound);
      } else if (phase === 'resolving_wait' && lastRoundResult) {
        emitRoundResult(lastRoundResult);
      } else if (phase === 'champion' && lastMatchEndSummary) {
        emitMatchEnd(lastMatchEndSummary);
      }
    },

    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      sessionEpoch += 1;
      clearAllTimers();
      playerListListeners.clear();
      roundStartListeners.clear();
      roundResultListeners.clear();
      playerEliminatedListeners.clear();
      matchEndListeners.clear();
      connectionListeners.clear();
      knownRooms.clear();
      submissions.clear();
      players = [];
      currentRoomCode = null;
      localPlayerId = null;
      currentRound = null;
      lastRoundResult = null;
      lastMatchEndSummary = null;
      lastLocalPlayerSnapshot = null;
      phase = 'idle';
      connectionStatus = 'disconnected';
    },
  };

  // --- Mock 測試與除錯控制句柄 ---
  const controls: MockGameSyncControls = {
    simulateLocalDisconnect(): void {
      if (localPlayerId) {
        handlePlayerDisconnect(localPlayerId);
      }
    },

    simulatePlayerDisconnect(playerId: string): void {
      handlePlayerDisconnect(playerId);
    },

    simulateBotJoin(nickname?: string): BottlePushPlayer | null {
      if (disposed || !currentRoomCode || phase !== 'waiting') {
        return null;
      }
      if (players.length >= BOTTLE_PUSH_CONFIG.maxPlayers) {
        return null;
      }
      const bot = createBotPlayer(players, nickname);
      players = [...players, bot];
      emitPlayerList();
      return clonePlayer(bot);
    },

    registerStartedRoom(code: string): void {
      if (disposed) {
        return;
      }
      const normalized = normalizeRoomCode(code);
      if (normalized.length === 0) {
        return;
      }
      knownRooms.set(normalized, {
        code: normalized,
        phase: 'pushing',
        players: [],
      });
    },

    getConnectionStatus(): ConnectionStatus {
      return connectionStatus;
    },

    getRoomPhase(): MockRoomPhase {
      return phase;
    },
  };

  return { sync, controls };
}

/**
 * 建立推酒瓶本機 Mock 同步層（僅暴露標準 `GameSync` 介面）。
 */
export function createMockGameSync(options?: MockGameSyncOptions): GameSync {
  return createControllableMockGameSync(options).sync;
}
