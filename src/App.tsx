/**
 * 應用程式進入點與路由設定。
 *
 * 採 React Router 的「背景路由」模式：
 * 開啟配方抽屜時會 push 一筆 /recipe/:id 的網址紀錄，
 * 同時把原本頁面的 Location 存進路由 state，
 * 因此抽屜開啟時底下的頁面不會被卸載，關閉後也能回到原處。
 */
import { lazy, Suspense, useCallback, useEffect, useMemo } from 'react';
import type { ReactNode } from 'react';
import {
  BrowserRouter,
  Link,
  Route,
  Routes,
  useLocation,
  useNavigate,
  useParams,
} from 'react-router-dom';
import type { Location } from 'react-router-dom';
import { Layout } from './components/Layout';
import { useCocktails } from './hooks/useCocktails';
import { HOME_LOCATION } from './hooks/useRecipeNav';
import { BarMusicPlayer } from './components/BarMusicPlayer';
import { Home } from './pages/Home';

const RecipeDrawer = lazy(() =>
  import('./components/RecipeDrawer').then((module) => ({ default: module.RecipeDrawer })),
);
const Classic = lazy(() =>
  import('./pages/Classic').then((module) => ({ default: module.Classic })),
);
const Popular = lazy(() =>
  import('./pages/Popular').then((module) => ({ default: module.Popular })),
);
const Easy = lazy(() => import('./pages/Easy').then((module) => ({ default: module.Easy })));
const Match = lazy(() => import('./pages/Match').then((module) => ({ default: module.Match })));
const Auth = lazy(() => import('./pages/Auth').then((module) => ({ default: module.Auth })));
const GamesHome = lazy(() =>
  import('./pages/games/GamesHome').then((module) => ({ default: module.GamesHome })),
);
const GameRoomPage = lazy(() =>
  import('./pages/games/GameRoomPage').then((module) => ({ default: module.GameRoomPage })),
);
const GamePlayPage = lazy(() =>
  import('./pages/games/GamePlayPage').then((module) => ({ default: module.GamePlayPage })),
);
const BottlePushPage = lazy(() =>
  import('./pages/games/BottlePushPage').then((module) => ({ default: module.BottlePushPage })),
);

/** 懶載入路由切換時的輕量過渡畫面。 */
function RouteFallback() {
  return (
    <div className="flex min-h-[40vh] items-center justify-center px-6 text-center">
      <p className="text-sm text-ink-muted">頁面載入中……</p>
    </div>
  );
}

/**
 * 待資料就緒的顯示。
 */
function DataLoading() {
  return (
    <div className="flex min-h-[60vh] items-center justify-center px-6 text-center">
      <p className="text-sm text-ink-muted">資料載入中，請稍候……</p>
    </div>
  );
}

/**
 * 資料載入失敗的顯示。
 *
 * @param error 載入失敗的原因
 */
function DataError({ error }: { error: Error }) {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="font-display text-2xl font-black text-ink">資料載入失敗</p>
      <p className="text-sm text-ink-muted">{error.message}</p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="rounded-full border border-neon-purple/60 bg-neon-purple/15 px-5 py-2 text-sm font-semibold text-ink transition hover:bg-neon-purple/25"
      >
        重新載入
      </button>
    </div>
  );
}

/**
 * 資料守門元件：僅包住需要配方與食材資料的頁面，讓首頁、會員頁與遊戲頁可立即渲染
 * （材料選擇器等元件會在掛載時快取同步查詢結果，資料未就緒就掛載會拿到空內容）。
 *
 * @param children 就緒後要渲染的路由內容
 */
function DataGate({ children }: { children: ReactNode }) {
  const { loading, error } = useCocktails();
  if (loading) return <DataLoading />;
  if (error) return <DataError error={error} />;
  return <>{children}</>;
}

/**
 * 配方抽屜的路由元件。
 */
