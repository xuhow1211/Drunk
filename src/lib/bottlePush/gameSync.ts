/**
 * 推酒瓶（Bottle Push）多人同步抽象介面（GameSync）。
 *
 * 本模組將遊戲核心邏輯與底層傳輸實作完全解耦：
 * 畫面、物理運算、手勢與音效層只依賴此介面，不直接相依 WebSocket、Supabase 或 Firebase。
 *
 * ---
 * ### 1. 公平性合約（Fairness Contract）
 * - 前端手勢層負責將觸控／滑鼠滑動換算為與螢幕解析度無關的標準化推瓶初速度 `initialVelocity`。
 * - `submitPush(initialVelocity)` **僅上傳初速度數值**，絕不上傳停點座標、杯墊誤差或 Perfect 判定。
 * - 權威端（正式後端或本機 Mock）與前端回放畫面共用同一份 `physics.ts` 的決定性線性減速公式
 *   `simulateSlide(initialVelocity, friction, targetDistance)`，確保跨裝置結果完全一致且防止竄改分數。
 *
 * ---
 * ### 2. 斷線與重連語意（Disconnect & Reconnect Contract）
 * - **等待室斷線**：自動將離線玩家自名單移除；若離線者為原房主，應自動將房主移交給下一位連線玩家。
 * - **回合中斷線**：該玩家於當回合視同棄權（`status: 'forfeit'`，名次為最差），避免整房卡死等待。
 * - **重連恢復（`reconnect()`）**：恢復連線並補發目前玩家名單與進行中階段快照（進行中回合、結算結果或冠軍摘要），
 *   且不會重置當回合已記錄的棄權判定。
 *
 * ---
 * ### 3. 事件訂閱與推播順序語意
 * - 所有 `on*` 訂閱函式皆回傳冪等的取消訂閱函式（重複呼叫安全無副作用）。
 * - 註冊監聽器當下不會同步補發歷史事件；初始名單於 `createRoom()` / `joinRoom()` 回傳與推播，
 *   重連快照則於呼叫 `reconnect()` 時統一補發。
 * - 單一回合鎖定結算後的標準廣播順序：
 *   1. `onRoundResult(result)`（立即通知前端開始所有酒瓶同步滑行回放）
 *   2. 若有玩家遭淘汰：依序觸發 `onPlayerList(updatedPlayers)` 與 `onPlayerEliminated(event)`
 *   3. 回放與懲罰展示視窗結束後：
 *      - 僅剩 1 位存活者 → `onMatchEnd(summary)`
 *      - 最差名次平手 → `onRoundStart(tieBreakerRoundConfig)`
 *      - 其餘情況 → `onRoundStart(nextNormalRoundConfig)`
 *
 * ---
 * ### 4. 替換為正式多人後端的逐步指引
 * 1. **新增傳輸實作檔**：於 `src/lib/bottlePush/` 下建立例如 `wsGameSync.ts` 或 `supabaseGameSync.ts`，
 *    實作並匯出符合 `GameSync` 介面的工廠函式。
 * 2. **對應後端協定**：
 *    - **WebSocket / Cloudflare Durable Objects**：
 *      前端方法對應上行訊息 `room:create`、`room:join`、`game:start`、`round:push { initialVelocity }`、
 *      `game:rematch`、`room:leave`；伺服器端直接匯入同一份 `physics.ts` 與 `rules.ts` 執行權威結算，
 *      再透過下行事件驅動 `onPlayerList`、`onRoundStart`、`onRoundResult`、`onPlayerEliminated`、`onMatchEnd`。
 *    - **Supabase Realtime + RPC / Edge Functions**：
 *      以 Postgres RPC 或 Edge Function 處理房務與 `submit_push` 寫入驗證，
 *      透過 Realtime Broadcast 推播回合設定與結算結果，並以 Presence leave 處理等待室自動移除與回合中棄權。
 *    - **Firebase Realtime Database / Firestore + Cloud Functions**：
 *      由 Callable Function 驗證推瓶並寫入權威結算，前端以 `onSnapshot` 驅動各 `on*` 回呼，
 *      並以 `onDisconnect()` 處理異常斷線。
 * 3. **於頁面單點替換工廠**：
 *    修改 `src/pages/games/BottlePushPage.tsx` 內建立 `GameSync` 實例處（由 `createMockGameSync()`
 *    改為自訂遠端工廠），Canvas 渲染器、物理、音效與所有 UI 元件皆無須更動。
 */

