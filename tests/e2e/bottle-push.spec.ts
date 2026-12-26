/**
 * 「推酒瓶」（Bottle Push）端對端情境測試。
 *
 * 涵蓋計畫書驗收清單：
 * 1. 首頁「喝酒遊戲」清單入口可點擊進入，且不影響既有「吹牛骰子」與不載入 Three.js。
 * 2. 建立房間、4～6 碼加入房間驗證與等待室玩家列表流程。
 * 3. 滑動推瓶手勢（含誤觸點擊防護）、同步回放、淘汰結算、冠軍畫面與同房間「再來一局」。
 * 4. 靜音／背景節奏切換、規則說明彈窗與手機直式零橫向溢位、`touch-action: none` 檢查。
 */

import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

/** 在 Canvas 舞台上模擬由下往上的流暢推瓶滑動手勢。 */
async function performUpwardSwipe(page: Page, distanceRatio = 0.34, steps = 8) {
  const canvas = page.getByTestId('bottle-push-canvas');
  const box = await canvas.boundingBox();
  if (!box) {
    throw new Error('找不到 bottle-push-canvas 邊界框');
  }

  const startX = box.x + box.width * 0.5;
  const startY = box.y + box.height * 0.84;
  const endY = Math.max(box.y + 20, startY - box.height * distanceRatio);

  await page.mouse.move(startX, startY);
  await page.mouse.down();
  for (let i = 1; i <= steps; i += 1) {
    const t = i / steps;
    await page.mouse.move(startX, startY + (endY - startY) * t);
    await page.waitForTimeout(14);
  }
  await page.mouse.up();
}

test.describe('推酒瓶（Bottle Push）完整遊戲流程', () => {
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

  test('房間代碼驗證、建立房間、等待室與加入房間流程', async ({ page }) => {
    await page.goto('/games/bottle-push?mockFast=1');
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'lobby');

    // 無效代碼（過短與禁用字元）應顯示行內錯誤訊息
    await page.getByTestId('bp-room-code-input').fill('AB');
    await page.getByTestId('bp-join-room-btn').click();
    await expect(page.getByTestId('bp-lobby-error')).toBeVisible();

    // 輸入合法 4 碼直接加入離線模擬等待室
    await page.getByTestId('bp-nickname-input').fill('測試玩家');
    await page.getByTestId('bp-room-code-input').fill('ABCD');
    await page.getByTestId('bp-join-room-btn').click();

    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'waiting');
    await expect(page.getByTestId('bp-room-code')).toHaveText('ABCD');
    await expect(page.getByTestId('bp-waiting-player')).toHaveCount(4);
    await expect(page.getByTestId('bp-start-game-btn')).toBeEnabled();

    // 離開房間後改由建立房間流程進入
    await page.getByTestId('bp-leave-room-btn').click();
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'lobby');

    await page.getByTestId('bp-create-room-btn').click();
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'waiting');
    const codeText = (await page.getByTestId('bp-room-code').innerText()).trim();
    expect(codeText).toMatch(/^[A-HJKMNP-Z2-9]{4,6}$/);
  });

  test('完整遊玩至冠軍結算並於同房間再來一局（含誤觸防護、音效開關與無橫向溢位）', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/games/bottle-push?mockFast=1&mockSeed=2026');

    // 選擇 1 位 AI 對手以快速完整驗證 2 人對決 → 淘汰 → 冠軍 → 再來一局
    await page.getByRole('button', { name: '1', exact: true }).click();
    await page.getByTestId('bp-create-room-btn').click();
    await expect(page.getByTestId('bp-waiting-player')).toHaveCount(2);

    // 檢查音效與背景節奏開關
    const muteBtn = page.getByTestId('bp-mute-toggle');
    await muteBtn.click();
    await expect(muteBtn).toHaveAttribute('aria-pressed', 'true');
    const bgmBtn = page.getByTestId('bp-bgm-toggle');
    await bgmBtn.click();
    await expect(bgmBtn).toHaveAttribute('aria-pressed', 'true');

    // 開始遊戲
    await page.getByTestId('bp-start-game-btn').click();
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'pushing', {
      timeout: 5000,
    });

    // 驗證 HUD、倒數、本回合距離與 Canvas touch-action: none
    await expect(page.getByTestId('bp-round-distance')).toContainText('本回合距離');
    await expect(page.getByTestId('bp-countdown')).toBeVisible();
    await expect(page.getByTestId('bp-player-avatar')).toHaveCount(2);

    const touchAction = await page
      .getByTestId('bottle-push-canvas')
      .evaluate((el) => window.getComputedStyle(el).touchAction);
    expect(touchAction).toBe('none');

    // 無橫向溢位檢查
    const hasHorizontalOverflow = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth + 1,
    );
    expect(hasHorizontalOverflow).toBe(false);

    // 規則彈窗可開關
    await page.getByTestId('bp-rules-btn').click();
    await expect(page.getByRole('dialog', { name: '推酒瓶遊戲規則' })).toBeVisible();
    await page.getByRole('button', { name: '我知道了' }).click();

    // 輕點誤觸不應消耗本回合推瓶機會
    const canvasBox = await page.getByTestId('bottle-push-canvas').boundingBox();
    if (!canvasBox) throw new Error('找不到 canvas');
    await page.mouse.click(canvasBox.x + canvasBox.width * 0.5, canvasBox.y + canvasBox.height * 0.8);
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'pushing');

    // 執行向上推瓶，並持續應對可能出現的平手加賽直到分出冠軍
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const currentPhase = await page.getByTestId('bottle-push-page').getAttribute('data-phase');
      if (currentPhase === 'champion') {
        break;
      }
      if (currentPhase === 'pushing') {
        await performUpwardSwipe(page, 0.34 + attempt * 0.04);
      }
      await page.waitForTimeout(900);
    }

    // 驗證冠軍結算畫面出現
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'champion', {
      timeout: 15_000,
    });
    await expect(page.getByTestId('bp-champion-overlay')).toBeVisible();
    await expect(page.getByTestId('bp-champion-overlay')).toContainText('CHAMPION');

    // 點擊「再來一局」應於同房間展開新一局
    await page.getByTestId('bp-play-again-btn').click();
    await expect(page.getByTestId('bottle-push-page')).toHaveAttribute('data-phase', 'pushing', {
      timeout: 5000,
    });
    await expect(page.getByTestId('bp-round-distance')).toContainText('第 1 回合');
    expect(pageErrors).toEqual([]);
  });
});
