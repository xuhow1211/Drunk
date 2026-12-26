/**
 * 推酒瓶（Bottle Push）共用型別定義。
 *
 * 本模組集中維護核心物理、規則、同步層（GameSync / MockGameSync）、
 * 視覺效能分級與 UI 生命週期所共用的資料傳輸物件（DTO），
 * 避免跨模組循環相依並維持嚴格型別邊界。
 */

/** 遊戲頁面的主要階段狀態（與頁面 data-phase 契約一致）。 */
export type BottlePushPhase =
  | 'lobby'
  | 'waiting'
  | 'round_intro'
  | 'pushing'
  | 'resolving'
  | 'round_end'
  | 'champion';

/** 同步連線狀態。 */
export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'reconnecting';

/** 單一玩家在該回合的推瓶結算狀態。 */
export type PlayerPushStatus = 'stopped' | 'perfect' | 'fell_off' | 'forfeit';

/** 玩家該回合棄權的原因。 */
export type ForfeitReason = 'timeout' | 'disconnected';

/** 玩家被淘汰的原因。 */
export type EliminationReason = 'farthest' | 'fell_off' | 'forfeit';

/** 粒子與特效的動態效能分級。 */
export type ParticleBudgetTier = 'high' | 'medium' | 'low' | 'reduced';

/** 事件監聽取消訂閱函式。 */
export type Unsubscribe = () => void;

/** 玩家霓虹代表色規格（供 Canvas 與 Tailwind 介面共用）。 */
export interface PlayerNeonColor {
  /** 色彩識別鍵。 */
  readonly id: string;
  /** 繁體中文色彩名稱。 */
  readonly name: string;
  /** 主色 Hex（用於酒瓶描邊、標記點、頭像外框）。 */
  readonly hex: string;
  /** 發光暈染 Hex（用於霓虹光暈與粒子高光）。 */
  readonly glowHex: string;
  /** Tailwind 背景樣式類別。 */
  readonly bgClass: string;
  /** Tailwind 邊框樣式類別。 */
  readonly borderClass: string;
  /** Tailwind 文字樣式類別。 */
  readonly textClass: string;
}

/** 單一效能分級的粒子數量與特效開關預算。 */
export interface ParticleBudgetSpec {
  /** 畫面允許的粒子總數上限。 */
  readonly maxParticles: number;
  /** 空氣微塵與煙霧粒子常駐數量。 */
  readonly dustCount: number;
  /** 滑行摩擦火花產生倍率（0～1）。 */
  readonly sparkRate: number;
  /** 推瓶瞬間酒液飛濺滴數。 */
  readonly splashCount: number;
  /** 掉出吧台碎杯時的玻璃碎片數量。 */
  readonly shatterShards: number;
  /** 命中 Perfect 或奪冠時的彩帶粒子數量。 */
  readonly confettiCount: number;
  /** 是否啟用高階霓虹 Bloom 光暈。 */
  readonly enableBloom: boolean;
  /** 是否啟用吧台倒影渲染。 */
  readonly enableReflections: boolean;
}

/** 房間代碼格式驗證結果。 */
export interface RoomCodeValidationResult {
  /** 是否通過 4～6 碼安全字元驗證。 */
  readonly valid: boolean;
  /** 經去空白與轉大寫正規化後的代碼字串。 */
  readonly code: string;
  /** 驗證失敗時可直接顯示於介面的繁體中文錯誤訊息。 */
  readonly error?: string;
}

/** 房間內單一玩家的狀態資訊。 */
export interface BottlePushPlayer {
  /** 玩家唯一識別碼。 */
  id: string;
  /** 玩家顯示暱稱。 */
  nickname: string;
  /** 玩家代表霓虹色 Hex（例如 #22d3ee）。 */
  color: string;
  /** 對應 PLAYER_NEON_PALETTE 的索引值。 */
  colorIndex: number;
  /** 是否為目前房主。 */
  isHost: boolean;
  /** 是否為本機 Mock 模式的 AI 機器人。 */
  isBot: boolean;
  /** 是否仍存活於本局比賽中（淘汰後轉為觀戰）。 */
  isAlive: boolean;
  /** 目前連線狀態。 */
  isConnected: boolean;
  /** 當前推瓶階段是否已送出推力（供即時介面提示用）。 */
  hasPushed?: boolean;
  /** 被淘汰時的回合編號；存活中或最終冠軍為 null。 */
  eliminatedRound: number | null;
}

/** 建立房間的選項參數。 */
export interface CreateRoomOptions {
  /** 房主暱稱（留空則套用預設暱稱）。 */
  readonly nickname?: string;
  /** 偏好代表色 Hex（未指定則自動配置未使用的霓虹色）。 */
  readonly preferredColor?: string;
  /** 本機 Mock 模式的 AI 機器人數量（正式後端可忽略）。 */
  readonly botCount?: number;
}

