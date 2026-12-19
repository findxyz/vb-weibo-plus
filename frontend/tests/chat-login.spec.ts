import { expect, test } from '@playwright/test';
import { STORAGE_KEYS } from '../src/shared/storage-keys';
import {
  setupChatHarness,
  LONG_WEIBO_TEXT,
  atBottom,
  makeMessages,
  messageTime,
} from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_shows_login_expired_and_pauses_polling', async ({ page }) => {
  chat.loginValid = false;
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);

  const panel = page.locator('.login-expired');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.panel-state').first()).toHaveText('登录已失效');
  await expect(panel.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(page.locator('.message')).toHaveCount(3);

  await page.waitForTimeout(300);
  const cursorCount = chat.requests.filter((value) =>
    value.includes('/chat/messages/cursor'),
  ).length;
  const groupsCount = chat.requests.filter((value) => value === 'GET /chat/groups').length;
  await page.waitForTimeout(1400);
  expect(chat.requests.filter((value) => value.includes('/chat/messages/cursor')).length).toBe(
    cursorCount,
  );
  expect(chat.requests.filter((value) => value === 'GET /chat/groups').length).toBe(groupsCount);
});

test('chat_scans_qr_and_reinitializes', async ({ page }) => {
  chat.loginValid = false;
  chat.qrHold = true;
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await expect(page.locator('.login-expired')).toBeVisible();

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect.poll(() => chat.held.length).toBe(1);
  const button = page.locator('.login-expired button');
  await expect(button).toBeDisabled();
  await expect(button).toHaveText('📱 扫码中…');

  await expect(page.locator('.login-expired img')).toBeVisible({ timeout: 6000 });
  const groupsBefore = chat.requests.filter((value) => value === 'GET /chat/groups').length;
  chat.loginValid = true;
  chat.releaseHeld();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect
    .poll(() => chat.requests.filter((value) => value === 'GET /chat/groups').length)
    .toBeGreaterThan(groupsBefore);
  await expect(page.locator('.message')).toHaveCount(3);

  const cursorBefore = chat.requests.filter((value) =>
    value.includes('/chat/messages/cursor'),
  ).length;
  await page.waitForTimeout(1500);
  expect(
    chat.requests.filter((value) => value.includes('/chat/messages/cursor')).length,
  ).toBeGreaterThan(cursorBefore);
});

test('chat_retries_unready_qr_images_quickly_and_stops_after_login', async ({ page }) => {
  await page.clock.install();
  chat.loginValid = false;
  chat.qrHold = true;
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
  await chat.openChat(page);
  const panel = page.locator('.login-expired');
  await panel.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect.poll(() => chat.held.length).toBe(1);
  await page.clock.runFor(3100);
  await expect.poll(() => imageRequests).toBe(1);
  await expect(panel.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 500;
  await page.clock.runFor(1100);
  await expect.poll(() => imageRequests).toBe(2);
  await expect(panel.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 200;
  await page.clock.runFor(1100);
  await expect(panel.getByAltText('扫码登录二维码')).toBeVisible();
  const image = await panel.getByAltText('扫码登录二维码').getAttribute('src');
  const loadedCount = imageRequests;
  await page.clock.runFor(9000);
  expect(imageRequests).toBe(loadedCount);
  imageStatus = 500;
  await page.clock.runFor(1100);
  await expect.poll(() => imageRequests).toBeGreaterThan(loadedCount);
  await expect(panel.getByAltText('扫码登录二维码')).toHaveAttribute('src', image!);
  chat.loginValid = true;
  chat.releaseHeld();
  await expect(panel).toHaveCount(0);
  const stoppedCount = imageRequests;
  await page.clock.runFor(30000);
  expect(imageRequests).toBe(stoppedCount);
  expect(chat.requests.filter((value) => value === 'POST /weibo/login/qr')).toHaveLength(1);
});

test('chat_reports_qr_login_failure_and_restores_the_button', async ({ page }) => {
  chat.loginValid = false;
  chat.qrStatus = 500;
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);

  const panel = page.locator('.login-expired');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(panel.locator('.panel-state').nth(1)).toHaveText('扫码登录失败，请重新扫码。');
  await expect(panel.getByRole('button', { name: '📱 扫码登录' })).toBeEnabled();
  await expect(panel.locator('.qr-loading')).toHaveText('暂无二维码');
});

test('chat_does_not_show_login_panel_when_valid', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.login-expired')).toHaveCount(0);
});

