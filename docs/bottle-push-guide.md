# 推酒瓶（Bottle Push）開發與交付說明

本文件依《推酒瓶遊戲擴充計劃書（細緻視覺版）》撰寫，涵蓋：
1. **新增檔案與整合位置總覽**
2. **線上多人同步架構（Supabase Realtime `GameSync`）**
3. **難度與物理參數（摩擦力、目標距離、倒數時間、手勢靈敏度等）集中調整位置**

---

## 一、新增檔案與整合位置

「推酒瓶」採**完全獨立模組**設計，不耦合既有「吹牛骰子」與調酒配方資料，且零外部圖片／音檔依賴（純 HTML5 Canvas 2D ＋ Web Audio API 合成）。

### 1. 核心邏輯、物理、線上同步與音效（`src/lib/bottlePush/`）
- `src/lib/bottlePush/config.ts`：集中管理所有物理常數、難度遞增參數、手勢靈敏度、房間代碼規則、玩家霓虹色票與動態效能降級預算。
- `src/lib/bottlePush/types.ts`：遊戲階段、玩家、回合設定、物理模擬與 `GameSync` 共用型別定義。
- `src/lib/bottlePush/physics.ts`：決定性線性減速運動學（`simulateSlide`、`sampleSlideAtTime`）、解析度無關的滑動轉初速度（`computeInitialVelocityFromSwipe`）與瓶內酒液慣性晃動（`computeLiquidTilt`）。
- `src/lib/bottlePush/rules.ts`：4～6 碼安全房號生成與驗證、每回合杯墊距離遞增與微幅隨機摩擦、淘汰／平手加賽判定（`evaluateRoundOutcome`）與最終名次計算（`buildMatchStandings`）。
- `src/lib/bottlePush/gameSync.ts`：`GameSync` 多人同步抽象介面與結構化錯誤（`GameSyncError`）。
- `src/lib/bottlePush/supabaseGameSync.ts`：基於專案既有 Supabase Realtime（Broadcast ＋ Presence）的線上即時多人同步層，**無需額外 SQL 資料表遷移即可運作**。
- `src/lib/bottlePush/bottleAudio.ts`：零檔案 Web Audio API 程序合成音效（滑行摩擦聲、停穩「叩」、Perfect 歡呼提示音、碎杯聲、倒數最後 3 秒心跳、淘汰低音鼓、奪冠慶祝與可切換的低頻夜店背景節奏 loop）。
- `src/lib/bottlePush/index.ts`：核心模組單一匯出入口。
- 單元測試：`physics.test.ts`、`rules.test.ts`、`supabaseGameSync.test.ts`、`bottleAudio.test.ts`。

### 2. 霓虹夜店視覺渲染、手勢與 UI 元件（`src/components/bottlePush/` & `src/pages/games/`）
- `src/components/bottlePush/particles.ts`：動態 FPS 效能降級追蹤與 7 組有界粒子／特效池。
- `src/components/bottlePush/BottlePushRenderer.ts`：60fps 分層 Canvas 2D 夜店吧台渲染引擎。
- `src/components/bottlePush/BottlePushCanvas.tsx`：DPR 自適應舞台與 Pointer Events 滑動手勢（`touch-action: none`、`setPointerCapture`）。
- `src/components/bottlePush/LobbyView.tsx`：線上大廳（建立／4～6 碼加入好友房間、暱稱與代表色）與即時等待室。
- `src/components/bottlePush/GameHud.tsx`：玩家頭像列（存活發光／淘汰灰階叉號下沉）、10 秒跳動倒數（最後 3 秒轉紅脈動）、本回合距離提示、靜音／背景節奏切換與規則彈窗。
- `src/components/bottlePush/ResultOverlays.tsx`：回合開場提示、排名逐條亮起、紅色霓虹「喝！」＋酒杯倒酒動畫、平手加賽提示與冠軍金色皇冠／同房間「再來一局」結算頁。
- `src/pages/games/BottlePushPage.tsx`：線上多人頁面狀態機整合層。

