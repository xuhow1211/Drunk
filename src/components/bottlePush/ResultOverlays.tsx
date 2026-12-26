/**
 * 推酒瓶（Bottle Push）回合開場、回合結算／「喝！」懲罰與冠軍結算浮層元件。
 *
 * 對應計畫書介面與動畫細節：
 * - 回合開場：公布當前「第 N 回合／平手加賽」與「本回合距離」。
 * - 回合結算：排名逐條依序亮起（ease-out 階梯進場）、平手加賽標記、
 *   以及紅色霓虹「喝！」大字＋酒杯傾斜倒酒 SVG 動畫。
 * - 冠軍結算：金色霓虹皇冠（spring 落下）、冠軍頭像、最終排行榜與同房間「再來一局」按鈕。
 */

import { formatRelativeDistanceCm } from '../../lib/bottlePush';
import type {
  BottlePushPhase,
  BottlePushPlayer,
  EliminationReason,
  MatchEndSummary,
  PlayerEliminatedEvent,
  RoundConfig,
  RoundResult,
} from '../../lib/bottlePush';
import { CrownIcon, RefreshIcon } from '../Icons';

/** `ResultOverlays` 元件屬性。 */
export interface ResultOverlaysProps {
  readonly phase: BottlePushPhase;
  readonly roundConfig: RoundConfig | null;
  readonly roundResult: RoundResult | null;
  readonly eliminatedEvent: PlayerEliminatedEvent | null;
  readonly matchEndSummary: MatchEndSummary | null;
  readonly players: readonly BottlePushPlayer[];
  readonly localPlayerId: string | null;
  readonly isHost: boolean;
  readonly busy: boolean;
  readonly onPlayAgain: () => void;
  readonly onBackToLobby: () => void;
}

/** 將淘汰原因轉換為繁體中文說明。 */
function formatEliminationReason(reason: EliminationReason): string {
  switch (reason) {
    case 'fell_off':
      return '滑出吧台碎杯';
    case 'forfeit':
      return '逾時或斷線棄權';
    case 'farthest':
      return '距離目標杯墊最遠';
  }
}

/** 傾斜倒酒的霓虹酒杯內嵌 SVG（零 emoji）。 */
function PouringShotGlassSvg() {
  return (
    <svg
      width={44}
      height={44}
      viewBox="0 0 48 48"
      fill="none"
      aria-hidden="true"
      className="bp-glass-pour shrink-0 text-[#ff3b5c] drop-shadow-[0_0_12px_rgba(255,59,92,0.8)]"
    >
      <path
        d="M15 11h18l-2.6 24a2.5 2.5 0 0 1-2.5 2.2h-7.8a2.5 2.5 0 0 1-2.5-2.2L15 11Z"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path d="M16.5 21h15l-1.6 13.5h-11.8L16.5 21Z" fill="rgba(255,59,92,0.45)" />
      {/* 傾倒酒液流 */}
      <path
        d="M14 14c-3.5 2-5.5 6-5.5 11.5"
        stroke="#fda4af"
        strokeWidth="2.6"
        strokeLinecap="round"
      />
      <circle cx="8.5" cy="30" r="1.8" fill="#fda4af" />
      <circle cx="11" cy="35" r="1.4" fill="#ff3b5c" />
    </svg>
  );
}

/**
 * 回合過場、結算懲罰與冠軍慶祝浮層元件。
 */
