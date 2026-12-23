/**
 * 酒吧背景音完整面板（懶載入模組）。
 *
 * 僅在使用者點擊右下角小喇叭鈕後才動態載入，
 * 避免把音訊控制邏輯、頻道表與完整控制面板塞進首屏主 bundle。
 */
import { useState, type ReactNode } from 'react';
import { useBarMusic } from '../hooks/useBarMusic';
import type { BarMusicController } from '../hooks/useBarMusic';
import {
  ChevronRightIcon,
  CloseIcon,
  MusicNoteIcon,
  PauseIcon,
  PlayIcon,
  ShuffleIcon,
  VolumeIcon,
  VolumeMuteIcon,
} from './Icons';

/** 手機版浮層根定位（見 index.css 的 .music-float-bottom）。 */
const FLOAT_BOTTOM_MOBILE = 'music-float-bottom';

/** 狀態對應的說明文字。 */
function statusLabel(
  status: BarMusicController['status'],
  synthReady: boolean,
): string {
  switch (status) {
    case 'connecting':
      return '連線中';
    case 'playing':
      return '播放中';
    case 'paused':
      return '已暫停';
    case 'offline':
      // 沒有使用者互動時 AudioContext 會停在 suspended，這時必須明確提示
      return synthReady ? '離線模式 · 合成環境音' : '離線模式 · 點一下即可啟動';
    case 'needs-gesture':
      return '等待播放';
    default:
      return '';
  }
}

/**
 * 等待使用者互動的提示卡。
 *
 * 由小喇叭鈕點開後呈現：文案只有「開始播放／不要背景音」兩種選擇。
 */
function NeedsGestureCard({ music }: { music: BarMusicController }) {
  return (
    <div
      className={`fixed right-3 z-50 w-[min(18rem,calc(100vw-2rem))] md:right-4 ${FLOAT_BOTTOM_MOBILE}`}
    >
      <div className="panel animate-rise border-neon-cyan/50 p-3 shadow-[0_0_44px_-10px_rgba(34,211,238,0.8)] md:p-4">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-neon-cyan/50 bg-neon-cyan/15 text-neon-cyan animate-pulse-neon"
            aria-hidden="true"
          >
            <MusicNoteIcon width={18} height={18} />
          </span>
          <div className="min-w-0">
            <p className="font-display text-sm font-bold text-neon-cyan">酒吧背景音</p>
            <p className="truncate text-[11px] text-ink-muted">{music.channel.nameZh}</p>
          </div>
        </div>

        <p className="mt-2 text-xs leading-snug text-ink md:text-sm md:leading-relaxed">
          點一下就開始播放「{music.channel.nameZh}」
        </p>
        <p className="mt-1 text-[11px] text-ink-muted">{music.channel.mood}</p>

        <div className="mt-2.5 flex items-center gap-2 md:mt-3">
          <button
            type="button"
            onClick={music.start}
            data-testid="bar-music-start"
            className="inline-flex items-center gap-1.5 rounded-full border border-neon-cyan/60 bg-neon-cyan/15 px-3 py-1.5 text-xs font-semibold text-neon-cyan transition hover:bg-neon-cyan/25 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-cyan md:px-4 md:py-2 md:text-sm"
          >
            <PlayIcon width={15} height={15} />
            開始播放
          </button>
          <button
            type="button"
            onClick={music.dismiss}
            className="rounded-full px-2 py-1.5 text-xs text-ink-muted transition hover:text-ink focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-cyan md:px-3"
          >
            不要背景音
          </button>
        </div>
      </div>
    </div>
  );
}

/** 統一的圖示按鈕。 */
function IconButton({
  label,
  testId,
  onClick,
  pressed,
  className = '',
  children,
}: {
  label: string;
  testId: string;
  onClick: () => void;
  pressed?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={label}
      aria-pressed={pressed}
      data-testid={testId}
      className={`relative flex h-6 w-6 shrink-0 items-center justify-center rounded-full transition before:absolute before:-inset-1.5 before:content-[''] before:rounded-full focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-cyan md:h-8 md:w-8 ${className}`}
    >
      {children}
    </button>
  );
}

/** 頻道名稱與狀態列。手機空間僅容納圖示列，名稱與狀態改由螢幕閱讀器與桌面版讀出。 */
function ChannelInfo({ music, isPlaying }: { music: BarMusicController; isPlaying: boolean }) {
  return (
    <div className="order-1 flex min-w-0 flex-1 items-center gap-2">
      <span
        className={[
          'hidden h-8 w-8 shrink-0 items-center justify-center rounded-full md:flex',
          'border border-neon-purple/40 bg-neon-purple/15 text-neon-purple',
          isPlaying ? 'animate-pulse-neon' : '',
        ].join(' ')}
        aria-hidden="true"
      >
        <MusicNoteIcon width={16} height={16} />
      </span>
      <div className="min-w-0">
        <p
          className="hidden truncate text-[10px] font-semibold text-ink md:block md:text-xs"
          title={music.channel.nameZh}
        >
          {music.channel.nameZh}
        </p>
        <p className="sr-only truncate text-[11px] text-ink-muted md:not-sr-only">
          {statusLabel(music.status, music.synthReady)}
        </p>
      </div>
    </div>
  );
}

