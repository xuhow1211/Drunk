# 推酒瓶（Bottle Push）開發與交付說明

本文件依《推酒瓶遊戲擴充計劃書（細緻視覺版）》之交付要求撰寫，提供以下三項核心指引：
1. **新增檔案與整合位置總覽**
2. **如何將 `GameSync` 替換為正式多人後端**
3. **難度與物理參數（摩擦力、目標距離、倒數時間、手勢靈敏度等）集中調整位置**

---

## 一、新增檔案與整合位置

「推酒瓶」採**完全獨立模組**設計，不耦合既有「吹牛骰子」與調酒配方資料，且零外部圖片／音檔依賴（純 HTML5 Canvas 2D ＋ Web Audio API 合成）。

### 1. 核心邏輯、物理、同步層與音效（`src/lib/bottlePush/`）
- `src/lib/bottlePush/config.ts`：集中管理所有物理常數、難度遞增參數、手勢靈敏度、房間代碼規則、玩家霓虹色票與動態效能降級預算。
- `src/lib/bottlePush/types.ts`：遊戲階段、玩家、回合設定、物理模擬與 `GameSync` 共用型別定義。
- `src/lib/bottlePush/physics.ts`：決定性線性減速運動學（`simulateSlide`、`sampleSlideAtTime`）、解析度無關的滑動轉初速度（`computeInitialVelocityFromSwipe`）與瓶內酒液慣性晃動（`computeLiquidTilt`）。
- `src/lib/bottlePush/rules.ts`：4～6 碼安全房號生成與驗證、每回合杯墊距離遞增與微幅隨機摩擦、淘汰／平手加賽判定（`evaluateRoundOutcome`）與最終名次計算（`buildMatchStandings`）。
- `src/lib/bottlePush/gameSync.ts`：`GameSync` 多人同步抽象介面與結構化錯誤（`GameSyncError`）。
- `src/lib/bottlePush/mockGameSync.ts`：無需後端即可完整體驗的本機 Mock 同步層（含 AI 對手、同步倒數、平手加賽、斷線重連與同房間再來一局）。
- `src/lib/bottlePush/bottleAudio.ts`：零檔案 Web Audio API 程序合成音效（滑行摩擦聲、停穩「叩」、Perfect 歡呼提示音、碎杯聲、倒數最後 3 秒心跳、淘汰低音鼓、奪冠慶祝與可切換的低頻夜店背景節奏 loop）。
- `src/lib/bottlePush/index.ts`：核心模組單一匯出入口。
- 單元測試：`physics.test.ts`、`rules.test.ts`、`mockGameSync.test.ts`、`bottleAudio.test.ts`。

### 2. 霓虹夜店視覺渲染、手勢與 UI 元件（`src/components/bottlePush/` & `src/pages/games/`）
- `src/components/bottlePush/particles.ts`：動態 FPS 效能降級追蹤與 7 組有界粒子／特效池（微塵霧氣、摩擦火花、漣漪／衝擊波、酒液飛濺、碎杯玻璃、彩帶星光雨、吧台濕痕、速度線、震屏）。
- `src/components/bottlePush/BottlePushRenderer.ts`：60fps 分層 Canvas 2D 夜店吧台渲染引擎（遠牆酒瓶架背光、`BAR`/`CHAMPION` 閃爍霓虹招牌、亮面反射吧台與青色霓虹燈條、呼吸發光目標杯墊、慣性晃動酒液玻璃瓶、同步回放與鏡頭跟隨、停點虛線量測）。
- `src/components/bottlePush/BottlePushCanvas.tsx`：DPR 自適應舞台與 Pointer Events 滑動手勢（`touch-action: none`、`setPointerCapture`）。
- `src/components/bottlePush/LobbyView.tsx`：大廳（建立／4～6 碼加入房間、暱稱與代表色）與等待室（即時玩家列表、房號複製、房主開局）。
- `src/components/bottlePush/GameHud.tsx`：玩家頭像列（存活發光／淘汰灰階叉號下沉）、10 秒跳動倒數（最後 3 秒轉紅脈動）、本回合距離提示、靜音／背景節奏切換與規則彈窗。
- `src/components/bottlePush/ResultOverlays.tsx`：回合開場提示、排名逐條亮起、紅色霓虹「喝！」＋酒杯倒酒動畫、平手加賽提示與冠軍金色皇冠／同房間「再來一局」結算頁。
- `src/pages/games/BottlePushPage.tsx`：頁面狀態機整合層。

### 3. 既有網站最小化整合點
- `src/pages/Home.tsx`：於首頁「喝酒遊戲」清單 `GAME_TILES` 第 2 格新增「推酒瓶」入口磚（導向 `/games/bottle-push`），完全不改動既有「吹牛骰子」。
- `src/components/Icons.tsx`：新增內嵌線條 SVG 圖示（`BottleIcon`、`CrownIcon`、`CopyIcon`、`HelpCircleIcon`、`LogOutIcon`、`RefreshIcon`）。
- `src/App.tsx`：註冊懶載入路由 `/games/bottle-push`（不經登入守門，確保本機 Mock 模式隨點即玩）。
- `src/lib/routePrefetch.ts`：加入 `/games/bottle-push` 路由預載設定。
- `src/index.css`：新增推酒瓶專用 GPU 動效（`transform` / `opacity`：霓虹光條 wipe、按鈕 spring 回彈、倒數跳動、倒酒動畫與皇冠落下）。

