/**
 * 推酒瓶（Bottle Push）核心模組統一匯出入口。
 *
 * 嚴格遵守 `verbatimModuleSyntax: true`，將值匯出與型別匯出清楚分離，
 * 供渲染層與介面層單點引用。
 */

// --- 設定常數與色票工具 ---
export {
  ADAPTIVE_FPS_CONFIG,
  BAR_END,
  BAR_START,
  BOTTLE_PUSH_CONFIG,
  BOTTLE_START_POS,
  MIN_TARGET_DISTANCE,
  PARTICLE_BUDGET_TIERS,
  PLAYER_NEON_HEX_LIST,
  PLAYER_NEON_PALETTE,
  ROOM_CODE_ALPHABET,
  ROOM_CODE_DEFAULT_LENGTH,
  ROOM_CODE_MAX_LENGTH,
  ROOM_CODE_MIN_LENGTH,
  ROOM_CODE_PATTERN,
  getPlayerNeonColor,
} from './config';

// --- 物理運動學 ---
export {
  clamp,
  computeInitialVelocityFromSwipe,
  computeLiquidTilt,
  distanceToTarget,
  formatRelativeDistanceCm,
  isPerfectHit,
  sampleSlideAtTime,
  simulateSlide,
} from './physics';

// --- 規則引擎 ---
export {
  buildMatchStandings,
  createRoundConfig,
  evaluateRoundOutcome,
  generateRoomCode,
  normalizeRoomCode,
  validateRoomCode,
} from './rules';

// --- 線上多人同步層（Supabase Realtime） ---
export { GameSyncError } from './gameSync';
export { createSupabaseGameSync, isBottlePushOnlineAvailable } from './supabaseGameSync';

// --- Web Audio 合成音效引擎 ---
export {
  BOTTLE_BGM_ENABLED_KEY,
  BOTTLE_SFX_MUTED_KEY,
  DEFAULT_BGM_BPM,
  createBottleAudio,
  loadBottleBgmEnabled,
  loadBottleSfxMuted,
  saveBottleBgmEnabled,
  saveBottleSfxMuted,
} from './bottleAudio';

// --- 共用型別定義 ---
export type {
  BottlePushPhase,
  BottlePushPlayer,
  ConnectionStatus,
  CreateRoomOptions,
  EliminationReason,
  ForfeitReason,
  JoinRoomOptions,
  LiquidTiltState,
  MatchEndSummary,
  MatchStandingEntry,
  OnlineRoomPhase,
  ParticleBudgetSpec,
  ParticleBudgetTier,
  PlayerEliminatedEvent,
  PlayerNeonColor,
  PlayerPushResult,
  PlayerPushStatus,
  PlayerSubmission,
  RoomCodeValidationResult,
  RoomSessionInfo,
  RoundConfig,
  RoundResult,
  SimulateSlideOptions,
  SlideFrameSample,
  SlideSimulation,
  SupabaseGameSyncOptions,
  SwipeSample,
  Unsubscribe,
} from './types';

export type { GameSync, GameSyncErrorCode } from './gameSync';
export type { BottleAudio, BottleAudioOptions } from './bottleAudio';
export type {
  BottlePushRealtimeChannel,
  InternalSupabaseSyncOptions,
} from './supabaseGameSync';
