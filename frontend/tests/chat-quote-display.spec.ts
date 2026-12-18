import { expect, test, type Page } from '@playwright/test';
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

const GROUPS = [
  {
    gid: 1,
    name: '茧房建筑师协会',
    avatar: '',
    memberCount: 3,
    maxMember: 200,
    ownerId: 10,
    admins: [],
    summary: '',
    groupType: 1,
    latestSenderName: '小大饼',
    latestMessage: '那就换个说法',
    messageCount: 4,
    autoCapture: true,
  },
];

async function mockBaseRoutes(page: Page) {
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261218' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261218',
        latestVersion: 'weibo-plus-20261218',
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
    (route) => route.fulfill({ json: GROUPS }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    (route) => route.fulfill({ json: {} }),
  );
  await page.route(
    (url) => url.pathname === '/chat/qa/agents',
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(
    (url) => url.pathname === '/chat/qa/sessions',
    (route) => route.fulfill({ json: { items: [], page: 1, size: 50, total: 0, hasMore: false } }),
  );
}

test('chat_quote_cards_render_nested_quotes_without_jump_controls', async ({ page }) => {
  await mockBaseRoutes(page);

  const currentMessages = [
    {
      mid: 101,
      gid: 1,
      senderId: 1001,
      senderName: '小大饼',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T02:57:29Z'),
      text: '气死我了，又吵架了',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
    {
      mid: 102,
      gid: 1,
      senderId: 1002,
      senderName: '叫行政的上楼',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T03:10:49Z'),
      text: '「@小大饼:气死我了，又吵架了」\n- - - - - - - - - - - - - - -\n@小大饼 怎么回事啊',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
    {
      mid: 103,
      gid: 1,
      senderId: 1001,
      senderName: '小大饼',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T03:14:07Z'),
      text: '「@叫行政的上楼:「@小大饼:气死我了，又吵架了」\n- - - - - - - - - - - - - - -\n@小大饼 怎么回事啊」\n- - - - - - - - - - - - - - -\n那就换个说法',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
    {
      mid: 104,
      gid: 1,
      senderId: 1003,
      senderName: '路人甲',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T03:15:00Z'),
      text: '「图片」\n- - - - - - - - - - - - - - -\n这张图不错',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
  ];

  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) => route.fulfill({ json: { items: currentMessages, hasMore: false } }),
  );

  await page.goto(`${baseUrl}chat/index.html`);

  const msg103 = page.locator('[data-mid="103"]');
  await expect(msg103).toBeVisible();
  await expect(msg103.locator('.quote-block')).toHaveCount(2);
  await expect(msg103.locator('.quote-block').first().locator('.quote-sender').first()).toHaveText(
    '@叫行政的上楼',
  );
  await expect(msg103.locator('.quote-block-nested .quote-sender')).toHaveText('@小大饼');
  await expect(msg103.locator('.quote-reply-body')).toHaveText('那就换个说法');

  const msg104 = page.locator('[data-mid="104"]');
  await expect(msg104.locator('.quote-block')).toHaveCount(1);
  await expect(msg104.locator('.quote-block-placeholder')).toContainText('引用：图片');
  await expect(page.locator('.quote-jump-button')).toHaveCount(0);
});
