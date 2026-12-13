import { expect, test } from '@playwright/test';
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

test('chat_attitudes_toggle_existing_add_from_picker_and_rollback_on_failure', async ({ page }) => {
  const writes: string[] = [];
  let writeStatus = 204;

  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261212.04' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261212.04',
        latestVersion: 'weibo-plus-20261212.04',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>',
    }),
  );
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) =>
      route.fulfill({
        json: [
          {
            gid: 1,
            name: 'LinkNow',
            avatar: '',
            memberCount: 3,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '成员甲',
            latestMessage: '测试消息',
            messageCount: 2,
            autoCapture: true,
          },
        ],
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              mid: 101,
              gid: 1,
              msgType: 322,
              msgTypeName: '新人入群',
              mediaType: 0,
              senderId: 0,
              senderName: '粉丝群',
              senderAvatar: '',
              text: '欢迎入群',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797070000000,
              savedAt: 1797070000000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '',
            },
            {
              mid: 102,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 0,
              senderId: 10,
              senderName: '成员甲',
              senderAvatar: '',
              text: '测试表态交互',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797070001000,
              savedAt: 1797070001000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '',
            },
          ],
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    async (route) => {
      if (route.request().method() === 'GET') {
        await route.fulfill({
          json: {
            '102': [{ name: 'good', count: 2, selected: false }],
          },
        });
        return;
      }
      writes.push(route.request().postData() ?? '');
      if (writeStatus === 204) {
        await route.fulfill({ status: 204 });
      } else {
        await route.fulfill({ status: writeStatus, json: { msg: '表态失败：操作太频繁' } });
      }
    },
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="102"]')).toBeVisible();
  await expect(page.locator('.attitude-add-trigger')).toHaveCount(0);

  await page.locator('.attitudes-toggle').click();
  await expect(page.locator('[data-mid="101"] .attitude-add-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="102"] .attitude-add-trigger')).toHaveCount(1);

  const goodChip = page.locator('[data-mid="102"] .attitude-chip[title="good"]');
  await expect(goodChip).toHaveText('2');
  await goodChip.click();
  await expect(goodChip).toHaveText('3');
  await expect(goodChip).toHaveAttribute('aria-pressed', 'true');
  expect(writes.at(-1)).toBe('gid=1&mid=102&attitude=good&selected=true');

  await goodChip.click();
  await expect(goodChip).toHaveText('2');
  await expect(goodChip).toHaveAttribute('aria-pressed', 'false');
  expect(writes.at(-1)).toBe('gid=1&mid=102&attitude=good&selected=false');

  const messageBox = await page.locator('[data-mid="102"]').boundingBox();
  expect(messageBox).not.toBeNull();
  if (messageBox) {
    await page.mouse.move(
      messageBox.x + messageBox.width - 12,
      messageBox.y + messageBox.height / 2,
    );
  }
  await expect(page.locator('[data-mid="102"] .attitude-add-trigger')).toHaveCSS('opacity', '0');

  await page.locator('[data-mid="102"] .message-body-row').hover();
  await expect(page.locator('[data-mid="102"] .attitude-add-trigger')).toHaveCSS('opacity', '1');
  await page.locator('[data-mid="102"] .attitude-add-trigger').click();
  await expect(page.locator('.attitude-picker-item')).toHaveCount(25);
  await page.locator('.attitude-picker-item[title="鼓掌"]').click();
  const clapChip = page.locator('[data-mid="102"] .attitude-chip[title="鼓掌"]');
  await expect(clapChip).toHaveText('1');
  await expect(clapChip).toHaveAttribute('aria-pressed', 'true');
  expect(writes.at(-1)).toBe('gid=1&mid=102&attitude=%E9%BC%93%E6%8E%8C&selected=true');

  writeStatus = 502;
  await clapChip.click();
  await expect(page.locator('.attitude-feedback')).toHaveText('表态失败：操作太频繁');
  await expect(clapChip).toHaveText('1');
  await expect(clapChip).toHaveAttribute('aria-pressed', 'true');
});

