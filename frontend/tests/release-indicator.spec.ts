import { test, expect } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = vite.resolvedUrls!.local[0];
});

test.afterAll(async () => {
  await vite?.close();
});

test('post_sidebar_bottom_left_shows_update_dot_popover_and_persists_dismissal', async ({
  page,
}) => {
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/post/range', (route) => route.fulfill({ status: 204 }));
  await page.route(
    (url) => url.pathname === '/post/bloggers',
    (route) => route.fulfill({ json: [{ uid: 1, screenName: '测试博主' }] }),
  );
  await page.route(
    (url) => url.pathname === '/post/calendar',
    (route) => route.fulfill({ json: { months: [] } }),
  );
  await page.route(
    (url) => url.pathname === '/weibo/release/current',
    (route) => route.fulfill({ json: { currentVersion: 'weibo-plus-20261212' } }),
  );
  let releaseLatest: (() => void) | undefined;
  let latestCalls = 0;
  await page.route(
    (url) => url.pathname === '/weibo/release/latest',
    async (route) => {
      latestCalls += 1;
      if (latestCalls === 1) {
        await new Promise<void>((resolve) => {
          releaseLatest = resolve;
        });
      }
      await route.fulfill({
        json: {
          currentVersion: 'weibo-plus-20261212',
          latestVersion: 'weibo-plus-20261215',
          hasUpdate: true,
          releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases/tag/weibo-plus-20261215',
          downloadUrl:
            'https://github.com/findxyz/vb-weibo-plus/releases/download/weibo-plus-20261215/weibo-plus-rust.7z',
          assetName: 'weibo-plus-rust.7z',
          publishedAt: '2026-12-15T04:00:00Z',
          notes: '### 更新内容\n\n- 本地微博新增版本更新提示',
        },
      });
    },
  );

  await page.goto(`${baseUrl}post/index.html`);
  await expect(page.locator('.sidebar-version')).toHaveText('v20261212');
  await expect(page.locator('.release-dot')).toHaveCount(0);
  releaseLatest?.();
  const trigger = page.getByRole('button', { name: '发现新版本 v20261215' });
  await expect(trigger).toBeVisible();
  await expect(page.locator('.release-dot')).toBeVisible();

  await trigger.click();
  await expect(page.getByText('发现新版本')).toBeVisible();
  const sidebarBox = (await page.locator('.bloggers-sidebar').boundingBox())!;
  const popoverBox = (await page.locator('.release-popover').boundingBox())!;
  const leftGap = popoverBox.x - sidebarBox.x;
  const rightGap = sidebarBox.x + sidebarBox.width - 1 - (popoverBox.x + popoverBox.width);
  expect(leftGap).toBeGreaterThanOrEqual(10);
  expect(rightGap).toBeGreaterThanOrEqual(10);
  expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1);
  await page.setViewportSize({ width: 1000, height: 700 });
  const narrowSidebarBox = (await page.locator('.bloggers-sidebar').boundingBox())!;
  const narrowPopoverBox = (await page.locator('.release-popover').boundingBox())!;
  const narrowLeftGap = narrowPopoverBox.x - narrowSidebarBox.x;
  const narrowRightGap =
    narrowSidebarBox.x + narrowSidebarBox.width - 1 - (narrowPopoverBox.x + narrowPopoverBox.width);
  expect(narrowLeftGap).toBeGreaterThanOrEqual(10);
  expect(narrowRightGap).toBeGreaterThanOrEqual(10);
  expect(Math.abs(narrowLeftGap - narrowRightGap)).toBeLessThanOrEqual(1);
  await expect(page.getByText('当前版本：v20261212')).toBeVisible();
  await expect(page.getByText('最新版本：v20261215')).toBeVisible();
  await expect(page.getByText('本地微博新增版本更新提示')).toBeVisible();
  await expect(page.getByRole('link', { name: '下载更新' })).toHaveAttribute(
    'href',
    /weibo-plus-rust\.7z$/,
  );

  await page.getByRole('button', { name: '忽略' }).click();
  await expect(page.locator('.release-dot')).toHaveCount(0);

  await page.reload();
  await expect(page.locator('.sidebar-version')).toHaveText('v20261212');
  await expect(page.locator('.release-dot')).toHaveCount(0);
});

test('chat_sidebar_bottom_left_shows_update_dot_and_popover', async ({ page }) => {
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(
    (url) => url.pathname === '/weibo/release/current',
    (route) => route.fulfill({ json: { currentVersion: 'weibo-plus-20261212' } }),
  );
  await page.route(
    (url) => url.pathname === '/weibo/release/latest',
    (route) =>
      route.fulfill({
        json: {
          currentVersion: 'weibo-plus-20261212',
          latestVersion: 'weibo-plus-20261215',
          hasUpdate: true,
          releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases/tag/weibo-plus-20261215',
          downloadUrl:
            'https://github.com/findxyz/vb-weibo-plus/releases/download/weibo-plus-20261215/weibo-plus-rust.7z',
          assetName: 'weibo-plus-rust.7z',
          publishedAt: '2026-12-15T04:00:00Z',
          notes: '### 更新内容\n\n- 新增左下角更新提示',
        },
      }),
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('.sidebar-release-version')).toHaveText('v20261212');
  await expect(page.locator('.sidebar-release-dot')).toBeVisible();

  await page.getByRole('button', { name: '发现新版本 v20261215' }).click();
  await expect(page.getByText('当前版本：v20261212')).toBeVisible();
  await expect(page.getByText('最新版本：v20261215')).toBeVisible();
  const panelBox = (await page.locator('.groups-panel').boundingBox())!;
  const popoverBox = (await page.locator('.sidebar-release-popover').boundingBox())!;
  const leftGap = popoverBox.x - panelBox.x;
  const rightGap = panelBox.x + panelBox.width - 1 - (popoverBox.x + popoverBox.width);
  expect(leftGap).toBeGreaterThanOrEqual(8);
  expect(rightGap).toBeGreaterThanOrEqual(8);
  expect(Math.abs(leftGap - rightGap)).toBeLessThanOrEqual(1);
  await expect(page.locator('.sidebar-release-popover')).toHaveCSS(
    'border-color',
    'rgb(7, 95, 210)',
  );
  await expect(page.getByText('新增左下角更新提示')).toBeVisible();
  await expect(page.getByRole('link', { name: '下载更新' })).toHaveAttribute(
    'href',
    /weibo-plus-rust\.7z$/,
  );
});
