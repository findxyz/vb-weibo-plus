import { expect, test, type Locator } from '@playwright/test';
import { setupChatHarness, makeMessages, mediaBody } from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_plays_video_in_place_without_navigation', async ({ page }) => {
  const items = makeMessages(1, 2, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[1].previewUrl = '/chat/media?gid=1&mid=2&variant=preview';
  items[1].videoUrl = '/chat/media?gid=1&mid=2&variant=video';
  items[1].mediaType = 10;
  items[1].text = '分享视频';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  await expect(page.locator('[data-mid="1"] button.media-preview')).toHaveCount(1);
  await expect(page.locator('[data-mid="1"] video')).toHaveCount(0);
  await expect(page.locator('[data-mid="2"] button.video-preview')).toHaveCount(1);
  await expect(page.locator('[data-mid="2"] button.video-preview span')).toHaveCount(1);
  await expect(page.locator('[data-mid="2"] .bubble')).toHaveCount(0);

  await page.locator('[data-mid="2"] button.video-preview').click();
  const video = page.locator('[data-mid="2"] video.message-video');
  await expect(video).toHaveAttribute('src', '/chat/media?gid=1&mid=2&variant=video');
  await expect(video).toHaveAttribute('controls', '');
  await expect(page.locator('[data-mid="2"] button.video-preview')).toHaveCount(0);
  expect(page.url()).toContain('/chat/index.html');
});

test('chat_opens_original_image_and_closes_with_escape_or_backdrop', async ({ page }) => {
  const items = makeMessages(1, 1, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  const trigger = page.locator('[data-mid="1"] button.media-preview');
  const dialog = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.getByAltText('消息原图')).toHaveAttribute(
    'src',
    '/chat/media?gid=1&mid=1&variant=original',
  );
  await expect(dialog.getByAltText('消息原图')).toBeVisible();
  await expect(dialog.locator('.image-viewer-state')).toHaveText('');
  const scrollTop = await page.locator('.messages').evaluate((element) => element.scrollTop);

  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveJSProperty('open', true);
  await expect(trigger).toBeFocused();
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(scrollTop);

  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await page.mouse.click(5, 5);
  await expect(dialog).not.toHaveJSProperty('open', true);
  await expect(page.locator('article.message[data-mid="1"]')).toBeVisible();
});

test('chat_reserves_gif_sticker_space_before_the_image_loads', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const gif = Buffer.from(
    '474946383961c8006400800000ff000000ff002c00000000010001000002024401003b',
    'hex',
  );
  const items = makeMessages(1, 2, '消息');
  items[0] = {
    ...items[0],
    text: '[动画表情]',
    mediaType: 15,
    previewUrl: '/chat/image?url=https%3A%2F%2Fwx3.sinaimg.cn%2Flarge%2Fslow-sticker.gif',
  };
  chat.messagesByGid.set(1, items);
  let releaseGif!: () => void;
  const pendingGif = new Promise<void>((resolve) => {
    releaseGif = resolve;
  });
  await page.route('**/chat/image?*slow-sticker.gif', async (route) => {
    await pendingGif;
    await route.fulfill({ contentType: 'image/gif', body: gif });
  });
  await chat.openChat(page);

  const preview = page.locator('[data-mid="1"] button.media-preview');
  const image = preview.locator('img');
  const nextMessage = page.locator('[data-mid="2"]');
  try {
    await expect(preview).toBeVisible();
    const before = (await preview.boundingBox())!;
    const nextBefore = (await nextMessage.boundingBox())!;
    expect(before.height).toBeGreaterThan(100);
    await expect(image).toHaveCSS('opacity', '0');

    releaseGif();
    await expect(image).toHaveJSProperty('naturalWidth', 200);
    await expect(image).toHaveCSS('transition-property', 'opacity');
    await expect(image).toHaveCSS('opacity', '1');
    const after = (await preview.boundingBox())!;
    expect(after.y).toBe(before.y);
    expect(after.height).toBe(before.height);
    expect(after.width).toBe(240);
    expect((await nextMessage.boundingBox())!.y).toBe(nextBefore.y);
  } finally {
    releaseGif();
  }
});