function buildMessages(gid: number, count: number) {
  return Array.from({ length: count }, (_, index) => {
    const mid = index + 1;
    return {
      mid,
      gid,
      msgType: 321,
      msgTypeName: '普通消息',
      mediaType: 0,
      senderId: 10,
      senderName: '成员甲',
      senderAvatar: '',
      text: `测试消息 ${mid}\n第二行内容`,
      urlObjects: null,
      picInfos: null,
      template: null,
      templateData: null,
      recallMids: null,
      recallBy: null,
      createdAt: 1797070000000 + mid * 1000,
      savedAt: 1797070000000 + mid * 1000,
      previewUrl: '',
      originalUrl: '',
      videoUrl: '',
      fileUrl: '',
    };
  });
}

test('chat_attitudes_keep_bottom_visible_on_initial_load_and_add', async ({ page }) => {
  let releaseInitialAttitudes = () => {};
  let initialAttitudesHeld = false;

  await page.addInitScript(() => {
    localStorage.setItem('weibo-chat:attitudes', '1');
  });
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261212.04' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261212.04',
        latestVersion: 'weibo-plus-20261212.04',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>',
    }),
  );
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) =>
      route.fulfill({
        json: [
          {
            gid: 1,
            name: 'LinkNow',
            avatar: '',
            memberCount: 3,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '成员甲',
            latestMessage: '测试消息 30',
            messageCount: 30,
            autoCapture: true,
          },
          {
            gid: 2,
            name: 'LinkNow 2',
            avatar: '',
            memberCount: 3,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '成员甲',
            latestMessage: '测试消息 30',
            messageCount: 30,
            autoCapture: true,
          },
        ],
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) => {
      const gid = Number(new URL(route.request().url()).searchParams.get('gid') ?? '1');
      return route.fulfill({
        json: {
          items: buildMessages(gid, 30),
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    async (route) => {
      if (route.request().method() === 'POST') {
        await route.fulfill({ status: 204 });
        return;
      }
      const gid = Number(new URL(route.request().url()).searchParams.get('gid') ?? '1');
      if (gid === 1) {
        initialAttitudesHeld = true;
        await new Promise<void>((resolve) => {
          releaseInitialAttitudes = resolve;
        });
        await route.fulfill({
          json: {
            '30': [{ name: '笑cry', count: 1, selected: false }],
          },
        });
        return;
      }
      await route.fulfill({ json: {} });
    },
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="30"]')).toBeVisible();
  await expect.poll(() => initialAttitudesHeld).toBe(true);
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeLessThanOrEqual(2);

  releaseInitialAttitudes();
  const initialChip = page.locator('[data-mid="30"] .attitude-chip[title="笑cry"]');
  await expect(initialChip).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeLessThanOrEqual(2);
  const [initialMessagesBox, initialChipBox] = await Promise.all([
    page.locator('.messages').boundingBox(),
    initialChip.boundingBox(),
  ]);
  expect(initialMessagesBox).not.toBeNull();
  expect(initialChipBox).not.toBeNull();
  if (initialMessagesBox && initialChipBox) {
    expect(initialChipBox.y + initialChipBox.height).toBeLessThanOrEqual(
      initialMessagesBox.y + initialMessagesBox.height,
    );
  }

  await page.getByRole('button', { name: /LinkNow 2/ }).click();
  await expect(page.locator('[data-mid="30"] .attitude-chip')).toHaveCount(0);
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeLessThanOrEqual(2);

  await page.locator('[data-mid="30"] .message-body-row').hover();
  await page.locator('[data-mid="30"] .attitude-add-trigger').click();
  await page.locator('.attitude-picker-item[title="憧憬"]').click();

  const addedChip = page.locator('[data-mid="30"] .attitude-chip[title="憧憬"]');
  await expect(addedChip).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeLessThanOrEqual(2);
  const [addedMessagesBox, addedChipBox] = await Promise.all([
    page.locator('.messages').boundingBox(),
    addedChip.boundingBox(),
  ]);
  expect(addedMessagesBox).not.toBeNull();
  expect(addedChipBox).not.toBeNull();
  if (addedMessagesBox && addedChipBox) {
    expect(addedChipBox.y + addedChipBox.height).toBeLessThanOrEqual(
      addedMessagesBox.y + addedMessagesBox.height,
    );
  }
});

test('chat_attitudes_do_not_pull_viewport_back_after_scrolling_up', async ({ page }) => {
  let releaseAttitudes = () => {};
  let attitudesHeld = false;

  await page.addInitScript(() => {
    localStorage.setItem('weibo-chat:attitudes', '1');
  });
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261212.04' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261212.04',
        latestVersion: 'weibo-plus-20261212.04',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>',
    }),
  );
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) =>
      route.fulfill({
        json: [
          {
            gid: 1,
            name: 'LinkNow',
            avatar: '',
            memberCount: 3,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '成员甲',
            latestMessage: '测试消息 30',
            messageCount: 30,
            autoCapture: true,
          },
        ],
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) =>
      route.fulfill({
        json: {
          items: buildMessages(1, 30),
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    async (route) => {
      attitudesHeld = true;
      await new Promise<void>((resolve) => {
        releaseAttitudes = resolve;
      });
      await route.fulfill({
        json: {
          '30': [{ name: '笑cry', count: 1, selected: false }],
        },
      });
    },
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="30"]')).toBeVisible();
  await expect.poll(() => attitudesHeld).toBe(true);

  await page.locator('.messages').hover();
  await page.mouse.wheel(0, -400);
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeGreaterThan(100);

  releaseAttitudes();
  await expect(page.locator('[data-mid="30"] .attitude-chip[title="笑cry"]')).toHaveCount(1);
  await expect
    .poll(() =>
      page
        .locator('.messages')
        .evaluate((element) => element.scrollHeight - element.scrollTop - element.clientHeight),
    )
    .toBeGreaterThan(100);
});

test('chat_attitudes_trigger_stays_adjacent_to_landscape_image_preview', async ({ page }) => {
  const landscapeSvg =
    '<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="720"><rect width="1280" height="720" fill="#086ce0"/></svg>';
  await page.addInitScript(() => {
    localStorage.setItem('weibo-chat:attitudes', '1');
  });
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261213.07' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261213.07',
        latestVersion: 'weibo-plus-20261213.07',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
  await page.route(
    (url) => url.pathname === '/chat/qa/agents',
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(
    (url) => url.pathname === '/chat/qa/sessions',
    (route) => route.fulfill({ json: { items: [], page: 1, size: 50, total: 0, hasMore: false } }),
  );
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) =>
      route.fulfill({
        json: [
          {
            gid: 1,
            name: 'LinkNow',
            avatar: '',
            memberCount: 3,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '成员甲',
            latestMessage: '分享图片',
            messageCount: 1,
            autoCapture: true,
          },
        ],
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              mid: 501,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 1,
              senderId: 1001,
              senderName: '成员甲',
              senderAvatar: '',
              text: '分享图片',
              urlObjects: [],
              picInfos: [],
              template: null,
              templateData: {},
              recallMids: [],
              recallBy: null,
              createdAt: 1770000000000,
              savedAt: 1770000000000,
              previewUrl: '/chat/media?gid=1&mid=501&variant=preview',
              originalUrl: '/chat/media?gid=1&mid=501&variant=original',
              videoUrl: '',
              fileUrl: '',
            },
          ],
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    (route) => route.fulfill({ json: {} }),
  );
  await page.route('**/chat/media**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: landscapeSvg }),
  );

  await page.goto(`${baseUrl}chat/index.html`);
  const preview = page.locator('[data-mid="501"] button.media-preview');
  await expect(preview.locator('img')).toHaveJSProperty('naturalWidth', 1280);
  await page.locator('[data-mid="501"] .message-body-row').hover();
  const trigger = page.locator('[data-mid="501"] .attitude-add-trigger');
  await expect(trigger).toBeVisible();

  const previewBox = await preview.boundingBox();
  const triggerBox = await trigger.boundingBox();
  expect(previewBox).not.toBeNull();
  expect(triggerBox).not.toBeNull();
  const gap = (triggerBox?.x ?? 0) - ((previewBox?.x ?? 0) + (previewBox?.width ?? 0));
  expect(gap).toBeGreaterThanOrEqual(6);
  expect(gap).toBeLessThanOrEqual(12);
});