/** 收合時的展開鈕。 */
function CollapsedChip({ onExpand }: { onExpand: () => void }) {
  return (
    <div className={`fixed right-3 z-50 md:right-4 ${FLOAT_BOTTOM_MOBILE}`}>
      <button
        type="button"
        onClick={onExpand}
        aria-label="展開酒吧背景音面板"
        data-testid="bar-music-expand"
        className="panel flex h-11 w-11 animate-rise items-center justify-center rounded-full border border-neon-cyan/50 bg-neon-cyan/10 text-neon-cyan shadow-[0_0_28px_-8px_rgba(34,211,238,0.7)] transition hover:bg-neon-cyan/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-cyan"
      >
        <MusicNoteIcon width={18} height={18} />
      </button>
    </div>
  );
}

/** 播放中的面板。 */
function MusicPanel({
  music,
  onCollapse,
}: {
  music: BarMusicController;
  onCollapse: () => void;
}) {
  const audible =
    music.status === 'playing' || (music.status === 'offline' && music.synthReady);
  const slider = (
    <div className="hidden min-w-0 md:order-7 md:block md:flex-1">
      <label className="sr-only" htmlFor="bar-music-volume">
        背景音音量
      </label>
      <input
        id="bar-music-volume"
        type="range"
        min={0}
        max={100}
        step={1}
        value={Math.round(music.volume * 100)}
        onChange={(event) => music.changeVolume(Number(event.target.value) / 100)}
        data-testid="bar-music-volume"
        className="h-1 w-full cursor-pointer appearance-none rounded-full bg-white/15 accent-neon-cyan"
      />
    </div>
  );

  return (
    <div className={`fixed right-3 z-50 md:right-4 ${FLOAT_BOTTOM_MOBILE}`}>
      <div
        className="panel animate-rise flex w-max max-w-[40vw] flex-wrap items-center gap-x-0.5 gap-y-1 px-1.5 py-1.5 md:w-[19rem] md:max-w-none md:gap-x-2.5 md:px-3 md:py-2.5"
        role="region"
        aria-label="酒吧背景音"
        data-testid="bar-music-panel"
      >
        <ChannelInfo music={music} isPlaying={audible} />

        <IconButton
          label="隨機換一個頻道"
          testId="bar-music-shuffle"
          onClick={music.playAnother}
          className="order-4 border border-white/15 bg-white/5 text-ink hover:bg-white/12 md:order-2"
        >
          <ShuffleIcon width={15} height={15} />
        </IconButton>

        <IconButton
          label="收合背景音面板"
          testId="bar-music-collapse"
          onClick={onCollapse}
          className="order-6 border border-white/10 text-ink-muted hover:text-ink md:order-4"
        >
          <ChevronRightIcon width={14} height={14} />
        </IconButton>

        <IconButton
          label="關閉背景音"
          testId="bar-music-close"
          onClick={music.dismiss}
          className="order-5 border border-white/10 text-ink-muted hover:text-ink md:order-3"
        >
          <CloseIcon width={14} height={14} />
        </IconButton>

        <span aria-hidden="true" className="order-4 hidden h-px w-full bg-white/10 md:block" />

        <IconButton
          label={audible ? '暫停背景音' : '播放背景音'}
          testId="bar-music-toggle"
          onClick={music.toggle}
          pressed={audible}
          className="order-2 border border-neon-cyan/45 bg-neon-cyan/10 text-neon-cyan hover:bg-neon-cyan/20 md:order-5"
        >
          {audible ? <PauseIcon width={15} height={15} /> : <PlayIcon width={15} height={15} />}
        </IconButton>

        <IconButton
          label={music.isMuted ? '取消靜音' : '靜音'}
          testId="bar-music-mute"
          onClick={music.toggleMute}
          pressed={music.isMuted}
          className="order-3 border border-white/15 bg-white/5 text-ink hover:bg-white/12 md:order-6"
        >
          {music.isMuted ? (
            <VolumeMuteIcon width={15} height={15} />
          ) : (
            <VolumeIcon width={15} height={15} />
          )}
        </IconButton>

        {slider}
      </div>
    </div>
  );
}

/** 展開後的酒吧背景音完整面板。 */
export function BarMusicActive() {
  const music = useBarMusic();
  const [collapsed, setCollapsed] = useState(false);

  if (music.status === 'dismissed') return null;

  if (music.status === 'needs-gesture') {
    return <NeedsGestureCard music={music} />;
  }

  if (collapsed) return <CollapsedChip onExpand={() => setCollapsed(false)} />;

  return <MusicPanel music={music} onCollapse={() => setCollapsed(true)} />;
}
