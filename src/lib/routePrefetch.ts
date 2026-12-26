/**
 * 懶載入路由與抽屜的預載工具。
 *
 * 在使用者滑鼠移入、鍵盤聚焦或觸控按下連結時提前觸發動態 import()，
 * 讓對應 chunk 在真正換頁前就完成下載與解析，消除「頁面載入中……」的短暫停頓。
 * 每個路徑只預載一次，不重複觸發。
 */

/** 各路由對應的動態載入函式（與 App.tsx 的 React.lazy 指向同一模組）。 */
const ROUTE_LOADERS: Record<string, () => Promise<unknown>> = {
  '/classic': () => import('../pages/Classic'),
  '/popular': () => import('../pages/Popular'),
  '/easy': () => import('../pages/Easy'),
  '/match': () => import('../pages/Match'),
  '/auth': () => import('../pages/Auth'),
  '/games': () => import('../pages/games/GamesHome'),
  '/games/bottle-push': () => import('../pages/games/BottlePushPage'),
};

/** 已觸發過預載的鍵值集合，避免重複呼叫。 */
const prefetched = new Set<string>();

/**
 * 預載指定路由的頁面 chunk（靜默忽略失敗，不影響正常導覽）。
 *
 * @param path 路由路徑（例如 '/match'、'/classic'）
 */
export function prefetchRoute(path: string): void {
  const loader = ROUTE_LOADERS[path];
  if (!loader || prefetched.has(path)) return;
  prefetched.add(path);
  void loader().catch(() => {
    prefetched.delete(path);
  });
}

/**
 * 預載配方詳情抽屜（RecipeDrawer）chunk，點擊卡片時即可瞬間開啟。
 */
export function prefetchRecipeDrawer(): void {
  const key = '__recipe_drawer__';
  if (prefetched.has(key)) return;
  prefetched.add(key);
  void import('../components/RecipeDrawer').catch(() => {
    prefetched.delete(key);
  });
}