test('chat_loops_a_gif_sticker_after_its_first_playback', async ({ page }) => {
  const gif = Buffer.from(
    '47494638376101000100800000ff000000ff00' +
      '21f90400140000002c0000000001000100000202440100' +
      '21f90400140000002c00000000010001000002024c01003b',
    'hex',
  );
  const url = '/chat/image?url=https%3A%2F%2Fwx3.sinaimg.cn%2Flarge%2Fsticker.gif';
  const [message] = makeMessages(1, 1, '[动画表情]');
  chat.messagesByGid.set(1, [{ ...message, mediaType: 15, previewUrl: url, originalUrl: url }]);
  await page.route('**/chat/image?*sticker.gif', (route) =>
    route.fulfill({ contentType: 'image/gif', body: gif }),
  );
  await chat.openChat(page);

  async function expectLoop(image: Locator) {
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth', 1);
    await page.waitForTimeout(500);
    const frame = await image.screenshot();
    await expect
      .poll(async () => (await image.screenshot()).equals(frame), {
        timeout: 2000,
        intervals: [50, 50, 50],
      })
      .toBe(false);
  }

  const trigger = page.locator('article[data-mid="1"]').getByRole('button', { name: '查看原图' });
  await expectLoop(trigger.locator('img'));
  await trigger.click();
  await expectLoop(page.getByAltText('消息原图'));
});