/** 加入房間的選項參數。 */
export interface JoinRoomOptions {
  /** 加入者暱稱（留空則套用預設暱稱）。 */
  readonly nickname?: string;
  /** 偏好代表色 Hex（未指定則自動配置未使用的霓虹色）。 */
  readonly preferredColor?: string;
}

/** 成功建立或加入房間後的會話資訊快照。 */
export interface RoomSessionInfo {
  /** 正規化後的 4～6 碼房間代碼。 */
  readonly roomCode: string;
  /** 本機玩家 ID。 */
  readonly localPlayerId: string;
  /** 本機玩家目前是否為房主。 */
  readonly isHost: boolean;
  /** 房間內目前的玩家清單快照。 */
  readonly players: BottlePushPlayer[];
  /** 同步層運作模式：本機 Mock 或遠端正式後端。 */
  readonly mode: 'mock' | 'remote';
}

/** 指標／觸控滑動軌跡的單一取樣點。 */
export interface SwipeSample {
  /** 指標 X 座標（CSS 像素）。 */
  readonly x: number;
  /** 指標 Y 座標（CSS 像素，向上滑動時遞減）。 */
  readonly y: number;
  /** 取樣時間戳（毫秒）。 */
  readonly timeMs: number;
}

/** 單次滑行模擬的可選覆寫參數。 */
export interface SimulateSlideOptions {
  /** 酒瓶起始相對位置（預設 BOTTLE_START_POS = 0.12）。 */
  readonly startPos?: number;
  /** 吧台遠端掉落邊界（預設 BAR_END = 1.0）。 */
  readonly barEnd?: number;
  /** Perfect 命中容差半徑（預設 BOTTLE_PUSH_CONFIG.perfectThreshold）。 */
  readonly perfectThreshold?: number;
}

/** 單次推瓶的決定性線性減速物理模擬結果。 */
export interface SlideSimulation {
  /** 推瓶初速度 v0（相對單位 / 秒）。 */
  readonly initialVelocity: number;
  /** 本回合動摩擦減速度 μ（相對單位 / 秒²）。 */
  readonly friction: number;
  /** 酒瓶起滑位置 x0（相對單位）。 */
  readonly startPos: number;
  /** 模擬所採用的吧台遠端掉落邊界（相對單位，預設 1.0）。 */
  readonly barEnd: number;
  /** 解析停點座標 x0 + v0^2 / (2μ)；掉落時會大於 barEnd。 */
  readonly stopPosition: number;
  /** 在吧台表面滑行的持續時間（秒）；若掉落則等於 fallTimeSec。 */
  readonly travelTimeSec: number;
  /** 是否越過吧台遠端邊緣掉落碎杯。 */
  readonly fellOff: boolean;
  /** 越過吧台邊緣的精確時刻（秒）；未掉落時為 null。 */
  readonly fallTimeSec: number | null;
  /** 與目標杯墊中心的絕對距離；掉落時為 Infinity。 */
  readonly distanceToTarget: number;
  /** 是否命中 Perfect 區域（未掉落且距離 <= perfectThreshold）。 */
  readonly isPerfect: boolean;
}

/** 滑行動畫於任意時間點 t 的逐幀取樣狀態。 */
export interface SlideFrameSample {
  /** 當前酒瓶中心於吧台上的相對座標（掉落後固定於 barEnd 以銜接傾倒動畫）。 */
  readonly position: number;
  /** 當前線性速度（>= 0）。 */
  readonly velocity: number;
  /** 當前加速度（滑行中為 -friction，靜止或離台後為 0）。 */
  readonly acceleration: number;
  /** 吧台表面滑行進度（0～1）。 */
  readonly progress: number;
  /** 是否已於吧台內平穩停止（掉落時為 false，避免誤觸靜止音效）。 */
  readonly isStopped: boolean;
  /** 是否已越過吧台邊緣進入掉落碎杯階段。 */
  readonly hasFallen: boolean;
  /** 越過邊緣後的傾倒掉落動畫進度（0～1）。 */
  readonly fallProgress: number;
}

/** 瓶內酒液受慣性與阻尼回穩影響的姿態狀態。 */
export interface LiquidTiltState {
  /** 酒液液面傾斜角度（弧度，受 maxLiquidTiltRad 限制）。 */
  readonly angleRad: number;
  /** 液面波紋晃動振幅強度（0～1）。 */
  readonly waveAmplitude: number;
}

