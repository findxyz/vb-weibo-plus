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
    messageCount: 5,
    autoCapture: true,
  },
  {
    gid: 2,
    name: '备用群',
    avatar: '',
    memberCount: 2,
    maxMember: 200,
    ownerId: 10,
    admins: [],
    summary: '',
    groupType: 1,
    latestSenderName: '成员乙',
    latestMessage: '二群消息',
    messageCount: 1,
    autoCapture: false,
  },
];

async function mockCommonRoutes(page: Page) {
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261213.01' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261213.01',
        latestVersion: 'weibo-plus-20261213.01',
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

test('chat_quick_reply_quotes_text_nested_reply_and_weibo_only', async ({ page }) => {
  await mockCommonRoutes(page);

  const messagesByGid: Record<number, unknown[]> = {
    1: [
      {
        mid: 101,
        gid: 1,
        senderId: 1001,
        senderName: '张三',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:30:00Z'),
        text: '今天中午吃什么？',
        msgTypeName: '文本',
        mediaType: 0,
      },
      {
        mid: 102,
        gid: 1,
        senderId: 1002,
        senderName: '李四',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:31:00Z'),
        text: '「@张三:今天中午吃什么？」\n- - - - - - - - - - - - - - -\n我投牛肉面一票',
        msgTypeName: '文本',
        mediaType: 0,
      },
      {
        mid: 103,
        gid: 1,
        senderId: 1003,
        senderName: '王五',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:32:00Z'),
        text: '分享微博',
        msgTypeName: '微博',
        mediaType: 14,
        urlObjects: [
          {
            url_ori: 'https://weibo.com/100/test123',
            status: {
              idstr: '5375600000000001',
              text: '这是一条<a href="#">精选微博</a>摘要内容',
              user: { screen_name: '科技博主' },
            },
          },
        ],
      },
      {
        mid: 104,
        gid: 1,
        senderId: 1004,
        senderName: '赵六',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:33:00Z'),
        text: '分享图片',
        msgTypeName: '图片',
        mediaType: 1,
        previewUrl:
          'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
      },
      {
        mid: 105,
        gid: 1,
        senderId: 0,
        senderName: '粉丝群',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:34:00Z'),
        text: '欢迎新人入群',
        msgTypeName: '系统',
        mediaType: 0,
      },
      {
        mid: 106,
        gid: 1,
        senderId: 1005,
        senderName: '周七',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:34:10Z'),
        text: '分享视频',
        msgTypeName: '视频',
        mediaType: 10,
        previewUrl:
          'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
        videoUrl: '/chat/media?gid=1&mid=106&variant=video',
      },
      {
        mid: 107,
        gid: 1,
        senderId: 1006,
        senderName: '吴八',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:34:20Z'),
        text: '[动画表情]',
        msgTypeName: '表情',
        mediaType: 15,
        previewUrl:
          'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
      },
      {
        mid: 108,
        gid: 1,
        senderId: 1007,
        senderName: '郑九',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:34:30Z'),
        text: 'report.pdf',
        msgTypeName: '文件',
        mediaType: 5,
        fileUrl: '/chat/media?gid=1&mid=108&variant=file',
      },
      {
        mid: 109,
        gid: 1,
        senderId: 1008,
        senderName: '钱十',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:34:40Z'),
        text: '分享语音',
        msgTypeName: '语音',
        mediaType: 4,
      },
    ],
    2: [
      {
        mid: 201,
        gid: 2,
        senderId: 2001,
        senderName: '二群成员',
        senderAvatar: '',
        createdAt: Date.parse('2026-12-13T03:35:00Z'),
        text: '二群内容',
        msgTypeName: '文本',
        mediaType: 0,
      },
    ],
  };

  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) => {
      const gid = Number(new URL(route.request().url()).searchParams.get('gid') || '1');
      return route.fulfill({
        json: { items: messagesByGid[gid] ?? [], hasMore: false },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/chat/messages',
    (route) =>
      route.fulfill({
        json: {
          items: messagesByGid[1],
          page: 1,
          size: 20,
          total: messagesByGid[1].length,
          hasMore: false,
        },
      }),
  );

  const sentBodies: Array<{ gid: string; content: string }> = [];
  let failNextSend = false;
  await page.route(
    (url) => url.pathname === '/chat/messages/send',
    (route) => {
      const params = new URLSearchParams(route.request().postData() ?? '');
      const gid = params.get('gid') ?? '';
      const content = params.get('content') ?? '';
      if (failNextSend) {
        failNextSend = false;
        return route.fulfill({ status: 502, json: { msg: '发送失败测试' } });
      }
      sentBodies.push({ gid, content });
      return route.fulfill({ status: 204 });
    },
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="101"]')).toBeVisible();
  await expect(page.locator('[data-mid="104"] .message-reply-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="105"] .message-reply-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="106"] .message-reply-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="107"] .message-reply-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="108"] .message-reply-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="109"] .message-reply-trigger')).toHaveCount(0);

  const msg101 = page.locator('[data-mid="101"]');
  await msg101.locator('.message-body-row').hover();
  const replyBtn101 = msg101.locator('.message-reply-trigger');
  const askBtn101 = msg101.locator('.message-ask-trigger');
  await expect(replyBtn101).toBeVisible();
  const replyBox = (await replyBtn101.boundingBox())!;
  const askBox = (await askBtn101.boundingBox())!;
  expect(Math.abs(replyBox.y - askBox.y)).toBeLessThan(2);
  expect(replyBox.x).toBeLessThan(askBox.x);

  const composerBoxBefore = (await page.locator('.composer').boundingBox())!;
  const shellBoxBefore = (await page.locator('.messages-shell').boundingBox())!;

  await replyBtn101.click();
  const replyBar = page.getByRole('region', { name: '引用回复目标' });
  await expect(replyBar).toContainText('回复 @张三：今天中午吃什么？');
  const textarea = page.getByLabel('输入消息');
  await expect(textarea).toBeFocused();
  const composerBoxAfter = (await page.locator('.composer').boundingBox())!;
  const shellBoxAfter = (await page.locator('.messages-shell').boundingBox())!;
  expect(composerBoxAfter.height).toBe(composerBoxBefore.height);
  expect(composerBoxAfter.y).toBe(composerBoxBefore.y);
  expect(shellBoxAfter.height).toBe(shellBoxBefore.height);

  await textarea.fill('我也想吃面');
  await page.locator('[data-mid="102"] .message-body-row').hover();
  await page.locator('[data-mid="102"] .message-reply-trigger').click();
  await expect(replyBar).toContainText('回复 @李四：我投牛肉面一票');
  await expect(textarea).toHaveValue('我也想吃面');

  failNextSend = true;
  await textarea.press('Enter');
  await expect(page.locator('.composer-hint.is-error')).toContainText('发送失败测试');
  await expect(replyBar).toBeVisible();
  await expect(textarea).toHaveValue('我也想吃面');

  await textarea.press('Enter');
  await expect(replyBar).toHaveCount(0);
  await expect(textarea).toHaveValue('');
  expect(sentBodies[0]).toEqual({
    gid: '1',
    content: '「@李四:我投牛肉面一票」\n- - - - - - - - - - - - - - -\n我也想吃面',
  });

  await page.locator('[data-mid="103"] .message-body-row').hover();
  await page.locator('[data-mid="103"] .message-reply-trigger').click();
  await expect(replyBar).toContainText('回复 @王五：[微博] 这是一条精选微博摘要内容');
  await textarea.fill('这条微博很有意思');
  await textarea.press('Enter');
  expect(sentBodies[1]).toEqual({
    gid: '1',
    content:
      '「@王五:[微博] 这是一条精选微博摘要内容」\n- - - - - - - - - - - - - - -\n这条微博很有意思',
  });

  await page.locator('[data-mid="101"] .message-body-row').hover();
  await page.locator('[data-mid="101"] .message-reply-trigger').click();
  await expect(replyBar).toContainText('回复 @张三：今天中午吃什么？');
  await textarea.press('Escape');
  await expect(replyBar).toHaveCount(0);

  await page.locator('[data-mid="101"] .message-body-row').hover();
  await page.locator('[data-mid="101"] .message-reply-trigger').click();
  await expect(replyBar).toBeVisible();
  await page.getByRole('button', { name: '取消引用回复' }).click();
  await expect(replyBar).toHaveCount(0);

  await page.locator('[data-mid="101"] .message-body-row').hover();
  await page.locator('[data-mid="101"] .message-reply-trigger').click();
  await expect(replyBar).toBeVisible();
  await page.getByRole('button', { name: /备用群/ }).click();
  await expect(page.locator('[data-mid="201"]')).toBeVisible();
  await expect(replyBar).toHaveCount(0);

  await page.getByRole('button', { name: /LinkNow/ }).click();
  await expect(page.locator('[data-mid="101"]')).toBeVisible();
  await page.getByRole('button', { name: /聊天记录/ }).click();
  const historyDialog = page.getByRole('dialog');
  await expect(historyDialog).toBeVisible();
  await expect(historyDialog.locator('.message-reply-trigger')).toHaveCount(0);
  await page.keyboard.press('Escape');

  await page.getByRole('button', { name: '进入沉浸阅读' }).click();
  await expect(page.locator('.message-reply-trigger')).toHaveCount(0);
});
