/**
 * 推酒瓶線上多人同步層（SupabaseGameSync）多端對戰單元測試。
 *
 * 透過記憶體模擬的 Realtime Broadcast + Presence 匯流排，
 * 完整驗證 2～3 位線上玩家從建房、加入、同步推瓶、平手加賽、
 * 斷線自動移交房主與棄權、冠軍結算到同房間再來一局的完整協定。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOTTLE_PUSH_CONFIG, BOTTLE_START_POS } from './config';
import { GameSyncError } from './gameSync';
import { createSupabaseGameSync } from './supabaseGameSync';
import type { BottlePushRealtimeChannel } from './supabaseGameSync';
import type {
  BottlePushPlayer,
  MatchEndSummary,
  PlayerEliminatedEvent,
  RoundConfig,
  RoundResult,
} from './types';

type BroadcastFn = Parameters<BottlePushRealtimeChannel['onBroadcast']>[0];
type BroadcastMsg = Parameters<BroadcastFn>[0];
type PresenceMeta = Parameters<BottlePushRealtimeChannel['track']>[0];

/** 模擬 Supabase Realtime 頻道的記憶體匯流排（跨多個 client 廣播與同步 Presence）。 */
function createInMemoryRealtimeHub() {
  interface ClientEndpoint {
    readonly presenceKey: string;
    broadcastHandler: BroadcastFn | null;
    presenceSyncHandler: (() => void) | null;
    presenceLeaveHandler: ((keys: string[]) => void) | null;
    trackedMeta: PresenceMeta | null;
  }

  const rooms = new Map<string, Set<ClientEndpoint>>();

  function getRoom(name: string): Set<ClientEndpoint> {
    let set = rooms.get(name);
    if (!set) {
      set = new Set();
      rooms.set(name, set);
    }
    return set;
  }

  function buildPresenceState(room: Set<ClientEndpoint>): Record<string, PresenceMeta[]> {
    const state: Record<string, PresenceMeta[]> = {};
    for (const ep of room) {
      if (ep.trackedMeta) {
        state[ep.presenceKey] = [ep.trackedMeta];
      }
    }
    return state;
  }

  function notifyPresenceSync(room: Set<ClientEndpoint>): void {
    for (const ep of Array.from(room)) {
      ep.presenceSyncHandler?.();
    }
  }

  const channelFactory = async (
    channelName: string,
    presenceKey: string,
  ): Promise<BottlePushRealtimeChannel> => {
    const room = getRoom(channelName);
    const endpoint: ClientEndpoint = {
      presenceKey,
      broadcastHandler: null,
      presenceSyncHandler: null,
      presenceLeaveHandler: null,
      trackedMeta: null,
    };
    room.add(endpoint);

    return {
      onBroadcast(handler) {
        endpoint.broadcastHandler = handler;
      },
      onPresenceSync(handler) {
        endpoint.presenceSyncHandler = handler;
      },
      onPresenceLeave(handler) {
        endpoint.presenceLeaveHandler = handler;
      },
      presenceState() {
        return buildPresenceState(room);
      },
      subscribe(onStatus) {
        onStatus('SUBSCRIBED');
      },
      async track(meta) {
        endpoint.trackedMeta = meta;
        notifyPresenceSync(room);
      },
      async untrack() {
        const had = endpoint.trackedMeta !== null;
        endpoint.trackedMeta = null;
        if (had) {
          for (const ep of Array.from(room)) {
            if (ep !== endpoint) {
              ep.presenceLeaveHandler?.([presenceKey]);
            }
          }
          notifyPresenceSync(room);
        }
      },
      async sendBroadcast(message: BroadcastMsg) {
        for (const ep of Array.from(room)) {
          ep.broadcastHandler?.(message);
        }
      },
      async dispose() {
        const had = endpoint.trackedMeta !== null;
        endpoint.trackedMeta = null;
        room.delete(endpoint);
        if (had) {
          for (const ep of Array.from(room)) {
            ep.presenceLeaveHandler?.([presenceKey]);
          }
          notifyPresenceSync(room);
        }
      },
    };
  };

  return { channelFactory };
}

