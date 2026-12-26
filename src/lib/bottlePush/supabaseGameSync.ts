/**
 * 推酒瓶（Bottle Push）線上多人同步層（Supabase Realtime Broadcast + Presence）。
 *
 * 設計重點：
 * 1. **零額外資料表／免遷移即用**：直接利用專案已配置的 Supabase Realtime 頻道
 *    （`bottle-push:room:<ROOM_CODE>`），結合 Presence 維護即時連線名單與斷線移除，
 *    並透過 Broadcast 廣播回合設定、推瓶初速度、結算結果與冠軍摘要。
 * 2. **公平性保證**：各端僅透過 `submitPush(initialVelocity)` 廣播標準化初速度，
 *    房主權威端以同一份 `physics.ts` 與 `rules.ts` 決定性公式統一結算並廣播結果，
 *    確保跨裝置停點完全一致。
 * 3. **斷線與房主自動移交**：
 *    - 等待室斷線：Presence 自動移除離線成員；若房主離線，由最早加入的連線成員自動接任房主。
 *    - 回合中斷線：保留戰績並標記離線，若當回合尚未推瓶則視同棄權（`forfeit: 'disconnected'`），
 *      房主離線時由最早加入的連線成員接手計時與結算，避免整房卡死。
 * 4. **動態載入**：透過動態 `import('../supabase')` 取得 Supabase 用戶端，不增加首屏 bundle。
 */

import type { RealtimeChannel, SupabaseClient } from '@supabase/supabase-js';
import {
  BOTTLE_PUSH_CONFIG,
  PLAYER_NEON_PALETTE,
  ROOM_CODE_DEFAULT_LENGTH,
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
  validateRoomCode,
} from './rules';
import type {
  BottlePushPlayer,
  ConnectionStatus,
  CreateRoomOptions,
  JoinRoomOptions,
  MatchEndSummary,
  OnlineRoomPhase,
  PlayerEliminatedEvent,
  PlayerSubmission,
  RoomSessionInfo,
  RoundConfig,
  RoundResult,
  SupabaseGameSyncOptions,
  Unsubscribe,
} from './types';

const DEFAULT_LOCAL_NICKNAME = '酒神玩家';
const MAX_NICKNAME_LENGTH = 16;
const DEFAULT_NEXT_ROUND_DELAY_MS = 4800;
const DEFAULT_JOIN_PROBE_TIMEOUT_MS = 1800;
const DEFAULT_SUBSCRIBE_TIMEOUT_MS = 8000;

/** Supabase Realtime Presence 中每位玩家追蹤的輕量資料。 */
interface PresenceMeta {
  readonly id: string;
  readonly nickname: string;
  readonly color: string;
  readonly colorIndex: number;
  readonly joinedAt: number;
}

/** 頻道廣播訊息協定。 */
type RoomBroadcastMessage =
  | { type: 'room:probe'; requesterId: string }
  | {
      type: 'room:snapshot';
      targetId: string | null;
      hostId: string;
      phase: OnlineRoomPhase;
      players: BottlePushPlayer[];
      joinedAtMap: Record<string, number>;
      currentRound: RoundConfig | null;
      lastRoundResult: RoundResult | null;
      lastMatchEndSummary: MatchEndSummary | null;
    }
  | { type: 'room:join_announce'; player: BottlePushPlayer; joinedAt: number }
  | { type: 'players:update'; hostId: string; players: BottlePushPlayer[] }
  | { type: 'round:start'; hostId: string; round: RoundConfig; players: BottlePushPlayer[] }
  | { type: 'round:push'; roundKey: string; playerId: string; initialVelocity: number }
  | {
      type: 'round:result';
      roundKey: string;
      result: RoundResult;
      players: BottlePushPlayer[];
      eliminatedEvent: PlayerEliminatedEvent | null;
    }
  | { type: 'match:end'; summary: MatchEndSummary; players: BottlePushPlayer[] }
  | { type: 'room:sync_request'; requesterId: string };

/**
 * 供真實 Supabase Realtime 與單元測試共用的最小頻道抽象介面。
 */
export interface BottlePushRealtimeChannel {
  onBroadcast(handler: (message: RoomBroadcastMessage) => void): void;
  onPresenceSync(handler: () => void): void;
  onPresenceLeave(handler: (leftKeys: string[]) => void): void;
  presenceState(): Record<string, PresenceMeta[]>;
  subscribe(onStatus: (status: string) => void): void;
  track(meta: PresenceMeta): Promise<void>;
  untrack(): Promise<void>;
  sendBroadcast(message: RoomBroadcastMessage): Promise<void>;
  dispose(): Promise<void>;
}

/** 供測試注入的頻道工廠選項（正式環境留空，自動使用專案 Supabase 用戶端）。 */
export interface InternalSupabaseSyncOptions extends SupabaseGameSyncOptions {
  readonly channelFactory?: (
    channelName: string,
    presenceKey: string,
  ) => Promise<BottlePushRealtimeChannel>;
}

