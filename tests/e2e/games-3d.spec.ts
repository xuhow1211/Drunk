/**
 * 3D 暗夜霓虹酒吧牌桌 E2E 情境測試（獨立離線 Mock，不需 Supabase 憑證）。
 *
 * 涵蓋：
 * - 非遊戲頁 0 KB vendor-three 隔離檢查（針對主建置埠 4173）
 * - 3D 舞台掛載、WebGL 就緒、預設蓋緊與 my-dice / role="img" DOM 契約
 * - 按住偷看、上滑偷看、常駐展開開關與釋放回蓋
 * - 喊牌脈衝、開盅大戲（reveal-panel / resolve-note / reveal-close / ack-panel 0／N → 1／N）、結算運鏡
 * - 3D/2D 與音效切換持久化、無 WebGL 自動降級 2D（0 pageerror）、prefers-reduced-motion
 * - 桌機 1440px 與手機 375px 無水平溢位、觸控目標 >= 44px
 */
import { expect, test } from '@playwright/test';
import {
  installGames3DMock,
  MOCK_SESSION_ID,
  OPPONENT_USERS,
  SELF_USER,
} from './helpers/games3dMock';

const MAIN_APP_URL = `http://127.0.0.1:${Number(process.env.E2E_PORT ?? 4173)}`;

