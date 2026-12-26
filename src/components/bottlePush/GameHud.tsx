/**
 * 推酒瓶（Bottle Push）遊戲中頂部 HUD、玩家頭像列、倒數計時與規則彈窗。
 *
 * 視覺規格：
 * - 上方頭像列：圓形霓虹外框（存活發光；淘汰灰階＋叉號動畫＋下沉淡出；已推瓶顯示就緒勾號）。
 * - 倒數計時：大字霓虹跳動數字，最後 3 秒轉紅並加速脈動。
 * - 回合資訊：顯示本回合編號／平手加賽、`本回合距離` 與當回合吧台摩擦手感提示。
 * - 音效與規則：提供全域靜音、夜店低頻節奏 loop 開關、規則說明彈窗與離開房間按鈕。
 */

import { useState } from 'react';
import {
  BOTTLE_PUSH_CONFIG,
  formatRelativeDistanceCm,
} from '../../lib/bottlePush';
import type { BottlePushPhase, BottlePushPlayer, RoundConfig } from '../../lib/bottlePush';
import {
  CheckIcon,
  CloseIcon,
  HelpCircleIcon,
  LogOutIcon,
  MusicNoteIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from '../Icons';

/** `GameHud` 元件屬性。 */
export interface GameHudProps {
  readonly phase: BottlePushPhase;
  readonly roomCode: string | null;
  readonly players: readonly BottlePushPlayer[];
  readonly localPlayerId: string | null;
  readonly roundConfig: RoundConfig | null;
  /** 推瓶倒數剩餘秒數（10 → 0）。 */
  readonly secondsLeft: number;
  /** 本機玩家是否已淘汰（觀戰模式）。 */
  readonly isLocalEliminated: boolean;
  /** 本機玩家於本回合是否已送出推力。 */
  readonly hasLocalPushed: boolean;
  /** 本機玩家於平手加賽中是否為安全旁觀者。 */
  readonly isSafeObserver: boolean;
  readonly isMuted: boolean;
  readonly onToggleMute: () => void;
  readonly isBgmEnabled: boolean;
  readonly onToggleBgm: () => void;
  readonly onLeaveRoom: () => void;
}

/** 依當回合摩擦係數相對基準值，回傳直覺的吧台滑度提示。 */
function describeFrictionFeel(friction: number): string {
  const ratio = friction / BOTTLE_PUSH_CONFIG.baseFriction;
  if (ratio <= 0.94) return '檯面偏滑';
  if (ratio >= 1.06) return '檯面偏澀';
  return '標準檯面';
}

/**
 * 遊戲進行中頂部 HUD 與規則彈窗元件。
 */
export function GameHud({
  phase,
  roomCode,
  players,
  localPlayerId,
  roundConfig,
  secondsLeft,
  isLocalEliminated,
  hasLocalPushed,
  isSafeObserver,
  isMuted,
  onToggleMute,
  isBgmEnabled,
  onToggleBgm,
  onLeaveRoom,
}: GameHudProps) {
  const [showRules, setShowRules] = useState(false);

  const isUrgent = secondsLeft <= BOTTLE_PUSH_CONFIG.urgentCountdownSec;
  const targetDistance = roundConfig?.targetDistance ?? BOTTLE_PUSH_CONFIG.initialTargetDistance;
  const displayDistance = formatRelativeDistanceCm(targetDistance);

  return (
    <>
      <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex flex-col gap-2 px-3 pt-2.5 sm:px-4 sm:pt-3">
        {/* 第一排：房號、回合距離與快捷控制 */}
        <div className="pointer-events-auto flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <button
              type="button"
              data-testid="bp-leave-room-btn"
              onClick={onLeaveRoom}
              aria-label="離開房間"
              className="bp-spring-btn flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-white/15 bg-night-900/75 text-ink-muted hover:text-neon-pink"
            >
              <LogOutIcon width={16} height={16} />
            </button>

            <div
              data-testid="bp-round-distance"
              className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-full border border-neon-pink/40 bg-night-900/80 px-3 py-1.5 text-xs shadow-[0_0_16px_rgba(251,113,133,0.18)]"
            >
              <span className="font-black text-neon-pink">
                {roundConfig?.isTieBreaker
                  ? `平手加賽 #${roundConfig.tieBreakerAttempt}`
                  : `第 ${roundConfig?.roundNumber ?? 1} 回合`}
              </span>
              <span className="font-semibold text-ink">本回合距離 {displayDistance}</span>
              {roundConfig ? (
                <span className="hidden text-[11px] text-neon-cyan/90 sm:inline">
                  · {describeFrictionFeel(roundConfig.friction)}
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {roomCode ? (
              <span className="hidden rounded-full border border-white/10 bg-night-900/75 px-2.5 py-1 font-mono text-[11px] font-bold tracking-widest text-ink-muted sm:inline-block">
                {roomCode}
              </span>
            ) : null}

            <button
              type="button"
              data-testid="bp-rules-btn"
              onClick={() => setShowRules(true)}
              aria-label="查看推酒瓶規則"
              className="bp-spring-btn flex h-9 w-9 items-center justify-center rounded-full border border-white/15 bg-night-900/75 text-ink-muted hover:text-ink"
            >
              <HelpCircleIcon width={17} height={17} />
            </button>

            <button
              type="button"
              data-testid="bp-bgm-toggle"
              onClick={onToggleBgm}
              aria-pressed={isBgmEnabled}
              aria-label={isBgmEnabled ? '關閉夜店背景節奏' : '開啟夜店背景節奏'}
              className={`bp-spring-btn flex h-9 w-9 items-center justify-center rounded-full border ${
                isBgmEnabled
                  ? 'border-neon-purple/60 bg-neon-purple/20 text-neon-purple'
                  : 'border-white/15 bg-night-900/75 text-ink-muted'
              }`}
            >
              <MusicNoteIcon width={16} height={16} />
            </button>

            <button
              type="button"
              data-testid="bp-mute-toggle"
              onClick={onToggleMute}
              aria-pressed={isMuted}
              aria-label={isMuted ? '取消靜音' : '靜音所有音效'}
              className={`bp-spring-btn flex h-9 w-9 items-center justify-center rounded-full border ${
                isMuted
                  ? 'border-neon-pink/55 bg-neon-pink/15 text-neon-pink'
                  : 'border-neon-cyan/55 bg-neon-cyan/15 text-neon-cyan'
              }`}
            >
              {isMuted ? <VolumeMuteIcon width={16} height={16} /> : <VolumeIcon width={16} height={16} />}
            </button>
          </div>
        </div>

        {/* 第二排：玩家頭像列（存活霓虹發光，淘汰灰階＋叉號＋下沉淡出） */}
        <div
          data-testid="bp-avatar-strip"
          className="no-scrollbar pointer-events-auto flex items-center justify-center gap-2.5 overflow-x-auto py-1"
        >
          {players.map((player) => {
            const eliminated = !player.isAlive;
            const isLocal = player.id === localPlayerId;
            const isActiveThisRound =
              roundConfig?.activePlayerIds.includes(player.id) ?? player.isAlive;
            return (
              <div
                key={player.id}
                data-testid="bp-player-avatar"
                data-eliminated={eliminated ? 'true' : 'false'}
                className={`flex shrink-0 flex-col items-center gap-0.5 transition-all duration-500 ${
                  eliminated ? 'translate-y-1.5 opacity-45 grayscale' : 'opacity-100'
                }`}
              >
                <div className="relative">
                  <span
                    className={`flex h-9 w-9 items-center justify-center rounded-full border-2 text-xs font-black text-white ${
                      isLocal ? 'ring-2 ring-white/50 ring-offset-1 ring-offset-night-900' : ''
                    }`}
                    style={{
                      borderColor: eliminated ? '#64748b' : player.color,
                      backgroundColor: eliminated ? 'rgba(51,65,85,0.5)' : `${player.color}2b`,
                      boxShadow:
                        eliminated || !isActiveThisRound
                          ? undefined
                          : `0 0 14px ${player.color}99`,
                    }}
                  >
                    {player.nickname.slice(0, 1)}
                  </span>

                  {/* 淘汰叉號動畫標記 */}
                  {eliminated ? (
                    <span className="bp-elim-x absolute -inset-0.5 flex items-center justify-center rounded-full bg-night-900/55 text-neon-pink">
                      <CloseIcon width={18} height={18} strokeWidth={2.6} />
                    </span>
                  ) : phase === 'pushing' && player.hasPushed ? (
                    <span className="absolute -right-1 -bottom-0.5 flex h-4 w-4 items-center justify-center rounded-full bg-neon-green text-night-900 shadow">
                      <CheckIcon width={11} height={11} strokeWidth={3} />
                    </span>
                  ) : null}
                </div>
                <span className="max-w-[54px] truncate text-[10px] font-semibold text-ink/90">
                  {player.nickname}
                </span>
              </div>
            );
          })}
        </div>

        {/* 第三排：推瓶階段倒數計時與狀態提示 */}
        {phase === 'pushing' ? (
          <div className="flex flex-col items-center gap-1 pt-0.5">
            <div
              key={secondsLeft}
              data-testid="bp-countdown"
              data-urgent={isUrgent ? 'true' : 'false'}
              className={`font-display text-4xl font-black tabular-nums leading-none tracking-tight sm:text-5xl ${
                isUrgent
                  ? 'bp-countdown-urgent text-[#ff3b5c] drop-shadow-[0_0_20px_rgba(255,59,92,0.85)]'
                  : 'bp-countdown-pop text-neon-cyan drop-shadow-[0_0_16px_rgba(34,211,238,0.65)]'
              }`}
            >
              {secondsLeft}
            </div>

            {isLocalEliminated ? (
              <span className="rounded-full border border-white/15 bg-night-900/80 px-3 py-0.5 text-[11px] font-semibold text-ink-muted">
                已淘汰 · 觀戰模式
              </span>
            ) : isSafeObserver ? (
              <span className="rounded-full border border-neon-green/45 bg-neon-green/15 px-3 py-0.5 text-[11px] font-semibold text-neon-green">
                本輪安全 · 觀看平手加賽
              </span>
            ) : hasLocalPushed ? (
              <span className="rounded-full border border-neon-cyan/45 bg-neon-cyan/15 px-3 py-0.5 text-[11px] font-semibold text-neon-cyan">
                已送出推力！等待其他玩家……
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* 規則說明彈窗 */}
      {showRules ? (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="推酒瓶遊戲規則"
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 px-4 backdrop-blur-sm"
          onClick={() => setShowRules(false)}
        >
          <div
            className="panel w-full max-w-sm p-5 text-left"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h2 className="neon-text font-display text-xl font-black">推酒瓶 · 規則說明</h2>
              <button
                type="button"
                onClick={() => setShowRules(false)}
                aria-label="關閉規則視窗"
                className="flex h-8 w-8 items-center justify-center rounded-full bg-white/10 text-ink-muted hover:text-ink"
              >
                <CloseIcon width={16} height={16} />
              </button>
            </div>

            <ul className="mt-3 space-y-2 text-xs leading-relaxed text-ink-muted">
              <li>
                <strong className="text-ink">1. 同步推瓶：</strong>
                每回合限時 10 秒，按住酒瓶向粉紅目標杯墊滑動推出；力道越大滑得越遠，逾時未推視同棄權。
              </li>
              <li>
                <strong className="text-ink">2. 淘汰與喝一口：</strong>
                所有玩家同步回放滑行結果，距離杯墊中心最遠、或滑出吧台碎杯／棄權者被淘汰並喝一口。
              </li>
              <li>
                <strong className="text-ink">3. 平手加賽：</strong>
                若有多名玩家並列最差（含同時碎杯或棄權），僅由平手玩家進行「平手加賽」分出勝負。
              </li>
              <li>
                <strong className="text-ink">4. 難度遞增：</strong>
                每回合杯墊距離會逐步拉遠，且吧台摩擦力有微幅隨機變化；精準停在杯墊正中心可觸發
                Perfect 特效！
              </li>
            </ul>

            <button
              type="button"
              onClick={() => setShowRules(false)}
              className="bp-spring-btn mt-4 w-full rounded-xl bg-neon-purple px-4 py-2.5 text-sm font-bold text-white"
            >
              我知道了
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
