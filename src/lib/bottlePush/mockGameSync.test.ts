/**
 * 推酒瓶本機同步層（MockGameSync）單元測試。
 *
 * 全程採用 Vitest 假計時器與固定 PRNG 種子，零真實等待時間且 100% 可重現。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { BOTTLE_PUSH_CONFIG, ROOM_CODE_PATTERN } from './config';
import { GameSyncError } from './gameSync';
import { createControllableMockGameSync, createMockGameSync } from './mockGameSync';
import { simulateSlide } from './physics';
import type {
  BottlePushPlayer,
  ConnectionStatus,
  MatchEndSummary,
  PlayerEliminatedEvent,
  RoundConfig,
  RoundResult,
} from './types';

async function expectGameSyncError(
  promise: Promise<unknown>,
  expectedCode: GameSyncError['code'],
): Promise<GameSyncError> {
  try {
    await promise;
    throw new Error(`預期拋出 GameSyncError(${expectedCode})，但實際未拋出例外`);
  } catch (err) {
    expect(err).toBeInstanceOf(GameSyncError);
    const syncErr = err as GameSyncError;
    expect(syncErr.code).toBe(expectedCode);
    expect(syncErr.message.length).toBeGreaterThan(0);
    return syncErr;
  }
}

describe('MockGameSync 完整流程與邊界契約', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('建立房間：產生合法 4～6 碼安全代碼、預設 1 本機 + 3 AI 機器人並推播事件', async () => {
    const sync = createMockGameSync({ seed: 42 });
    const statuses: ConnectionStatus[] = [];
    const rosters: BottlePushPlayer[][] = [];

    sync.onConnectionChange((s) => statuses.push(s));
    sync.onPlayerList((list) => rosters.push(list));

    const session = await sync.createRoom({ nickname: '  小豪  ' });
    expect(ROOM_CODE_PATTERN.test(session.roomCode)).toBe(true);
    expect(session.isHost).toBe(true);
    expect(session.mode).toBe('mock');
    expect(session.players).toHaveLength(4);
    expect(session.players[0]?.nickname).toBe('小豪');
    expect(session.players[0]?.isHost).toBe(true);
    expect(session.players[0]?.isBot).toBe(false);

    // 所有玩家霓虹色應互不重複
    const colors = new Set(session.players.map((p) => p.color));
    expect(colors.size).toBe(4);
    expect(statuses).toEqual(['connected']);
    expect(rosters).toHaveLength(1);

    // 測試空白暱稱退回預設與 botCount 夾限
    const session2 = await sync.createRoom({ nickname: '   ', botCount: 10 });
    expect(session2.players[0]?.nickname).toBe('你');
    expect(session2.players).toHaveLength(BOTTLE_PUSH_CONFIG.maxPlayers);

    sync.dispose();
  });

  it('加入房間：正規化合法 4～6 碼、拒絕無效代碼／已開局房間／嚴格模式未知房號', async () => {
    const { sync, controls } = createControllableMockGameSync({ seed: 7 });

    const joined4 = await sync.joinRoom(' k7-m2 ', { nickname: '酒神' });
    expect(joined4.roomCode).toBe('K7M2');
    expect(joined4.players[0]?.nickname).toBe('酒神');

    const joined6 = await sync.joinRoom('ab3456');
    expect(joined6.roomCode).toBe('AB3456');

    for (const invalid of ['', '   ', 'AB2', 'ABCDEFG', 'ABCI', 'ABCL', 'ABCO', 'ABC0', 'ABC1', 'AB@2']) {
      await expectGameSyncError(sync.joinRoom(invalid), 'INVALID_ROOM_CODE');
    }

    // 註冊已開始遊戲的房間，應拒絕中途加入
    controls.registerStartedRoom('P9Q8');
    await expectGameSyncError(sync.joinRoom('p9q8'), 'ROOM_ALREADY_STARTED');

    // 嚴格查找模式拒絕不存在的代碼
    const strictSync = createMockGameSync({ seed: 7, strictRoomLookup: true });
    await expectGameSyncError(strictSync.joinRoom('K7M2'), 'ROOM_NOT_FOUND');

    sync.dispose();
    strictSync.dispose();
  });

  it('等待室斷線移除、房主移交與開局人數／權限守門', async () => {
    const { sync, controls } = createControllableMockGameSync({ seed: 11, botCount: 1 });
    let latestRoster: BottlePushPlayer[] = [];
    sync.onPlayerList((list) => {
      latestRoster = list;
    });

    const session = await sync.createRoom({ nickname: '房主甲' });
    expect(session.players).toHaveLength(2);
    const botId = session.players[1]?.id ?? '';

    // 機器人離線後僅剩 1 人，開局應被拒絕
    controls.simulatePlayerDisconnect(botId);
    expect(latestRoster).toHaveLength(1);
    await expectGameSyncError(sync.startGame(), 'INSUFFICIENT_PLAYERS');

    // 動態補入機器人後再讓房主離線，房主權限應移交給機器人
    const addedBot = controls.simulateBotJoin('補位機器人');
    expect(addedBot).not.toBeNull();
    expect(latestRoster).toHaveLength(2);

    controls.simulateLocalDisconnect();
    expect(controls.getConnectionStatus()).toBe('disconnected');
    expect(latestRoster).toHaveLength(1);
    expect(latestRoster[0]?.isHost).toBe(true);

    // 非房主身份無法開局
    const guestSync = createMockGameSync({ seed: 11, joinAsHost: false });
    await guestSync.joinRoom('K7M2');
    await expectGameSyncError(guestSync.startGame(), 'NOT_HOST');

    sync.dispose();
    guestSync.dispose();
  });

  it('同步推瓶、決定性物理對齊、防重複送出與無效初速度防護', async () => {
    const sync = createMockGameSync({
      seed: 99,
      botCount: 2,
      fastMode: true,
      botPushDelayRangeMs: [50, 80],
    });

    const rounds: RoundConfig[] = [];
    const results: RoundResult[] = [];
    sync.onRoundStart((r) => rounds.push(r));
    sync.onRoundResult((res) => results.push(res));

    const session = await sync.createRoom({ nickname: '測試者' });
    await sync.startGame();

    expect(rounds).toHaveLength(1);
    const r1 = rounds[0];
    expect(r1?.roundNumber).toBe(1);
    expect(r1?.isTieBreaker).toBe(false);
    expect(r1?.activePlayerIds).toHaveLength(3);

    // 無效初速度應被拒絕
    await expectGameSyncError(sync.submitPush(0), 'INVALID_VELOCITY');
    await expectGameSyncError(sync.submitPush(-1), 'INVALID_VELOCITY');
    await expectGameSyncError(sync.submitPush(Number.NaN), 'INVALID_VELOCITY');
    await expectGameSyncError(sync.submitPush(Number.POSITIVE_INFINITY), 'INVALID_VELOCITY');

    // 先讓 AI 完成推瓶，再由本機送出初速度，應立即結算
    vi.advanceTimersByTime(100);
    expect(results).toHaveLength(0);

    const pushVelocity = 0.85;
    await sync.submitPush(pushVelocity);
    expect(results).toHaveLength(1);

    // 驗證結果中的停點與距離精確符合 simulateSlide
    const res1 = results[0];
    const localRes = res1?.results.find((item) => item.playerId === session.localPlayerId);
    expect(localRes).toBeDefined();
    const expectedSim = simulateSlide(pushVelocity, r1?.friction ?? 0.85, r1?.targetDistance ?? 0.52);
    expect(localRes?.stopPosition).toBeCloseTo(expectedSim.stopPosition, 12);
    expect(localRes?.distanceToTarget).toBeCloseTo(expectedSim.distanceToTarget, 12);

    // 回合鎖定後再提交應被拒絕
    await expectGameSyncError(sync.submitPush(0.8), 'ROUND_NOT_ACTIVE');

    // 開新局測試同一回合內重複送出被拒絕
    const sync2 = createMockGameSync({ seed: 99, botCount: 1, botPushDelayRangeMs: [500, 600] });
    await sync2.createRoom();
    await sync2.startGame();
    await sync2.submitPush(0.8);
    await expectGameSyncError(sync2.submitPush(0.9), 'ALREADY_SUBMITTED');

    sync.dispose();
    sync2.dispose();
  });

  it('10 秒倒數逾時自動將未推瓶玩家標記為逾時棄權並結算', async () => {
    const sync = createMockGameSync({
      seed: 15,
      botCount: 2,
      roundTimeLimitMs: 10_000,
      botPushDelayRangeMs: [200, 400],
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });

    const results: RoundResult[] = [];
    const eliminations: PlayerEliminatedEvent[] = [];
    sync.onRoundResult((res) => results.push(res));
    sync.onPlayerEliminated((ev) => eliminations.push(ev));

    const session = await sync.createRoom({ nickname: '逾時玩家' });
    await sync.startGame();

    vi.advanceTimersByTime(9_999);
    expect(results).toHaveLength(0);

    vi.advanceTimersByTime(1);
    expect(results).toHaveLength(1);

    const localResult = results[0]?.results.find((r) => r.playerId === session.localPlayerId);
    expect(localResult?.status).toBe('forfeit');
    expect(localResult?.forfeitReason).toBe('timeout');
    expect(localResult?.distanceToTarget).toBe(Number.POSITIVE_INFINITY);
    expect(results[0]?.eliminatedPlayerId).toBe(session.localPlayerId);
    expect(eliminations).toHaveLength(1);
    expect(eliminations[0]?.reason).toBe('forfeit');

    sync.dispose();
  });

  it('平手加賽（平手子集合）與淘汰後觀戰自動跑完至冠軍', async () => {
    let forceTie = true;
    const sync = createMockGameSync({
      seed: 21,
      botCount: 2,
      fastMode: true,
      botPushDelayRangeMs: [50, 80],
      nextRoundDelayMs: 200,
      botVelocityOverride: ({ bot, idealVelocity }) => {
        if (forceTie) {
          // 讓 bot-1 精準停在杯墊，bot-2 滑出掉落（與本機大力掉落並列最差）
          return bot.id === 'bot-1' ? idealVelocity : 2.1;
        }
        return bot.id === 'bot-1' ? idealVelocity : idealVelocity * 0.95;
      },
    });

    const rounds: RoundConfig[] = [];
    const results: RoundResult[] = [];
    const eliminations: PlayerEliminatedEvent[] = [];
    const matches: MatchEndSummary[] = [];

    sync.onRoundStart((r) => rounds.push(r));
    sync.onRoundResult((res) => results.push(res));
    sync.onPlayerEliminated((ev) => eliminations.push(ev));
    sync.onMatchEnd((m) => matches.push(m));

    const session = await sync.createRoom({ nickname: '本機玩家' });
    await sync.startGame();

    // 第 1 回合：本機也推 2.1 掉落 → 與 bot-2 並列最差，不淘汰任何人並進入平手加賽
    await sync.submitPush(2.1);
    vi.advanceTimersByTime(100);

    expect(results).toHaveLength(1);
    expect(results[0]?.eliminatedPlayerId).toBeNull();
    expect(results[0]?.isTieBreakerNext).toBe(true);
    expect(results[0]?.tiedPlayerIds).toContain(session.localPlayerId);
    expect(results[0]?.tiedPlayerIds).toHaveLength(2);
    expect(eliminations).toHaveLength(0);

    // 推進轉場時間進入平手加賽：沿用 roundNumber=1、tieBreakerAttempt=1、只包含平手 2 人
    forceTie = false;
    while (rounds.length < 2) {
      vi.advanceTimersByTime(10);
    }
    expect(rounds).toHaveLength(2);
    expect(rounds[1]?.isTieBreaker).toBe(true);
    expect(rounds[1]?.roundNumber).toBe(1);
    expect(rounds[1]?.tieBreakerAttempt).toBe(1);
    expect(rounds[1]?.activePlayerIds).toEqual(results[0]?.tiedPlayerIds);

    // 加賽中本機故意推掉出吧台而被淘汰
    await sync.submitPush(2.2);
    vi.advanceTimersByTime(100);
    expect(eliminations).toHaveLength(1);
    expect(eliminations[0]?.playerId).toBe(session.localPlayerId);

    // 推進至下一回合剛開始（AI 需 50～80ms 才出拳），驗證淘汰觀戰者呼叫 submitPush 被拒
    while (rounds.length < 3) {
      vi.advanceTimersByTime(10);
    }
    expect(rounds).toHaveLength(3);
    await expectGameSyncError(sync.submitPush(0.8), 'PLAYER_NOT_ELIGIBLE');

    vi.advanceTimersByTime(600);
    expect(matches).toHaveLength(1);
    expect(matches[0]?.championPlayerId).toBeTruthy();

    sync.dispose();
  });

  it('回合中斷線標記為斷線棄權，reconnect() 恢復連線並補發快照且維持棄權狀態', async () => {
    const { sync, controls } = createControllableMockGameSync({
      seed: 33,
      botCount: 2,
      botPushDelayRangeMs: [200, 300],
      nextRoundDelayMs: 500,
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });

    const statuses: ConnectionStatus[] = [];
    const results: RoundResult[] = [];
    const starts: RoundConfig[] = [];
    sync.onConnectionChange((s) => statuses.push(s));
    sync.onRoundResult((r) => results.push(r));
    sync.onRoundStart((r) => starts.push(r));

    const session = await sync.createRoom();
    await sync.startGame();
    expect(starts).toHaveLength(1);

    // 回合中途本機斷線
    controls.simulateLocalDisconnect();
    expect(controls.getConnectionStatus()).toBe('disconnected');

    // 在 AI 尚未推完前重連：應走 reconnecting -> connected 並補發 onRoundStart，但不得再次提交
    await sync.reconnect();
    expect(statuses.slice(-2)).toEqual(['reconnecting', 'connected']);
    expect(starts).toHaveLength(2);
    await expectGameSyncError(sync.submitPush(0.8), 'ALREADY_SUBMITTED');

    // AI 推完後立即結算，本機紀錄維持斷線棄權
    vi.advanceTimersByTime(350);
    expect(results).toHaveLength(1);
    const localRes = results[0]?.results.find((r) => r.playerId === session.localPlayerId);
    expect(localRes?.status).toBe('forfeit');
    expect(localRes?.forfeitReason).toBe('disconnected');

    // 於結算展示期間再次斷線重連，應補發 onRoundResult
    controls.simulateLocalDisconnect();
    await sync.reconnect();
    expect(results).toHaveLength(2);

    sync.dispose();
  });

  it('完整 4 人賽局跑至冠軍並透過 playAgain() 於同房間展開新局', async () => {
    const sync = createMockGameSync({
      seed: 12345,
      botCount: 3,
      fastMode: true,
      botPushDelayRangeMs: [10, 30],
      nextRoundDelayMs: 100,
    });

    const normalTargetDistances: number[] = [];
    let activeRound: RoundConfig | null = null;
    let matchSummary: MatchEndSummary | null = null;

    sync.onRoundStart((r) => {
      activeRound = r;
      if (!r.isTieBreaker) {
        normalTargetDistances.push(r.targetDistance);
      }
    });
    sync.onMatchEnd((summary) => {
      matchSummary = summary;
    });

    const session = await sync.createRoom({ nickname: '冠軍挑戰者' });
    await sync.startGame();

    // 逐步推進直到產生冠軍（設上限防呆）
    for (let step = 0; step < 30 && matchSummary === null; step += 1) {
      const current = activeRound as RoundConfig | null;
      if (current && current.activePlayerIds.includes(session.localPlayerId)) {
        // 每次本機都以接近理想速度推瓶
        const idealV = Math.sqrt(
          2 * current.friction * Math.max(0.05, current.targetDistance - 0.12),
        );
        await sync.submitPush(idealV);
      }
      vi.advanceTimersByTime(200);
    }

    expect(matchSummary).not.toBeNull();
    const summary = matchSummary as unknown as MatchEndSummary;
    expect(summary.roomCode).toBe(session.roomCode);
    expect(summary.standings).toHaveLength(4);
    expect(summary.standings[0]?.rank).toBe(1);
    expect(summary.standings[0]?.isChampion).toBe(true);

    // 確認正常回合目標距離非遞減且不超過上限
    expect(normalTargetDistances.length).toBeGreaterThanOrEqual(3);
    for (let i = 1; i < normalTargetDistances.length; i += 1) {
      const prev = normalTargetDistances[i - 1] ?? 0;
      const curr = normalTargetDistances[i] ?? 0;
      expect(curr).toBeGreaterThanOrEqual(prev - 1e-12);
      expect(curr).toBeLessThanOrEqual(BOTTLE_PUSH_CONFIG.maxTargetDistance + 1e-12);
    }

    // 同房間再來一局：重置為第 1 回合、全員存活、沿用原房間代碼
    let rematchRound: RoundConfig | null = null;
    let rematchRoster: BottlePushPlayer[] = [];
    sync.onRoundStart((r) => {
      rematchRound = r;
    });
    sync.onPlayerList((list) => {
      rematchRoster = list;
    });

    await sync.playAgain();
    expect(rematchRound).not.toBeNull();
    expect((rematchRound as unknown as RoundConfig).roundNumber).toBe(1);
    expect(rematchRoster).toHaveLength(4);
    expect(rematchRoster.every((p) => p.isAlive && p.eliminatedRound === null)).toBe(true);

    sync.dispose();
  });

  it('leaveRoom() 清除所有計時器且可重新開房；dispose() 冪等並杜絕 StrictMode 殘留回呼', async () => {
    const sync = createMockGameSync({ seed: 77, fastMode: true });
    let callbackCount = 0;

    sync.onRoundStart(() => {
      callbackCount += 1;
    });
    sync.onRoundResult(() => {
      callbackCount += 1;
    });

    await sync.createRoom();
    await sync.startGame();
    const countBeforeLeave = callbackCount;

    await sync.leaveRoom();
    vi.advanceTimersByTime(60_000);
    expect(callbackCount).toBe(countBeforeLeave);

    // 離房後可再次於同一實例開新房
    const newSession = await sync.createRoom();
    expect(ROOM_CODE_PATTERN.test(newSession.roomCode)).toBe(true);
    await sync.startGame();

    // 立即 dispose() 並重複呼叫確認冪等，推進時間不應觸發任何回呼或錯誤
    const countBeforeDispose = callbackCount;
    sync.dispose();
    sync.dispose();
    vi.advanceTimersByTime(60_000);
    expect(callbackCount).toBe(countBeforeDispose);

    await expectGameSyncError(sync.createRoom(), 'DISPOSED');
  });

  it('重入退訂相鄰監聽器與監聽器內呼叫 dispose() 後絕不觸發已移除或釋放後的回呼', async () => {
    const sync = createMockGameSync({
      seed: 101,
      botCount: 1,
      botPushDelayRangeMs: [10, 20],
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });

    const listOrder: string[] = [];
    let unsubL1: (() => void) | null = null;
    let unsubL2: (() => void) | null = null;
    unsubL1 = sync.onPlayerList(() => {
      listOrder.push('L1');
      unsubL1?.();
      unsubL2?.();
    });
    unsubL2 = sync.onPlayerList(() => {
      listOrder.push('L2');
    });
    sync.onPlayerList(() => {
      listOrder.push('L3');
    });

    await sync.createRoom();
    expect(listOrder).toEqual(['L1', 'L3']);

    // onRoundResult 重入退訂測試
    const resultOrder: string[] = [];
    let unsubR1: (() => void) | null = null;
    let unsubR2: (() => void) | null = null;
    unsubR1 = sync.onRoundResult(() => {
      resultOrder.push('R1');
      unsubR1?.();
      unsubR2?.();
    });
    unsubR2 = sync.onRoundResult(() => {
      resultOrder.push('R2');
    });
    sync.onRoundResult(() => {
      resultOrder.push('R3');
    });

    await sync.startGame();
    await sync.submitPush(2.2);
    vi.advanceTimersByTime(50);
    expect(resultOrder).toEqual(['R1', 'R3']);
    sync.dispose();

    // 監聽器內呼叫 dispose() 後，相鄰監聽器絕不被呼叫
    const sync2 = createMockGameSync({ seed: 102 });
    let l2FiredPostDispose = false;
    sync2.onPlayerList(() => {
      sync2.dispose();
    });
    sync2.onPlayerList(() => {
      l2FiredPostDispose = true;
    });

    await sync2.createRoom();
    expect(l2FiredPostDispose).toBe(false);
  });

  it('於 onRoundStart 與 onRoundResult 內重入呼叫 dispose() 或 leaveRoom() 零計時器外洩且無殘留事件', async () => {
    // 1. onRoundStart 內 dispose()
    const s1 = createMockGameSync({ seed: 201, botCount: 2, fastMode: true });
    s1.onRoundStart(() => {
      s1.dispose();
    });
    await s1.createRoom();
    await s1.startGame();
    expect(vi.getTimerCount()).toBe(0);

    // 2. onRoundStart 內 leaveRoom()
    const s2 = createMockGameSync({ seed: 202, botCount: 2, fastMode: true });
    s2.onRoundStart(() => {
      void s2.leaveRoom();
    });
    await s2.createRoom();
    await s2.startGame();
    expect(vi.getTimerCount()).toBe(0);
    s2.dispose();

    // 3. onRoundResult 內 leaveRoom()（不應再發淘汰事件或更新名單，亦無 nextRoundTimer 外洩）
    const s3 = createMockGameSync({
      seed: 203,
      botCount: 2,
      botPushDelayRangeMs: [10, 20],
      nextRoundDelayMs: 300,
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });
    let leftInResult = false;
    let elimAfterLeave = 0;
    let listAfterLeave = 0;
    s3.onRoundResult(() => {
      void s3.leaveRoom();
      leftInResult = true;
    });
    s3.onPlayerEliminated(() => {
      if (leftInResult) {
        elimAfterLeave += 1;
      }
    });
    s3.onPlayerList(() => {
      if (leftInResult) {
        listAfterLeave += 1;
      }
    });

    await s3.createRoom();
    await s3.startGame();
    await s3.submitPush(2.2);
    vi.advanceTimersByTime(50);

    expect(leftInResult).toBe(true);
    expect(elimAfterLeave).toBe(0);
    expect(listAfterLeave).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
    s3.dispose();

    // 4. onRoundResult 內 dispose()
    const s4 = createMockGameSync({
      seed: 204,
      botCount: 2,
      botPushDelayRangeMs: [10, 20],
      nextRoundDelayMs: 300,
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });
    let elimAfterDispose = 0;
    s4.onRoundResult(() => {
      s4.dispose();
    });
    s4.onPlayerEliminated(() => {
      elimAfterDispose += 1;
    });

    await s4.createRoom();
    await s4.startGame();
    await s4.submitPush(2.2);
    vi.advanceTimersByTime(50);

    expect(elimAfterDispose).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('冠軍賽後 leaveRoom() 再以原代碼 joinRoom() 不殘留幽靈玩家或淘汰狀態且新局可立即結算', async () => {
    const sync = createMockGameSync({
      seed: 303,
      botCount: 2,
      roundTimeLimitMs: 10_000,
      botPushDelayRangeMs: [10, 20],
      nextRoundDelayMs: 50,
      botVelocityOverride: ({ bot, idealVelocity }) =>
        bot.id === 'bot-1' ? idealVelocity : idealVelocity * 0.7,
    });

    let matchEnded = false;
    sync.onMatchEnd(() => {
      matchEnded = true;
    });

    const session1 = await sync.createRoom({ nickname: '愛麗絲' });
    const roomCode = session1.roomCode;
    await sync.startGame();

    // 本機刻意大力掉落先出局，讓兩位機器人打到冠軍
    await sync.submitPush(2.2);
    vi.advanceTimersByTime(500);
    expect(matchEnded).toBe(true);

    // 冠軍後離開再以相同代碼重新加入
    await sync.leaveRoom();
    const session2 = await sync.joinRoom(roomCode, { nickname: '愛麗絲二代' });

    expect(session2.roomCode).toBe(roomCode);
    expect(session2.players).toHaveLength(3);
    // 不可殘留原本的 player-local-1 幽靈玩家
    expect(session2.players.some((p) => p.id === session1.localPlayerId)).toBe(false);
    expect(session2.players.filter((p) => !p.isBot)).toHaveLength(1);
    // 所有機器人須已重置為存活且無殘留淘汰回合
    expect(session2.players.every((p) => p.isAlive && p.eliminatedRound === null)).toBe(true);

    // 展開新局並推瓶，應於機器人出拳後立即結算，無需空等 10 秒逾時
    const r1Results: RoundResult[] = [];
    sync.onRoundResult((res) => r1Results.push(res));

    await sync.startGame();
    await sync.submitPush(0.82);
    vi.advanceTimersByTime(50);
    expect(r1Results).toHaveLength(1);
    expect(r1Results[0]?.results).toHaveLength(3);
    expect(r1Results[0]?.results.every((r) => r.status !== 'forfeit')).toBe(true);

    sync.dispose();
  });

  it('比賽中機器人斷線後產生冠軍，playAgain() 應自動排除離線機器人並重置其餘玩家', async () => {
    const { sync, controls } = createControllableMockGameSync({
      seed: 404,
      botCount: 2,
      botPushDelayRangeMs: [10, 20],
      nextRoundDelayMs: 50,
      botVelocityOverride: ({ idealVelocity }) => idealVelocity,
    });

    let latestRoster: BottlePushPlayer[] = [];
    let activeRound: RoundConfig | null = null;
    let matchEnded = false;

    sync.onPlayerList((list) => {
      latestRoster = list;
    });
    sync.onRoundStart((r) => {
      activeRound = r;
    });
    sync.onMatchEnd(() => {
      matchEnded = true;
    });

    const session = await sync.createRoom({ nickname: '房主' });
    const disconnectedBotId = session.players.find((p) => p.isBot)?.id ?? '';
    await sync.startGame();

    // 第 1 回合讓一位機器人中離，本機推精準球使離線機器人先被淘汰
    controls.simulatePlayerDisconnect(disconnectedBotId);
    const r1 = activeRound as RoundConfig | null;
    const ideal1 = Math.sqrt(2 * (r1?.friction ?? 0.85) * Math.max(0.05, (r1?.targetDistance ?? 0.52) - 0.12));
    await sync.submitPush(ideal1);
    vi.advanceTimersByTime(100);

    // 第 2 回合讓剩餘機器人與本機決出冠軍
    await sync.submitPush(2.2);
    vi.advanceTimersByTime(100);
    expect(matchEnded).toBe(true);

    // 再來一局應僅保留 2 名連線玩家並全部重置為存活
    await sync.playAgain();
    expect(latestRoster).toHaveLength(2);
    expect(latestRoster.some((p) => p.id === disconnectedBotId)).toBe(false);
    expect(latestRoster.every((p) => p.isAlive && p.eliminatedRound === null)).toBe(true);

    sync.dispose();
  });
});