test.describe('3D 吹牛骰子舞台與互動', () => {
  test.describe.configure({ mode: 'serial' });

  test('首頁與調酒瀏覽頁不載入 vendor-three chunk', async ({ page }) => {
    const threeRequests: string[] = [];
    page.on('request', (req) => {
      if (/vendor-three.*\.js/i.test(req.url())) {
        threeRequests.push(req.url());
      }
    });

    await page.goto(`${MAIN_APP_URL}/`);
    await page.waitForLoadState('networkidle');
    await page.goto(`${MAIN_APP_URL}/classic`);
    await page.waitForLoadState('networkidle');

    expect(threeRequests).toHaveLength(0);
  });

  test('3D 舞台就緒、預設蓋緊偷看互動與 E2E DOM 契約完整', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installGames3DMock(page, { playerCount: 6, initialRoundSecondsLeft: 25 });
    await page.goto(`/games/play/${MOCK_SESSION_ID}`);

    const stage = page.getByTestId('dice-3d-stage');
    await expect(stage).toBeVisible({ timeout: 30_000 });
    await expect(stage).toHaveAttribute('data-webgl-status', 'ready', { timeout: 30_000 });
    // 預設蓋緊
    await expect(stage).toHaveAttribute('data-peek-state', 'closed');

    // 保留既有 my-dice 與精確 3 顆 role="img" 骰面契約
    await expect(page.getByTestId('my-dice')).toHaveCount(1);
    await expect(page.getByRole('img', { name: /[1-6] 點/ })).toHaveCount(3);

    // 等 SHAKE_SLAM 過場結束進入 PEEK_IDLE（或若已進 PEEK_IDLE 也通過）
    await expect(stage).toHaveAttribute('data-scene-state', 'PEEK_IDLE', { timeout: 8_000 });

    // 按住偷看按鈕
    const holdBtn = page.getByTestId('peek-hold-btn');
    const holdBox = await holdBtn.boundingBox();
    expect(holdBox && holdBox.height >= 44).toBe(true);
    await holdBtn.dispatchEvent('pointerdown');
    await expect(stage).toHaveAttribute('data-peek-state', 'holding');
    await holdBtn.dispatchEvent('pointerup');
    await expect(stage).toHaveAttribute('data-peek-state', 'closed');

    // 畫布指標上滑偷看
    const canvas = stage.locator('canvas');
    const box = await canvas.boundingBox();
    expect(box).toBeTruthy();
    if (box) {
      const cx = box.x + box.width / 2;
      const cy = box.y + box.height * 0.72;
      await page.mouse.move(cx, cy);
      await page.mouse.down();
      await expect(stage).toHaveAttribute('data-peek-state', 'holding');
      await page.mouse.move(cx, cy - 60, { steps: 5 });
      await page.mouse.up();
      await expect(stage).toHaveAttribute('data-peek-state', 'closed');
    }

    // 常駐展開開關
    const pinBtn = page.getByTestId('peek-pin-toggle');
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'false');
    await pinBtn.click();
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'true');
    await expect(stage).toHaveAttribute('data-peek-state', 'pinned');
    await pinBtn.click();
    await expect(pinBtn).toHaveAttribute('aria-pressed', 'false');
    await expect(stage).toHaveAttribute('data-peek-state', 'closed');

    // 無水平溢位檢查
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(1);
    expect(pageErrors).toHaveLength(0);
  });

  test('喊牌、開盅浮動條、全員確認與結算狀態機即時同步', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    const mock = await installGames3DMock(page, { playerCount: 2, initialRoundSecondsLeft: 25 });
    await page.goto(`/games/play/${MOCK_SESSION_ID}`);

    const stage = page.getByTestId('dice-3d-stage');
    await expect(stage).toHaveAttribute('data-webgl-status', 'ready', { timeout: 30_000 });
    await mock.waitForRealtimeReady();

    // 本人喊牌 1 個 1 點
    await page.getByRole('button', { name: '喊 1 個 1 點' }).click();
    await expect(page.getByText(/目前喊牌：1 個 1 點/)).toBeVisible({ timeout: 5_000 });

    // 對手喊 3 個 5 點並進入倒數 ≤3 秒
    mock.pushRound({
      ...mock.getRound(),
      bid_count: 3,
      bid_face: 5,
      bid_user: OPPONENT_USERS[0]!.id,
      bid_seq: 2,
      current_seat: 1,
      deadline_at: new Date(Date.now() + 2600).toISOString(),
    });
    await expect(page.getByText(/目前喊牌：3 個 5 點/)).toBeVisible();
    await expect(page.getByText('即將逾時')).toBeVisible();

    // 開盅（round_end 帶 reveal，接著進入 round 2 await_ack）
    mock.pushRound({
      session_id: MOCK_SESSION_ID,
      round_no: 1,
      current_seat: 1,
      bid_count: 3,
      bid_face: 5,
      bid_user: OPPONENT_USERS[0]!.id,
      bid_seq: 2,
      deadline_at: new Date(Date.now() + 25_000).toISOString(),
      status: 'round_end',
      reveal: [
        { user_id: SELF_USER.id, dice: [1, 3, 5] },
        { user_id: OPPONENT_USERS[0]!.id, dice: [2, 5, 6] },
      ],
      resolve_note: '你質疑失敗！場上共 3 顆 5 點（含萬用 1 點）。',
    });
    mock.pushMyDice(2, [2, 4]);
    mock.pushRound(
      {
        session_id: MOCK_SESSION_ID,
        round_no: 2,
        current_seat: 1,
        bid_count: null,
        bid_face: null,
        bid_user: null,
        bid_seq: 0,
        deadline_at: new Date(Date.now() + 20_000).toISOString(),
        status: 'await_ack',
        reveal: null,
        resolve_note: null,
      },
      'INSERT',
    );

    await expect(page.getByTestId('reveal-panel')).toBeVisible({ timeout: 5_000 });
    await expect(page.getByTestId('resolve-note')).toContainText('質疑');
    await expect(stage).toHaveAttribute('data-scene-state', 'REVEAL_ALL');
    await expect(page.getByTestId('ack-panel')).toBeAttached();
    await expect(page.getByTestId('ack-progress')).toContainText('0／2');

    // 按確認收起開盅浮動條
    await page.getByTestId('reveal-close').click();
    await expect(page.getByTestId('reveal-panel')).toHaveCount(0);
    await expect(page.getByTestId('reveal-summary')).toBeVisible();
    await expect(page.getByTestId('ack-progress')).toContainText('1／2');

    // 進入結算勝利態
    mock.pushSession({
      ...mock.session,
      winner: SELF_USER.id,
      ended_at: new Date().toISOString(),
    });
    await expect(page.getByTestId('game-over')).toBeVisible({ timeout: 5_000 });
    await expect(stage).toHaveAttribute('data-scene-state', 'GAME_OVER_ORBIT');
    await expect(page.getByTestId('self-stats-text')).toContainText('勝率');
    expect(pageErrors).toHaveLength(0);
  });

  test('3D/2D 與音效切換持久化、無 WebGL 自動降級與減少動態相容', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await installGames3DMock(page, { playerCount: 4, initialRoundSecondsLeft: 25 });
    await page.goto(`/games/play/${MOCK_SESSION_ID}`);

    const viewToggle = page.getByTestId('view-mode-toggle');
    const sfxToggle = page.getByTestId('sfx-toggle');
    await expect(viewToggle).toHaveAttribute('aria-pressed', 'true', { timeout: 20_000 });
    await expect(sfxToggle).toHaveAttribute('aria-pressed', 'true');

    // 切換為 2D 與靜音並重整確認持久化
    await viewToggle.click();
    await sfxToggle.click();
    await expect(page.getByTestId('dice-3d-stage')).toHaveCount(0);
    await expect(viewToggle).toHaveAttribute('aria-pressed', 'false');
    await expect(sfxToggle).toHaveAttribute('aria-pressed', 'false');

    await page.reload();
    await expect(page.getByTestId('view-mode-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('sfx-toggle')).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByTestId('my-dice')).toBeVisible();

    // 切回 3D 並驗證 prefers-reduced-motion
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.getByTestId('view-mode-toggle').click();
    await expect(page.getByTestId('dice-3d-stage')).toHaveAttribute('data-webgl-status', 'ready', {
      timeout: 30_000,
    });
    expect(pageErrors).toHaveLength(0);
  });

  test('瀏覽器不支援 WebGL 時自動無縫降級 2D 且零 pageerror', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.addInitScript(() => {
      const origGetContext = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function (
        this: HTMLCanvasElement,
        contextId: string,
        ...args: unknown[]
      ) {
        if (contextId === 'webgl2' || contextId === 'webgl' || contextId === 'experimental-webgl') {
          return null;
        }
        return (origGetContext as (...a: unknown[]) => RenderingContext | null).call(
          this,
          contextId,
          ...args,
        );
      } as typeof origGetContext;
    });

    await installGames3DMock(page, { playerCount: 3, initialRoundSecondsLeft: 25 });
    await page.goto(`/games/play/${MOCK_SESSION_ID}`);

    await expect(page.getByTestId('my-dice')).toBeVisible({ timeout: 20_000 });
    await expect(page.getByTestId('dice-3d-stage')).toHaveCount(0);
    await expect(page.getByTestId('view-mode-toggle')).toBeDisabled();
    await expect(page.getByTestId('view-mode-toggle')).toContainText('無 WebGL');
    expect(pageErrors).toHaveLength(0);
  });
});