/** 產生玩家唯一識別碼。 */
function createPlayerId(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `bp-${globalThis.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 10);
  return `bp-${Date.now().toString(36)}-${rand}`;
}

/** 清理並截斷玩家暱稱；空白時回傳預設值。 */
function sanitizeNickname(raw: string | undefined, fallback: string): string {
  const trimmed = raw?.trim() ?? '';
  if (trimmed.length === 0) {
    return fallback;
  }
  return trimmed.slice(0, MAX_NICKNAME_LENGTH);
}

/** 深拷貝玩家陣列。 */
function clonePlayers(list: readonly BottlePushPlayer[]): BottlePushPlayer[] {
  return list.map((p) => ({ ...p }));
}

/** 產生回合唯一識別鍵（防止延遲廣播串入其他回合）。 */
function makeRoundKey(round: RoundConfig): string {
  return `${round.roundNumber}:${round.isTieBreaker ? round.tieBreakerAttempt : 0}`;
}

/** 檢查目前建置環境是否已配置 Supabase 連線環境變數。 */
export function isBottlePushOnlineAvailable(): boolean {
  return Boolean(import.meta.env.VITE_SUPABASE_URL && import.meta.env.VITE_SUPABASE_ANON_KEY);
}

/** 以真實 SupabaseClient 包裝單一 Realtime 頻道。 */
async function createRealSupabaseChannel(
  channelName: string,
  presenceKey: string,
): Promise<BottlePushRealtimeChannel> {
  const { getSupabaseClient } = await import('../supabase');
  const client: SupabaseClient | null = getSupabaseClient();
  if (!client) {
    throw new GameSyncError(
      'DISCONNECTED',
      '線上即時連線服務尚未啟用，請確認 Supabase 環境變數設定。',
    );
  }

  const channel: RealtimeChannel = client.channel(channelName, {
    config: {
      broadcast: { self: true },
      presence: { key: presenceKey },
    },
  });

  return {
    onBroadcast(handler) {
      channel.on('broadcast', { event: 'bp:event' }, (envelope: { payload?: unknown }) => {
        if (envelope?.payload && typeof envelope.payload === 'object') {
          handler(envelope.payload as RoomBroadcastMessage);
        }
      });
    },
    onPresenceSync(handler) {
      channel.on('presence', { event: 'sync' }, () => {
        handler();
      });
    },
    onPresenceLeave(handler) {
      channel.on(
        'presence',
        { event: 'leave' },
        (payload: { key?: string; leftPresences?: Array<{ id?: string }> }) => {
          const keys: string[] = [];
          if (payload?.key) keys.push(payload.key);
          for (const item of payload?.leftPresences ?? []) {
            if (item?.id && !keys.includes(item.id)) {
              keys.push(item.id);
            }
          }
          if (keys.length > 0) {
            handler(keys);
          }
        },
      );
    },
    presenceState() {
      return channel.presenceState<PresenceMeta>();
    },
    subscribe(onStatus) {
      channel.subscribe((status) => {
        onStatus(status);
      });
    },
    async track(meta) {
      await channel.track(meta);
    },
    async untrack() {
      try {
        await channel.untrack();
      } catch {
        // 離房時忽略 untrack 網路異常
      }
    },
    async sendBroadcast(message) {
      await channel.send({
        type: 'broadcast',
        event: 'bp:event',
        payload: message,
      });
    },
    async dispose() {
      try {
        await channel.untrack();
      } catch {
        // 忽略清理階段錯誤
      }
      try {
        await client.removeChannel(channel);
      } catch {
        // 忽略移除頻道錯誤
      }
    },
  };
}

/**
 * 建立推酒瓶線上即時多人 `GameSync` 實例（Supabase Realtime）。
 */
export function createSupabaseGameSync(options?: InternalSupabaseSyncOptions): GameSync {
  const rng = options?.rng ?? Math.random;
  const defaultRoomCodeLength = Math.trunc(
    clamp(
      options?.roomCodeLength ?? ROOM_CODE_DEFAULT_LENGTH,
      BOTTLE_PUSH_CONFIG.roomCodeMinLength,
      BOTTLE_PUSH_CONFIG.roomCodeMaxLength,
    ),
  );
  const roundTimeLimitMs =
    options?.roundTimeLimitMs ?? BOTTLE_PUSH_CONFIG.roundTimeLimitSec * 1000;
  const nextRoundDelayMs = options?.nextRoundDelayMs ?? DEFAULT_NEXT_ROUND_DELAY_MS;
  const joinProbeTimeoutMs = options?.joinProbeTimeoutMs ?? DEFAULT_JOIN_PROBE_TIMEOUT_MS;
  const subscribeTimeoutMs = options?.subscribeTimeoutMs ?? DEFAULT_SUBSCRIBE_TIMEOUT_MS;
  const openChannel = options?.channelFactory ?? createRealSupabaseChannel;

  // --- 房間狀態 ---
  let disposed = false;
  let sessionEpoch = 0;
  let connectionStatus: ConnectionStatus = 'disconnected';
  let channel: BottlePushRealtimeChannel | null = null;
  let currentRoomCode: string | null = null;
  let localPlayerId: string | null = null;
  let hostId: string | null = null;
  let phase: OnlineRoomPhase = 'idle';
  let players: BottlePushPlayer[] = [];
  const joinedAtMap = new Map<string, number>();

  let currentRound: RoundConfig | null = null;
  let roundLocked = false;
  let lastResolvedRoundKey: string | null = null;
  const submissions = new Map<string, PlayerSubmission>();
  let lastRoundResult: RoundResult | null = null;
  let lastMatchEndSummary: MatchEndSummary | null = null;
  let localPresenceMeta: PresenceMeta | null = null;

  // --- 房主權威計時器 ---
  let roundTimer: ReturnType<typeof globalThis.setTimeout> | null = null;
  let nextRoundTimer: ReturnType<typeof globalThis.setTimeout> | null = null;

  // --- 外部事件監聽器集合 ---
  const playerListListeners = new Set<(list: BottlePushPlayer[]) => void>();
  const roundStartListeners = new Set<(round: RoundConfig) => void>();
  const roundResultListeners = new Set<(result: RoundResult) => void>();
  const playerEliminatedListeners = new Set<(event: PlayerEliminatedEvent) => void>();
  const matchEndListeners = new Set<(summary: MatchEndSummary) => void>();
  const connectionListeners = new Set<(status: ConnectionStatus) => void>();

  function clearHostTimers(): void {
    if (roundTimer !== null) {
      globalThis.clearTimeout(roundTimer);
      roundTimer = null;
    }
    if (nextRoundTimer !== null) {
      globalThis.clearTimeout(nextRoundTimer);
      nextRoundTimer = null;
    }
  }

  function assertNotDisposed(): void {
    if (disposed) {
      throw new GameSyncError('DISPOSED', '同步連線已釋放，無法繼續操作。');
    }
  }

  function emitConnection(next: ConnectionStatus): void {
    if (disposed || connectionStatus === next) return;
    connectionStatus = next;
    for (const cb of Array.from(connectionListeners)) {
      if (disposed) break;
      if (connectionListeners.has(cb)) cb(next);
    }
  }

  function emitPlayerList(): void {
    if (disposed) return;
    const snapshot = clonePlayers(players);
    for (const cb of Array.from(playerListListeners)) {
      if (disposed) break;
      if (playerListListeners.has(cb)) cb(snapshot);
    }
  }

  function emitRoundStart(round: RoundConfig): void {
    if (disposed) return;
    const snapshot: RoundConfig = { ...round, activePlayerIds: [...round.activePlayerIds] };
    for (const cb of Array.from(roundStartListeners)) {
      if (disposed) break;
      if (roundStartListeners.has(cb)) cb(snapshot);
    }
  }

  function emitRoundResult(result: RoundResult): void {
    if (disposed) return;
    for (const cb of Array.from(roundResultListeners)) {
      if (disposed) break;
      if (roundResultListeners.has(cb)) cb(result);
    }
  }

  function emitPlayerEliminated(event: PlayerEliminatedEvent): void {
    if (disposed) return;
    for (const cb of Array.from(playerEliminatedListeners)) {
      if (disposed) break;
      if (playerEliminatedListeners.has(cb)) cb(event);
    }
  }

  function emitMatchEnd(summary: MatchEndSummary): void {
    if (disposed) return;
    for (const cb of Array.from(matchEndListeners)) {
      if (disposed) break;
      if (matchEndListeners.has(cb)) cb(summary);
    }
  }

  /** 依現有玩家配置未重複的霓虹代表色。 */
  function allocateColor(
    existing: readonly BottlePushPlayer[],
    preferredHex?: string,
  ): { color: string; colorIndex: number } {
    const used = new Set(existing.map((p) => p.color.toLowerCase()));
    if (preferredHex) {
      const idx = PLAYER_NEON_PALETTE.findIndex(
        (c) => c.hex.toLowerCase() === preferredHex.toLowerCase(),
      );
      if (idx >= 0) {
        const picked = getPlayerNeonColor(idx);
        if (!used.has(picked.hex.toLowerCase())) {
          return { color: picked.hex, colorIndex: idx };
        }
      }
    }
    for (let i = 0; i < PLAYER_NEON_PALETTE.length; i += 1) {
      const candidate = getPlayerNeonColor(i);
      if (!used.has(candidate.hex.toLowerCase())) {
        return { color: candidate.hex, colorIndex: i };
      }
    }
    const fallbackIdx = existing.length % PLAYER_NEON_PALETTE.length;
    return { color: getPlayerNeonColor(fallbackIdx).hex, colorIndex: fallbackIdx };
  }

  /** 依加入時間與 ID 決定性選出目前連線玩家中的唯一房主（確保多端無競態一致）。 */
  function electHostId(roster: readonly BottlePushPlayer[]): string | null {
    const connected = roster.filter((p) => p.isConnected);
    if (connected.length === 0) return null;
    const sorted = [...connected].sort((a, b) => {
      const ta = joinedAtMap.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const tb = joinedAtMap.get(b.id) ?? Number.MAX_SAFE_INTEGER;
      if (ta !== tb) return ta - tb;
      return a.id.localeCompare(b.id);
    });
    return sorted[0]?.id ?? null;
  }

  function applyHostFlags(): void {
    const nextHost = electHostId(players);
    hostId = nextHost;
    for (const p of players) {
      p.isHost = p.id === nextHost;
    }
  }

  function isLocalHost(): boolean {
    return Boolean(localPlayerId) && hostId === localPlayerId;
  }

  /** 收集 Presence 狀態中的所有不重複玩家中繼資料。 */
  function extractPresenceMetas(ch: BottlePushRealtimeChannel): PresenceMeta[] {
    const raw = ch.presenceState();
    const byId = new Map<string, PresenceMeta>();
    for (const entries of Object.values(raw)) {
      for (const entry of entries ?? []) {
        if (entry && typeof entry.id === 'string' && entry.id.length > 0) {
          const prev = byId.get(entry.id);
          if (!prev || entry.joinedAt < prev.joinedAt) {
            byId.set(entry.id, entry);
          }
        }
      }
    }
    return Array.from(byId.values()).sort(
      (a, b) => a.joinedAt - b.joinedAt || a.id.localeCompare(b.id),
    );
  }

  /** 房主廣播完整房間狀態快照（供新加入或重連玩家同步）。 */
  function broadcastSnapshot(targetId: string | null): void {
    if (!channel || !isLocalHost() || !hostId) return;
    const joinedObj: Record<string, number> = {};
    for (const [id, ts] of joinedAtMap.entries()) {
      joinedObj[id] = ts;
    }
    void channel.sendBroadcast({
      type: 'room:snapshot',
      targetId,
      hostId,
      phase,
      players: clonePlayers(players),
      joinedAtMap: joinedObj,
      currentRound: currentRound ? { ...currentRound, activePlayerIds: [...currentRound.activePlayerIds] } : null,
      lastRoundResult,
      lastMatchEndSummary,
    });
  }

  /** 房主開啟新回合並廣播給全房玩家。 */
  function hostBeginRound(
    roundNumber: number,
    tieBreakerAttempt: number,
    isTieBreaker: boolean,
    activePlayerIds: string[],
    preserveTargetDistance?: number,
  ): void {
    if (disposed || !channel || !isLocalHost() || !hostId) return;
    clearHostTimers();

    const baseRound = createRoundConfig(
      roundNumber,
      isTieBreaker,
      activePlayerIds,
      preserveTargetDistance,
      rng,
    );
    const now = Date.now();
    const round: RoundConfig = {
      ...baseRound,
      tieBreakerAttempt,
      timeLimitSec: Math.max(1, Math.round(roundTimeLimitMs / 1000)),
      startedAtMs: now,
      deadlineAtMs: now + roundTimeLimitMs,
    };

    for (const p of players) {
      p.hasPushed = false;
    }

    const roundKey = makeRoundKey(round);
    currentRound = round;
    roundLocked = false;
    lastResolvedRoundKey = null;
    submissions.clear();
    phase = 'pushing';

    const epoch = sessionEpoch;
    void channel.sendBroadcast({
      type: 'round:start',
      hostId,
      round,
      players: clonePlayers(players),
    });

    // 房主權威 10 秒倒數逾時結算
    roundTimer = globalThis.setTimeout(() => {
      roundTimer = null;
      if (disposed || sessionEpoch !== epoch || !isLocalHost()) return;
      if (phase === 'pushing' && !roundLocked && currentRound && makeRoundKey(currentRound) === roundKey) {
        hostResolveCurrentRound();
      }
    }, roundTimeLimitMs);
  }

  function areAllActiveSubmitted(): boolean {
    if (!currentRound) return false;
    return currentRound.activePlayerIds.every((id) => submissions.has(id));
  }

  /** 房主鎖定並結算目前回合，廣播權威結果給全房。 */
  function hostResolveCurrentRound(): void {
    if (disposed || !channel || !isLocalHost() || !currentRound || roundLocked) {
      return;
    }

    roundLocked = true;
    clearHostTimers();

    const activeRound = currentRound;
    const roundKey = makeRoundKey(activeRound);
    const now = Date.now();
    const roomCodeAtResolution = currentRoomCode ?? '';
    const epoch = sessionEpoch;

    // 未於期限內送出的參賽者補上逾時棄權
    const allSubs: PlayerSubmission[] = activeRound.activePlayerIds.map((id) => {
      const existing = submissions.get(id);
      if (existing) return existing;
      const p = players.find((item) => item.id === id);
      return {
        playerId: id,
        initialVelocity: null,
        forfeited: true,
        forfeitReason: p && !p.isConnected ? 'disconnected' : 'timeout',
        submittedAtMs: now,
      };
    });

    const result = evaluateRoundOutcome(activeRound, allSubs, players);
    lastRoundResult = result;
    phase = 'resolving_wait';

    let eliminatedEvent: PlayerEliminatedEvent | null = null;
    if (result.eliminatedPlayerId && result.eliminationReason) {
      const loser = players.find((p) => p.id === result.eliminatedPlayerId);
      const loserRes = result.results.find((r) => r.playerId === result.eliminatedPlayerId);
      if (loser) {
        loser.isAlive = false;
        loser.eliminatedRound = activeRound.roundNumber;
        eliminatedEvent = {
          playerId: loser.id,
          nickname: loser.nickname,
          color: loser.color,
          roundNumber: activeRound.roundNumber,
          reason: result.eliminationReason,
          distanceToTarget: loserRes?.distanceToTarget ?? Number.POSITIVE_INFINITY,
          remainingAliveCount: result.remainingAliveIds.length,
        };
      }
    }

    void channel.sendBroadcast({
      type: 'round:result',
      roundKey,
      result,
      players: clonePlayers(players),
      eliminatedEvent,
    });

    // 等待全房完成同步滑行回放與「喝！」懲罰展示後，推進下一階段
    nextRoundTimer = globalThis.setTimeout(() => {
      nextRoundTimer = null;
      if (disposed || sessionEpoch !== epoch || !isLocalHost() || !channel) return;

      if (result.isTieBreakerNext && result.tiedPlayerIds.length >= 2) {
        hostBeginRound(
          activeRound.roundNumber,
          activeRound.tieBreakerAttempt + 1,
          true,
          [...result.tiedPlayerIds],
          activeRound.targetDistance,
        );
        return;
      }

      const aliveIds = players.filter((p) => p.isAlive).map((p) => p.id);
      if (result.championPlayerId || aliveIds.length <= 1) {
        const soleSurvivorId = result.championPlayerId ?? aliveIds[0] ?? null;
        if (soleSurvivorId) {
          const champ = players.find((p) => p.id === soleSurvivorId);
          const summary: MatchEndSummary = {
            roomCode: roomCodeAtResolution,
            championPlayerId: soleSurvivorId,
            championNickname: champ?.nickname ?? soleSurvivorId,
            totalRounds: activeRound.roundNumber,
            standings: buildMatchStandings(players, soleSurvivorId),
          };
          lastMatchEndSummary = summary;
          phase = 'champion';
          currentRound = null;
          void channel.sendBroadcast({
            type: 'match:end',
            summary,
            players: clonePlayers(players),
          });
        }
        return;
      }

      hostBeginRound(activeRound.roundNumber + 1, 0, false, aliveIds);
    }, nextRoundDelayMs);
  }

  /** 處理來自頻道的廣播訊息。 */
  function handleBroadcast(msg: RoomBroadcastMessage, epoch: number): void {
    if (disposed || sessionEpoch !== epoch) return;

    switch (msg.type) {
      case 'room:probe': {
        if (isLocalHost()) {
          broadcastSnapshot(msg.requesterId);
        }
        break;
      }

      case 'room:sync_request': {
        if (isLocalHost()) {
          broadcastSnapshot(msg.requesterId);
        }
        break;
      }

      case 'room:join_announce': {
        if (phase !== 'waiting') return;
        joinedAtMap.set(msg.player.id, msg.joinedAt);
        if (!players.some((p) => p.id === msg.player.id)) {
          players = [...players, { ...msg.player }];
        }
        applyHostFlags();
        emitPlayerList();
        if (isLocalHost() && channel && hostId) {
          void channel.sendBroadcast({
            type: 'players:update',
            hostId,
            players: clonePlayers(players),
          });
        }
        break;
      }

      case 'room:snapshot': {
        if (msg.targetId && msg.targetId !== localPlayerId) return;
        for (const [id, ts] of Object.entries(msg.joinedAtMap)) {
          joinedAtMap.set(id, ts);
        }
        hostId = msg.hostId;
        players = clonePlayers(msg.players);
        phase = msg.phase;
        currentRound = msg.currentRound
          ? { ...msg.currentRound, activePlayerIds: [...msg.currentRound.activePlayerIds] }
          : null;
        lastRoundResult = msg.lastRoundResult;
        lastMatchEndSummary = msg.lastMatchEndSummary;
        emitPlayerList();
        if (phase === 'pushing' && currentRound) {
          emitRoundStart(currentRound);
        } else if (phase === 'resolving_wait' && lastRoundResult) {
          emitRoundResult(lastRoundResult);
        } else if (phase === 'champion' && lastMatchEndSummary) {
          emitMatchEnd(lastMatchEndSummary);
        }
        break;
      }

      case 'players:update': {
        hostId = msg.hostId;
        players = clonePlayers(msg.players);
        emitPlayerList();
        break;
      }

      case 'round:start': {
        hostId = msg.hostId;
        players = clonePlayers(msg.players);
        currentRound = {
          ...msg.round,
          activePlayerIds: [...msg.round.activePlayerIds],
        };
        roundLocked = false;
        lastResolvedRoundKey = null;
        lastRoundResult = null;
        lastMatchEndSummary = null;
        phase = 'pushing';
        if (!isLocalHost()) {
          submissions.clear();
        }
        emitPlayerList();
        emitRoundStart(currentRound);
        break;
      }

      case 'round:push': {
        if (!isLocalHost() || phase !== 'pushing' || !currentRound || roundLocked) return;
        if (makeRoundKey(currentRound) !== msg.roundKey) return;
        if (!currentRound.activePlayerIds.includes(msg.playerId)) return;
        if (submissions.has(msg.playerId)) return;
        if (!Number.isFinite(msg.initialVelocity) || msg.initialVelocity <= 0) return;

        const clampedVel = clamp(
          msg.initialVelocity,
          BOTTLE_PUSH_CONFIG.minInitialVelocity,
          BOTTLE_PUSH_CONFIG.maxInitialVelocity,
        );
        submissions.set(msg.playerId, {
          playerId: msg.playerId,
          initialVelocity: clampedVel,
          forfeited: false,
          submittedAtMs: Date.now(),
        });

        const target = players.find((p) => p.id === msg.playerId);
        if (target) {
          target.hasPushed = true;
        }
        if (channel && hostId) {
          void channel.sendBroadcast({
            type: 'players:update',
            hostId,
            players: clonePlayers(players),
          });
        }
        if (areAllActiveSubmitted()) {
          hostResolveCurrentRound();
        }
        break;
      }

      case 'round:result': {
        if (lastResolvedRoundKey === msg.roundKey) return;
        lastResolvedRoundKey = msg.roundKey;
        roundLocked = true;
        phase = 'resolving_wait';
        lastRoundResult = msg.result;
        players = clonePlayers(msg.players);

        emitRoundResult(msg.result);
        emitPlayerList();
        if (msg.eliminatedEvent) {
          emitPlayerEliminated(msg.eliminatedEvent);
        }
        break;
      }

      case 'match:end': {
        phase = 'champion';
        currentRound = null;
        lastMatchEndSummary = msg.summary;
        players = clonePlayers(msg.players);
        emitPlayerList();
        emitMatchEnd(msg.summary);
        break;
      }
    }
  }

  /** 處理 Presence 名單同步（等待室自動新增／移除並選主；比賽中更新連線狀態）。 */
  function handlePresenceSync(ch: BottlePushRealtimeChannel, epoch: number): void {
    if (disposed || sessionEpoch !== epoch || channel !== ch) return;

    const metas = extractPresenceMetas(ch);
    const presentIds = new Set(metas.map((m) => m.id));

    for (const m of metas) {
      if (!joinedAtMap.has(m.id)) {
        joinedAtMap.set(m.id, m.joinedAt);
      }
    }

    if (phase === 'waiting') {
      // 依 Presence 同步等待室名單（保留本機玩家避免首次 sync 尚未回顯時閃空）
      const nextRoster: BottlePushPlayer[] = [];
      for (const m of metas) {
        const existing = players.find((p) => p.id === m.id);
        nextRoster.push(
          existing
            ? { ...existing, isConnected: true }
            : {
                id: m.id,
                nickname: m.nickname,
                color: m.color,
                colorIndex: m.colorIndex,
                isHost: false,
                isAlive: true,
                isConnected: true,
                hasPushed: false,
                eliminatedRound: null,
              },
        );
      }
      if (localPlayerId && !presentIds.has(localPlayerId)) {
        const selfExisting = players.find((p) => p.id === localPlayerId);
        if (selfExisting) {
          nextRoster.push({ ...selfExisting, isConnected: true });
        }
      }
      players = nextRoster;
      applyHostFlags();
      emitPlayerList();
      return;
    }

    // 比賽進行中或冠軍階段：標記連線狀態，不刪除歷史玩家以保留排行榜
    let changed = false;
    for (const p of players) {
      const online = presentIds.has(p.id) || p.id === localPlayerId;
      if (p.isConnected !== online) {
        p.isConnected = online;
        changed = true;
      }
    }

    const prevHost = hostId;
    applyHostFlags();
    if (changed || prevHost !== hostId) {
      emitPlayerList();
    }

    // 若原房主於推瓶階段離線，新房主立即接手剩餘倒數計時器
    if (prevHost !== hostId && isLocalHost() && phase === 'pushing' && currentRound && !roundLocked) {
      const remainingMs = Math.max(
        150,
        (currentRound.deadlineAtMs ?? Date.now() + 1000) - Date.now(),
      );
      clearHostTimers();
      const roundKey = makeRoundKey(currentRound);
      roundTimer = globalThis.setTimeout(() => {
        roundTimer = null;
        if (disposed || sessionEpoch !== epoch || !isLocalHost()) return;
        if (phase === 'pushing' && !roundLocked && currentRound && makeRoundKey(currentRound) === roundKey) {
          hostResolveCurrentRound();
        }
      }, remainingMs);
    }
  }

  /** 處理玩家中途斷線事件（回合中未推瓶者視同棄權）。 */
  function handlePresenceLeave(leftKeys: string[], epoch: number): void {
    if (disposed || sessionEpoch !== epoch) return;

    if (phase === 'waiting') {
      players = players.filter((p) => !leftKeys.includes(p.id));
      applyHostFlags();
      emitPlayerList();
      return;
    }

    let changed = false;
    for (const id of leftKeys) {
      const target = players.find((p) => p.id === id);
      if (target && target.isConnected) {
        target.isConnected = false;
        changed = true;
      }
      if (
        isLocalHost() &&
        phase === 'pushing' &&
        !roundLocked &&
        currentRound &&
        currentRound.activePlayerIds.includes(id) &&
        !submissions.has(id)
      ) {
        submissions.set(id, {
          playerId: id,
          initialVelocity: null,
          forfeited: true,
          forfeitReason: 'disconnected',
          submittedAtMs: Date.now(),
        });
      }
    }

    const prevHost = hostId;
    applyHostFlags();
    if (changed || prevHost !== hostId) {
      emitPlayerList();
    }

    if (isLocalHost() && phase === 'pushing' && !roundLocked && currentRound && areAllActiveSubmitted()) {
      hostResolveCurrentRound();
    }
  }

  /** 訂閱並等待頻道進入 SUBSCRIBED 狀態。 */
  function subscribeChannel(ch: BottlePushRealtimeChannel): Promise<void> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const timer = globalThis.setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new GameSyncError('DISCONNECTED', '連線至即時伺服器逾時，請檢查網路後重試。'));
      }, subscribeTimeoutMs);

      ch.subscribe((status) => {
        if (settled) {
          if (status === 'CLOSED' || status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
            emitConnection('disconnected');
          } else if (status === 'SUBSCRIBED') {
            emitConnection('connected');
          }
          return;
        }
        if (status === 'SUBSCRIBED') {
          settled = true;
          globalThis.clearTimeout(timer);
          resolve();
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          settled = true;
          globalThis.clearTimeout(timer);
          reject(new GameSyncError('DISCONNECTED', '無法連線至即時遊戲頻道，請稍後再試。'));
        }
      });
    });
  }

  /** 清理目前房間與頻道資源（保留外部事件訂閱者）。 */
  async function teardownCurrentRoom(): Promise<void> {
    sessionEpoch += 1;
    clearHostTimers();
    const prevChannel = channel;
    channel = null;
    currentRoomCode = null;
    localPlayerId = null;
    hostId = null;
    phase = 'idle';
    players = [];
    joinedAtMap.clear();
    currentRound = null;
    roundLocked = false;
    lastResolvedRoundKey = null;
    submissions.clear();
    lastRoundResult = null;
    lastMatchEndSummary = null;
    localPresenceMeta = null;

    if (prevChannel) {
      await prevChannel.dispose();
    }
  }

  const sync: GameSync = {
    async createRoom(createOptions?: CreateRoomOptions): Promise<RoomSessionInfo> {
      assertNotDisposed();
      if (currentRoomCode) {
        await teardownCurrentRoom();
      } else {
        sessionEpoch += 1;
      }

      const epoch = sessionEpoch;
      const code = generateRoomCode(defaultRoomCodeLength, rng);
      const newLocalId = options?.playerId ?? createPlayerId();
      const joinedAt = Date.now();
      const allocated = allocateColor([], createOptions?.preferredColor);

      const localPlayer: BottlePushPlayer = {
        id: newLocalId,
        nickname: sanitizeNickname(createOptions?.nickname, DEFAULT_LOCAL_NICKNAME),
        color: allocated.color,
        colorIndex: allocated.colorIndex,
        isHost: true,
        isAlive: true,
        isConnected: true,
        hasPushed: false,
        eliminatedRound: null,
      };

      const meta: PresenceMeta = {
        id: newLocalId,
        nickname: localPlayer.nickname,
        color: localPlayer.color,
        colorIndex: localPlayer.colorIndex,
        joinedAt,
      };

      emitConnection('connecting');
      const ch = await openChannel(`bottle-push:room:${code}`, newLocalId);
      if (disposed || sessionEpoch !== epoch) {
        await ch.dispose();
        throw new GameSyncError('DISPOSED', '建立房間已取消。');
      }

      currentRoomCode = code;
      localPlayerId = newLocalId;
      hostId = newLocalId;
      phase = 'waiting';
      players = [localPlayer];
      joinedAtMap.clear();
      joinedAtMap.set(newLocalId, joinedAt);
      localPresenceMeta = meta;
      channel = ch;

      ch.onBroadcast((msg) => handleBroadcast(msg, epoch));
      ch.onPresenceSync(() => handlePresenceSync(ch, epoch));
      ch.onPresenceLeave((keys) => handlePresenceLeave(keys, epoch));

      try {
        await subscribeChannel(ch);
        await ch.track(meta);
      } catch (err) {
        await teardownCurrentRoom();
        emitConnection('disconnected');
        throw err;
      }

      if (disposed || sessionEpoch !== epoch) {
        return {
          roomCode: code,
          localPlayerId: newLocalId,
          isHost: true,
          players: [localPlayer],
          mode: 'online',
        };
      }

      const snapshot: RoomSessionInfo = {
        roomCode: code,
        localPlayerId: newLocalId,
        isHost: true,
        players: clonePlayers(players),
        mode: 'online',
      };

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
      const newLocalId = options?.playerId ?? createPlayerId();
      const joinedAt = Date.now();

      // 先對目標房間開立臨時頻道探測是否真實存在且可加入，失敗時不破壞既有房間
      const probeChannel = await openChannel(`bottle-push:room:${code}`, newLocalId);

      type ProbeOutcome =
        | {
            ok: true;
            hostId: string;
            roster: BottlePushPlayer[];
            joinedAtObj: Record<string, number>;
          }
        | { ok: false; error: GameSyncError };

      let resolvedSnapshot: Extract<RoomBroadcastMessage, { type: 'room:snapshot' }> | null = null;
      let probeResolve: ((outcome: ProbeOutcome) => void) | null = null;

      const tryCompleteFromPresence = () => {
        if (!probeResolve) return;
        const metas = extractPresenceMetas(probeChannel).filter((m) => m.id !== newLocalId);
        if (metas.length === 0) return;
        const roster: BottlePushPlayer[] = metas.map((m, idx) => ({
          id: m.id,
          nickname: m.nickname,
          color: m.color,
          colorIndex: m.colorIndex,
          isHost: idx === 0,
          isAlive: true,
          isConnected: true,
          hasPushed: false,
          eliminatedRound: null,
        }));
        const joinedAtObj: Record<string, number> = {};
        for (const m of metas) {
          joinedAtObj[m.id] = m.joinedAt;
        }
        const done = probeResolve;
        probeResolve = null;
        done({
          ok: true,
          hostId: roster[0]?.id ?? newLocalId,
          roster,
          joinedAtObj,
        });
      };

      const bufferedMessages: RoomBroadcastMessage[] = [];
      let attachedEpoch: number | null = null;

      probeChannel.onBroadcast((msg) => {
        if (attachedEpoch !== null) {
          handleBroadcast(msg, attachedEpoch);
          return;
        }
        if (msg.type === 'room:snapshot' && (!msg.targetId || msg.targetId === newLocalId)) {
          resolvedSnapshot = msg;
          if (probeResolve) {
            const done = probeResolve;
            probeResolve = null;
            if (msg.phase !== 'waiting') {
              done({
                ok: false,
                error: new GameSyncError('ROOM_ALREADY_STARTED', '該房間遊戲已開始，無法中途加入。'),
              });
              return;
            }
            if (msg.players.length >= BOTTLE_PUSH_CONFIG.maxPlayers) {
              done({
                ok: false,
                error: new GameSyncError('ROOM_FULL', '該房間人數已滿（上限 8 人）。'),
              });
              return;
            }
            done({
              ok: true,
              hostId: msg.hostId,
              roster: clonePlayers(msg.players),
              joinedAtObj: msg.joinedAtMap,
            });
          }
          return;
        }
        bufferedMessages.push(msg);
      });

      probeChannel.onPresenceSync(() => {
        if (attachedEpoch !== null) {
          handlePresenceSync(probeChannel, attachedEpoch);
        }
      });

      probeChannel.onPresenceLeave((keys) => {
        if (attachedEpoch !== null) {
          handlePresenceLeave(keys, attachedEpoch);
        }
      });

      try {
        await subscribeChannel(probeChannel);
      } catch (err) {
        await probeChannel.dispose();
        throw err;
      }

      const probeResult = await new Promise<ProbeOutcome>((resolve) => {
        probeResolve = resolve;
        void probeChannel.sendBroadcast({ type: 'room:probe', requesterId: newLocalId });

        globalThis.setTimeout(() => {
          if (!probeResolve) return;
          // 若房主快照未到達，退而檢查 Presence 是否有其他連線成員
          tryCompleteFromPresence();
          if (probeResolve) {
            const done = probeResolve;
            probeResolve = null;
            done({
              ok: false,
              error: new GameSyncError(
                'ROOM_NOT_FOUND',
                `找不到房間代碼 ${code}，請確認代碼是否正確或房主是否已在等待室。`,
              ),
            });
          }
        }, joinProbeTimeoutMs);
      });

      if (!probeResult.ok) {
        await probeChannel.dispose();
        throw probeResult.error;
      }

      if (probeResult.roster.length >= BOTTLE_PUSH_CONFIG.maxPlayers) {
        await probeChannel.dispose();
        throw new GameSyncError('ROOM_FULL', '該房間人數已滿（上限 8 人）。');
      }

      // 確認可加入後，再安全釋放舊房間
      if (currentRoomCode) {
        await teardownCurrentRoom();
      } else {
        sessionEpoch += 1;
      }

      const epoch = sessionEpoch;
      attachedEpoch = epoch;
      const allocated = allocateColor(probeResult.roster, joinOptions?.preferredColor);
      const localPlayer: BottlePushPlayer = {
        id: newLocalId,
        nickname: sanitizeNickname(joinOptions?.nickname, DEFAULT_LOCAL_NICKNAME),
        color: allocated.color,
        colorIndex: allocated.colorIndex,
        isHost: false,
        isAlive: true,
        isConnected: true,
        hasPushed: false,
        eliminatedRound: null,
      };
      const meta: PresenceMeta = {
        id: newLocalId,
        nickname: localPlayer.nickname,
        color: localPlayer.color,
        colorIndex: localPlayer.colorIndex,
        joinedAt,
      };

      currentRoomCode = code;
      localPlayerId = newLocalId;
      hostId = probeResult.hostId;
      phase = 'waiting';
      joinedAtMap.clear();
      for (const [id, ts] of Object.entries(probeResult.joinedAtObj)) {
        joinedAtMap.set(id, ts);
      }
      joinedAtMap.set(newLocalId, joinedAt);
      players = [...probeResult.roster, localPlayer];
      applyHostFlags();
      localPresenceMeta = meta;
      channel = probeChannel;

      await probeChannel.track(meta);
      await probeChannel.sendBroadcast({
        type: 'room:join_announce',
        player: { ...localPlayer },
        joinedAt,
      });

      // 補處理探測期間抵達的後續事件（若有）
      if (!resolvedSnapshot) {
        for (const msg of bufferedMessages) {
          handleBroadcast(msg, epoch);
        }
      }

      const snapshot: RoomSessionInfo = {
        roomCode: code,
        localPlayerId: newLocalId,
        isHost: isLocalHost(),
        players: clonePlayers(players),
        mode: 'online',
      };

      emitConnection('connected');
      if (!disposed && sessionEpoch === epoch) {
        emitPlayerList();
      }
      return snapshot;
    },

    onPlayerList(cb: (list: BottlePushPlayer[]) => void): Unsubscribe {
      if (disposed) return () => {};
      playerListListeners.add(cb);
      return () => {
        playerListListeners.delete(cb);
      };
    },

    async startGame(): Promise<void> {
      assertNotDisposed();
      if (!currentRoomCode || !localPlayerId || !channel) {
        throw new GameSyncError('NOT_IN_ROOM', '尚未加入任何房間。');
      }
      if (connectionStatus !== 'connected') {
        throw new GameSyncError('DISCONNECTED', '目前連線中斷，請先重新連線。');
      }
      if (!isLocalHost()) {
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

      players = connectedPlayers.map((p) => ({
        ...p,
        isAlive: true,
        hasPushed: false,
        eliminatedRound: null,
      }));
      applyHostFlags();
      hostBeginRound(
        1,
        0,
        false,
        players.map((p) => p.id),
      );
    },

    async submitPush(initialVelocity: number): Promise<void> {
      assertNotDisposed();
      if (!currentRoomCode || !localPlayerId || !channel) {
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
      const localPlayer = players.find((p) => p.id === localPlayerId);
      if (localPlayer?.hasPushed || submissions.has(localPlayerId)) {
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

      if (localPlayer) {
        localPlayer.hasPushed = true;
      }

      await channel.sendBroadcast({
        type: 'round:push',
        roundKey: makeRoundKey(currentRound),
        playerId: localPlayerId,
        initialVelocity: clampedVelocity,
      });
    },

    onRoundResult(cb: (result: RoundResult) => void): Unsubscribe {
      if (disposed) return () => {};
      roundResultListeners.add(cb);
      return () => {
        roundResultListeners.delete(cb);
      };
    },

    onPlayerEliminated(cb: (event: PlayerEliminatedEvent) => void): Unsubscribe {
      if (disposed) return () => {};
      playerEliminatedListeners.add(cb);
      return () => {
        playerEliminatedListeners.delete(cb);
      };
    },

    onRoundStart(cb: (round: RoundConfig) => void): Unsubscribe {
      if (disposed) return () => {};
      roundStartListeners.add(cb);
      return () => {
        roundStartListeners.delete(cb);
      };
    },

    onMatchEnd(cb: (summary: MatchEndSummary) => void): Unsubscribe {
      if (disposed) return () => {};
      matchEndListeners.add(cb);
      return () => {
        matchEndListeners.delete(cb);
      };
    },

    onConnectionChange(cb: (status: ConnectionStatus) => void): Unsubscribe {
      if (disposed) return () => {};
      connectionListeners.add(cb);
      return () => {
        connectionListeners.delete(cb);
      };
    },

    async playAgain(): Promise<void> {
      assertNotDisposed();
      if (!currentRoomCode || !localPlayerId || !channel) {
        throw new GameSyncError('NOT_IN_ROOM', '尚未加入任何房間。');
      }
      if (connectionStatus !== 'connected') {
        throw new GameSyncError('DISCONNECTED', '目前連線中斷，請先重新連線。');
      }
      if (!isLocalHost()) {
        throw new GameSyncError('NOT_HOST', '只有房主可以發起再來一局。');
      }
      if (phase !== 'champion') {
        throw new GameSyncError('ROUND_NOT_ACTIVE', '請等待本場比賽產生冠軍後再重新開局。');
      }

      const remainingConnected = players.filter((p) => p.isConnected);
      if (remainingConnected.length < BOTTLE_PUSH_CONFIG.minPlayers) {
        throw new GameSyncError(
          'INSUFFICIENT_PLAYERS',
          `連線玩家不足 ${BOTTLE_PUSH_CONFIG.minPlayers} 人，無法開始新的一局。`,
        );
      }

      players = remainingConnected.map((p) => ({
        ...p,
        isAlive: true,
        hasPushed: false,
        eliminatedRound: null,
      }));
      applyHostFlags();
      hostBeginRound(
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
      await teardownCurrentRoom();
      const epoch = sessionEpoch;
      emitConnection('disconnected');
      if (!disposed && sessionEpoch === epoch) {
        emitPlayerList();
      }
    },

    async reconnect(): Promise<void> {
      assertNotDisposed();
      if (!currentRoomCode || !localPlayerId || !channel) {
        throw new GameSyncError('NOT_IN_ROOM', '沒有可重新連線的房間。');
      }
      emitConnection('reconnecting');
      if (localPresenceMeta) {
        await channel.track(localPresenceMeta);
      }
      emitConnection('connected');
      await channel.sendBroadcast({
        type: 'room:sync_request',
        requesterId: localPlayerId,
      });
    },

    dispose(): void {
      if (disposed) return;
      disposed = true;
      sessionEpoch += 1;
      clearHostTimers();
      const ch = channel;
      channel = null;
      if (ch) {
        void ch.dispose();
      }
      playerListListeners.clear();
      roundStartListeners.clear();
      roundResultListeners.clear();
      playerEliminatedListeners.clear();
      matchEndListeners.clear();
      connectionListeners.clear();
    },
  };

  return sync;
}
