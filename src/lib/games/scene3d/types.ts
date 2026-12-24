/**
 * 3D 吹牛骰子舞台（暗夜霓虹酒吧牌桌）共用的純資料型別契約。
 *
 * 刻意不依賴 Three.js 或 DOM 型別，供純邏輯模組（Vitest Node 環境）、
 * 3D 場景控制器與 React 頁面共同引用。
 */
import type { GameRoundStatus, PlayerView, RevealEntry } from '../gameTypes';

/** 骰子點數聯集型別（1～6）。 */
export type DieFace = 1 | 2 | 3 | 4 | 5 | 6;

/** 3D 舞台鏡頭與動畫編排的 6 個明確狀態（對應 5 態編排，其中偷看分為蓋緊與掀開兩態）。 */
export type SceneChoreographyState =
  | 'SHAKE_SLAM'
  | 'PEEK_IDLE'
  | 'PEEK_OPEN'
  | 'BID_PULSE'
  | 'REVEAL_ALL'
  | 'GAME_OVER_ORBIT';

/** 遊戲檢視模式（3D 酒吧牌桌或 2D 經典介面）。 */
export type ViewMode = '3d' | '2d';

/** 開盅結果的完整不可變快照（保留原回合喊牌與輸家脈絡，避免切換至下一輪時遺失）。 */
export interface RevealSnapshot {
  /** 開盅所屬回合編號。 */
  readonly roundNo: number;
  /** 全員公開的骰子列（依席位排序）。 */
  readonly entries: readonly RevealEntry[];
  /** 開盅結果繁中說明文字。 */
  readonly note: string;
  /** 本輪最後一筆喊牌的數量（無前喊為 null）。 */
  readonly bidCount: number | null;
  /** 本輪最後一筆喊牌的點數（無前喊為 null）。 */
  readonly bidFace: number | null;
  /** 本輪最後一筆喊牌的玩家 userId。 */
  readonly bidUser: string | null;
  /** 發起質疑（或逾時開盅）的席位編號。 */
  readonly challengerSeat: number | null;
  /** 本輪落敗扣骰的玩家 userId。 */
  readonly loserUserId: string | null;
  /** 本次開盅是否直接結束整局遊戲。 */
  readonly isGameEnding: boolean;
}

/** 傳遞給 3D 場景控制器的完整回合視覺快照。 */
export interface DiceSceneSnapshot {
  /** 局 ID 字串（由 GameSession.sessionId 轉成字串，用作決定性隨機種子）。 */
  readonly sessionId: string;
  /** 目前回合編號（1 起算）。 */
  readonly roundNo: number;
  /** 目前回合狀態。 */
  readonly roundStatus: GameRoundStatus;
  /** 目前輪到行動的席位編號。 */
  readonly currentSeat: number;
  /** 本回合喊牌流水號（每次新喊牌遞增）。 */
  readonly bidSeq: number;
  /** 目前喊牌數量。 */
  readonly bidCount: number | null;
  /** 目前喊牌點數。 */
  readonly bidFace: number | null;
  /** 目前喊牌玩家 userId。 */
  readonly bidUser: string | null;
  /** 目前行動截止時間 ISO 字串（無倒數時為 null）。 */
  readonly deadlineAt: string | null;
  /** 每回合思考總秒數。 */
  readonly turnSeconds: number;
  /** 參考現在時間毫秒（與伺服器校時對齊）。 */
  readonly nowMs: number;
  /** 本局全部玩家視圖（含淘汰者）。 */
  readonly players: readonly PlayerView[];
  /** 自己的 userId（觀戰或未登入時為 null）。 */
  readonly selfUserId: string | null;
  /** 自己本回合的骰子陣列（尚未拿到或已淘汰時為 null）。 */
  readonly myDice: readonly number[] | null;
  /** 進行中的開盅檢視快照（非開盅檢視期為 null）。 */
  readonly reveal: RevealSnapshot | null;
  /** 勝者 userId（尚未分勝負為 null）。 */
  readonly winnerUserId: string | null;
  /** 僅於真正進入 SHAKE_SLAM 搖骰扣桌轉換時遞增的序號。 */
  readonly shakeNonce: number;
  /** 常駐展開開關（預設 false，蓋緊骰盅）。 */
  readonly peekPinned: boolean;
  /** 外部按住偷看狀態（例如由 2D 快捷條按鈕觸發）。 */
  readonly peekHolding: boolean;
  /** 是否啟用減少動態效果（prefers-reduced-motion）。 */
  readonly reducedMotion: boolean;
  /** 是否靜音音效與觸覺回饋。 */
  readonly sfxMuted: boolean;
}