for (const context of ['messages', 'history'] as const) {
  test(`chat_image_viewer_keeps_preview_until_original_is_decoded_in_${context}`, async ({
    page,
  }) => {
    const items = makeMessages(1, 1, '图片消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    chat.messagesByGid.set(1, items);
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode;
      const control = window as Window & { releaseImageDecode?: () => void };
      HTMLImageElement.prototype.decode = function () {
        if (!this.src.includes('variant=original')) return decode.call(this);
        return new Promise<void>((resolve) => {
          control.releaseImageDecode = () => {
            void decode.call(this).then(resolve);
          };
        });
      };
    });
    await chat.openChat(page);
    const container =
      context === 'messages'
        ? page.locator('.messages-shell')
        : page.locator('dialog.history-dialog');
    if (context === 'history') {
      await page.getByRole('button', { name: '📜 聊天记录' }).click();
      await container.getByLabel('开始日期').fill('2026-08-05');
      await container.getByLabel('结束日期').fill('2026-08-07');
      await container.getByRole('button', { name: '🔍 查询' }).click();
      await container.locator('.history-result').click();
    }
    const response = page.waitForResponse((url) => url.url().includes('variant=original'));
    await container.locator('[data-mid="1"] button.media-preview').click();
    await response;
    const viewer = container.locator('dialog.image-viewer');
    await expect
      .poll(() =>
        viewer.getByAltText('消息原图').evaluate((image) => (image as HTMLImageElement).complete),
      )
      .toBe(true);
    await expect(viewer.getByAltText('消息预览')).toBeVisible();
    await expect(viewer.getByAltText('消息原图')).toBeHidden();
    await page.evaluate(() =>
      (window as Window & { releaseImageDecode?: () => void }).releaseImageDecode?.(),
    );
    await expect(viewer.getByAltText('消息原图')).toBeVisible();
    await expect(viewer.getByAltText('消息预览')).toHaveCount(0);
  });

  test(`chat_image_viewer_shows_preview_while_original_is_pending_in_${context}`, async ({
    page,
  }) => {
    const items = makeMessages(1, 1, '图片消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    chat.messagesByGid.set(1, items);
    let releaseOriginal!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseOriginal = resolve;
    });
    await page.route(/\/chat\/media\?.*variant=original/, async (route) => {
      await pending;
      await route.fulfill({ contentType: 'image/svg+xml', body: mediaBody() });
    });
    await chat.openChat(page);
    const container =
      context === 'messages'
        ? page.locator('.messages-shell')
        : page.locator('dialog.history-dialog');
    if (context === 'history') {
      await page.getByRole('button', { name: '📜 聊天记录' }).click();
      await container.getByLabel('开始日期').fill('2026-08-05');
      await container.getByLabel('结束日期').fill('2026-08-07');
      await container.getByRole('button', { name: '🔍 查询' }).click();
      await container.locator('.history-result').click();
    }
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    await expect
      .poll(() =>
        trigger.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    const viewer = container.locator('dialog.image-viewer');
    try {
      await trigger.click();
      await expect(viewer.getByAltText('消息预览')).toBeVisible({ timeout: 1000 });
      await expect(viewer.getByRole('status')).toHaveText('');
      await expect(viewer.getByAltText('消息原图')).toBeHidden();
      releaseOriginal();
      await expect(viewer.getByAltText('消息原图')).toBeVisible();
      await expect(viewer.getByAltText('消息预览')).toHaveCount(0);
      await expect(viewer.getByRole('status')).toHaveText('');
    } finally {
      releaseOriginal();
    }
  });
  test(`chat_image_viewer_zooms_and_drags_in_${context}`, async ({ page }) => {
    const items = makeMessages(1, 1, '长图消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    chat.messagesByGid.set(1, items);
    await page.route(/\/chat\/media\?.*variant=original/, (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="3600"><text x="30" y="80" font-size="48">群聊长图</text></svg>',
      }),
    );
    await chat.openChat(page);
    const container =
      context === 'messages'
        ? page.locator('.messages-shell')
        : page.locator('dialog.history-dialog');
    if (context === 'history') {
      await page.getByRole('button', { name: '📜 聊天记录' }).click();
      await container.getByLabel('开始日期').fill('2026-08-05');
      await container.getByLabel('结束日期').fill('2026-08-07');
      await container.getByRole('button', { name: '🔍 查询' }).click();
      await container.locator('.history-result').click();
    }
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    const viewer = container.locator('dialog.image-viewer');
    await trigger.click();
    const image = viewer.getByAltText('消息原图');
    await expect(image).toBeVisible();
    const initial = (await image.boundingBox())!;
    const scrollTop = await page.locator('.messages').evaluate((element) => element.scrollTop);
    await image.hover();
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => (await image.boundingBox())!.height)
      .toBeGreaterThan(initial.height * 1.5);
    const zoomed = (await image.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(720, 500, { steps: 5 });
    await page.mouse.up();
    await expect(viewer).toHaveJSProperty('open', true);
    await expect.poll(async () => Math.round((await image.boundingBox())!.x - zoomed.x)).toBe(80);
    await image.dblclick({ position: { x: zoomed.width / 2, y: zoomed.height / 2 } });
    await expect.poll(() => image.boundingBox()).toEqual(initial);
    await image.hover();
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => (await image.boundingBox())!.height)
      .toBeGreaterThan(initial.height);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(
      scrollTop,
    );
    await trigger.click();
    await expect.poll(() => image.boundingBox()).toEqual(initial);
    await page.mouse.click(5, 5);
    await expect(viewer).not.toHaveJSProperty('open', true);
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);
  });

  test(`chat_image_viewer_closes_from_top_right_button_in_${context}`, async ({ page }) => {
    const items = makeMessages(1, 1, '带关闭按钮的原图');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    chat.messagesByGid.set(1, items);
    await chat.openChat(page);
    const container =
      context === 'messages'
        ? page.locator('.messages-shell')
        : page.locator('dialog.history-dialog');
    if (context === 'history') {
      await page.getByRole('button', { name: '📜 聊天记录' }).click();
      await container.getByLabel('开始日期').fill('2026-08-05');
      await container.getByLabel('结束日期').fill('2026-08-07');
      await container.getByRole('button', { name: '🔍 查询' }).click();
      await container.locator('.history-result').click();
    }
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    const viewer = container.locator('dialog.image-viewer');
    const closeButton = viewer.getByRole('button', { name: '关闭原图', exact: true });
    await trigger.click();
    const image = viewer.getByAltText('消息原图');
    await expect(image).toBeVisible();
    await expect(closeButton).toBeVisible();
    const box = (await closeButton.boundingBox())!;
    expect(box.y).toBeCloseTo(16, 0);
    expect(box.x + box.width).toBeCloseTo(1280 - 16, 0);

    await closeButton.click();
    await expect(viewer).not.toHaveJSProperty('open', true);
    await expect(trigger).toBeFocused();
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);

    await trigger.click();
    await expect(image).toBeVisible();
    await image.hover();
    await page.mouse.wheel(0, -400);
    await closeButton.click();
    await expect(viewer).not.toHaveJSProperty('open', true);
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);
  });
}