/** 單一回合的規則與難度設定。 */
export interface RoundConfig {
  /** 正常回合編號（從 1 起算；平手加賽沿用當回合編號）。 */
  readonly roundNumber: number;
  /** 是否為最差名次平手觸發的平手加賽。 */
  readonly isTieBreaker: boolean;
  /** 平手加賽次數（正常回合為 0，第 1 次加賽為 1，依此類推）。 */
  readonly tieBreakerAttempt: number;
  /** 本回合目標杯墊中心的相對位置（0～1）。 */
  readonly targetDistance: number;
  /** 本回合經微幅隨機浮動後的動摩擦減速度 μ。 */
  readonly friction: number;
  /** 本回合推瓶限時秒數（預設 10 秒）。 */
  readonly timeLimitSec: number;
  /** 本回合具備推瓶資格的玩家 ID 清單（平手加賽僅含平手玩家）。 */
  readonly activePlayerIds: string[];
  /** 回合推瓶階段開始時間戳（毫秒），供重連同步剩餘倒數。 */
  readonly startedAtMs?: number;
  /** 回合推瓶截止時間戳（毫秒）。 */
  readonly deadlineAtMs?: number;
}

/** 單一玩家於回合內提交的推瓶紀錄。 */
export interface PlayerSubmission {
  /** 玩家 ID。 */
  readonly playerId: string;
  /** 標準化推瓶初速度；棄權時為 null。 */
  readonly initialVelocity: number | null;
  /** 是否棄權（逾時未推或回合中斷線）。 */
  readonly forfeited?: boolean;
  /** 棄權原因（僅棄權時有值）。 */
  readonly forfeitReason?: ForfeitReason;
  /** 提交時間戳（毫秒）。 */
  readonly submittedAtMs?: number;
}

/** 單一玩家在回合結算後的詳細成績與回放資料。 */
export interface PlayerPushResult {
  /** 玩家 ID。 */
  readonly playerId: string;
  /** 玩家暱稱。 */
  readonly nickname: string;
  /** 玩家代表色 Hex。 */
  readonly color: string;
  /** 本回合結算狀態。 */
  readonly status: PlayerPushStatus;
  /** 採計的推瓶初速度；棄權時為 null。 */
  readonly initialVelocity: number | null;
  /** 停點相對座標；棄權時為 null。 */
  readonly stopPosition: number | null;
  /** 距離目標杯墊中心的絕對誤差；掉落或棄權為 Infinity。 */
  readonly distanceToTarget: number;
  /** 是否命中 Perfect。 */
  readonly isPerfect: boolean;
  /** 是否滑出吧台掉落碎杯。 */
  readonly fellOff: boolean;
  /** 1 起算的競爭名次（同距離並列同排名）。 */
  readonly rank: number;
  /** 完整物理模擬資料（供 Canvas 同步滑行回放）；棄權時為 null。 */
  readonly simulation: SlideSimulation | null;
  /** 棄權原因（僅 status === 'forfeit' 時有值）。 */
  readonly forfeitReason?: ForfeitReason;
}

/** 回合結算的權威結果物件。 */
export interface RoundResult {
  /** 回合編號。 */
  readonly roundNumber: number;
  /** 本回合是否為平手加賽。 */
  readonly isTieBreaker: boolean;
  /** 平手加賽次數（正常回合為 0）。 */
  readonly tieBreakerAttempt: number;
  /** 本回合目標杯墊相對距離。 */
  readonly targetDistance: number;
  /** 本回合動摩擦減速度 μ。 */
  readonly friction: number;
  /** 所有參賽者的結算明細（依名次由佳至差排序）。 */
  readonly results: PlayerPushResult[];
  /** 本回合唯一最差並被淘汰的玩家 ID；若進入平手加賽或無淘汰則為 null。 */
  readonly eliminatedPlayerId: string | null;
  /** 被淘汰原因；無淘汰時為 null。 */
  readonly eliminationReason: EliminationReason | null;
  /** 是否需於下一階段針對最差名次平手者進行平手加賽。 */
  readonly isTieBreakerNext: boolean;
  /** 需參與平手加賽的玩家 ID 清單（無平手時為空陣列）。 */
  readonly tiedPlayerIds: string[];
  /** 若本回合淘汰後僅剩 1 名存活者，則為冠軍玩家 ID，否則為 null。 */
  readonly championPlayerId: string | null;
  /** 本回合結算後仍存活的所有玩家 ID 清單。 */
  readonly remainingAliveIds: string[];
}

/** 玩家遭淘汰時廣播的事件資料（用於「喝！」懲罰畫面與音效）。 */
export interface PlayerEliminatedEvent {
  /** 被淘汰玩家 ID。 */
  readonly playerId: string;
  /** 被淘汰玩家暱稱。 */
  readonly nickname: string;
  /** 被淘汰玩家代表色 Hex。 */
  readonly color: string;
  /** 淘汰發生的回合編號。 */
  readonly roundNumber: number;
  /** 淘汰原因。 */
  readonly reason: EliminationReason;
  /** 該玩家距離目標杯墊的誤差（掉落或棄權為 Infinity）。 */
  readonly distanceToTarget: number;
  /** 淘汰完成後場上剩餘的存活玩家人數。 */
  readonly remainingAliveCount: number;
}

