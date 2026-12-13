import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
let baseUrl: string;

const VALID_SVG =
  '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#086ce0"/></svg>';

test.beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = vite.resolvedUrls?.local[0] ?? '';
});

test.afterAll(async () => {
  await vite?.close();
});

async function mockReleaseRoutes(page: Page) {
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261213.05' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261213.05',
        latestVersion: 'weibo-plus-20261213.05',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
}

test('post_login_expired_aligns_left_without_outer_card_frame', async ({ page }) => {
  await mockReleaseRoutes(page);
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: false } }));
  await page.route(
    (url) => url.pathname === '/post/bloggers',
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(
    (url) => url.pathname === '/post/posts/days',
    (route) => route.fulfill({ json: [] }),
  );
  await page.route(
    (url) => url.pathname === '/post/range',
    (route) => route.fulfill({ json: { minDay: null, maxDay: null } }),
  );
  await page.route(
    (url) => url.pathname === '/post/posts',
    (route) => route.fulfill({ json: { items: [], page: 1, size: 20, total: 0, hasMore: false } }),
  );

  await page.goto(`${baseUrl}post/index.html`);
  const loginExpired = page.locator('.login-expired');
  await expect(loginExpired).toBeVisible();
  await expect(loginExpired).toHaveCSS('text-align', 'left');
  await expect(loginExpired).toHaveCSS('border-top-width', '0px');
  await expect(loginExpired).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');

  const stateBox = await loginExpired.locator('.panel-state').boundingBox();
  const buttonBox = await loginExpired.getByRole('button', { name: '扫码登录' }).boundingBox();
  const versionBox = await page.locator('.sidebar-version').boundingBox();
  expect(stateBox).not.toBeNull();
  expect(buttonBox).not.toBeNull();
  expect(versionBox).not.toBeNull();
  expect(Math.abs((stateBox?.x ?? 0) - (versionBox?.x ?? 0))).toBeLessThanOrEqual(1);
  expect(Math.abs((buttonBox?.x ?? 0) - (versionBox?.x ?? 0))).toBeLessThanOrEqual(1);
});