export function ResultOverlays({
  phase,
  roundConfig,
  roundResult,
  eliminatedEvent,
  matchEndSummary,
  players,
  localPlayerId,
  isHost,
  busy,
  onPlayAgain,
  onBackToLobby,
}: ResultOverlaysProps) {
  // 1. 回合進場距離提示
  if (phase === 'round_intro' && roundConfig) {
    return (
      <div className="pointer-events-none absolute inset-0 z-25 flex items-center justify-center px-4">
        <div className="panel animate-rise flex flex-col items-center gap-1.5 border border-neon-cyan/45 px-7 py-5 text-center shadow-[0_0_32px_rgba(34,211,238,0.28)]">
          <span className="text-xs font-bold tracking-widest text-neon-pink uppercase">
            {roundConfig.isTieBreaker
              ? `平手加賽 · 第 ${roundConfig.tieBreakerAttempt} 輪`
              : `ROUND ${roundConfig.roundNumber}`}
          </span>
          <h2 className="neon-text font-display text-2xl font-black sm:text-3xl">
            {roundConfig.isTieBreaker ? '平手加賽！' : `第 ${roundConfig.roundNumber} 回合`}
          </h2>
          <p className="mt-0.5 text-sm font-bold text-ink">
            本回合距離{' '}
            <span className="text-neon-cyan">
              {formatRelativeDistanceCm(roundConfig.targetDistance)}
            </span>
          </p>
          <p className="text-[11px] text-ink-muted">限時 {roundConfig.timeLimitSec} 秒 · 準備推瓶</p>
        </div>
      </div>
    );
  }

  // 2. 回合結算排名與「喝！」懲罰畫面
  if (phase === 'round_end' && roundResult) {
    const isLocalEliminatedNow = eliminatedEvent?.playerId === localPlayerId;
    const tiedNames = roundResult.tiedPlayerIds
      .map((id) => players.find((p) => p.id === id)?.nickname ?? id)
      .join('、');

    return (
      <div className="pointer-events-none absolute inset-x-0 bottom-3 z-25 flex justify-center px-3 sm:bottom-5 sm:px-4">
        <div
          data-testid="bp-round-result"
          className="panel pointer-events-auto animate-rise w-full max-w-md border border-white/15 p-4 shadow-[0_12px_40px_rgba(0,0,0,0.65)]"
        >
          {/* 淘汰者「喝！」紅色霓虹大字＋酒杯倒酒動畫 */}
          {eliminatedEvent ? (
            <div
              data-testid="bp-drink-banner"
              className={`mb-3 flex items-center justify-between gap-3 rounded-2xl border px-4 py-3 ${
                isLocalEliminatedNow
                  ? 'border-[#ff3b5c] bg-[#ff3b5c]/22 shadow-[0_0_28px_rgba(255,59,92,0.45)]'
                  : 'border-[#ff3b5c]/65 bg-[#ff3b5c]/14'
              }`}
            >
              <div className="flex items-center gap-3">
                <PouringShotGlassSvg />
                <div>
                  <div className="flex items-baseline gap-2">
                    <span className="font-display text-3xl font-black tracking-tight text-[#ff3b5c] drop-shadow-[0_0_14px_rgba(255,59,92,0.85)]">
                      喝！
                    </span>
                    <span className="text-sm font-black text-ink">{eliminatedEvent.nickname}</span>
                  </div>
                  <p className="text-xs text-rose-200/90">
                    {formatEliminationReason(eliminatedEvent.reason)} · 本輪淘汰
                  </p>
                </div>
              </div>
            </div>
          ) : null}

          {/* 平手加賽徽章 */}
          {roundResult.isTieBreakerNext ? (
            <div
              data-testid="bp-tiebreaker-badge"
              className="mb-3 rounded-2xl border border-neon-gold/60 bg-neon-gold/15 px-4 py-2.5 text-center shadow-[0_0_20px_rgba(251,191,36,0.28)]"
            >
              <p className="font-display text-base font-black text-neon-gold">
                平手加賽！加賽一杯決定誰喝
              </p>
              <p className="mt-0.5 text-xs text-amber-100/90">加賽名單：{tiedNames}</p>
            </div>
          ) : null}

          {/* 排名逐條亮起 */}
          <div className="space-y-1.5">
            {roundResult.results.map((entry, idx) => {
              const isLoser = roundResult.eliminatedPlayerId === entry.playerId;
              const statusLabel =
                entry.status === 'perfect'
                  ? 'Perfect!'
                  : entry.status === 'fell_off'
                    ? '滑出碎杯'
                    : entry.status === 'forfeit'
                      ? '棄權'
                      : formatRelativeDistanceCm(entry.distanceToTarget);

              return (
                <div
                  key={entry.playerId}
                  data-testid="bp-rank-item"
                  style={{ animationDelay: `${idx * 90}ms` }}
                  className={`animate-rise flex items-center justify-between gap-2 rounded-xl border px-3 py-1.5 text-xs ${
                    isLoser
                      ? 'border-[#ff3b5c]/60 bg-[#ff3b5c]/15'
                      : entry.isPerfect
                        ? 'border-neon-gold/60 bg-neon-gold/15'
                        : 'border-white/10 bg-night-900/75'
                  }`}
                >
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="w-6 font-mono text-xs font-black text-ink-muted">
                      #{entry.rank}
                    </span>
                    <span
                      className="h-2.5 w-2.5 shrink-0 rounded-full"
                      style={{
                        backgroundColor: entry.color,
                        boxShadow: `0 0 8px ${entry.color}`,
                      }}
                    />
                    <span className="truncate font-bold text-ink">{entry.nickname}</span>
                  </div>
                  <span
                    className={`shrink-0 font-mono font-bold ${
                      entry.isPerfect
                        ? 'text-neon-gold'
                        : isLoser || entry.status === 'fell_off' || entry.status === 'forfeit'
                          ? 'text-[#ff3b5c]'
                          : 'text-neon-cyan'
                    }`}
                  >
                    {statusLabel}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  // 3. 冠軍結算與同房間再來一局
  if (phase === 'champion' && matchEndSummary) {
    const champion = players.find((p) => p.id === matchEndSummary.championPlayerId);
    const championColor = champion?.color ?? '#fbbf24';

    return (
      <div className="absolute inset-0 z-30 flex items-center justify-center overflow-y-auto px-4 py-6">
        <div
          data-testid="bp-champion-overlay"
          className="panel animate-rise w-full max-w-md border border-neon-gold/55 p-6 text-center shadow-[0_0_45px_rgba(251,191,36,0.3)]"
        >
          {/* 金色霓虹皇冠 ＋ 冠軍頭像 */}
          <div className="flex flex-col items-center">
            <span className="bp-crown-drop text-neon-gold drop-shadow-[0_0_16px_rgba(251,191,36,0.9)]">
              <CrownIcon width={36} height={36} />
            </span>
            <div
              className="mt-1 flex h-16 w-16 items-center justify-center rounded-full border-2 text-2xl font-black text-white"
              style={{
                borderColor: '#fbbf24',
                backgroundColor: `${championColor}33`,
                boxShadow: `0 0 26px ${championColor}`,
              }}
            >
              {matchEndSummary.championNickname.slice(0, 1)}
            </div>

            <p className="mt-2 font-mono text-xs font-black tracking-[0.26em] text-neon-gold uppercase">
              CHAMPION
            </p>
            <h2 className="mt-0.5 font-display text-2xl font-black text-ink sm:text-3xl">
              冠軍誕生 · {matchEndSummary.championNickname}
            </h2>
            <p className="mt-1 text-xs text-ink-muted">
              歷經 {matchEndSummary.totalRounds} 回合激戰，穩坐今晚吧台之王！
            </p>
          </div>

          {/* 完整名次排行榜 */}
          <div className="mt-4 max-h-44 space-y-1.5 overflow-y-auto text-left">
            {matchEndSummary.standings.map((entry) => (
              <div
                key={entry.playerId}
                className={`flex items-center justify-between rounded-xl border px-3 py-1.5 text-xs ${
                  entry.isChampion
                    ? 'border-neon-gold/55 bg-neon-gold/15'
                    : 'border-white/10 bg-night-900/70'
                }`}
              >
                <div className="flex items-center gap-2">
                  <span className="w-6 font-mono font-black text-ink-muted">#{entry.rank}</span>
                  <span
                    className="h-2.5 w-2.5 rounded-full"
                    style={{ backgroundColor: entry.color }}
                  />
                  <span className="font-bold text-ink">{entry.nickname}</span>
                </div>
                <span className="text-[11px] font-semibold text-ink-muted">
                  {entry.isChampion
                    ? '冠軍存活'
                    : entry.eliminatedRound !== null
                      ? `第 ${entry.eliminatedRound} 回合淘汰`
                      : '已淘汰'}
                </span>
              </div>
            ))}
          </div>

          {/* 同房間再來一局與返回大廳 */}
          <div className="mt-5 flex flex-col gap-2 sm:flex-row">
            {isHost ? (
              <button
                type="button"
                data-testid="bp-play-again-btn"
                disabled={busy}
                onClick={onPlayAgain}
                className="bp-spring-btn flex min-h-[44px] flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-neon-gold via-neon-pink to-neon-purple px-4 py-2.5 text-sm font-black text-night-900 shadow-[0_0_24px_rgba(251,191,36,0.4)] disabled:opacity-50"
              >
                <RefreshIcon width={16} height={16} />
                <span>再來一局</span>
              </button>
            ) : (
              <div className="flex min-h-[44px] flex-1 items-center justify-center rounded-xl border border-white/10 bg-night-900/70 px-3 text-xs font-semibold text-ink-muted">
                等待房主發起再來一局……
              </div>
            )}

            <button
              type="button"
              data-testid="bp-back-lobby-btn"
              onClick={onBackToLobby}
              className="bp-spring-btn min-h-[44px] rounded-xl border border-white/15 bg-white/5 px-4 py-2.5 text-sm font-bold text-ink-muted hover:text-ink"
            >
              返回大廳
            </button>
          </div>
        </div>
      </div>
    );
  }

  return null;
}