/** 整場比賽結束後的單一名次項目。 */
export interface MatchStandingEntry {
  /** 最終名次（1 代表冠軍）。 */
  readonly rank: number;
  /** 玩家 ID。 */
  readonly playerId: string;
  /** 玩家暱稱。 */
  readonly nickname: string;
  /** 玩家代表色 Hex。 */
  readonly color: string;
  /** 被淘汰的回合編號；冠軍為 null。 */
  readonly eliminatedRound: number | null;
  /** 是否為本場冠軍。 */
  readonly isChampion: boolean;
}

/** 整場比賽產生冠軍後的結算摘要。 */
export interface MatchEndSummary {
  /** 房間代碼。 */
  readonly roomCode: string;
  /** 冠軍玩家 ID。 */
  readonly championPlayerId: string;
  /** 冠軍玩家暱稱。 */
  readonly championNickname: string;
  /** 本場總計進行的正常回合數。 */
  readonly totalRounds: number;
  /** 依最終名次排序的全體玩家排行榜。 */
  readonly standings: MatchStandingEntry[];
}

/** MockGameSync 產生 AI 機器人推瓶初速度時傳入的決策上下文。 */
export interface MockBotPushContext {
  /** 執行推瓶的 AI 機器人資料。 */
  readonly bot: BottlePushPlayer;
  /** 當前進行中的回合設定。 */
  readonly round: RoundConfig;
  /** 依當前目標距離與摩擦係數反推的正中杯墊理想初速度。 */
  readonly idealVelocity: number;
}

/** 建立 MockGameSync 實例時的設定選項。 */
export interface MockGameSyncOptions {
  /** 決定性 PRNG 種子（傳入數字時整場流程完全可重現）。 */
  readonly seed?: number;
  /** 自訂 [0, 1) 亂數函式（優先於 seed）。 */
  readonly rng?: () => number;
  /** AI 機器人數量（預設 3，範圍 0～7；連同本機玩家上限 8 人）。 */
  readonly botCount?: number;
  /** 快速模式：大幅縮短 AI 回應與回合轉場延遲，供自動化測試與快速體驗使用。 */
  readonly fastMode?: boolean;
  /** 覆寫每回合倒數毫秒數（預設為 roundTimeLimitSec * 1000 = 10_000）。 */
  readonly roundTimeLimitMs?: number;
  /** 覆寫 AI 推瓶延遲區間 [minMs, maxMs]。 */
  readonly botPushDelayRangeMs?: readonly [number, number];
  /** 覆寫回合結算後自動進入下一回合／冠軍結算的等待毫秒數。 */
  readonly nextRoundDelayMs?: number;
  /** 預設建立房間的代碼長度（4～6，預設 4）。 */
  readonly roomCodeLength?: number;
  /** 離線加入代碼時是否賦予本機玩家房主權限（預設 true，方便離線加入後直接開局）。 */
  readonly joinAsHost?: boolean;
  /** 是否嚴格要求 joinRoom 的代碼必須先存在於本實例（預設 false）。 */
  readonly strictRoomLookup?: boolean;
  /** 測試用鉤子：覆寫特定 AI 的推瓶初速度（回傳 null 表示棄權，undefined 使用內建 AI 分佈）。 */
  readonly botVelocityOverride?: (context: MockBotPushContext) => number | null | undefined;
}

/** MockGameSync 內部房間階段狀態。 */
export type MockRoomPhase = 'idle' | 'waiting' | 'pushing' | 'resolving_wait' | 'champion';

/** MockGameSync 專屬測試與除錯控制介面（不外洩至正式 GameSync 契約）。 */
export interface MockGameSyncControls {
  /** 模擬本機玩家斷線（等待室移除並移交房主；回合中當回合棄權）。 */
  simulateLocalDisconnect(): void;
  /** 模擬指定玩家斷線（等待室移除並移交房主；回合中當回合棄權）。 */
  simulatePlayerDisconnect(playerId: string): void;
  /** 於等待室動態新增一位 AI 機器人（房間已滿或非等待室時回傳 null）。 */
  simulateBotJoin(nickname?: string): BottlePushPlayer | null;
  /** 預先登記一個「遊戲已進行中」的房間代碼，供測試拒絕中途加入。 */
  registerStartedRoom(code: string): void;
  /** 取得目前連線狀態快照。 */
  getConnectionStatus(): ConnectionStatus;
  /** 取得目前內部階段狀態快照。 */
  getRoomPhase(): MockRoomPhase;
}