test('chat_respects_reduced_motion_for_login_feedback', async ({ page }) => {
  chat.loginValid = false;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await chat.openChat(page);
  const state = page.locator('.login-expired .panel-state').first();
  await expect(state).toBeVisible();
  const duration = await state.evaluate((element) =>
    parseFloat(getComputedStyle(element).animationDuration),
  );
  expect(duration).toBeLessThan(0.001);
});

test('chat_business_401_opens_login_recovery', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesStatus.set(1, 401);
  chat.loginValid = true;
  await chat.openChat(page);
  await expect(page.locator('.messages-state')).toContainText('本地消息暂时不可用');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 1500 });
});

test('chat_does_not_let_a_late_valid_status_hide_a_business_401', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/weibo/login/status', async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"valid":true}' });
  });
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesStatus.set(1, 401);
  await chat.openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  const response = page.waitForResponse((item) => item.url().endsWith('/weibo/login/status'));
  release();
  await response;
  await page.waitForTimeout(150);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
});

test('chat_opens_login_recovery_after_a_send_401', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.sendStatus = 401;
  await chat.openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息', exact: true });
  await input.fill('本地替身消息');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(input).toHaveValue('本地替身消息');
});

test('chat_expired_login_does_not_refresh_groups_on_focus', async ({ page }) => {
  await page.clock.pauseAt(Date.now());
  chat.loginValid = false;
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  const before = chat.requests.filter((request) => request === 'GET /chat/groups').length;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(250);
  expect(chat.requests.filter((request) => request === 'GET /chat/groups').length).toBe(before);
});

test('chat_qr_login_recovery_preserves_reading_position_and_shows_new_messages', async ({
  page,
}) => {
  chat.messagesByGid.set(1, makeMessages(1, 80, '历史消息'));
  await chat.openChat(page);
  await expect(page.locator('.message')).toHaveCount(50);

  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.locator('[data-mid="25"]')).toBeVisible();
  await page.locator('[data-mid="25"]').scrollIntoViewIfNeeded();
  const anchorBefore = await page
    .locator('[data-mid="25"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  const scrollBefore = await page.locator('.messages').evaluate((element) => element.scrollTop);

  chat.loginValid = false;
  chat.messagesStatus.set(1, 401);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 5000 });

  chat.messagesStatus.delete(1);
  chat.loginValid = true;
  const fresh = makeMessages(1, 5, '失效期间新消息').map((item, index) => ({
    ...item,
    mid: 81 + index,
    createdAt: messageTime(81 + index),
    savedAt: messageTime(81 + index),
    text: `失效期间新消息 ${81 + index}`,
  }));
  chat.messagesByGid.set(1, [...(chat.messagesByGid.get(1) ?? []), ...fresh]);

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '有新消息' })).toBeVisible();

  await expect(page.locator('[data-mid="25"]')).toBeVisible();
  const anchorAfter = await page
    .locator('[data-mid="25"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  const scrollAfter = await page.locator('.messages').evaluate((element) => element.scrollTop);
  expect(Math.abs(anchorAfter - anchorBefore)).toBeLessThanOrEqual(2);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(2);
  expect(await atBottom(page)).toBe(false);
});

