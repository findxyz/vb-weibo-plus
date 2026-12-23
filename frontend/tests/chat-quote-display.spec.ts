import { expect, test, type Page } from '@playwright/test';
import { startTestVite, type TestViteHandle } from './helpers/vite';

let vite: TestViteHandle;
let baseUrl: string;

test.beforeAll(async () => {
  vite = await startTestVite();
  baseUrl = vite.baseUrl;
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
    admins: [1002],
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
    (url) => url.pathname === '/chat/image',
    (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"/>',
      }),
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
      senderAvatar: 'https://example.test/avatar-xiaodabing.jpg',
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
      senderAvatar: 'https://example.test/avatar-xingzheng.jpg',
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
      text: '「@小大饼:图片」\n- - - - - - - - - - - - - - -\n这张图不错',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
    {
      mid: 105,
      gid: 1,
      senderId: 1004,
      senderName: '长回复同学',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T03:16:00Z'),
      text: '「短引用内容」\n- - - - - - - - - - - - - - -\n这是一段非常长非常长的回复内容用来验证短引用不会被下方长正文气泡强行拉宽造成右侧大片留白',
      msgTypeName: '普通消息',
      mediaType: 0,
    },
    {
      mid: 106,
      gid: 1,
      senderId: 1005,
      senderName: '短回复同学',
      senderAvatar: '',
      createdAt: Date.parse('2026-12-18T03:17:00Z'),
      text: '「@长回复同学:这是一段很长很长的被引用消息内容用来验证长引用不会把下方短回复气泡拉宽」\n- - - - - - - - - - - - - - -\n好的',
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
  await expect(msg103.locator('.quote-stack')).toHaveCount(1);
  await expect(msg103.locator('.quote-block')).toHaveCount(2);
  await expect(msg103.locator('.quote-block .quote-block')).toHaveCount(0);
  await expect(msg103.locator('.quote-timeline-dot, .quote-reply-dot')).toHaveCount(0);
  await expect(
    msg103.locator('.quote-block').nth(0).locator('.quote-header .quote-sender'),
  ).toHaveText('小大饼');
  await expect(msg103.locator('.quote-block').nth(0).locator('.quote-avatar img')).toHaveAttribute(
    'src',
    /avatar-xiaodabing\.jpg/,
  );
  await expect(
    msg103.locator('.quote-block').nth(1).locator('.quote-header .quote-sender'),
  ).toHaveText('叫行政的上楼');
  await expect(msg103.locator('.quote-block').nth(1).locator('.quote-avatar img')).toHaveAttribute(
    'src',
    /avatar-xingzheng\.jpg/,
  );
  await expect(msg103.locator('.quote-stack > .bubble.quote-reply-body')).toHaveText(
    '那就换个说法',
  );

  await expect(msg103.locator('.quote-block').nth(0)).not.toHaveClass(/quote-block-admin/);
  await expect(msg103.locator('.quote-block').nth(1)).toHaveClass(/quote-block-admin/);
  await expect(msg103.locator('.quote-block').nth(1)).toHaveCSS(
    'border-top-color',
    'rgb(229, 161, 27)',
  );
  await expect(page.locator('[data-mid="102"]')).toHaveClass(/admin-message/);
  await expect(page.locator('[data-mid="102"] .quote-block')).not.toHaveClass(/quote-block-admin/);

  const msg101BubbleBox = await page.locator('[data-mid="101"] .bubble').boundingBox();
  const msg102ReplyBox = await page.locator('[data-mid="102"] .quote-reply-body').boundingBox();
  expect(msg101BubbleBox).not.toBeNull();
  expect(msg102ReplyBox).not.toBeNull();
  if (msg101BubbleBox && msg102ReplyBox) {
    expect(Math.abs(msg101BubbleBox.x - msg102ReplyBox.x)).toBeLessThanOrEqual(1);
  }

  const bubbleColor = await page
    .locator('[data-mid="101"] .bubble')
    .evaluate((element) => getComputedStyle(element).color);
  const quoteStyles = await msg103.locator('.quote-block .quote-body').evaluateAll((elements) =>
    elements.map((element) => {
      const style = getComputedStyle(element);
      return {
        fontSize: style.fontSize,
        color: style.color,
      };
    }),
  );
  await expect(msg103.locator('.quote-block').nth(0).locator('.quote-avatar')).toHaveCSS(
    'width',
    '26px',
  );
  await expect(msg103.locator('.quote-block').nth(0).locator('.quote-avatar')).toHaveCSS(
    'height',
    '26px',
  );
  await expect(msg103.locator('.quote-block').nth(0).locator('.quote-sender')).toHaveCSS(
    'font-size',
    '14px',
  );
  expect(quoteStyles[0].fontSize).toBe('15px');
  expect(quoteStyles[1].fontSize).toBe('15px');
  expect(quoteStyles[0].color).toBe(bubbleColor);
  expect(quoteStyles[1].color).toBe(bubbleColor);

  const msg104 = page.locator('[data-mid="104"]');
  await expect(msg104.locator('.quote-block')).toHaveCount(1);
  await expect(msg104.locator('.quote-block-placeholder .quote-header .quote-sender')).toHaveText(
    '小大饼',
  );
  await expect(
    msg104.locator('.quote-block-placeholder .quote-header .quote-avatar img'),
  ).toHaveAttribute('src', /avatar-xiaodabing\.jpg/);
  await expect(msg104.locator('.quote-block-placeholder .quote-body')).toHaveText('图片');
  await expect(msg104.locator('.quote-block-placeholder .quote-body')).toHaveCSS(
    'color',
    bubbleColor,
  );
  await expect(page.locator('[data-mid="105"] .quote-header .quote-sender-unknown')).toHaveText(
    '原消息',
  );
  await expect(page.locator('[data-mid="105"] .quote-header .quote-avatar-unknown')).toHaveCount(1);
  await expect(page.locator('.quote-jump-button')).toHaveCount(0);

  const msg105QuoteBox = await page.locator('[data-mid="105"] .quote-block').boundingBox();
  const msg105ReplyBox = await page.locator('[data-mid="105"] .quote-reply-body').boundingBox();
  expect(msg105QuoteBox).not.toBeNull();
  expect(msg105ReplyBox).not.toBeNull();
  if (msg105QuoteBox && msg105ReplyBox) {
    expect(msg105QuoteBox.width).toBeLessThan(msg105ReplyBox.width - 100);
  }

  const msg106QuoteBox = await page.locator('[data-mid="106"] .quote-block').boundingBox();
  const msg106ReplyBox = await page.locator('[data-mid="106"] .quote-reply-body').boundingBox();
  expect(msg106QuoteBox).not.toBeNull();
  expect(msg106ReplyBox).not.toBeNull();
  if (msg106QuoteBox && msg106ReplyBox) {
    expect(msg106ReplyBox.width).toBeLessThan(msg106QuoteBox.width - 100);
  }
});