/** 依預期停點與摩擦係數反推所需推瓶初速度。 */
function velocityForStop(stopPos: number, friction: number): number {
  return Math.sqrt(2 * friction * Math.max(0.01, stopPos - BOTTLE_START_POS));
}

describe('createSupabaseGameSync — 線上多人即時同步協定', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-26T15:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('房主建立房間、好友以房號加入、雙端同步名單並完成整局與同房間再來一局', async () => {
    const hub = createInMemoryRealtimeHub();
    const hostSync = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'host-1',
      rng: () => 0.5,
      nextRoundDelayMs: 500,
      joinProbeTimeoutMs: 200,
    });
    const guestSync = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'guest-2',
      rng: () => 0.5,
      nextRoundDelayMs: 500,
      joinProbeTimeoutMs: 200,
    });

    const hostRounds: RoundConfig[] = [];
    const guestRounds: RoundConfig[] = [];
    const hostResults: RoundResult[] = [];
    const guestResults: RoundResult[] = [];
    const guestElims: PlayerEliminatedEvent[] = [];
    const hostMatches: MatchEndSummary[] = [];
    const guestMatches: MatchEndSummary[] = [];

    hostSync.onRoundStart((r) => hostRounds.push(r));
    guestSync.onRoundStart((r) => guestRounds.push(r));
    hostSync.onRoundResult((r) => hostResults.push(r));
    guestSync.onRoundResult((r) => guestResults.push(r));
    guestSync.onPlayerEliminated((e) => guestElims.push(e));
    hostSync.onMatchEnd((m) => hostMatches.push(m));
    guestSync.onMatchEnd((m) => guestMatches.push(m));

    // 1. 房主建房（單人無法開局）
    const hostSession = await hostSync.createRoom({ nickname: '房主小豪' });
    expect(hostSession.mode).toBe('online');
    expect(hostSession.isHost).toBe(true);
    expect(hostSession.players).toHaveLength(1);
    await expect(hostSync.startGame()).rejects.toMatchObject({ code: 'INSUFFICIENT_PLAYERS' });

    // 2. 好友輸入房號加入
    vi.advanceTimersByTime(100);
    const guestSession = await guestSync.joinRoom(hostSession.roomCode, { nickname: '好友阿明' });
    expect(guestSession.roomCode).toBe(hostSession.roomCode);
    expect(guestSession.isHost).toBe(false);
    expect(guestSession.players).toHaveLength(2);
    expect(guestSession.players[0]?.color).not.toBe(guestSession.players[1]?.color);

    // 非房主不可開局
    await expect(guestSync.startGame()).rejects.toMatchObject({ code: 'NOT_HOST' });

    // 3. 房主開局：雙端收到相同回合設定且使用調高後的摩擦係數（1.65）
    await hostSync.startGame();
    expect(hostRounds).toHaveLength(1);
    expect(guestRounds).toHaveLength(1);
    const r1 = hostRounds[0]!;
    expect(r1.friction).toBeCloseTo(BOTTLE_PUSH_CONFIG.baseFriction, 8);
    expect(guestRounds[0]?.friction).toBe(r1.friction);

    // 4. 雙端同步推瓶（房主精準命中杯墊，好友推太遠滑出碎杯）
    const perfectV0 = velocityForStop(r1.targetDistance, r1.friction);
    await hostSync.submitPush(perfectV0);
    await guestSync.submitPush(BOTTLE_PUSH_CONFIG.maxInitialVelocity);

    expect(hostResults).toHaveLength(1);
    expect(guestResults).toHaveLength(1);
    expect(hostResults[0]?.eliminatedPlayerId).toBe('guest-2');
    expect(guestResults[0]?.eliminatedPlayerId).toBe('guest-2');
    expect(guestElims).toHaveLength(1);
    expect(guestElims[0]?.reason).toBe('fell_off');

    // 5. 等待結算視窗結束後雙端同步進入冠軍畫面
    vi.advanceTimersByTime(600);
    expect(hostMatches).toHaveLength(1);
    expect(guestMatches).toHaveLength(1);
    expect(hostMatches[0]?.championPlayerId).toBe('host-1');
    expect(guestMatches[0]?.championPlayerId).toBe('host-1');

    // 6. 房主發起同房間再來一局
    await hostSync.playAgain();
    expect(hostRounds).toHaveLength(2);
    expect(guestRounds).toHaveLength(2);
    expect(hostRounds[1]?.roundNumber).toBe(1);

    hostSync.dispose();
    guestSync.dispose();
  });

  it('加入不存在的房間或已開局房間時回傳明確錯誤碼', async () => {
    const hub = createInMemoryRealtimeHub();
    const hostSync = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'host-a',
      joinProbeTimeoutMs: 120,
    });
    const guestSync = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'guest-b',
      joinProbeTimeoutMs: 120,
    });
    const lateSync = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'late-c',
      joinProbeTimeoutMs: 120,
    });

    // 查無房間
    const missingPromise = lateSync.joinRoom('ZZZZ');
    const rejectionExpect = expect(missingPromise).rejects.toThrow(GameSyncError);
    await vi.advanceTimersByTimeAsync(200);
    await rejectionExpect;

    // 已開局房間拒絕中途加入
    const room = await hostSync.createRoom({ nickname: 'A' });
    vi.advanceTimersByTime(50);
    await guestSync.joinRoom(room.roomCode, { nickname: 'B' });
    await hostSync.startGame();

    await expect(lateSync.joinRoom(room.roomCode, { nickname: 'C' })).rejects.toMatchObject({
      code: 'ROOM_ALREADY_STARTED',
    });

    hostSync.dispose();
    guestSync.dispose();
    lateSync.dispose();
  });

  it('等待室房主離線自動移交房主，且回合中斷線視同棄權不卡局', async () => {
    const hub = createInMemoryRealtimeHub();
    const p1 = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'p1',
      rng: () => 0.5,
      joinProbeTimeoutMs: 120,
      nextRoundDelayMs: 400,
    });
    const p2 = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'p2',
      rng: () => 0.5,
      joinProbeTimeoutMs: 120,
      nextRoundDelayMs: 400,
    });
    const p3 = createSupabaseGameSync({
      channelFactory: hub.channelFactory,
      playerId: 'p3',
      rng: () => 0.5,
      joinProbeTimeoutMs: 120,
      nextRoundDelayMs: 400,
    });

    let latestP2Roster: BottlePushPlayer[] = [];
    p2.onPlayerList((list) => {
      latestP2Roster = list;
    });

    const session = await p1.createRoom({ nickname: '一號房主' });
    vi.advanceTimersByTime(50);
    await p2.joinRoom(session.roomCode, { nickname: '二號玩家' });
    vi.advanceTimersByTime(50);
    await p3.joinRoom(session.roomCode, { nickname: '三號玩家' });

    // 原房主 p1 在等待室離開 → 自動移除並由 p2 接任房主
    await p1.leaveRoom();
    expect(latestP2Roster).toHaveLength(2);
    expect(latestP2Roster.find((p) => p.id === 'p2')?.isHost).toBe(true);

    // 新房主 p2 開始遊戲
    const results: RoundResult[] = [];
    p2.onRoundResult((r) => results.push(r));
    let activeRound: RoundConfig | null = null;
    p2.onRoundStart((r) => {
      activeRound = r;
    });

    await p2.startGame();
    expect(activeRound).not.toBeNull();

    // p2 送出推瓶後，p3 在回合中斷線 → 自動判定 p3 棄權並立即結算不卡局
    await p2.submitPush(1.1);
    await p3.leaveRoom();

    expect(results).toHaveLength(1);
    expect(results[0]?.eliminatedPlayerId).toBe('p3');
    expect(results[0]?.eliminationReason).toBe('forfeit');

    p1.dispose();
    p2.dispose();
    p3.dispose();
  });
});