test('chat_qr_login_recovery_auto_follows_new_messages_when_following_at_bottom', async ({
  page,
}) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '群聊消息'));
  await chat.openChat(page);
  await expect(page.locator('[data-mid="60"]')).toBeVisible();

  const followButton = page.getByRole('button', { name: '滚到最新消息' });
  await followButton.click();
  await expect(followButton).toHaveAttribute('data-following', 'true');
  expect(await atBottom(page)).toBe(true);

  chat.loginValid = false;
  chat.messagesStatus.set(1, 401);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 5000 });

  chat.messagesStatus.delete(1);
  chat.loginValid = true;
  const fresh = makeMessages(1, 3, '恢复后新消息').map((item, index) => ({
    ...item,
    mid: 61 + index,
    createdAt: messageTime(61 + index),
    savedAt: messageTime(61 + index),
    text: `恢复后新消息 ${61 + index}`,
  }));
  chat.messagesByGid.set(1, [...(chat.messagesByGid.get(1) ?? []), ...fresh]);

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.locator('[data-mid="63"]')).toBeVisible();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(followButton).toHaveAttribute('data-following', 'true');
});

test('chat_qr_login_recovery_retries_failed_media_weibo_card_and_attitudes_in_place', async ({
  page,
}) => {
  await page.addInitScript((key: string) => {
    localStorage.setItem(key, '1');
  }, STORAGE_KEYS.CHAT_ATTITUDES);

  let expired = true;
  const items = makeMessages(1, 3, '媒体恢复');
  items[0].mediaType = 1;
  items[0].text = '分享图片';
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  items[1].mediaType = 10;
  items[1].text = '分享视频';
  items[1].previewUrl = '/chat/media?gid=1&mid=2&variant=preview';
  items[1].videoUrl = '/chat/media?gid=1&mid=2&variant=video';
  items[2].mediaType = 14;
  items[2].urlObjects = [
    {
      status: {
        idstr: '9001',
        isLongText: true,
        text: '长微博预览',
        biz_ids: [230444],
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  chat.attitudesStatus = 401;
  chat.attitudesPayload = {
    '1': [{ name: '赞', count: 2, selected: false }],
  };
  chat.loginValid = false;

  await page.route('**/chat/media?*', async (route) => {
    if (expired) {
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'expired' });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#086ce0"/></svg>',
    });
  });
  await page.route('**/chat/messages/weiboText?*', async (route) => {
    if (expired) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ msg: '登录已失效' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ text: LONG_WEIBO_TEXT }),
    });
  });

  await chat.openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(page.locator('[data-mid="1"] button.media-preview')).toBeHidden();
  await expect(page.locator('[data-mid="2"] button.video-preview img')).toBeHidden();
  await expect(page.locator('[data-mid="3"] .weibo-card [role="alert"]')).toContainText(
    '微博全文加载失败',
  );
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(0);

  expired = false;
  chat.loginValid = true;
  chat.attitudesStatus = 200;

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);

  await expect(page.locator('[data-mid="1"] button.media-preview')).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('[data-mid="1"] button.media-preview img')
        .evaluate((el) => (el as HTMLImageElement).naturalWidth),
    )
    .toBe(320);
  await expect(page.locator('[data-mid="2"] button.video-preview img')).toHaveAttribute(
    'data-loaded',
    'true',
  );
  await expect(page.locator('[data-mid="3"] .weibo-card-summary')).toContainText(
    '评论区可看论文全文。',
  );
  await expect(page.locator('[data-mid="3"] .weibo-card-video-cover img')).toHaveAttribute(
    'data-loaded',
    'true',
  );
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
});

test('chat_qr_login_recovery_reloads_initial_messages_when_initial_load_errored', async ({
  page,
}) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '首屏消息'));
  chat.messagesStatus.set(1, 401);
  chat.loginValid = false;

  await chat.openChat(page);
  await expect(page.locator('.messages-state')).toContainText('本地消息暂时不可用');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();

  chat.messagesStatus.delete(1);
  chat.loginValid = true;
  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('[data-mid="3"]')).toContainText('首屏消息 3');
});
