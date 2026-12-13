import { test, expect } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import type { PostCommentPage, PostList } from '../src/post/queries';

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0s0AAAAASUVORK5CYII=',
  'base64',
);

let vite: ViteDevServer;
let baseUrl: string;
let commentRequests: string[];
let replyRequests: string[];
let commentLikes: string[];
let posts: PostList;
let rootPages: Record<string, PostCommentPage>;
let replyPages: Record<string, PostCommentPage>;

test.beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = vite.resolvedUrls!.local[0];
});

test.afterAll(async () => {
  await vite?.close();
});

test.beforeEach(async ({ page }) => {
  commentRequests = [];
  replyRequests = [];
  commentLikes = [];
  posts = {
    items: [
      {
        mblogId: 'outer-post',
        content: '外层微博正文',
        createdAt: Date.parse('2026-12-12T02:00:00Z'),
        blogger: { uid: 100, screenName: '测试博主', verified: true },
        postUrl: 'https://weibo.com/100/outer-post',
        commentsCount: 5,
        retweeted: { screenName: '原作者', content: '内嵌原微博' },
      },
    ],
    page: 1,
    size: 9999,
    total: 1,
  };
  rootPages = {
    '': {
      total: 42,
      nextMaxId: 'cursor-page-2',
      hasMore: true,
      items: [
        {
          id: '5375291369456401',
          rootId: '5375291369456401',
          content: '第一条热评<img alt="[允悲]" src="https://face.t.sinajs.cn/emoji.png">',
          contentRaw: '第一条热评[允悲]',
          createdAt: Date.parse('2026-12-12T02:54:42Z'),
          region: '四川',
          liked: false,
          likeCount: 57,
          author: false,
          likedByAuthor: true,
          user: {
            uid: 201,
            screenName: '热评用户',
            avatar: 'https://tvax2.sinaimg.cn/avatar.jpg',
            profileUrl: '/u/201',
            verified: true,
          },
          pics: [
            {
              pid: 'pic-1',
              thumbnailWidth: 440,
              thumbnailHeight: 661,
              originalWidth: 1290,
              originalHeight: 1940,
              thumbnailUrl: '/chat/image?url=https%3A%2F%2Fwx2.sinaimg.cn%2Fbmiddle%2Fpic-1.jpg',
              originalUrl: '/chat/image?url=https%3A%2F%2Fwx2.sinaimg.cn%2Fworiginal%2Fpic-1.jpg',
            },
          ],
          replyCount: 3,
          replies: [
            {
              id: '5375332557262127',
              rootId: '5375291369456401',
              content: '博主回复预览',
              contentRaw: '博主回复预览',
              createdAt: Date.parse('2026-12-12T03:00:00Z'),
              region: '北京',
              liked: false,
              likeCount: 9,
              author: true,
              likedByAuthor: false,
              user: {
                uid: 100,
                screenName: '测试博主',
                avatar: 'https://tvax1.sinaimg.cn/author.jpg',
                profileUrl: '/u/100',
                verified: true,
              },
              pics: [],
              replyCount: 0,
              replies: [],
              replyTo: { commentId: '5375291369456401', uid: 201, screenName: '热评用户' },
            },
          ],
          replyTo: null,
        },
      ],
    },
    'cursor-page-2': {
      total: 42,
      nextMaxId: null,
      hasMore: false,
      items: [
        {
          id: '5375291369456402',
          rootId: '5375291369456402',
          content: '第二页评论',
          contentRaw: '第二页评论',
          createdAt: Date.parse('2026-12-12T03:10:00Z'),
          region: '上海',
          liked: true,
          likeCount: 3,
          author: false,
          likedByAuthor: false,
          user: { uid: 202, screenName: '第二页用户', verified: false },
          pics: [],
          replyCount: 0,
          replies: [],
          replyTo: null,
        },
      ],
    },
  };
  replyPages = {
    '': {
      total: 3,
      nextMaxId: 'reply-cursor-2',
      hasMore: true,
      items: [
        rootPages[''].items[0].replies![0],
        {
          id: '5375332557262128',
          rootId: '5375291369456401',
          content: '回复<a href="/n/测试博主">@测试博主</a>: 收到啦',
          contentRaw: '回复@测试博主: 收到啦',
          createdAt: Date.parse('2026-12-12T03:05:00Z'),
          region: '广东',
          liked: false,
          likeCount: 2,
          author: false,
          likedByAuthor: false,
          user: { uid: 203, screenName: '楼中楼路人', verified: false },
          pics: [],
          replyCount: 0,
          replies: [],
          replyTo: { commentId: '5375332557262127', uid: 100, screenName: '测试博主' },
        },
      ],
    },
    'reply-cursor-2': {
      total: 3,
      nextMaxId: null,
      hasMore: false,
      items: [
        {
          id: '5375332557262129',
          rootId: '5375291369456401',
          content: '第三条楼中楼回复',
          contentRaw: '第三条楼中楼回复',
          createdAt: Date.parse('2026-12-12T03:08:00Z'),
          region: '浙江',
          liked: false,
          likeCount: 0,
          author: false,
          likedByAuthor: false,
          user: { uid: 204, screenName: '补充用户', verified: false },
          pics: [],
          replyCount: 0,
          replies: [],
          replyTo: { commentId: '5375291369456401', uid: 201, screenName: '热评用户' },
        },
      ],
    },
  };

  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/post/range', (route) => route.fulfill({ status: 204 }));
  await page.route(
    (url) => url.pathname === '/post/bloggers',
    (route) => route.fulfill({ json: [{ uid: 100, screenName: '测试博主', verified: true }] }),
  );
  await page.route(
    (url) => url.pathname === '/post/calendar',
    (route) =>
      route.fulfill({
        json: {
          months: [{ month: '2026-12', count: 1, days: [{ date: '2026-12-12', count: 1 }] }],
        },
      }),
  );
  await page.route(
    (url) => url.pathname === '/post/list',
    (route) => route.fulfill({ json: posts }),
  );
  await page.route(
    (url) => url.pathname === '/post/like',
    (route) => route.fulfill({ json: { liked: false, count: 12, commentsCount: 42 } }),
  );
  await page.route(
    (url) => url.pathname === '/post/comments',
    (route) => {
      const url = new URL(route.request().url());
      const maxId = url.searchParams.get('maxId') ?? '';
      commentRequests.push(`${url.searchParams.get('mblogId')}:${maxId}`);
      return route.fulfill({
        json: rootPages[maxId] ?? { items: [], total: 0, nextMaxId: null, hasMore: false },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/post/commentReplies',
    (route) => {
      const url = new URL(route.request().url());
      const maxId = url.searchParams.get('maxId') ?? '';
      replyRequests.push(`${url.searchParams.get('rootCommentId')}:${maxId}`);
      return route.fulfill({
        json: replyPages[maxId] ?? { items: [], total: 0, nextMaxId: null, hasMore: false },
      });
    },
  );
  await page.route(
    (url) => url.pathname === '/post/commentLike',
    (route) => {
      commentLikes.push(route.request().postData() ?? '');
      return route.fulfill({ status: 204 });
    },
  );
  await page.route(
    (url) => url.pathname === '/chat/image' || url.hostname === 'face.t.sinajs.cn',
    (route) => route.fulfill({ status: 200, contentType: 'image/png', body: PNG_1X1 }),
  );
});

test('shows_latest_comment_count_and_expands_root_comments_replies_and_pictures_inline', async ({
  page,
}) => {
  await page.goto(`${baseUrl}post/index.html`);
  await expect(page.locator('.post-retweet button')).toHaveCount(0);
  await expect(page.getByLabel('当前评论数：42', { exact: true })).toBeVisible();
  expect(commentRequests).toEqual([]);

  await page.getByRole('button', { name: '查看评论' }).click();
  await expect(page.getByRole('region', { name: '微博评论区' })).toBeVisible();
  await expect(page.getByText('第一条热评')).toBeVisible();
  await expect(page.getByText('博主赞过')).toBeVisible();
  await expect(page.getByText('四川')).toBeVisible();
  await expect(page.getByText('博主回复预览')).toBeVisible();
  await expect(page.locator('.author-badge')).toHaveText('作者');
  expect(commentRequests).toEqual(['outer-post:']);

  await page.getByRole('button', { name: '查看评论图片 1' }).click();
  await expect(page.getByRole('dialog', { name: '查看原图' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '查看原图' })).toHaveCount(0);

  await page.getByRole('button', { name: '共 3 条回复' }).click();
  await expect(page.getByText('收到啦')).toBeVisible();
  expect(replyRequests).toEqual(['5375291369456401:']);

  await page.getByRole('button', { name: '加载更多回复' }).click();
  await expect(page.getByText('第三条楼中楼回复')).toBeVisible();
  expect(replyRequests).toEqual(['5375291369456401:', '5375291369456401:reply-cursor-2']);

  await page.getByRole('button', { name: '加载更多评论' }).click();
  await expect(page.getByText('第二页评论')).toBeVisible();
  expect(commentRequests).toEqual(['outer-post:', 'outer-post:cursor-page-2']);

  await page.getByRole('button', { name: '收起回复' }).click();
  await expect(page.getByText('第三条楼中楼回复')).toHaveCount(0);
  await expect(page.getByText('博主回复预览')).toBeVisible();
});

test('likes_and_unlikes_root_and_reply_comments_and_keeps_preview_override_on_expand', async ({
  page,
}) => {
  await page.goto(`${baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看评论' }).click();

  const rootComment = page.locator('.comment-list > .comment-item').first();
  const rootLikeButton = rootComment.locator(
    '> .comment-body > .comment-footer .comment-like-button',
  );
  await rootLikeButton.click();
  await expect(rootLikeButton).toHaveAttribute('aria-pressed', 'true');
  await expect(rootLikeButton).toContainText('58');

  const previewReply = page.locator('.comment-reply-item').first();
  const previewReplyLike = previewReply.locator('.comment-like-button');
  await previewReplyLike.click();
  await expect(previewReplyLike).toHaveAttribute('aria-pressed', 'true');
  await expect(previewReplyLike).toContainText('10');

  await page.getByRole('button', { name: '共 3 条回复' }).click();
  await expect(page.getByText('收到啦')).toBeVisible();
  const expandedFirstReplyLike = page
    .locator('.comment-reply-item')
    .first()
    .locator('.comment-like-button');
  await expect(expandedFirstReplyLike).toHaveAttribute('aria-pressed', 'true');
  await expect(expandedFirstReplyLike).toContainText('10');

  await expandedFirstReplyLike.click();
  await expect(expandedFirstReplyLike).toHaveAttribute('aria-pressed', 'false');
  await expect(expandedFirstReplyLike).toContainText('9');

  expect(commentLikes).toEqual([
    'commentId=5375291369456401&liked=true',
    'commentId=5375332557262127&liked=true',
    'commentId=5375332557262127&liked=false',
  ]);
});

test('handles_comment_unauthorized_and_fits_viewports_without_horizontal_overflow', async ({
  page,
}) => {
  await page.goto(`${baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看评论' }).click();
  await expect(page.getByText('第一条热评')).toBeVisible();

  for (const width of [900, 1280, 1600]) {
    await page.setViewportSize({ width, height: 800 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  }

  await page.route(
    (url) => url.pathname === '/post/commentLike',
    (route) => route.fulfill({ status: 401, json: { msg: '登录已失效' } }),
  );
  const rootLikeButton = page
    .locator('.comment-list > .comment-item')
    .first()
    .locator('> .comment-body > .comment-footer .comment-like-button');
  await rootLikeButton.click();
  await expect(page.getByRole('button', { name: '扫码登录' })).toBeVisible();
});

test('hides_load_more_once_loaded_comments_and_replies_reach_total_even_with_trailing_cursor', async ({
  page,
}) => {
  rootPages = {
    '': {
      total: 5,
      nextMaxId: 'cursor-page-2',
      hasMore: true,
      items: [
        {
          ...rootPages[''].items[0],
          id: 'c-1',
          rootId: 'c-1',
          content: '首页评论',
          contentRaw: '首页评论',
          replyCount: 3,
          replies: [],
        },
      ],
    },
    'cursor-page-2': {
      total: 5,
      nextMaxId: 'cursor-phantom-3',
      hasMore: true,
      items: [
        {
          ...rootPages['cursor-page-2'].items[0],
          id: 'c-2',
          rootId: 'c-2',
          content: '最后一页评论',
          contentRaw: '最后一页评论',
          replyCount: 0,
          replies: [],
        },
      ],
    },
  };

  await page.goto(`${baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看评论' }).click();
  await expect(page.getByText('首页评论')).toBeVisible();
  await expect(page.getByRole('button', { name: '加载更多评论' })).toBeVisible();

  await page.getByRole('button', { name: '加载更多评论' }).click();
  await expect(page.getByText('最后一页评论')).toBeVisible();
  await expect(page.getByRole('button', { name: '加载更多评论' })).toHaveCount(0);
  expect(commentRequests).toEqual(['outer-post:', 'outer-post:cursor-page-2']);
});

test('shows_end_notice_when_load_more_returns_empty_trailing_page', async ({ page }) => {
  rootPages = {
    '': {
      total: 43,
      nextMaxId: 'cursor-empty-2',
      hasMore: true,
      items: [
        {
          ...rootPages[''].items[0],
          id: 'c-10',
          rootId: 'c-10',
          content: '热门评论一',
          contentRaw: '热门评论一',
          replyCount: 2,
          replies: [],
        },
      ],
    },
    'cursor-empty-2': {
      total: 43,
      nextMaxId: null,
      hasMore: false,
      items: [],
    },
  };

  await page.goto(`${baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看评论' }).click();
  await expect(page.getByText('热门评论一')).toBeVisible();
  await page.getByRole('button', { name: '加载更多评论' }).click();
  await expect(page.getByRole('button', { name: '加载更多评论' })).toHaveCount(0);
  await expect(page.getByText('没有更多可展示评论')).toBeVisible();
});
