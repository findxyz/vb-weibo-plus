import { expect, test } from '@playwright/test';
import { setupPostHarness } from './helpers/post-harness';

const post = setupPostHarness();

test('post_login_detects_invalid_status_without_hiding_local_reading_and_starts_only_on_click', async ({
  page,
}) => {
  post.loginPayload = { valid: false };
  await page.route('**/weibo/login/qr', (route) =>
    route.fulfill({ status: 500, json: { msg: '本地扫码失败' } }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  expect(post.requests.filter((value) => value.includes('/weibo/login/status'))).toHaveLength(1);
  expect(post.writeRequests).toHaveLength(0);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect(page.locator('.login-expired')).toContainText('扫码登录失败，请重新扫码。');
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeEnabled();
  await expect(page.locator('.qr-loading')).toHaveText('暂无二维码');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_login_requires_strict_true_but_status_failure_stays_quiet', async ({ page }) => {
  for (const payload of [{}, null, { valid: 'true' }, { valid: 1 }]) {
    post.loginPayload = payload;
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
    await expect(page.locator('.qr-loading')).toHaveCount(0);
  }
  post.loginStatus = 500;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('.login-expired')).toHaveCount(0);
});

for (const path of ['/post/bloggers', '/post/calendar', '/post/list']) {
  test(`post_login_reading_401_recovers_only_failed_active_query_${path.split('/').at(-1)}`, async ({
    page,
  }) => {
    if (path === '/post/bloggers') post.status = 401;
    if (path === '/post/calendar') post.calendarStatus = 401;
    if (path === '/post/list') post.listStatus = 401;
    await page.route('**/weibo/login/qr', async (route) => {
      post.status = post.calendarStatus = post.listStatus = 200;
      await route.fulfill({ json: {} });
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
    await expect(page.getByRole('alert')).toHaveCount(0);
    await page.getByRole('button', { name: '扫码登录', exact: true }).click();
    await expect(page.locator('.login-expired')).toHaveCount(0);
    await expect(page.locator('.post-content')).toContainText('第一行');
    expect(post.requests.filter((value) => value.includes('/weibo/login/status'))).toHaveLength(2);
    expect(post.writeRequests).toHaveLength(1);
    post.writeRequests = [];
  });
}

test('post_login_search_401_closes_modal_keeps_selection_and_failure_does_not_hide_prompt', async ({
  page,
}) => {
  await page.route('**/weibo/login/qr', (route) => route.fulfill({ status: 500, json: {} }));
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('searchbox', { name: '搜索博主' }).fill('第一');
  post.searchStatus = 401;
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('失效');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '高级搜索', exact: true })).toBeFocused();
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  await expect(page.getByRole('searchbox', { name: '搜索博主' })).toHaveValue('第一');
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect(page.locator('.login-expired')).toContainText('扫码登录失败');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_login_qr_polling_keeps_last_image_and_stops_on_success', async ({ page }, testInfo) => {
  const startTime = Date.parse('2026-08-05T00:00:00Z');
  await page.clock.pauseAt(startTime);
  post.loginPayload = { valid: false };
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/weibo/login/qr', async (route) => {
    await gate;
    await route.fulfill({ json: {} });
  });
  const images: string[] = [];
  let broken = false;
  await page.route('**/weibo/login/qr/image?*', (route) => {
    images.push(route.request().url());
    return route.fulfill({
      status: broken ? 404 : 200,
      contentType: 'image/svg+xml',
      body: broken
        ? 'Missing QR'
        : '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"><path d="M0 0h180v180H0z" fill="#2b2620"/></svg>',
    });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await page.clock.runFor(50);
  await expect(page.getByRole('button', { name: '扫码中…', exact: true })).toBeDisabled();
  await page.clock.runFor(2850);
  expect(images).toHaveLength(0);
  await page.clock.runFor(200);
  await expect(page.getByAltText('扫码登录二维码')).toBeVisible();
  const first = await page.getByAltText('扫码登录二维码').getAttribute('src');
  const firstCount = images.length;
  broken = true;
  await page.clock.runFor(10100);
  await expect.poll(() => images.length).toBeGreaterThan(firstCount);
  await expect(page.getByAltText('扫码登录二维码')).toHaveAttribute('src', first!);
  await page.screenshot({ path: testInfo.outputPath('post-qr.png') });
  post.loginPayload = { valid: true };
  finish();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  const stopped = images.length;
  await page.clock.runFor(30000);
  expect(images).toHaveLength(stopped);
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_login_retries_unready_qr_images_quickly', async ({ page }) => {
  await page.clock.install();
  post.loginPayload = { valid: false };
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let attempts = 0;
  await page.route('**/weibo/login/qr', async (route) => {
    attempts++;
    await gate;
    await route.fulfill({ json: {} });
  });
  let imageStatus = 204;
  let imageRequests = 0;
  await page.route('**/weibo/login/qr/image?*', (route) => {
    imageRequests++;
    return route.fulfill({
      status: imageStatus,
      contentType: 'image/svg+xml',
      body:
        imageStatus === 200
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"/>'
          : '',
    });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect.poll(() => attempts).toBe(1);
  await page.clock.runFor(3100);
  await expect.poll(() => imageRequests).toBe(1);
  await expect(page.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 500;
  await page.clock.runFor(1100);
  await expect.poll(() => imageRequests).toBe(2);
  await expect(page.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 200;
  await page.clock.runFor(1100);
  await expect(page.getByAltText('扫码登录二维码')).toBeVisible();
  expect(attempts).toBe(1);
  post.loginPayload = { valid: true };
  finish();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  const stoppedCount = imageRequests;
  await page.clock.runFor(30000);
  expect(imageRequests).toBe(stoppedCount);
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_login_qr_first_image_failure_timeout_and_explicit_retry', async ({ page }) => {
  await page.clock.install();
  post.loginPayload = { valid: false };
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let attempts = 0;
  await page.route('**/weibo/login/qr', async (route) => {
    attempts++;
    if (attempts === 1) await gate;
    await route.fulfill({ status: 500, json: {} }).catch(() => {});
  });
  let imageRequests = 0;
  await page.route('**/weibo/login/qr/image?*', (route) => {
    imageRequests++;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect.poll(() => attempts).toBe(1);
  await page.clock.runFor(3100);
  await expect(page.locator('.qr-loading')).toHaveText('正在获取二维码…');
  await page.clock.runFor(358000);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeEnabled();
  await expect(page.locator('.qr-loading')).toHaveText('暂无二维码');
  await expect(page.locator('.login-expired')).toContainText('扫码登录失败');
  expect(attempts).toBe(1);
  const stoppedCount = imageRequests;
  await page.clock.runFor(30000);
  expect(imageRequests).toBe(stoppedCount);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect.poll(() => attempts).toBe(2);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeEnabled();
  finish();
  expect(post.writeRequests).toHaveLength(2);
  post.writeRequests = [];
});

test('post_login_unmount_stops_polling_and_late_status_cannot_hide_pending_qr', async ({
  page,
}) => {
  await page.clock.install();
  post.listStatus = 401;
  let releaseStatus!: () => void;
  const statusGate = new Promise<void>((resolve) => {
    releaseStatus = resolve;
  });
  await page.route('**/weibo/login/status', async (route) => {
    await statusGate;
    await route.fulfill({ json: { valid: true } }).catch(() => {});
  });
  let releaseQr!: () => void;
  const qrGate = new Promise<void>((resolve) => {
    releaseQr = resolve;
  });
  await page.route('**/weibo/login/qr', async (route) => {
    await qrGate;
    await route.fulfill({ json: {} }).catch(() => {});
  });
  const images: string[] = [];
  await page.route('**/weibo/login/qr/image?*', (route) => {
    images.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect(page.getByRole('button', { name: '扫码中…', exact: true })).toBeDisabled();
  releaseStatus();
  await page.clock.runFor(3100);
  await expect(page.locator('.qr-loading')).toHaveText('正在获取二维码…');
  await expect(page.getByRole('button', { name: '扫码中…', exact: true })).toBeDisabled();
  await page.goto('about:blank');
  const count = images.length;
  await page.clock.runFor(30000);
  expect(images).toHaveLength(count);
  releaseQr();
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_login_late_valid_status_does_not_clear_a_new_reading_401', async ({ page }) => {
  post.listStatus = 401;
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/weibo/login/status', async (route) => {
    await gate;
    await route.fulfill({ json: { valid: true } });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  const response = page.waitForResponse('**/weibo/login/status');
  finish();
  await response;
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
});

test('post_login_completed_qr_does_not_poll_while_failed_reading_is_recovering', async ({
  page,
}) => {
  await page.clock.install();
  post.loginPayload = { valid: false };
  post.listStatus = 401;
  const images: string[] = [];
  await page.route('**/weibo/login/qr/image?*', (route) => {
    images.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await page.route('**/weibo/login/qr', (route) => {
    post.listStatus = 200;
    post.holdPath = '/post/list';
    post.holdResponse = true;
    return route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  await page.clock.runFor(3100);
  expect(images).toHaveLength(0);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeEnabled();
  post.holdResponse = false;
  post.releaseResponse!();
  await expect(page.locator('.post-content')).toContainText('第一行');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});