---

## 二、如何替換 `GameSync` 為正式多人後端

推酒瓶將所有網路與房間狀態完全隔離於 `src/lib/bottlePush/gameSync.ts` 的 `GameSync` 介面：

```ts
export interface GameSync {
  createRoom(options?: CreateRoomOptions): Promise<RoomSessionInfo>;
  joinRoom(code: string, options?: JoinRoomOptions): Promise<RoomSessionInfo>;
  onPlayerList(cb: (players: BottlePushPlayer[]) => void): Unsubscribe;
  startGame(): Promise<void>;
  submitPush(initialVelocity: number): Promise<void>;
  onRoundResult(cb: (result: RoundResult) => void): Unsubscribe;
  onPlayerEliminated(cb: (event: PlayerEliminatedEvent) => void): Unsubscribe;
  onRoundStart(cb: (round: RoundConfig) => void): Unsubscribe;
  onMatchEnd(cb: (summary: MatchEndSummary) => void): Unsubscribe;
  onConnectionChange(cb: (status: ConnectionStatus) => void): Unsubscribe;
  playAgain(): Promise<void>;
  leaveRoom(): Promise<void>;
  reconnect(): Promise<void>;
  dispose(): void;
}
```

### 替換步驟（3 步完成）
1. **建立正式同步實作檔**：於 `src/lib/bottlePush/` 新增例如 `wsGameSync.ts` 或 `supabaseGameSync.ts`，實作上述 `GameSync` 介面。
2. **伺服器端共用決定性公式（公平性保證）**：
   - 前端透過 `submitPush(initialVelocity)` **僅上傳標準化初速度**。
   - 後端（Node.js / Cloudflare Workers / Supabase Edge Functions）可直接匯入同一份 `src/lib/bottlePush/physics.ts` 與 `rules.ts`，在收到所有存活玩家初速度（或 10 秒倒數截止）後呼叫 `evaluateRoundOutcome(...)` 計算權威結果並廣播 `RoundResult`。
   - 等待室斷線時自名單移除並移交房主；回合中斷線則於該回合記錄 `forfeited: true, forfeitReason: 'disconnected'`。
3. **於單一工廠函式切換**：
   開啟 `src/pages/games/BottlePushPage.tsx`，將頂端的 `createBottlePushSync(...)` 由 `createControllableMockGameSync(...)` 改為回傳你的遠端實作（例如 `createWsGameSync(...)`），**Canvas 渲染、手勢、物理回放、音效與所有 UI 元件皆無須改動**。

---

## 三、難度與物理參數調整位置

所有可調參數皆集中在 **`src/lib/bottlePush/config.ts`** 中的 `BOTTLE_PUSH_CONFIG` 與 `PARTICLE_BUDGET_TIERS`：

| 參數名稱 | 預設值 | 說明 |
|---|---|---|
| `roundTimeLimitSec` | `10` | 每回合推瓶倒數秒數（逾時視同棄權） |
| `urgentCountdownSec` | `3` | 倒數轉紅、加速脈動與心跳音效門檻 |
| `baseFriction` | `0.85` | 基準動摩擦減速度 μ（數值越小越滑、越大越澀） |
| `frictionVariance` | `0.12` | 每回合摩擦係數隨機浮動比例（`±12%`） |
| `initialTargetDistance` | `0.52` | 第 1 回合目標杯墊的相對距離（起點 `0.12`、掉落邊緣 `1.00`） |
| `targetDistanceStep` | `0.06` | 每經過一個正常回合增加的杯墊距離 |
| `maxTargetDistance` | `0.86` | 杯墊距離上限（保留安全緩衝，避免無法停住） |
| `perfectThreshold` | `0.025` | 判定 `Perfect` 命中的最大中心誤差（相對單位） |
| `minSwipeDistanceRatio` | `0.04` | 防誤觸上滑死區比例（相對於舞台高度） |
| `swipeVelocityScale` | `0.62` | 手指滑速換算為物理初速度的倍率 |
| `minInitialVelocity` / `maxInitialVelocity` | `0.25` / `2.2` | 推瓶初速度上下限 |
| `barDisplayMeters` | `3.0` | 介面距離標籤換算基準（`3.0 m = 300 cm`） |
| `PARTICLE_BUDGET_TIERS` | `high` / `medium` / `low` / `reduced` | 依 FPS 動態自動降級之粒子上限與 Bloom／倒影開關 |

> 測試快捷參數：於網址加上 `?mockFast=1` 可啟用本機 Mock 快速節奏模式（加速 AI 回應與回合轉場），方便快速驗收整局至冠軍結算流程。
