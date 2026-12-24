/**
 * 3D 吹牛骰子 Playwright 測試專用的 Supabase 離線模擬器。
 *
 * 使用 `page.addInitScript` 預植合法形狀的 Supabase Auth session，
 * 透過 `page.route` 攔截 Auth / PostgREST / RPC，
 * 並以 `page.routeWebSocket` 攔截 Supabase Realtime Phoenix WebSocket，
 * 讓 3D 舞台 E2E 測試完全不依賴真實 Supabase 帳號或網路憑證即可在 CI 執行。
 */
import type { Page, Route, WebSocketRoute } from '@playwright/test';

export const MOCK_SUPABASE_ORIGIN = 'https://mock-dice.supabase.co';
export const MOCK_SUPABASE_WS = 'mock-dice.supabase.co';
export const MOCK_STORAGE_KEY = 'sb-mock-dice-auth-token';
export const MOCK_SESSION_ID = 101;
export const MOCK_ROOM_ID = 'NEON88';

export const SELF_USER = { id: '00000000-0000-0000-0000-000000000001', name: '調酒師你', seat: 1 };
export const OPPONENT_USERS = [
  { id: '00000000-0000-0000-0000-000000000002', name: '微醺A', seat: 2 },
  { id: '00000000-0000-0000-0000-000000000003', name: '霓虹B', seat: 3 },
  { id: '00000000-0000-0000-0000-000000000004', name: '冰塊C', seat: 4 },
  { id: '00000000-0000-0000-0000-000000000005', name: '琥珀D', seat: 5 },
  { id: '00000000-0000-0000-0000-000000000006', name: '夜貓E', seat: 6 },
];

export interface MockPlayerStateRow {
  session_id: number;
  user_id: string;
  seat: number;
  dice_left: number;
  eliminated: boolean;
  ack_round_no: number;
}

export interface MockRoundRow {
  session_id: number;
  round_no: number;
  current_seat: number;
  bid_count: number | null;
  bid_face: number | null;
  bid_user: string | null;
  bid_seq: number;
  deadline_at: string;
  status: 'bidding' | 'await_ack' | 'resolving' | 'round_end' | 'ended';
  reveal: Array<{ user_id: string; dice: number[] }> | null;
  resolve_note: string | null;
}

export interface MockSessionRow {
  id: number;
  room_id: string;
  dice_count: number;
  turn_seconds: number;
  started_at: string;
  winner: string | null;
  ended_at: string | null;
  settled_at: string | null;
}

export interface MockGameHarness {
  readonly session: MockSessionRow;
  readonly players: MockPlayerStateRow[];
  readonly myDiceByRound: Record<number, number[]>;
  getRound(): MockRoundRow;
  /** 主動推播 game_rounds 更新事件給頁面。 */
  pushRound(next: MockRoundRow, eventType?: 'INSERT' | 'UPDATE'): void;
  /** 主動推播 game_player_state 更新事件給頁面。 */
  pushPlayerState(next: MockPlayerStateRow): void;
  /** 主動推播 game_sessions 更新事件給頁面。 */
  pushSession(next: MockSessionRow): void;
  /** 主動推播自己新回合骰子。 */
  pushMyDice(roundNo: number, dice: number[]): void;
  /** 等待遊戲狀態 Realtime 頻道完成訂閱（phx_join + phx_reply）。 */
  waitForRealtimeReady(timeoutMs?: number): Promise<void>;
}

function makeIsoFuture(seconds: number): string {
  return new Date(Date.now() + seconds * 1000).toISOString();
}

function buildFakeJwt(): string {
  const encode = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode({
    sub: SELF_USER.id,
    email: 'bartender@example.test',
    role: 'authenticated',
    aud: 'authenticated',
    exp: Math.floor(Date.now() / 1000) + 86400,
  });
  return `${header}.${payload}.mock-sig`;
}