test('chat_cached_original_does_not_flash_a_preview_when_reopened', async ({ page }) => {
  const items = makeMessages(1, 1, '图片消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  const trigger = page.locator('.messages-shell [data-mid="1"] button.media-preview');
  const viewer = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const observed = window as Window & { previewFlashed?: boolean };
    observed.previewFlashed = false;
    new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes].some(
            (node) => node instanceof HTMLImageElement && node.alt === '消息预览',
          ),
        )
      )
        observed.previewFlashed = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await trigger.click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  expect(
    await page.evaluate(() => (window as Window & { previewFlashed?: boolean }).previewFlashed),
  ).toBe(false);
});

test('chat_reuses_original_image_when_reopened_from_history', async ({ page }) => {
  const items = makeMessages(1, 1, '图片消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  const viewer = page.locator('.messages-shell dialog.image-viewer');
  await page.locator('.messages-shell [data-mid="1"] button.media-preview').click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const history = page.locator('dialog.history-dialog');
  await history.getByLabel('开始日期').fill('2026-08-05');
  await history.getByLabel('结束日期').fill('2026-08-07');
  await history.getByRole('button', { name: '🔍 查询' }).click();
  await history.locator('.history-result').click();
  await history.locator('[data-mid="1"] button.media-preview').click();
  await expect(history.locator('dialog.image-viewer').getByAltText('消息原图')).toBeVisible();
  expect(chat.requests.filter((request) => request === `GET ${items[0].originalUrl}`)).toHaveLength(
    1,
  );
});

for (const close of ['button', 'escape'] as const) {
  test(`chat_stops_history_video_when_closed_by_${close}`, async ({ page }) => {
    const items = makeMessages(1, 1, '视频消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].videoUrl = '/tests/fixtures/history-video.mp4';
    chat.messagesByGid.set(1, items);
    await chat.openChat(page);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    const history = page.locator('dialog.history-dialog');
    await history.getByLabel('开始日期').fill('2026-08-05');
    await history.getByLabel('结束日期').fill('2026-08-07');
    await history.getByRole('button', { name: '🔍 查询' }).click();
    await history.locator('.history-result').click();
    await history.getByRole('button', { name: '播放视频' }).click();
    const video = await history
      .locator('video')
      .evaluateHandle((element) => element as HTMLVideoElement);
    await video.evaluate((element) => {
      element.loop = true;
      return element.play();
    });
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(false);
    if (close === 'button') await history.getByRole('button', { name: '关闭聊天记录' }).click();
    else await page.keyboard.press('Escape');
    await expect(history).not.toHaveJSProperty('open', true);
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    await expect(history.locator('video')).toHaveCount(0);
  });
}

test('chat_shows_viewer_load_failure_and_can_reopen', async ({ page }) => {
  const items = makeMessages(1, 1, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  chat.messagesByGid.set(1, items);
  await page.route(/\/chat\/media\?.*variant=original/, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'text/plain',
      body: 'missing',
    }),
  );
  await chat.openChat(page);

  const trigger = page.locator('[data-mid="1"] button.media-preview');
  const dialog = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(dialog.locator('.image-viewer-state')).toHaveText('原图加载失败，请关闭后重试。');
  await expect(dialog.locator('img')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveJSProperty('open', true);

  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.locator('.image-viewer-state')).toHaveText('原图加载失败，请关闭后重试。');
});

test('chat_video_frames_keep_fixed_height_and_adapt_width_without_letterboxing', async ({
  page,
}) => {
  const items = makeMessages(1, 6, '视频演示');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '1001',
        text: '竖屏微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[1].mediaType = 14;
  items[1].urlObjects = [
    {
      status: {
        idstr: '1002',
        text: '横屏微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[2].mediaType = 10;
  items[2].text = '分享视频';
  items[2].previewUrl = '/chat/media?gid=1&mid=3&variant=preview';
  items[2].videoUrl = '/chat/media?gid=1&mid=3&variant=video';
  items[3].mediaType = 10;
  items[3].text = '分享视频';
  items[3].previewUrl = '/chat/media?gid=1&mid=4&variant=preview';
  items[3].videoUrl = '/chat/media?gid=1&mid=4&variant=video';
  items[4].mediaType = 14;
  items[4].urlObjects = [
    {
      status: {
        idstr: '1003',
        text: '超宽微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[5].mediaType = 10;
  items[5].text = '分享视频';
  items[5].previewUrl = '/chat/media?gid=1&mid=6&variant=preview';
  items[5].videoUrl = '/chat/media?gid=1&mid=6&variant=video';
  chat.messagesByGid.set(1, items);

  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    const mid = Number(url.searchParams.get('mid'));
    const variant = url.searchParams.get('variant');
    if (variant === 'video' || variant === 'weiboVideo') {
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    const svg =
      mid === 1 || mid === 3
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"/>'
        : mid === 5 || mid === 6
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="508" height="200"/>'
          : '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>';
    await route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: svg,
    });
  });

  await page.setViewportSize({ width: 1280, height: 1500 });
  await chat.openChat(page);

  const portraitCard = page.locator('[data-mid="1"] .weibo-card-video-cover');
  const landscapeCard = page.locator('[data-mid="2"] .weibo-card-video-cover');
  const portraitDirect = page.locator('[data-mid="3"] button.video-preview');
  const landscapeDirect = page.locator('[data-mid="4"] button.video-preview');
  const ultrawideCard = page.locator('[data-mid="5"] .weibo-card-video-cover');
  const ultrawideDirect = page.locator('[data-mid="6"] button.video-preview');

  await portraitCard.scrollIntoViewIfNeeded();
  await expect(portraitCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(landscapeCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(portraitDirect.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(landscapeDirect.locator('img')).toHaveAttribute('data-loaded', 'true');
  await ultrawideCard.scrollIntoViewIfNeeded();
  await expect(ultrawideCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(ultrawideDirect.locator('img')).toHaveAttribute('data-loaded', 'true');

  await expect
    .poll(() => portraitCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([113, 200]);
  await expect
    .poll(() => landscapeCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => portraitDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([113, 200]);
  await expect
    .poll(() => landscapeDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => ultrawideCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => ultrawideDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect(ultrawideCard).toHaveAttribute('data-fit', 'contain');
  await expect(ultrawideCard.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect(ultrawideDirect).toHaveAttribute('data-fit', 'contain');
  await expect(ultrawideDirect.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect(landscapeDirect).not.toHaveAttribute('data-fit', 'contain');
  await expect(landscapeDirect.locator('img')).toHaveCSS('object-fit', 'cover');

  await portraitDirect.click();
  const directPlayer = page.locator('[data-mid="3"] video.message-video');
  await expect(directPlayer).toBeVisible();
  await expect(directPlayer).toHaveAttribute('playsinline', '');
  expect(
    await directPlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await portraitCard.locator('button.video-preview').click();
  await expect(portraitCard.locator('video')).toBeVisible();
  expect(
    await portraitCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await ultrawideDirect.click();
  const ultrawideDirectPlayer = page.locator('[data-mid="6"] video.message-video');
  await expect(ultrawideDirectPlayer).toBeVisible();
  expect(
    await ultrawideDirectPlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await ultrawideCard.locator('button.video-preview').click();
  await expect(ultrawideCard.locator('video')).toBeVisible();
  expect(
    await ultrawideCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
});

test('chat_direct_video_falls_back_to_cover_and_status_on_playback_error', async ({ page }) => {
  let failVideo = true;
  const items = makeMessages(1, 1, '分享视频');
  items[0].mediaType = 10;
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].videoUrl = '/chat/media?gid=1&mid=1&variant=video';
  chat.messagesByGid.set(1, items);

  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    const variant = url.searchParams.get('variant');
    if (variant === 'video') {
      if (failVideo) {
        await route.fulfill({ status: 502, contentType: 'text/plain', body: 'upstream error' });
        return;
      }
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    await route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>',
    });
  });

  await chat.openChat(page);

  const preview = page.locator('[data-mid="1"] button.video-preview');
  await expect(preview.locator('img')).toHaveAttribute('data-loaded', 'true');
  await preview.click();
  await expect(page.locator('[data-mid="1"] [role="status"]')).toHaveText('视频播放失败。');
  await expect(preview).toBeVisible();
  await expect(page.locator('[data-mid="1"] video.message-video')).toHaveCount(0);

  failVideo = false;
  await preview.click();
  await expect(page.locator('[data-mid="1"] [role="status"]')).toHaveCount(0);
  await expect(page.locator('[data-mid="1"] video.message-video')).toBeVisible();
});
