/**
 * 「推酒瓶」（Bottle Push）端對端情境測試。
 *
 * 驗證：
 * 1. 首頁「喝酒遊戲」清單入口可點擊進入，且不影響既有「吹牛骰子」與不載入 vendor-three。
 * 2. 介面已切換為純「線上多人模式」（移除本機 Mock 與 AI 機器人設定）。
 * 3. Canvas 具備 `touch-action: none`、手機直式與桌機皆無橫向溢位，且音效／背景節奏切換正常。
 */

import { expect, test } from '@playwright/test';

test.describe('推酒瓶（Bottle Push）線上模式介面與整合', () => {
  test('首頁遊戲清單入口可進入推酒瓶，且不載入 vendor-three', async ({ page }) => {
    const pageErrors: string[] = [];
    const loadedScripts: string[] = [];

    page.on('pageerror', (err) => pageErrors.push(err.message));
    page.on('response', (res) => {
      if (res.url().endsWith('.js')) {
        loadedScripts.push(res.url());
      }
    });

    await page.goto('/');
    const tile = page.getByTestId('game-tile-bottle-push');
    await expect(tile).toBeVisible();
    await expect(tile).toContainText('推酒瓶');
    await expect(tile).toContainText('可玩');

    // 既有吹牛骰子入口仍在且不受影響
    await expect(page.getByRole('link', { name: /吹牛骰子/ })).toBeVisible();

    await tile.click();
    await expect(page).toHaveURL(/\/games\/bottle-push$/);
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'lobby');
    await expect(page.getByTestId('bottle-push-canvas')).toBeVisible();

    // 零 Three.js 載入且零未捕捉例外
    expect(loadedScripts.some((url) => url.includes('vendor-three'))).toBe(false);
    expect(pageErrors).toEqual([]);
  });

  test('僅保留線上多人模式、無本機 Mock UI、音效開關可用且版面無橫向溢位', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/games/bottle-push');
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'lobby');

    // 驗證顯示線上多人模式徽章，且不含本機 Mock／AI 對手文案
    const modeBadge = page.getByTestId('bp-mode-badge');
    await expect(modeBadge).toBeVisible();
    await expect(modeBadge).toContainText('線上多人模式');
    await expect(page.getByText('本機體驗模式')).toHaveCount(0);
    await expect(page.getByText('本機模擬對手數')).toHaveCount(0);

    // 驗證 Canvas touch-action: none 與無橫向溢位
    const touchAction = await page
      .getByTestId('bottle-push-canvas')
      .evaluate((el) => window.getComputedStyle(el).touchAction);
    expect(touchAction).toBe('none');

    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasHorizontalOverflow).toBe(false);

    // 驗證靜音與夜店背景節奏開關
    const muteBtn = page.getByTestId('bp-mute-toggle');
    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
    const bgmBtn = page.getByTestId('bp-bgm-toggle');
    await bgmBtn.click();
    await expect(bgmBtn).toHaveAttribute('aria-pressed', 'true');

    // 依部署環境是否配置 Supabase 驗證對應狀態：
    // 未配置時顯示線上服務未啟用說明；已配置時可進行房號格式驗證
    const unavailableCard = page.getByTestId('bp-online-unavailable');
    if (await unavailableCard.isVisible()) {
      await expect(unavailableCard).toContainText('線上即時連線服務尚未啟用');
    } else {
      await page.getByTestId('bp-room-code-input').fill('AB');
      await page.getByTestId('bp-join-room-btn').click();
      await expect(page.getByTestId('bp-lobby-error')).toBeVisible();
    }

    expect(pageErrors).toEqual([]);
  });
});
