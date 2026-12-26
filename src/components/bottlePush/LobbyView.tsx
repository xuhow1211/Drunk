/**
 * 推酒瓶（Bottle Push）線上多人大廳與等待室介面。
 *
 * 涵蓋：
 * - 大廳階段（`lobby`）：暱稱設定、代表色選擇、建立線上房間與 4～6 碼加入房間。
 * - 等待室階段（`waiting`）：房間代碼展示與複製、即時線上玩家列表（頭像霓虹色＋房主徽章）
 *   與房主「開始遊戲」操作（需至少 2 位線上玩家）。
 */

import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { Link } from 'react-router-dom';
import {
  BOTTLE_PUSH_CONFIG,
  PLAYER_NEON_PALETTE,
  normalizeRoomCode,
} from '../../lib/bottlePush';
import type { BottlePushPlayer } from '../../lib/bottlePush';
import {
  BottleIcon,
  CheckIcon,
  CopyIcon,
  CrownIcon,
  LogOutIcon,
  MusicNoteIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from '../Icons';

/** `LobbyView` 元件屬性。 */
export interface LobbyViewProps {
  /** 目前為大廳或等待室。 */
  readonly mode: 'lobby' | 'waiting';
  /** 線上即時連線服務是否已配置可用。 */
  readonly onlineAvailable: boolean;
  /** 預填的玩家暱稱（例如已登入會員的顯示名稱）。 */
  readonly defaultNickname?: string | null;
  /** 房間代碼（等待室時有值）。 */
  readonly roomCode: string | null;
  /** 本機玩家 ID。 */
  readonly localPlayerId: string | null;
  /** 房間內線上玩家名單。 */
  readonly players: readonly BottlePushPlayer[];
  /** 是否為房主。 */
  readonly isHost: boolean;
  /** 非同步操作載入旗標。 */
  readonly busy: boolean;
  /** 顯示於介面上的錯誤訊息。 */
  readonly errorMessage: string | null;
  /** 音效靜音狀態與切換。 */
  readonly isMuted: boolean;
  readonly onToggleMute: () => void;
  /** 背景節奏 loop 開關。 */
  readonly isBgmEnabled: boolean;
  readonly onToggleBgm: () => void;
  /** 建立房間回呼。 */
  readonly onCreateRoom: (options: { nickname: string; preferredColor: string }) => void;
  /** 加入房間回呼。 */
  readonly onJoinRoom: (code: string, options: { nickname: string; preferredColor: string }) => void;
  /** 開始遊戲回呼。 */
  readonly onStartGame: () => void;
  /** 離開房間回呼。 */
  readonly onLeaveRoom: () => void;
}

/**
 * 線上大廳與等待室浮層元件（懸浮於霓虹吧台動態背景上）。
 */
export function LobbyView({
  mode,
  onlineAvailable,
  defaultNickname,
  roomCode,
  localPlayerId,
  players,
  isHost,
  busy,
  errorMessage,
  isMuted,
  onToggleMute,
  isBgmEnabled,
  onToggleBgm,
  onCreateRoom,
  onJoinRoom,
  onStartGame,
  onLeaveRoom,
}: LobbyViewProps) {
  const [nickname, setNickname] = useState(() => defaultNickname?.trim() || '酒神玩家');
  const [nicknameEdited, setNicknameEdited] = useState(false);
  const [selectedColor, setSelectedColor] = useState<string>(PLAYER_NEON_PALETTE[0].hex);
  const [roomCodeInput, setRoomCodeInput] = useState('');
  const [copied, setCopied] = useState(false);

  // 若會員資料非同步載入完成且使用者尚未手動修改暱稱，自動帶入會員名稱
  useEffect(() => {
    if (!nicknameEdited && defaultNickname && defaultNickname.trim().length > 0) {
      setNickname(defaultNickname.trim());
    }
  }, [defaultNickname, nicknameEdited]);

  const handleJoinSubmit = (event: FormEvent) => {
    event.preventDefault();
    onJoinRoom(roomCodeInput, {
      nickname: nickname.trim() || '酒神玩家',
      preferredColor: selectedColor,
    });
  };

  const handleCopyCode = async () => {
    if (!roomCode) return;
    try {
      await navigator.clipboard.writeText(roomCode);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    }
  };

  const connectedCount = players.filter((p) => p.isConnected).length;
  const canStart = isHost && connectedCount >= BOTTLE_PUSH_CONFIG.minPlayers && !busy;

  return (
    <div className="absolute inset-0 z-20 flex flex-col items-center justify-between overflow-y-auto px-4 py-4 sm:py-6">
      {/* 頂部導覽與音效快捷列 */}
      <div className="flex w-full max-w-md items-center justify-between gap-2">
        <Link
          to="/"
          className="bp-spring-btn inline-flex min-h-[40px] items-center gap-1.5 rounded-full border border-white/15 bg-night-900/75 px-3.5 text-xs font-semibold text-ink-muted hover:text-ink"
        >
          ← 回到首頁
        </Link>

        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="bp-bgm-toggle"
            onClick={onToggleBgm}
            aria-pressed={isBgmEnabled}
            aria-label={isBgmEnabled ? '關閉夜店背景節奏' : '開啟夜店背景節奏'}
            className={`bp-spring-btn inline-flex h-10 items-center gap-1.5 rounded-full border px-3 text-xs font-semibold ${
              isBgmEnabled
                ? 'border-neon-purple/60 bg-neon-purple/20 text-neon-purple'
                : 'border-white/15 bg-night-900/75 text-ink-muted'
            }`}
          >
            <MusicNoteIcon width={15} height={15} />
            <span>節奏</span>
          </button>

          <button
            type="button"
            data-testid="bp-mute-toggle"
            onClick={onToggleMute}
            aria-pressed={isMuted}
            aria-label={isMuted ? '取消靜音' : '靜音所有音效'}
            className={`bp-spring-btn inline-flex h-10 w-10 items-center justify-center rounded-full border ${
              isMuted
                ? 'border-neon-pink/50 bg-neon-pink/15 text-neon-pink'
                : 'border-neon-cyan/50 bg-neon-cyan/15 text-neon-cyan'
            }`}
          >
            {isMuted ? <VolumeMuteIcon width={18} height={18} /> : <VolumeIcon width={18} height={18} />}
          </button>
        </div>
      </div>

      {/* 主面板：線上大廳或等待室 */}
      <div className="my-auto w-full max-w-md py-3">
        {mode === 'lobby' ? (
          <div className="panel animate-rise p-5 sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <span className="flex h-11 w-11 items-center justify-center rounded-2xl border border-neon-cyan/50 bg-neon-cyan/15 text-neon-cyan shadow-[0_0_20px_rgba(34,211,238,0.28)]">
                  <BottleIcon width={24} height={24} />
                </span>
                <div>
                  <h1 className="neon-text font-display text-2xl font-black tracking-tight">
                    推酒瓶
                  </h1>
                  <p className="text-xs text-ink-muted">滑動控力淘汰賽 · 誰最遠誰喝！</p>
                </div>
              </div>
              <span
                data-testid="bp-mode-badge"
                className="inline-flex items-center gap-1.5 rounded-full border border-neon-green/45 bg-neon-green/15 px-2.5 py-1 text-[11px] font-semibold text-neon-green"
              >
                <span className="h-1.5 w-1.5 rounded-full bg-neon-green shadow-[0_0_8px_#34d399]" />
                線上多人模式
              </span>
            </div>

            {!onlineAvailable ? (
              <div
                data-testid="bp-online-unavailable"
                className="rounded-2xl border border-neon-gold/45 bg-neon-gold/10 p-4 text-center"
              >
                <p className="text-sm font-bold text-neon-gold">線上即時連線服務尚未啟用</p>
                <p className="mt-1.5 text-xs leading-relaxed text-ink-muted">
                  推酒瓶為線上多人即時對戰遊戲，需要配置 Supabase 連線設定（VITE_SUPABASE_URL 與
                  VITE_SUPABASE_ANON_KEY）才能建立與加入房間。
                </p>
              </div>
            ) : (
              <>
                {/* 玩家暱稱與霓虹代表色 */}
                <div className="space-y-3">
                  <div>
                    <label
                      htmlFor="bp-nickname"
                      className="mb-1 block text-xs font-semibold text-ink-muted"
                    >
                      你的暱稱
                    </label>
                    <input
                      id="bp-nickname"
                      data-testid="bp-nickname-input"
                      type="text"
                      maxLength={14}
                      value={nickname}
                      onChange={(e) => {
                        setNicknameEdited(true);
                        setNickname(e.target.value);
                      }}
                      placeholder="輸入暱稱（例如：酒神玩家）"
                      className="w-full rounded-xl border border-white/15 bg-night-900/80 px-3.5 py-2.5 text-sm text-ink placeholder:text-ink-muted/50 focus:border-neon-cyan focus:outline-none"
                    />
                  </div>

                  <div>
                    <span className="mb-1.5 block text-xs font-semibold text-ink-muted">
                      選擇酒瓶霓虹代表色
                    </span>
                    <div className="flex flex-wrap gap-2">
                      {PLAYER_NEON_PALETTE.slice(0, 6).map((swatch) => {
                        const active = selectedColor === swatch.hex;
                        return (
                          <button
                            key={swatch.id}
                            type="button"
                            onClick={() => setSelectedColor(swatch.hex)}
                            aria-label={`選擇代表色 ${swatch.name}`}
                            aria-pressed={active}
                            className={`bp-spring-btn flex h-8 w-8 items-center justify-center rounded-full border-2 ${
                              active ? 'scale-110 border-white' : 'border-transparent opacity-75'
                            }`}
                            style={{
                              backgroundColor: `${swatch.hex}33`,
                              boxShadow: active ? `0 0 14px ${swatch.hex}` : undefined,
                            }}
                          >
                            <span
                              className="h-4 w-4 rounded-full"
                              style={{ backgroundColor: swatch.hex }}
                            />
                          </button>
                        );
                      })}
                    </div>
                  </div>
                </div>

                {/* 建立線上房間 */}
                <button
                  type="button"
                  data-testid="bp-create-room-btn"
                  disabled={busy}
                  onClick={() =>
                    onCreateRoom({
                      nickname: nickname.trim() || '酒神玩家',
                      preferredColor: selectedColor,
                    })
                  }
                  className="bp-spring-btn mt-4 flex min-h-[46px] w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-neon-purple via-neon-pink to-neon-cyan px-4 py-2.5 text-sm font-black tracking-wide text-night-900 shadow-[0_0_24px_rgba(251,113,133,0.38)] disabled:opacity-50"
                >
                  {busy ? '連線中……' : '建立房間'}
                </button>

                <div className="my-4 flex items-center gap-3">
                  <span className="h-px flex-1 bg-white/10" />
                  <span className="text-[11px] font-medium text-ink-muted">或輸入代碼加入好友房間</span>
                  <span className="h-px flex-1 bg-white/10" />
                </div>

                {/* 輸入 4～6 碼加入線上房間 */}
                <form onSubmit={handleJoinSubmit} className="flex gap-2">
                  <input
                    data-testid="bp-room-code-input"
                    type="text"
                    maxLength={6}
                    value={roomCodeInput}
                    onChange={(e) => setRoomCodeInput(normalizeRoomCode(e.target.value))}
                    placeholder="輸入 4～6 碼代碼"
                    aria-label="房間代碼"
                    className="min-w-0 flex-1 rounded-xl border border-white/15 bg-night-900/80 px-3.5 py-2.5 font-mono text-sm font-bold tracking-widest text-ink uppercase placeholder:font-sans placeholder:tracking-normal placeholder:text-ink-muted/50 focus:border-neon-cyan focus:outline-none"
                  />
                  <button
                    type="submit"
                    data-testid="bp-join-room-btn"
                    disabled={busy}
                    className="bp-spring-btn shrink-0 rounded-xl border border-neon-cyan/55 bg-neon-cyan/15 px-4 py-2.5 text-sm font-bold text-neon-cyan hover:bg-neon-cyan/25 disabled:opacity-50"
                  >
                    加入房間
                  </button>
                </form>
              </>
            )}

            {errorMessage ? (
              <p
                data-testid="bp-lobby-error"
                role="alert"
                className="mt-3 rounded-xl border border-neon-pink/50 bg-neon-pink/15 px-3 py-2 text-xs font-medium text-neon-pink"
              >
                {errorMessage}
              </p>
            ) : null}
          </div>
        ) : (
          /* 線上等待室畫面 */
          <div className="panel animate-rise p-5 sm:p-6">
            <div className="flex items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold tracking-wide text-neon-cyan">
                  線上等待室 · 分享房號給好友
                </p>
                <div className="mt-1 flex items-center gap-2">
                  <span
                    data-testid="bp-room-code"
                    className="font-mono text-3xl font-black tracking-[0.22em] text-ink"
                  >
                    {roomCode ?? '----'}
                  </span>
                  <button
                    type="button"
                    data-testid="bp-copy-code-btn"
                    onClick={handleCopyCode}
                    className="bp-spring-btn inline-flex h-8 items-center gap-1 rounded-lg border border-white/15 bg-white/5 px-2.5 text-xs font-semibold text-ink-muted hover:text-ink"
                  >
                    {copied ? <CheckIcon width={14} height={14} /> : <CopyIcon width={14} height={14} />}
                    <span>{copied ? '已複製' : '複製'}</span>
                  </button>
                </div>
              </div>

              <button
                type="button"
                data-testid="bp-leave-room-btn"
                onClick={onLeaveRoom}
                className="bp-spring-btn inline-flex h-9 items-center gap-1 rounded-xl border border-white/15 bg-white/5 px-3 text-xs font-semibold text-ink-muted hover:text-neon-pink"
              >
                <LogOutIcon width={15} height={15} />
                <span>離開</span>
              </button>
            </div>

            {/* 線上玩家名單 */}
            <div className="mt-4">
              <div className="mb-2 flex items-center justify-between text-xs text-ink-muted">
                <span>
                  線上玩家（{connectedCount} / {BOTTLE_PUSH_CONFIG.maxPlayers}）
                </span>
                <span className="text-[11px] text-neon-green">即時同步中</span>
              </div>

              <ul data-testid="bp-player-list" className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {players.map((player) => {
                  const isLocal = player.id === localPlayerId;
                  return (
                    <li
                      key={player.id}
                      data-testid="bp-waiting-player"
                      className="flex items-center gap-2.5 rounded-xl border border-white/10 bg-night-900/70 px-3 py-2"
                    >
                      <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full border-2 text-xs font-black text-white"
                        style={{
                          borderColor: player.color,
                          backgroundColor: `${player.color}28`,
                          boxShadow: `0 0 12px ${player.color}66`,
                        }}
                      >
                        {player.nickname.slice(0, 1)}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          <span className="truncate text-sm font-bold text-ink">
                            {player.nickname}
                          </span>
                          {isLocal ? (
                            <span className="rounded bg-neon-cyan/20 px-1.5 py-0.5 text-[10px] font-bold text-neon-cyan">
                              你
                            </span>
                          ) : null}
                        </div>
                        <div className="flex items-center gap-1.5 text-[11px] text-ink-muted">
                          {player.isHost ? (
                            <span className="inline-flex items-center gap-0.5 text-neon-gold">
                              <CrownIcon width={11} height={11} />
                              房主
                            </span>
                          ) : (
                            <span>已就緒</span>
                          )}
                        </div>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </div>

            {errorMessage ? (
              <p
                data-testid="bp-lobby-error"
                role="alert"
                className="mt-3 rounded-xl border border-neon-pink/50 bg-neon-pink/15 px-3 py-2 text-xs font-medium text-neon-pink"
              >
                {errorMessage}
              </p>
            ) : null}

            {/* 房主開始按鈕 */}
            <div className="mt-5">
              {isHost ? (
                <button
                  type="button"
                  data-testid="bp-start-game-btn"
                  disabled={!canStart}
                  onClick={onStartGame}
                  className="bp-spring-btn flex min-h-[46px] w-full items-center justify-center rounded-xl bg-gradient-to-r from-neon-cyan via-neon-purple to-neon-pink px-4 py-2.5 text-sm font-black tracking-wide text-white shadow-[0_0_24px_rgba(168,85,247,0.45)] disabled:cursor-not-allowed disabled:opacity-45"
                >
                  開始遊戲
                </button>
              ) : (
                <div className="rounded-xl border border-white/10 bg-night-900/60 py-3 text-center text-xs font-semibold text-ink-muted">
                  等待房主開始遊戲……
                </div>
              )}
              {connectedCount < BOTTLE_PUSH_CONFIG.minPlayers ? (
                <p className="mt-2 text-center text-[11px] text-neon-gold">
                  等待好友輸入房號加入（至少 {BOTTLE_PUSH_CONFIG.minPlayers} 位玩家即可開局）
                </p>
              ) : null}
            </div>
          </div>
        )}
      </div>

      {/* 底部簡短說明 */}
      <p className="text-center text-[11px] text-ink-muted/75">
        所有裝置共用同一套物理公式，僅同步推瓶初速度以確保公平對戰
      </p>
    </div>
  );
}