test('chat_avatars_media_and_emojis_fall_back_gracefully_when_offline', async ({ page }) => {
  await mockReleaseRoutes(page);
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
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
            name: '茧房建筑师协会',
            avatar: 'https://tvax1.sinaimg.cn/group.jpg',
            memberCount: 10,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '张三',
            latestMessage: '离线测试',
            messageCount: 5,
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
          hasMore: false,
          items: [
            {
              mid: 1,
              gid: 1,
              senderId: 1001,
              senderName: '张三',
              senderAvatar: 'https://tvax1.sinaimg.cn/user.jpg',
              createdAt: Date.parse('2026-12-13T07:00:00Z'),
              text: '你好[微笑]',
              msgTypeName: '普通消息',
              mediaType: 0,
              attitudes: [{ name: 'good', count: 2, selected: false }],
            },
            {
              mid: 2,
              gid: 1,
              senderId: 1001,
              senderName: '张三',
              senderAvatar: 'https://tvax1.sinaimg.cn/user.jpg',
              createdAt: Date.parse('2026-12-13T07:01:00Z'),
              text: '分享图片',
              msgTypeName: '普通消息',
              mediaType: 1,
              previewUrl: '/chat/media?gid=1&mid=2&variant=preview',
              originalUrl: '/chat/media?gid=1&mid=2&variant=original',
            },
            {
              mid: 3,
              gid: 1,
              senderId: 1001,
              senderName: '张三',
              senderAvatar: 'https://tvax1.sinaimg.cn/user.jpg',
              createdAt: Date.parse('2026-12-13T07:02:00Z'),
              text: '分享视频',
              msgTypeName: '普通消息',
              mediaType: 10,
              previewUrl: '/chat/media?gid=1&mid=3&variant=preview',
              videoUrl: '/chat/media?gid=1&mid=3&variant=video',
            },
            {
              mid: 4,
              gid: 1,
              senderId: 1001,
              senderName: '张三',
              senderAvatar: 'https://tvax1.sinaimg.cn/user.jpg',
              createdAt: Date.parse('2026-12-13T07:03:00Z'),
              text: '[动画表情]',
              msgTypeName: '普通消息',
              mediaType: 15,
              previewUrl: '/chat/image?url=https%3A%2F%2Fwx1.sinaimg.cn%2Fsticker.gif',
              originalUrl: '/chat/image?url=https%3A%2F%2Fwx1.sinaimg.cn%2Fsticker.gif',
            },
            {
              mid: 5,
              gid: 1,
              senderId: 1002,
              senderName: '李四',
              senderAvatar: 'javascript:alert(1)',
              createdAt: Date.parse('2026-12-13T07:04:00Z'),
              text: '分享微博',
              msgTypeName: '普通消息',
              mediaType: 14,
              urlObjects: [
                {
                  url_ori: 'https://weibo.com/100/offline1',
                  status: {
                    idstr: '5375600000000099',
                    text: '离线微博正文',
                    user: {
                      screen_name: '科技博主',
                      avatar_large: 'https://tvax1.sinaimg.cn/author.jpg',
                    },
                    pic_ids: ['p1'],
                    original_pic: 'https://wx1.sinaimg.cn/large/p1.jpg',
                  },
                },
              ],
            },
          ],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    (route) => route.fulfill({ json: { '1': [{ name: 'good', count: 2, selected: false }] } }),
  );
  await page.route('**/chat/image**', (route) => route.fulfill({ status: 502 }));
  await page.route('**/chat/media**', (route) => route.fulfill({ status: 502 }));
  await page.route('https://face.t.sinajs.cn/**', (route) => route.fulfill({ status: 502 }));

  await page.goto(`${baseUrl}chat/index.html`);

  await expect(page.locator('.group-avatar')).toHaveText('茧');
  await expect(page.locator('.group-avatar img')).toHaveCount(0);
  await expect(page.locator('.main-group-avatar')).toHaveText('茧');
  await expect(page.locator('.main-group-avatar img')).toHaveCount(0);

  await expect(page.locator('[data-mid="1"] .message-avatar')).toHaveText('张');
  await expect(page.locator('[data-mid="1"] .message-avatar img')).toHaveCount(0);
  await expect(page.locator('[data-mid="1"] .bubble')).toHaveText('你好[微笑]');
  await expect(page.locator('[data-mid="1"] img.emoji')).toHaveCount(0);
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toContainText('👍');
  await expect(page.locator('[data-mid="1"] .attitude-chip-icon')).toHaveCount(0);

  await expect(page.locator('[data-mid="2"] button.media-preview')).toBeHidden();
  await expect(page.locator('[data-mid="3"] button.video-preview')).toBeVisible();
  await expect(page.locator('[data-mid="3"] button.video-preview img')).toBeHidden();
  await expect(page.locator('[data-mid="3"] button.video-preview span')).toHaveText('▶');
  await expect(page.locator('[data-mid="4"] button.sticker-preview')).toBeHidden();

  await expect(page.locator('[data-mid="5"] .message-avatar')).toHaveText('李');
  await expect(page.locator('[data-mid="5"] .message-avatar img')).toHaveCount(0);
  await expect(page.locator('[data-mid="5"] .weibo-card-avatar')).toHaveText('科');
  await expect(page.locator('[data-mid="5"] .weibo-card-avatar img')).toHaveCount(0);
  await expect(page.locator('[data-mid="5"] .weibo-card-pictures')).toBeHidden();
});

test('chat_avatars_render_images_when_online', async ({ page }) => {
  await mockReleaseRoutes(page);
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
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
            name: '茧房建筑师协会',
            avatar: 'https://tvax1.sinaimg.cn/group.jpg',
            memberCount: 10,
            maxMember: 200,
            ownerId: 10,
            admins: [],
            summary: '',
            groupType: 1,
            latestSenderName: '张三',
            latestMessage: '在线测试',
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
          hasMore: false,
          items: Array.from({ length: 40 }, (_, index) => ({
            mid: index + 1,
            gid: 1,
            senderId: 1001 + index,
            senderName: `成员${index + 1}`,
            senderAvatar: `https://tvax1.sinaimg.cn/user-${index + 1}.jpg`,
            createdAt: Date.parse('2026-12-13T07:00:00Z') + index * 60_000,
            text: `在线消息 ${index + 1}\n补充一行撑开高度\n再补一行确保列表滚动到底部`,
            msgTypeName: '普通消息',
            mediaType: 0,
          })),
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    (route) => route.fulfill({ json: {} }),
  );
  await page.route('**/chat/image**', (route) =>
    route.fulfill({ contentType: 'image/svg+xml', body: VALID_SVG }),
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('.group-avatar')).toHaveAttribute('data-loading-status', 'loaded');
  await expect(page.locator('.group-avatar img')).toHaveJSProperty('naturalWidth', 48);
  await expect(page.locator('.main-group-avatar')).toHaveAttribute('data-loading-status', 'loaded');
  await expect(page.locator('[data-mid="40"] .message-avatar')).toHaveAttribute(
    'data-loading-status',
    'loaded',
  );
  await expect(page.locator('[data-mid="40"] .message-avatar img')).toHaveJSProperty(
    'naturalWidth',
    48,
  );
});
