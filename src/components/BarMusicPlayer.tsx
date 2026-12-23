/**
 * 酒吧背景音入口外殼（極輕量常駐層）。
 *
 * 首次進站僅渲染右下角小喇叭鈕，不載入音訊播放控制、頻道表與 Web Audio，
 * 也不向外部電台發起串流連線；使用者主動點擊後才以 React.lazy 動態載入
 * 完整控制面板（BarMusicActive）。
 */
import { lazy, Suspense, useState } from 'react';
import { MusicNoteIcon } from './Icons';

/** 與 lib/barMusic.ts 相同的關閉偏好儲存鍵（避免首屏引入整個 barMusic 模組）。 */
const BAR_MUSIC_DISMISSED_STORAGE_KEY = 'join-bar-music-dismissed';

/** 手機版浮層根定位（見 index.css 的 .music-float-bottom）。 */
const FLOAT_BOTTOM_MOBILE = 'music-float-bottom';

const BarMusicActive = lazy(() =>
  import('./BarMusicActive').then((module) => ({ default: module.BarMusicActive })),
);

/** 判斷使用者是否已表示不想聽背景音（支援舊版 sessionStorage 紀錄）。 */
function isDismissed(): boolean {
  try {
    if (window.localStorage.getItem(BAR_MUSIC_DISMISSED_STORAGE_KEY) === '1') return true;
    return window.sessionStorage.getItem(BAR_MUSIC_DISMISSED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/** 等待使用者點擊的右下小喇叭鈕。 */
function NeedsGestureChip({ onExpand }: { onExpand: () => void }) {
  return (
    <div className={`fixed right-3 z-50 md:right-4 ${FLOAT_BOTTOM_MOBILE}`}>
      <button
        type="button"
        onClick={onExpand}
        aria-label="開啟酒吧背景音提示"
        data-testid="bar-music-gesture-chip"
        className="panel relative flex h-11 w-11 animate-rise items-center justify-center rounded-full border border-neon-cyan/50 bg-neon-cyan/10 text-neon-cyan shadow-[0_0_28px_-8px_rgba(34,211,238,0.7)] transition hover:bg-neon-cyan/20 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-neon-cyan"
      >
        <MusicNoteIcon width={18} height={18} />
        <span
          aria-hidden="true"
          className="animate-pulse-neon absolute right-0.5 top-0.5 h-2.5 w-2.5 rounded-full bg-neon-cyan/90"
        />
      </button>
    </div>
  );
}

/**
 * 酒吧背景音面板入口。
 */
export function BarMusicPlayer() {
  const [dismissed] = useState(isDismissed);
  const [activated, setActivated] = useState(false);

  if (dismissed) return null;

  if (!activated) {
    return <NeedsGestureChip onExpand={() => setActivated(true)} />;
  }

  return (
    <Suspense fallback={null}>
      <BarMusicActive />
    </Suspense>
  );
}