export async function installGames3DMock(
  page: Page,
  options?: { playerCount?: number; initialRoundSecondsLeft?: number },
): Promise<MockGameHarness> {
  const playerCount = Math.max(2, Math.min(6, options?.playerCount ?? 6));
  const initialLeft = options?.initialRoundSecondsLeft ?? 25;
  const allUsers = [SELF_USER, ...OPPONENT_USERS].slice(0, playerCount);

  const session: MockSessionRow = {
    id: MOCK_SESSION_ID,
    room_id: MOCK_ROOM_ID,
    dice_count: 3,
    turn_seconds: 25,
    started_at: new Date().toISOString(),
    winner: null,
    ended_at: null,
    settled_at: null,
  };

  let currentRound: MockRoundRow = {
    session_id: MOCK_SESSION_ID,
    round_no: 1,
    current_seat: 1,
    bid_count: null,
    bid_face: null,
    bid_user: null,
    bid_seq: 0,
    deadline_at: makeIsoFuture(initialLeft),
    status: 'bidding',
    reveal: null,
    resolve_note: null,
  };

  const players: MockPlayerStateRow[] = allUsers.map((u) => ({
    session_id: MOCK_SESSION_ID,
    user_id: u.id,
    seat: u.seat,
    dice_left: 3,
    eliminated: false,
    ack_round_no: 0,
  }));

  const myDiceByRound: Record<number, number[]> = {
    1: [1, 3, 5],
  };

  const accessToken = buildFakeJwt();
  const expiresAt = Math.floor(Date.now() / 1000) + 86400;
  const sessionPayload = {
    access_token: accessToken,
    refresh_token: 'mock-refresh-token',
    token_type: 'bearer',
    expires_in: 86400,
    expires_at: expiresAt,
    user: {
      id: SELF_USER.id,
      aud: 'authenticated',
      role: 'authenticated',
      email: 'bartender@example.test',
      email_confirmed_at: new Date().toISOString(),
      app_metadata: { provider: 'email' },
      user_metadata: { display_name: SELF_USER.name },
      created_at: new Date().toISOString(),
    },
  };

  await page.addInitScript(
    ({ key, payload }) => {
      try {
        window.localStorage.setItem(key, JSON.stringify(payload));
      } catch {
        // 忽略受限 storage
      }
    },
    { key: MOCK_STORAGE_KEY, payload: sessionPayload },
  );

  // Realtime Phoenix V2 WebSocket 模擬（5 元素陣列訊框：[join_ref, ref, topic, event, payload]）
  type SubRecord = {
    id: number;
    event: string;
    schema: string;
    table?: string;
    filter?: string;
  };
  type SocketEntry = {
    ws: WebSocketRoute;
    channels: Map<string, { joinRef: string | null; subs: SubRecord[] }>;
  };

  const sockets: SocketEntry[] = [];
  let nextSubId = 1;
  let hasGameStateJoin = false;
  const joinedWaiters: Array<() => void> = [];

  await page.routeWebSocket(/realtime\/v1\/websocket/, (ws) => {
    const entry: SocketEntry = { ws, channels: new Map() };
    sockets.push(entry);

    ws.onMessage((raw) => {
      try {
        const parsed = JSON.parse(String(raw)) as unknown;
        if (!Array.isArray(parsed) || parsed.length < 5) return;
        const [joinRef, ref, topic, event, payload] = parsed as [
          string | null,
          string | null,
          string,
          string,
          Record<string, unknown> | undefined,
        ];
        if (event === 'phx_join' && typeof topic === 'string') {
          const rawFilters =
            (
              payload?.config as
                | {
                    postgres_changes?: Array<{
                      event?: string;
                      schema?: string;
                      table?: string;
                      filter?: string;
                    }>;
                  }
                | undefined
            )?.postgres_changes ?? [];
          const subs: SubRecord[] = rawFilters.map((f) => ({
            id: nextSubId++,
            event: f.event ?? '*',
            schema: f.schema ?? 'public',
            ...(f.table !== undefined ? { table: f.table } : {}),
            ...(f.filter !== undefined ? { filter: f.filter } : {}),
          }));
          const effectiveJoinRef = joinRef ?? ref ?? null;
          entry.channels.set(topic, { joinRef: effectiveJoinRef, subs });
          ws.send(
            JSON.stringify([
              effectiveJoinRef,
              ref ?? null,
              topic,
              'phx_reply',
              { status: 'ok', response: { postgres_changes: subs } },
            ]),
          );
          if (topic.includes('game-state:')) {
            hasGameStateJoin = true;
            while (joinedWaiters.length > 0) {
              joinedWaiters.shift()?.();
            }
          }
        } else if (event === 'phx_leave' && typeof topic === 'string') {
          entry.channels.delete(topic);
          ws.send(
            JSON.stringify([
              joinRef ?? null,
              ref ?? null,
              topic,
              'phx_reply',
              { status: 'ok', response: {} },
            ]),
          );
        } else if (event === 'heartbeat') {
          ws.send(
            JSON.stringify([
              null,
              ref ?? null,
              'phoenix',
              'phx_reply',
              { status: 'ok', response: {} },
            ]),
          );
        }
      } catch {
        // 忽略非 JSON 訊息
      }
    });

    ws.onClose(() => {
      const idx = sockets.indexOf(entry);
      if (idx >= 0) sockets.splice(idx, 1);
    });
  });

  function broadcastPostgresChange(
    table: string,
    eventType: 'INSERT' | 'UPDATE',
    record: Record<string, unknown>,
  ): void {
    for (const sock of sockets) {
      for (const [topic, ch] of sock.channels.entries()) {
        const ids = ch.subs
          .filter((s) => s.table === table && (s.event === '*' || s.event === eventType))
          .map((s) => s.id);
        if (ids.length === 0) continue;
        sock.ws.send(
          JSON.stringify([
            null,
            null,
            topic,
            'postgres_changes',
            {
              ids,
              data: {
                schema: 'public',
                table,
                type: eventType,
                columns: [],
                record,
                old_record: {},
                commit_timestamp: new Date().toISOString(),
              },
            },
          ]),
        );
      }
    }
  }

  // Auth / REST / RPC 攔截
  await page.route(`${MOCK_SUPABASE_ORIGIN}/**`, async (route: Route) => {
    const reqUrl = new URL(route.request().url());
    const pathname = reqUrl.pathname;

    const json = (data: unknown, status = 200) =>
      route.fulfill({
        status,
        contentType: 'application/json',
        body: JSON.stringify(data),
      });
    const accept = route.request().headers()['accept'] ?? '';
    const singleOrArray = (row: unknown) =>
      accept.includes('vnd.pgrst.object+json') ? json(row) : json([row]);

    if (pathname.includes('/auth/v1/user')) {
      return json(sessionPayload.user);
    }
    if (pathname.includes('/auth/v1/token')) {
      return json(sessionPayload);
    }
    if (pathname.endsWith('/rest/v1/profiles')) {
      return singleOrArray({ id: SELF_USER.id, display_name: SELF_USER.name });
    }
    if (pathname.endsWith('/rest/v1/game_sessions')) {
      return singleOrArray(session);
    }
    if (pathname.endsWith('/rest/v1/game_rounds')) {
      return singleOrArray(currentRound);
    }
    if (pathname.endsWith('/rest/v1/game_player_state')) {
      return json(players);
    }
    if (pathname.endsWith('/rest/v1/game_player_dice')) {
      return json(
        Object.entries(myDiceByRound).map(([r, dice]) => ({
          round_no: Number(r),
          dice,
        })),
      );
    }
    if (pathname.endsWith('/rest/v1/game_actions')) {
      return json([]);
    }
    if (pathname.endsWith('/rest/v1/player_statistics')) {
      return singleOrArray({
        user_id: SELF_USER.id,
        games: 12,
        wins: 7,
        current_streak: 2,
        best_streak: 4,
        last_played_at: new Date().toISOString(),
      });
    }
    if (pathname.endsWith('/rest/v1/game_rooms')) {
      return singleOrArray({
        room_id: MOCK_ROOM_ID,
        host_id: SELF_USER.id,
        dice_count: 3,
        turn_seconds: 25,
        status: session.winner ? 'ended' : 'playing',
      });
    }
    if (pathname.endsWith('/rest/v1/rpc/room_member_list')) {
      return json(
        allUsers.map((u) => ({
          user_id: u.id,
          seat: u.seat,
          display_name: u.name,
        })),
      );
    }
    if (pathname.endsWith('/rest/v1/rpc/submit_bid')) {
      const body = JSON.parse(route.request().postData() ?? '{}') as {
        p_count?: number;
        p_face?: number;
      };
      currentRound = {
        ...currentRound,
        bid_count: body.p_count ?? 1,
        bid_face: body.p_face ?? 1,
        bid_user: SELF_USER.id,
        bid_seq: currentRound.bid_seq + 1,
        current_seat: 2,
        deadline_at: makeIsoFuture(25),
      };
      broadcastPostgresChange('game_rounds', 'UPDATE', currentRound as unknown as Record<string, unknown>);
      return route.fulfill({ status: 204, body: '' });
    }
    if (pathname.endsWith('/rest/v1/rpc/ack_reveal')) {
      const me = players.find((p) => p.user_id === SELF_USER.id);
      if (me) {
        me.ack_round_no = currentRound.round_no;
        broadcastPostgresChange('game_player_state', 'UPDATE', me as unknown as Record<string, unknown>);
      }
      return route.fulfill({ status: 204, body: '' });
    }
    if (
      pathname.endsWith('/rest/v1/rpc/challenge_bid') ||
      pathname.endsWith('/rest/v1/rpc/sync_timeout') ||
      pathname.endsWith('/rest/v1/rpc/replay_room')
    ) {
      return route.fulfill({ status: 204, body: '' });
    }

    return json([]);
  });

  return {
    session,
    players,
    myDiceByRound,
    getRound: () => currentRound,
    pushRound(next: MockRoundRow, eventType: 'INSERT' | 'UPDATE' = 'UPDATE') {
      currentRound = next;
      broadcastPostgresChange('game_rounds', eventType, next as unknown as Record<string, unknown>);
    },
    pushPlayerState(next: MockPlayerStateRow) {
      const idx = players.findIndex((p) => p.user_id === next.user_id);
      if (idx >= 0) players[idx] = next;
      broadcastPostgresChange('game_player_state', 'UPDATE', next as unknown as Record<string, unknown>);
    },
    pushSession(next: MockSessionRow) {
      Object.assign(session, next);
      broadcastPostgresChange('game_sessions', 'UPDATE', next as unknown as Record<string, unknown>);
    },
    pushMyDice(roundNo: number, dice: number[]) {
      myDiceByRound[roundNo] = dice;
      broadcastPostgresChange('game_player_dice', 'INSERT', {
        session_id: MOCK_SESSION_ID,
        round_no: roundNo,
        user_id: SELF_USER.id,
        dice,
      });
    },
    waitForRealtimeReady(timeoutMs = 10_000): Promise<void> {
      if (hasGameStateJoin) return Promise.resolve();
      return new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => {
          const idx = joinedWaiters.indexOf(onJoin);
          if (idx >= 0) joinedWaiters.splice(idx, 1);
          reject(new Error(`Realtime game-state channel did not join within ${timeoutMs}ms`));
        }, timeoutMs);
        const onJoin = () => {
          clearTimeout(timer);
          resolve();
        };
        joinedWaiters.push(onJoin);
      });
    },
  };
}