import type {
  BottlePushPlayer,
  ConnectionStatus,
  CreateRoomOptions,
  JoinRoomOptions,
  MatchEndSummary,
  PlayerEliminatedEvent,
  RoomSessionInfo,
  RoundConfig,
  RoundResult,
  Unsubscribe,
} from './types';

export type { Unsubscribe };

/** GameSync 結構化錯誤代碼，供介面分支處理與自動化測試驗證。 */
export type GameSyncErrorCode =
  | 'INVALID_ROOM_CODE'
  | 'ROOM_NOT_FOUND'
  | 'ROOM_ALREADY_STARTED'
  | 'ROOM_FULL'
  | 'NOT_IN_ROOM'
  | 'NOT_HOST'
  | 'INSUFFICIENT_PLAYERS'
  | 'ROUND_NOT_ACTIVE'
  | 'PLAYER_NOT_ELIGIBLE'
  | 'ALREADY_SUBMITTED'
  | 'ROUND_EXPIRED'
  | 'INVALID_VELOCITY'
  | 'DISCONNECTED'
  | 'DISPOSED';

/**
 * 同步層標準錯誤類別。
 *
 * `message` 皆為可直接呈現給使用者的繁體中文提示文案；
 * `code` 提供穩定的機器可讀錯誤代碼。
 */
export class GameSyncError extends Error {
  readonly code: GameSyncErrorCode;

  constructor(code: GameSyncErrorCode, message: string) {
    super(message);
    this.name = 'GameSyncError';
    this.code = code;
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

/**
 * 推酒瓶多人同步層統一介面。
 *
 * 包含計畫書核心 7 項方法，以及封裝生命週期與斷線重連的 7 項輔助方法。
 */
export interface GameSync {
  // --- 計畫書核心同步介面（必備 7 項） ---

  /** 建立新房間並成為房主，回傳房間代碼與初始玩家名單。 */
  createRoom(options?: CreateRoomOptions): Promise<RoomSessionInfo>;

  /** 輸入 4～6 碼房間代碼加入等待室，回傳房間會話快照。 */
  joinRoom(code: string, options?: JoinRoomOptions): Promise<RoomSessionInfo>;

  /** 訂閱房間內玩家名單變動（加入、離線移除、房主移交、淘汰狀態更新）。 */
  onPlayerList(cb: (players: BottlePushPlayer[]) => void): Unsubscribe;

  /** 由房主開始遊戲（需至少 2 位連線玩家）。 */
  startGame(): Promise<void>;

  /**
   * 送出本回合推瓶初速度（僅傳標準化初速度，由權威端統一執行決定性物理結算）。
   */
  submitPush(initialVelocity: number): Promise<void>;

  /** 訂閱單一回合結算結果（包含所有參賽者的模擬軌跡、名次、淘汰與平手加賽資訊）。 */
  onRoundResult(cb: (result: RoundResult) => void): Unsubscribe;

  /** 訂閱玩家遭淘汰事件（用於觸發「喝！」懲罰畫面與淘汰低音鼓音效）。 */
  onPlayerEliminated(cb: (event: PlayerEliminatedEvent) => void): Unsubscribe;

  // --- 生命週期與房間管理輔助介面 ---

  /** 訂閱新回合或平手加賽開始事件（含目標距離、摩擦係數與 10 秒倒數截止時刻）。 */
  onRoundStart(cb: (round: RoundConfig) => void): Unsubscribe;

  /** 訂閱整場產生唯一冠軍後的最終結算摘要事件。 */
  onMatchEnd(cb: (summary: MatchEndSummary) => void): Unsubscribe;

  /** 訂閱底層連線狀態變化（disconnected / connecting / connected / reconnecting）。 */
  onConnectionChange(cb: (status: ConnectionStatus) => void): Unsubscribe;

  /** 冠軍產生後由房主於同一房間直接發起下一局（保留原房間代碼與連線玩家）。 */
  playAgain(): Promise<void>;

  /** 離開目前房間並清理本房計時器與會話指標（保留監聽器以便重新開房／加入）。 */
  leaveRoom(): Promise<void>;

  /** 斷線後嘗試重新連線並補發目前房間與回合狀態快照。 */
  reconnect(): Promise<void>;

  /** 冪等釋放所有計時器與監聽器資源（相容 React StrictMode 重複掛載／卸載）。 */
  dispose(): void;
}