### 3. 既有網站最小化整合點
- `src/pages/Home.tsx`：於首頁「喝酒遊戲」清單 `GAME_TILES` 第 2 格新增「推酒瓶」入口磚（導向 `/games/bottle-push`），完全不改動既有「吹牛骰子」。
- `src/components/Icons.tsx`：新增內嵌線條 SVG 圖示（`BottleIcon`、`CrownIcon`、`CopyIcon`、`HelpCircleIcon`、`LogOutIcon`、`RefreshIcon`）。
- `src/App.tsx`：註冊懶載入路由 `/games/bottle-push`。
- `src/lib/routePrefetch.ts`：加入 `/games/bottle-push` 路由預載設定。
- `src/index.css`：新增推酒瓶專用 GPU 動效（`transform` / `opacity`）。

---

## 二、線上多人同步架構（`SupabaseGameSync`）

- 直接複用專案已配置的 `VITE_SUPABASE_URL` 與 `VITE_SUPABASE_ANON_KEY`，透過 `bottle-push:room:<ROOM_CODE>` Realtime 頻道連線。
- **公平性設計**：所有端點僅透過 `submitPush(initialVelocity)` 廣播標準化初速度，並共用同一份 `physics.ts` 與 `rules.ts` 決定性公式結算停點。
- **斷線與房主自動移交**：
  - 等待室離線會由 Presence 自動自名單移除，原房主離線時由最早加入的連線玩家自動接任房主。
  - 回合中斷線會自動標記為棄權（`forfeit: 'disconnected'`），確保比賽絕不卡死。
- 若日後想改接其他自架後端（例如獨立 WebSocket 或 Cloudflare Durable Objects），只需在 `src/pages/games/BottlePushPage.tsx` 替換 `createSupabaseGameSync(...)` 為新的 `GameSync` 實作即可。

---

## 三、難度與物理參數調整位置

所有可調參數皆集中在 **`src/lib/bottlePush/config.ts`** 中的 `BOTTLE_PUSH_CONFIG` 與 `PARTICLE_BUDGET_TIERS`：

| 參數名稱 | 預設值 | 說明 |
|---|---|---|
| `roundTimeLimitSec` | `10` | 每回合推瓶倒數秒數（逾時視同棄權） |
| `urgentCountdownSec` | `3` | 倒數轉紅、加速脈動與心跳音效門檻 |
| `baseFriction` | `1.65` | 基準動摩擦減速度 μ（較高阻尼以提升手機控力精準度） |
| `frictionVariance` | `0.12` | 每回合摩擦係數隨機浮動比例（`±12%`，有效區間 `[1.452, 1.848]`） |
| `initialTargetDistance` | `0.52` | 第 1 回合目標杯墊的相對距離（起點 `0.12`、掉落邊緣 `1.00`） |
| `targetDistanceStep` | `0.06` | 每經過一個正常回合增加的杯墊距離 |
| `maxTargetDistance` | `0.86` | 杯墊距離上限（保留安全緩衝，避免無法停住） |
| `perfectThreshold` | `0.025` | 判定 `Perfect` 命中的最大中心誤差（相對單位） |
| `minSwipeDistanceRatio` | `0.04` | 防誤觸上滑死區比例（相對於舞台高度） |
| `swipeVelocityScale` | `0.62` | 手指滑速換算為物理初速度的倍率 |
| `minInitialVelocity` / `maxInitialVelocity` | `0.25` / `2.6` | 推瓶初速度上下限 |
| `barDisplayMeters` | `3.0` | 介面距離標籤換算基準（`3.0 m = 300 cm`） |
| `PARTICLE_BUDGET_TIERS` | `high` / `medium` / `low` / `reduced` | 依 FPS 動態自動降級之粒子上限與 Bloom／倒影開關 |