function RecipeRoute() {
  const { id } = useParams();
  const { recipes, byId, loading, error } = useCocktails();
  const navigate = useNavigate();
  const location = useLocation();

  const recipe = !loading && !error && id ? (byId.get(id) ?? null) : null;

  const related = useMemo(() => {
    if (!recipe) return [];
    return recipes
      .filter((item) => item.category === recipe.category && item.id !== recipe.id)
      .slice(0, 4);
  }, [recipe, recipes]);

  const state = location.state as { background?: Location | null } | null;
  const background = state?.background;

  const handleClose = useCallback(() => {
    // 背景是保底的首頁（代表由深層連結直接開啟抽屜）時直接回首頁，
    // 其餘情況回到開啟抽屜前的頁面。
    if (background && background !== HOME_LOCATION) navigate(-1);
    else navigate('/', { replace: true });
  }, [background, navigate]);

  if (!recipe) return null;

  return <RecipeDrawer recipe={recipe} onClose={handleClose} related={related} />;
}

/**
 * 直接輸入 /recipe/:id（沒有背景頁面）時的底層畫面。
 *
 * 若配方編號不存在，就不會有任何抽屜開啟，此時改顯示 404 頁，
 * 避免使用者看到「配方詳情已在右側開啟」卻找不到抽屜。
 */
function RecipeBackdrop() {
  const { id } = useParams();
  const { byId } = useCocktails();

  if (id && !byId.has(id)) return <NotFound />;

  return (
    <div className="flex min-h-screen items-center justify-center px-6 text-center">
      <p className="text-sm text-ink-muted">配方詳情已在右側開啟，關閉後即可回到首頁。</p>
    </div>
  );
}

/**
 * 找不到對應頁面時的顯示。
 */
function NotFound() {
  return (
    <div className="flex min-h-[60vh] flex-col items-center justify-center gap-3 px-6 text-center">
      <p className="neon-text font-display text-6xl font-black">404</p>
      <p className="text-sm text-ink-muted">這個頁面不存在，或配方編號有誤。</p>
      <Link
        to="/"
        className="rounded-full border border-neon-purple/60 bg-neon-purple/15 px-5 py-2 text-sm font-semibold text-ink transition hover:bg-neon-purple/25"
      >
        回到首頁
      </Link>
    </div>
  );
}

/**
 * 路由外層：依網址決定要渲染的頁面與抽屜。
 */
function Shell() {
  const location = useLocation();
  const state = location.state as { background?: Location } | null;
  const background = state?.background;

  return (
    <>
      {/* 主頁面：抽屜開啟時渲染背景頁面，保持底頁不被卸載 */}
      <Suspense fallback={<RouteFallback />}>
        <Routes location={background ?? location}>
          <Route element={<Layout />}>
            <Route path="/" element={<Home />} />
            <Route
              path="/classic"
              element={
                <DataGate>
                  <Classic />
                </DataGate>
              }
            />
            <Route
              path="/popular"
              element={
                <DataGate>
                  <Popular />
                </DataGate>
              }
            />
            <Route
              path="/easy"
              element={
                <DataGate>
                  <Easy />
                </DataGate>
              }
            />
            <Route
              path="/match"
              element={
                <DataGate>
                  <Match />
                </DataGate>
              }
            />
            <Route
              path="/recipe/:id"
              element={
                <DataGate>
                  <RecipeBackdrop />
                </DataGate>
              }
            />
            <Route path="/auth" element={<Auth />} />
            <Route path="/games" element={<GamesHome />} />
            <Route path="/games/bottle-push" element={<BottlePushPage />} />
            <Route path="/games/room/:roomId" element={<GameRoomPage />} />
            <Route path="/games/play/:sessionId" element={<GamePlayPage />} />
            <Route path="*" element={<NotFound />} />
          </Route>
        </Routes>
      </Suspense>

      {/* 配方抽屜：獨立的路由層 */}
      <Suspense fallback={null}>
        <Routes>
          <Route path="/recipe/:id" element={<RecipeRoute />} />
        </Routes>
      </Suspense>

      {/* 背景音面板：掛在最外層，換頁時不隨頁面卸載，音源因此不中斷 */}
      <BarMusicPlayer />
    </>
  );
}

/**
 * 路由變換時把捲動位置回到頂端；抽屜式背景路由（開配方抽屜）除外，
 * 避免底頁為了配合抽屜捲回頂端而跳動。
 */
function ScrollToTop() {
  const location = useLocation();
  useEffect(() => {
    const state = location.state as { background?: unknown } | null;
    if (state?.background) return;
    window.scrollTo(0, 0);
  }, [location]);
  return null;
}

/**
 * 應用程式根元件。
 */
export default function App() {
  return (
    <BrowserRouter>
      <ScrollToTop />
      <Shell />
    </BrowserRouter>
  );
}
