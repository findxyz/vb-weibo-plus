import { expect, test } from '@playwright/test';
import { setupPostHarness, calendarDay, selectCalendarOption } from './helpers/post-harness';
import { startTestVite } from './helpers/vite';

const post = setupPostHarness();

test('formal_post_entry_refreshes_without_preview_and_retires_preview_document', async ({
  page,
}) => {
  const response = await page.goto(`${post.baseUrl}post/index.html`);
  expect(response?.status()).toBe(200);
  await expect(page).toHaveTitle('本地微博');
  await expect(page.locator('link[rel="icon"]')).toHaveAttribute('type', 'image/svg+xml');
  expect(
    await page.evaluate(async () => {
      const image = new Image();
      image.src = (document.querySelector('link[rel="icon"]') as HTMLLinkElement).href;
      await image.decode();
      return image.naturalWidth;
    }),
  ).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: '博主管理', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: '正式 post 页面' })).toHaveCount(0);
  await expect(page.getByRole('article')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('article')).toBeVisible();
  expect((await page.request.get(`${post.baseUrl}preview/post/index.html`)).status()).toBe(404);
});

test('calendar_grid_navigates_months_without_querying_and_only_reads_days_with_posts', async ({
  page,
}) => {
  post.calendar = {
    months: [
      { month: '2026-10', count: 3, days: [{ date: '2026-10-18', count: 3 }] },
      { month: '2024-02', count: 1, days: [{ date: '2024-02-29', count: 1 }] },
    ],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(calendarDay(page, '2026-10-18')).toHaveAttribute('aria-selected', 'true');
  const reads = post.requests.filter((value) => value.startsWith('GET /post/'));
  await expect(calendarDay(page, '2026-10-01')).toBeDisabled();
  const firstDay = calendarDay(page, '2026-10-01');
  expect(
    await firstDay.evaluate((element) => [...element.parentElement!.children].indexOf(element)),
  ).toBe(3);
  await selectCalendarOption(page, '选择年份', '2024 年');
  await selectCalendarOption(page, '选择月份', '2 月');
  await expect(calendarDay(page, '2024-02-29')).toBeEnabled();
  await expect(calendarDay(page, '2024-02-30')).toHaveCount(0);
  expect(post.requests.filter((value) => value.startsWith('GET /post/'))).toEqual(reads);
  await calendarDay(page, '2024-02-29').click();
  await expect
    .poll(() => post.requests.some((value) => value.includes('start=2024-02-29')))
    .toBe(true);
  await expect(calendarDay(page, '2024-02-29')).toHaveAttribute('aria-selected', 'true');
  await page.getByRole('button', { name: '下个月', exact: true }).click();
  await expect(page.getByLabel('选择月份', { exact: true })).toHaveText('3 月');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.getByLabel('选择年份', { exact: true })).toHaveText('2026 年');
  await expect(page.getByLabel('选择月份', { exact: true })).toHaveText('10 月');
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
]) {
  test(`post_starry_layout_keeps_bloggers_left_and_calendar_right_at_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-content')).toContainText('第一行');
    await expect(page.locator('.brand-slogan, .titlebar')).toHaveCount(0);
    const feed = (await page.locator('.feed').boundingBox())!;
    const bloggersSidebar = (await page.locator('.bloggers-sidebar').boundingBox())!;
    const datesSidebar = (await page.locator('.reading-sidebar').boundingBox())!;
    const calendar = (await page.locator('.dates-panel').boundingBox())!;
    const bloggers = (await page.locator('.bloggers-panel').boundingBox())!;
    expect(bloggersSidebar.x + bloggersSidebar.width).toBeLessThanOrEqual(feed.x);
    expect(datesSidebar.x).toBeGreaterThan(feed.x + feed.width - 1);
    expect(calendar.y).toBe(feed.y);
    expect(bloggers.y).toBe(feed.y);
    expect(feed.y).toBe(0);
    const search = (await page.locator('.feed-actions > .search-open').boundingBox())!;
    const chat = (await page
      .getByRole('button', { name: '切换到微博群聊', exact: true })
      .boundingBox())!;
    expect(chat.x).toBeGreaterThan(search.x + search.width - 1);
    expect(chat.y).toBe(search.y);
    expect(chat.x + chat.width).toBeGreaterThan(feed.x + feed.width - 40);
    const app = (await page.locator('.app').boundingBox())!;
    expect(app.width).toBe(viewport.width);
    expect(app.x).toBe(0);
    await expect(page.locator('.post-card')).toHaveCSS('border-radius', '0px');
    await expect(page.locator('.post-card')).toHaveCSS('box-shadow', 'none');
    await expect(page.locator('.post-content')).toHaveCSS('font-size', '15px');
    await expect(page.locator('.post-content')).toHaveCSS('line-height', '24px');
    await page.screenshot({ path: testInfo.outputPath('starry-reading.png') });
  });
}

test('blogger_name_filter_matches_locally_and_keeps_all_row_total_and_order', async ({ page }) => {
  post.bloggers = [
    { uid: 1, screenName: '第一位 Alice [1]' },
    { uid: 2, screenName: '第二位 BOB' },
    { uid: 3, screenName: '第三位 ALICE' },
  ];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  const initialRequests = [...post.requests];
  const search = page.getByRole('searchbox', { name: '搜索博主' });
  for (const [keyword, names] of [
    [' aLiCe ', ['第一位 Alice [1]', '第三位 ALICE']],
    ['第二', ['第二位 BOB']],
    ['[', ['第一位 Alice [1]']],
    ['不存在', []],
    ['   ', post.bloggers.map((blogger) => blogger.screenName)],
    ['', post.bloggers.map((blogger) => blogger.screenName)],
  ] as [string, string[]][]) {
    await search.fill(keyword);
    await expect(
      page.getByRole('list', { name: '博主' }).getByRole('button').locator('.blogger-name'),
    ).toHaveText(names);
    await expect(page.getByRole('button', { name: '全部博主', exact: true })).toBeVisible();
    await expect(page.locator('.bloggers-heading')).toContainText('3 位博主');
  }
  await search.press('Enter');
  expect(post.requests).toEqual(initialRequests);
});

test('blogger_name_filter_hides_selected_row_without_changing_reading_or_selection', async ({
  page,
}) => {
  post.calendarsByUid['2'] = {
    months: [{ month: '2026-07', count: 1, days: [{ date: '2026-07-10', count: 1 }] }],
  };
  post.postsByUid['2'] = {
    ...post.posts,
    items: [
      {
        ...post.posts.items[0],
        mblogId: 'second',
        content: '第二位本地正文',
        blogger: post.bloggers[1],
      },
    ],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.post-content')).toHaveText('第二位本地正文');
  const selectedRequests = [...post.requests];
  const search = page.getByRole('searchbox', { name: '搜索博主' });
  await search.fill('第一');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveCount(0);
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
    'aria-label',
    '2026-07-10',
  );
  await expect(page.locator('.post-content')).toHaveText('第二位本地正文');
  expect(post.requests).toEqual(selectedRequests);
  await search.fill('');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await search.fill('第一');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
    'aria-label',
    '2026-08-05',
  );
  await expect(search).toHaveValue('第一');
  await search.fill('不存在');
  await page.getByRole('button', { name: '全部博主', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('.feed-header h2')).toHaveText('全部微博');
  await expect(search).toHaveValue('不存在');
  expect(
    new URL(
      post.requests
        .filter((value) => value.startsWith('GET /post/list'))
        .at(-1)!
        .slice(4),
      'http://fixture',
    ).searchParams.has('uids'),
  ).toBe(false);
});

test('blogger_name_filter_applies_to_late_data_without_restarting_queries', async ({ page }) => {
  post.holdResponse = true;
  await page.goto(`${post.baseUrl}post/index.html`);
  const search = page.getByRole('searchbox', { name: '搜索博主' });
  await search.fill('第二');
  await expect(page.getByRole('status')).toHaveText('正在加载博主……');
  expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
    'GET /post/bloggers',
  ]);
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  post.holdResponse = false;
  post.releaseResponse!();
  await expect(
    page.getByRole('list', { name: '博主' }).getByRole('button').locator('.blogger-name'),
  ).toHaveText(['第二位']);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(search).toHaveValue('第二');
  expect(post.requests.filter((value) => value === 'GET /post/bloggers')).toHaveLength(1);
});

test('blogger_name_filter_keyboard_skips_hidden_rows_and_keeps_failed_avatar_state', async ({
  page,
}) => {
  post.bloggers[0].avatar = 'https://avatar.test/broken.svg';
  await page.goto(`${post.baseUrl}post/index.html`);
  const first = page.getByRole('button', { name: '第一位', exact: true });
  await expect(first.locator('.blogger-avatar')).toHaveText('第');
  await expect(page.locator('.post-content')).toContainText('第一行');
  const mediaRequests = post.requests.filter((value) => value.startsWith('GET /chat/image'));
  expect(mediaRequests).toHaveLength(1);
  const search = page.getByRole('searchbox', { name: '搜索博主' });
  const searchGroup = page.locator('.search-box-group');
  await search.fill('第二');
  await expect(search).toHaveCSS('outline-style', 'none');
  await expect(searchGroup).toHaveCSS('box-shadow', /0px 0px 0px 3px/);
  await search.press('Tab');
  await expect(page.getByRole('button', { name: '添加博主', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '全部博主', exact: true })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toBeFocused();
  await search.fill('');
  await expect(first.locator('.blogger-avatar')).toHaveText('第');
  expect(post.requests.filter((value) => value.startsWith('GET /chat/image'))).toEqual(
    mediaRequests,
  );
  await search.press('ControlOrMeta+A');
  await search.press('Backspace');
  await expect(page.getByRole('list', { name: '博主' }).getByRole('button')).toHaveCount(2);
});

test('minimum_desktop_keeps_feed_header_fixed_and_sidebar_navigation_reachable', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 560 });
  post.bloggers = Array.from({ length: 40 }, (_, i) => ({
    uid: i + 1,
    screenName: `博主 ${i + 1}`,
  }));
  post.posts.items[0].content = '长正文\n'.repeat(80);
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toBeVisible();
  const headerTop = (await page.locator('.feed-header').boundingBox())!.y;
  await page.locator('.posts').hover();
  await page.mouse.wheel(0, 1200);
  await expect
    .poll(() => page.locator('.posts').evaluate((element) => element.scrollTop))
    .toBeGreaterThan(0);
  expect((await page.locator('.feed-header').boundingBox())!.y).toBe(headerTop);
  await page.getByRole('button', { name: '添加博主', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '添加博主', exact: true })).toBeInViewport();
  await page.getByRole('button', { name: '博主 40', exact: true }).scrollIntoViewIfNeeded();
  await expect(page.getByRole('button', { name: '博主 40', exact: true })).toBeInViewport();
  const year = page.getByLabel('选择年份', { exact: true });
  await year.focus();
  await expect(year).toHaveCSS('outline-width', '2px');
  await expect(year).toHaveCSS('outline-offset', '2px');
  await expect(year).toBeInViewport();
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(900);
  await page.screenshot({ path: testInfo.outputPath('minimum-desktop.png') });
});

test('default_reading_uses_latest_valid_day_shanghai_bounds_and_backend_total', async ({
  page,
}) => {
  post.calendar.months = [
    { month: '2026-09', count: 0, days: [{ date: '2026-09-31', count: 1 }] },
    { month: '2026-07', count: 1, days: [{ date: '2026-07-10', count: 1 }] },
    { month: '2026-08', count: 3, days: [{ date: '2026-08-05', count: 3 }] },
  ];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toContainText('第一行');
  await expect(page.getByRole('button', { name: '全部博主', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
  await expect(page.getByLabel('博文总数')).toHaveCSS('font-size', '12px');
  await expect(page.getByLabel('博文总数')).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(page.getByRole('article')).toContainText('2026-08-05 08:30');
  await expect(page.locator('.post-content')).toHaveCSS('white-space', 'pre-wrap');
  const query = new URL(
    post.requests.find((value) => value.startsWith('GET /post/list'))!.slice(4),
    'http://fixture',
  ).searchParams;
  expect(Object.fromEntries(query)).toEqual({
    page: '1',
    size: '9999',
    start: '2026-08-05 00:00:00',
    end: '2026-08-05 23:59:59',
  });
});

test('date_navigation_selects_year_and_month_and_reads_the_clicked_day', async ({
  page,
}, testInfo) => {
  post.calendar.months = [
    { month: '2025-12', count: 1, days: [{ date: '2025-12-31', count: 1 }] },
    { month: '2026-07', count: 1, days: [{ date: '2026-07-10', count: 1 }] },
    {
      month: '2026-08',
      count: 3,
      days: [
        { date: '2026-08-04', count: 1 },
        { date: '2026-08-05', count: 2 },
      ],
    },
  ];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toContainText('第一行');
  await expect(page.getByLabel('选择年份', { exact: true })).toHaveText('2026 年');
  await expect(page.getByLabel('选择月份', { exact: true })).toHaveText('8 月');
  await expect(calendarDay(page, '2026-08-05')).toHaveAttribute('aria-selected', 'true');
  const beforeToggle = post.requests.slice();
  await selectCalendarOption(page, '选择年份', '2025 年');
  await selectCalendarOption(page, '选择月份', '12 月');
  await expect(calendarDay(page, '2025-12-31')).toBeVisible();
  expect(post.requests).toEqual(beforeToggle);
  post.posts.items[0].content = '较早日期正文';
  post.posts.items[0].createdAt = Date.parse('2025-12-31T00:30:00Z');
  await calendarDay(page, '2025-12-31').click();
  await expect(page.getByRole('article')).toContainText('较早日期正文');
  await expect(page.locator('.date-item[aria-label="2025-12-31"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('选择年份', { exact: true })).toHaveText('2025 年');
  const query = new URL(post.requests.at(-1)!.slice(4), 'http://fixture').searchParams;
  expect(Object.fromEntries(query)).toEqual({
    page: '1',
    size: '9999',
    start: '2025-12-31 00:00:00',
    end: '2025-12-31 23:59:59',
  });
  await page.screenshot({ path: testInfo.outputPath('date-navigation.png') });
});

test('blogger_selection_resets_to_latest_day_and_returning_to_all_reloads_its_scope', async ({
  page,
}) => {
  post.calendarsByUid['1'] = {
    months: [
      {
        month: '2026-07',
        count: 2,
        days: [
          { date: '2026-07-10', count: 1 },
          { date: '2026-07-09', count: 1 },
        ],
      },
    ],
  };
  post.postsByUid['1'] = {
    ...post.posts,
    items: [{ ...post.posts.items[0], content: '单博主正文' }],
    total: 1,
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: '第一位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByRole('heading', { name: '第一位的微博', exact: true })).toBeVisible();
  await expect(page.locator('.date-item[aria-label="2026-07-10"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('article')).toContainText('单博主正文');
  await expect(page.getByRole('button', { name: '第一位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  const singleQuery = new URL(post.requests.at(-1)!.slice(4), 'http://fixture').searchParams;
  expect(Object.fromEntries(singleQuery)).toEqual({
    page: '1',
    size: '9999',
    start: '2026-07-10 00:00:00',
    end: '2026-07-10 23:59:59',
    uids: '1',
  });
  expect(post.requests).toContain('GET /post/calendar?uid=1');
  await calendarDay(page, '2026-07-09').click();
  await expect(page.locator('.date-item[aria-label="2026-07-09"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('article')).toBeVisible();
  const beforeRepeat = post.requests.length;
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.date-item[aria-label="2026-07-10"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('article')).toBeVisible();
  expect(post.requests.slice(beforeRepeat).map((value) => value.split('?')[0])).toEqual([
    'GET /post/calendar',
    'GET /post/list',
  ]);
  await page.getByRole('button', { name: '全部博主', exact: true }).click();
  await expect(page.getByRole('button', { name: '全部博主', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('article')).toContainText('第一行');
  expect(new URL(post.requests.at(-1)!.slice(4), 'http://fixture').searchParams.has('uids')).toBe(
    false,
  );
  expect(post.requests.filter((value) => value.startsWith('GET /post/bloggers'))).toHaveLength(1);
});

test('inflight_day_read_keeps_selection_and_same_day_click_reads_again', async ({ page }) => {
  post.calendar.months[0].days.push({ date: '2026-08-04', count: 1 });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toBeVisible();
  const beforeReload = post.requests.length;
  post.holdResponse = true;
  post.holdPath = '/post/list';
  post.posts.items[0].content = '重新读取的正文';
  await calendarDay(page, '2026-08-05').click();
  try {
    await expect(page.getByRole('status')).toHaveText('正在加载博文……');
    await expect(page.getByRole('article')).toHaveCount(0);
    await calendarDay(page, '2026-08-04').click();
    await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(calendarDay(page, '2026-08-04')).not.toHaveAttribute('aria-selected', 'true');
    expect(post.requests.slice(beforeReload)).toHaveLength(1);
  } finally {
    post.holdResponse = false;
    post.releaseResponse?.();
  }
  await expect(page.getByRole('article')).toContainText('重新读取的正文');
  await calendarDay(page, '2026-08-04').click();
  await expect(page.locator('.date-item[aria-label="2026-08-04"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('article')).toBeVisible();
});

test('long_feed_scrolls_independently_of_blogger_and_date_navigation', async ({ page }) => {
  post.posts.items = Array.from({ length: 24 }, (_, index) => ({
    ...post.posts.items[0],
    mblogId: `scroll-${index}`,
    content: '用于滚动回归测试的长微博正文。'.repeat(100),
  }));
  post.posts.total = 24;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(24);
  const dateButton = calendarDay(page, '2026-08-05');
  const dateTop = (await dateButton.boundingBox())!.y;
  const feed = page.locator('.posts');
  const feedHeight = (await feed.boundingBox())!.height;
  const scrollHeight = await feed.evaluate((element) => element.scrollHeight);
  await feed.hover();
  await page.mouse.wheel(0, 1200);
  await expect.poll(() => feed.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect((await dateButton.boundingBox())!.y).toBe(dateTop);
  expect((await feed.boundingBox())!.height).toBe(feedHeight);
  expect(
    await page
      .getByRole('region', { name: '博主区域', exact: true })
      .evaluate((element) => element.scrollTop),
  ).toBe(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
  const drift = await feed.evaluate(async (element, initialHeight) => {
    for (let frame = 0; frame < 200; frame++) {
      element.scrollTop += element.clientHeight;
      await new Promise((resolve) => requestAnimationFrame(resolve));
      if (element.scrollTop + element.clientHeight >= element.scrollHeight - 1) break;
    }
    return {
      height: Math.abs(element.scrollHeight - initialHeight),
      remaining: element.scrollHeight - element.scrollTop - element.clientHeight,
    };
  }, scrollHeight);
  expect(drift.remaining).toBeLessThanOrEqual(1);
  expect(drift.height).toBeLessThanOrEqual(1);
});

test('switching_blogger_cancels_old_calendar_and_ignores_its_late_error', async ({ page }) => {
  await page.addInitScript(() => {
    const fetchBefore = window.fetch;
    window.fetch = (input, init) => {
      if (String(input) === '/post/calendar?uid=1') {
        init?.signal?.addEventListener('abort', () =>
          Object.assign(window, { oldCalendarAborted: true }),
        );
      }
      return fetchBefore(input, init);
    };
  });
  post.calendarsByUid['2'] = {
    months: [{ month: '2025-12', count: 1, days: [{ date: '2025-12-31', count: 1 }] }],
  };
  post.postsByUid['2'] = {
    ...post.posts,
    items: [{ ...post.posts.items[0], content: '新范围正文', blogger: post.bloggers[1] }],
    total: 1,
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toBeVisible();
  post.holdResponse = true;
  post.holdPath = '/post/calendar';
  post.holdUid = '1';
  post.calendarStatus = 500;
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('正在加载日期……');
  await expect.poll(() => post.requests.includes('GET /post/calendar?uid=1')).toBe(true);
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveCount(0);
  await expect(page.getByRole('article')).toHaveCount(0);
  await expect(page.getByLabel('博文总数')).toHaveCount(0);
  post.calendarStatus = 200;
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  try {
    await expect(page.getByRole('article')).toContainText('新范围正文');
    await expect
      .poll(() =>
        page.evaluate(
          () => (window as Window & { oldCalendarAborted?: boolean }).oldCalendarAborted,
        ),
      )
      .toBe(true);
  } finally {
    post.holdResponse = false;
    post.releaseResponse?.();
  }
  await page.waitForLoadState('networkidle');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.date-item[aria-label="2025-12-31"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('old_list_error_cannot_release_the_new_scope_loading_guard', async ({ page }) => {
  post.calendar.months[0].days.push({ date: '2026-08-04', count: 1 });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toBeVisible();
  post.holdResponse = true;
  post.holdPath = '/post/list';
  post.holdUid = '1';
  post.listStatus = 500;
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect
    .poll(() =>
      post.requests.some((value) => value.startsWith('GET /post/list') && value.includes('uids=1')),
    )
    .toBe(true);
  let releaseOld = post.releaseResponse;
  post.holdUid = '2';
  post.listStatus = 200;
  post.postsByUid['2'] = {
    ...post.posts,
    items: [{ ...post.posts.items[0], content: '新博主加载完成', blogger: post.bloggers[1] }],
    total: 1,
  };
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect
    .poll(() =>
      post.requests.some((value) => value.startsWith('GET /post/list') && value.includes('uids=2')),
    )
    .toBe(true);
  try {
    releaseOld?.();
    releaseOld = undefined;
    await expect(page.getByRole('status')).toHaveText('正在加载博文……');
    await expect(page.getByRole('alert')).toHaveCount(0);
    const beforeClick = post.requests.length;
    await calendarDay(page, '2026-08-04').click();
    await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(post.requests).toHaveLength(beforeClick);
  } finally {
    post.holdResponse = false;
    releaseOld?.();
    post.releaseResponse?.();
  }
  await expect(page.getByRole('article')).toContainText('新博主加载完成');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
});

test('empty_scope_and_calendar_failure_clear_old_feed_then_retry_preserves_new_scope', async ({
  page,
}) => {
  post.calendarsByUid['1'] = { months: [] };
  post.postsByUid['2'] = {
    ...post.posts,
    items: [{ ...post.posts.items[0], content: '第二位重试正文', blogger: post.bloggers[1] }],
    total: 1,
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toBeVisible();
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.getByRole('status')).toHaveText('暂无有博文的日期。');
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveCount(0);
  await expect(page.getByLabel('博文总数')).toHaveCount(0);
  await expect(page.getByRole('article')).toHaveCount(0);
  expect(
    post.requests.some((value) => value.startsWith('GET /post/list') && value.includes('uids=1')),
  ).toBe(false);
  post.calendarStatus = 500;
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('本地读取暂时不可用');
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  post.calendarStatus = 200;
  post.listStatus = 500;
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveText('博文加载失败。（本地读取暂时不可用）');
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const beforeRetry = post.requests.length;
  post.listStatus = 200;
  await page.getByRole('button', { name: '重试博文' }).click();
  await expect(page.getByRole('article')).toContainText('第二位重试正文');
  expect(post.requests.slice(beforeRetry)).toHaveLength(1);
  expect(new URL(post.requests.at(-1)!.slice(4), 'http://fixture').searchParams.get('uids')).toBe(
    '2',
  );
});

test('zero_count_day_does_not_replace_latest_day_with_captured_content', async ({ page }) => {
  post.calendar.months.unshift({
    month: '2060-01',
    count: 0,
    days: [{ date: '2060-01-01', count: 0 }],
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
});

test('calendar_empty_and_day_empty_are_distinct_reading_states', async ({ page }) => {
  post.calendar = { months: [] };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('status')).toHaveText('暂无有博文的日期。');
  expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
    'GET /post/bloggers',
    'GET /post/calendar',
  ]);
  post.calendar = {
    months: [{ month: '2026-08', count: 1, days: [{ date: '2026-08-05', count: 1 }] }],
  };
  post.posts.items = [];
  post.posts.total = 0;
  await page.reload();
  await expect(page.getByRole('status')).toHaveText('该日无微博。');
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  await expect(page.getByLabel('博文总数')).toHaveText('共 0 条');
});

test('calendar_error_retains_loaded_bloggers_and_backend_message', async ({ page }) => {
  post.calendarStatus = 500;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('alert')).toHaveText(
    '日期加载失败，请刷新页面重试。（本地读取暂时不可用）',
  );
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
    'GET /post/bloggers',
    'GET /post/calendar',
  ]);
});

test('list_retry_only_recovers_list_and_keeps_blogger_and_date_regions', async ({ page }) => {
  post.listStatus = 500;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('alert')).toHaveText('博文加载失败。（本地读取暂时不可用）');
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  const initial = post.requests.slice();
  post.listStatus = 200;
  await page.getByRole('button', { name: '重试博文' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toContainText('第一行');
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(post.requests.slice(initial.length)).toEqual([initial.at(-1)]);
});

test('unloaded_reading_discards_old_list_response_without_polling', async ({ page }) => {
  await page.clock.install();
  post.holdResponse = true;
  post.holdPath = '/post/list';
  post.posts.items[0].content = '旧请求正文';
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('status')).toHaveText('正在加载博文……');
  await page.goto(`${post.baseUrl}chat/index.html`);
  post.releaseResponse?.();
  post.holdResponse = false;
  post.posts.items[0].content = '新请求正文';
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toContainText('新请求正文');
  await expect(page.getByRole('article')).not.toContainText('旧请求正文');
  const completed = post.requests.slice();
  await page.evaluate(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  await page.clock.runFor(65000);
  await expect(page.getByRole('article')).toContainText('新请求正文');
  expect(post.requests).toEqual(completed);
});

test('post_announces_loading_before_names_arrive', async ({ page }) => {
  post.holdResponse = true;
  await page.goto(`${post.baseUrl}post/index.html`);
  try {
    await expect(page.getByRole('status')).toHaveText('正在加载博主……');
  } finally {
    post.releaseResponse?.();
  }
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await expect(page.getByRole('article')).toBeVisible();
  await expect(page.getByRole('status')).toHaveCount(0);
});

test('post_displays_names_from_proxied_query', async ({ page }, testInfo) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await expect(page.getByRole('article')).toBeVisible();
  expect(
    post.requests
      .filter((value) => value !== 'GET /weibo/login/status')
      .map((value) => value.split('?')[0]),
  ).toEqual(['GET /post/bloggers', 'GET /post/calendar', 'GET /post/list']);
  await page.screenshot({ path: testInfo.outputPath('post.png') });
});

test('post_explains_empty_blogger_list', async ({ page }) => {
  post.bloggers = [];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('status')).toHaveText('暂无博主。');
  await expect(page.getByRole('listitem')).toHaveCount(0);
  expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
    'GET /post/bloggers',
  ]);
});

test('post_announces_query_failure', async ({ page }) => {
  post.status = 503;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('alert')).toHaveText('博主加载失败，请刷新页面重试。（HTTP 503）');
  await expect(page.getByRole('status')).toHaveCount(0);
  expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
    'GET /post/bloggers',
  ]);
});

test('post_entry_refreshes_with_shadcn_skin', async ({ page }) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await expect(page.getByRole('article')).toBeVisible();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  await expect(page.locator('body')).toHaveCSS('color', 'oklch(0.147 0.004 49.3)');
  await expect(page.locator('body')).toHaveCSS('background-image', 'none');
  await page.reload();
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await expect(page.getByRole('article')).toBeVisible();
  expect(
    post.requests
      .filter((value) => value !== 'GET /weibo/login/status')
      .map((value) => value.split('?')[0]),
  ).toEqual([
    'GET /post/bloggers',
    'GET /post/calendar',
    'GET /post/list',
    'GET /post/bloggers',
    'GET /post/calendar',
    'GET /post/list',
  ]);
});

test('post_theme_toggle_persists_dark_mode_and_meets_contrast', async ({ page }, testInfo) => {
  post.posts.items[0].postUrl = 'https://weibo.com/1/local-1';
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');

  const measureContrast = () =>
    page.evaluate(() => {
      const canvas = document.createElement('canvas');
      canvas.width = 1;
      canvas.height = 1;
      const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
      const toRgb = (color: string): [number, number, number] => {
        ctx.clearRect(0, 0, 1, 1);
        ctx.fillStyle = color;
        ctx.fillRect(0, 0, 1, 1);
        const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
        return [r, g, b];
      };
      const luminance = ([r, g, b]: [number, number, number]) => {
        const linear = [r, g, b].map((c) => {
          const s = c / 255;
          return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        });
        return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
      };
      const ratio = (fg: string, bg: string) => {
        const l1 = luminance(toRgb(fg));
        const l2 = luminance(toRgb(bg));
        return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
      };
      const surface = getComputedStyle(document.querySelector('.feed')!).backgroundColor;
      const sidebar = getComputedStyle(
        document.querySelector('.bloggers-sidebar')!,
      ).backgroundColor;
      const bodyText = getComputedStyle(document.querySelector('.post-content')!).color;
      const mutedText = getComputedStyle(document.querySelector('.post-time')!).color;
      const linkText = getComputedStyle(document.querySelector('.post-link')!).color;
      const activeRow = getComputedStyle(
        document.querySelector('.blogger-row[aria-pressed="true"]')!,
      );
      const selectedDay = getComputedStyle(
        document.querySelector('.date-item[aria-selected="true"]')!,
      );
      return {
        bodyOnSurface: ratio(bodyText, surface),
        mutedOnSurface: ratio(mutedText, surface),
        mutedOnSidebar: ratio(mutedText, sidebar),
        linkOnSurface: ratio(linkText, surface),
        activeRow: ratio(activeRow.color, activeRow.backgroundColor),
        selectedDay: ratio(selectedDay.color, selectedDay.backgroundColor),
      };
    });

  const lightContrast = await measureContrast();
  for (const value of Object.values(lightContrast)) {
    expect(value).toBeGreaterThanOrEqual(4.5);
  }

  await page.getByRole('button', { name: '切换到深色主题', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await expect(page.locator('body')).toHaveCSS('background-color', 'oklch(0.147 0.004 49.3)');
  expect(await page.evaluate(() => localStorage.getItem('weibo-post:theme'))).toBe('dark');
  await page.screenshot({ path: testInfo.outputPath('dark-reading.png') });

  const darkContrast = await measureContrast();
  for (const value of Object.values(darkContrast)) {
    expect(value).toBeGreaterThanOrEqual(4.5);
  }

  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  await page.getByRole('button', { name: '切换到浅色主题', exact: true }).click();
  await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  expect(await page.evaluate(() => localStorage.getItem('weibo-post:theme'))).toBe('light');
});

test('dev_proxy_preserves_html_modules_css_and_exact_api_paths', async ({ request }) => {
  const devVite = await startTestVite({ apiProxyTarget: post.apiProxyTarget, devServer: true });
  try {
    for (const [path, mime] of [
      ['post/index.html', 'text/html'],
      ['chat/index.html', 'text/html'],
      ['src/post/main.tsx', 'javascript'],
      ['src/chat/main.tsx', 'javascript'],
      ['src/post/post.css?direct', 'text/css'],
      ['src/chat/chat.css?direct', 'text/css'],
    ]) {
      const response = await request.get(`${devVite.baseUrl}${path}`);
      expect(response.status()).toBe(200);
      expect(response.headers()['content-type']).toContain(mime);
    }
    for (const path of [
      'preview/post/index.html',
      'post/bloggers.js',
      'preview/chat/index.html',
      'post/image-extra',
      'post/image/module.js',
      'post/videoCover-extra',
      'post/videoCover/module.js',
      'chat/image-extra',
      'chat/image/module.js',
      'chat/groups-extra',
      'chat/attitudes-extra',
      'chat/since-extra',
      'chat/analyses-extra',
      'chat/messages-extra',
      'chat/messages/cursor/extra',
      'chat/messages/send-extra',
      'chat/media-extra',
    ]) {
      expect((await request.get(`${devVite.baseUrl}${path}`)).status()).toBe(404);
    }
    const response = await request.get(`${devVite.baseUrl}post/bloggers?probe=1`);
    expect(await response.json()).toEqual(post.bloggers);
    const image = await request.get(
      `${devVite.baseUrl}post/image?mblogId=local-1&pid=probe&variant=thumbnail`,
    );
    expect(image.status()).toBe(200);
    expect(image.headers()['content-type']).toBe('image/svg+xml');
    const cover = await request.get(
      `${devVite.baseUrl}post/videoCover?mblogId=local-1&retweeted=true`,
    );
    expect(cover.status()).toBe(200);
    expect(cover.headers()['content-type']).toBe('image/svg+xml');
    const avatarQuery = new URLSearchParams({
      url: 'https://avatar.test/valid.svg?size=48&variant=small',
    });
    const avatar = await request.get(`${devVite.baseUrl}chat/image?${avatarQuery}`);
    expect(avatar.status()).toBe(200);
    expect(avatar.headers()['content-type']).toBe('image/svg+xml');
    const chatGroups = await request.get(`${devVite.baseUrl}chat/groups?probe=1`);
    expect(chatGroups.status()).toBe(200);
    expect(await chatGroups.json()).toEqual([]);
    const chatCursor = await request.get(
      `${devVite.baseUrl}chat/messages/cursor?gid=1&size=50&probe=1`,
    );
    expect(chatCursor.status()).toBe(200);
    expect(await chatCursor.json()).toEqual(post.bloggers);
    const chatMedia = await request.get(`${devVite.baseUrl}chat/media?gid=1&mid=1&variant=preview`);
    expect(chatMedia.status()).toBe(200);
    expect(post.requests.filter((value) => value !== 'GET /weibo/login/status')).toEqual([
      'GET /post/bloggers?probe=1',
      'GET /post/image?mblogId=local-1&pid=probe&variant=thumbnail',
      'GET /post/videoCover?mblogId=local-1&retweeted=true',
      `GET /chat/image?${avatarQuery}`,
      'GET /chat/groups?probe=1',
      'GET /chat/messages/cursor?gid=1&size=50&probe=1',
      'GET /chat/media?gid=1&mid=1&variant=preview',
    ]);
  } finally {
    await devVite.close();
  }
});

test('post_disables_browser_autocomplete_on_all_inputs_and_forms', async ({ page }) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);

  const missingAutocomplete = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('form, input:not([type="file"]), textarea')]
        .filter(
          (el) =>
            !el.hasAttribute('aria-hidden') &&
            el.getAttribute('tabindex') !== '-1' &&
            el.getAttribute('autocomplete') !== 'off',
        )
        .map((el) => `${el.tagName.toLowerCase()}#${el.id || el.className}`),
    );

  expect(await missingAutocomplete()).toEqual([]);

  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '添加博主', exact: true })).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
  await page.getByRole('button', { name: '关闭添加博主' }).click();

  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '高级搜索', exact: true })).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
  await page.getByRole('button', { name: '关闭高级搜索' }).click();

  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  await expect(page.getByRole('dialog', { name: '同步历史微博', exact: true })).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
});

test('post_desktop_titlebar_uses_36px_height_moves_switch_and_follows_theme', async ({ page }) => {
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __desktopCalls: string[] }).__desktopCalls = calls;
    window.__WEIBO_DESKTOP__ = {
      maximized: true,
      drag() {
        calls.push('drag');
      },
      resizeNorth() {
        calls.push('resizeNorth');
      },
      minimize() {
        calls.push('minimize');
      },
      toggleMaximize() {
        calls.push('toggleMaximize');
      },
      close() {
        calls.push('close');
      },
      setTitle(title: string) {
        calls.push(`title:${title}`);
      },
      syncState() {
        calls.push('syncState');
      },
    };
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);

  const titlebar = page.locator('.desktop-titlebar');
  await expect(titlebar).toBeVisible();
  const titlebarBox = await titlebar.boundingBox();
  expect(titlebarBox?.height).toBe(36);

  const switchLink = titlebar.getByRole('link', { name: '切换到微博群聊', exact: true });
  await expect(switchLink).toHaveAttribute('href', '/chat/index.html');
  await expect(page.locator('.feed-actions .window-control.toggle')).toHaveCount(0);

  const minimizeButton = titlebar.getByRole('button', { name: '最小化', exact: true });
  const restoreButton = titlebar.getByRole('button', { name: '还原', exact: true });
  const closeButton = titlebar.getByRole('button', { name: '关闭', exact: true });
  const switchBox = await switchLink.boundingBox();
  const minimizeBox = await minimizeButton.boundingBox();
  const restoreBox = await restoreButton.boundingBox();
  const closeBox = await closeButton.boundingBox();
  expect(titlebarBox && switchBox && minimizeBox && restoreBox && closeBox).toBeTruthy();
  if (titlebarBox && switchBox && minimizeBox && restoreBox && closeBox) {
    const innerHeight = titlebarBox.height - 1;
    for (const box of [switchBox, minimizeBox, restoreBox, closeBox]) {
      expect(box.y).toBe(titlebarBox.y);
      expect(box.height).toBe(innerHeight);
    }
    expect(restoreBox.x).toBe(minimizeBox.x + minimizeBox.width);
    expect(closeBox.x).toBe(restoreBox.x + restoreBox.width);
    expect(closeBox.x + closeBox.width).toBe(titlebarBox.x + titlebarBox.width);
  }

  const lightBg = await titlebar.evaluate((el) => getComputedStyle(el).backgroundColor);
  await page.getByRole('button', { name: '切换到深色主题', exact: true }).click();
  const darkBg = await titlebar.evaluate((el) => getComputedStyle(el).backgroundColor);
  expect(darkBg).not.toBe(lightBg);

  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(titlebar.locator('.desktop-titlebar-sub')).toHaveText('第一位的微博');

  await titlebar.getByRole('button', { name: '最小化', exact: true }).click();
  await titlebar.getByRole('button', { name: '还原', exact: true }).click();
  await titlebar.getByRole('button', { name: '关闭', exact: true }).click();

  const calls = await page.evaluate(
    () => (window as unknown as { __desktopCalls: string[] }).__desktopCalls,
  );
  expect(calls).toContain('syncState');
  expect(calls).toContain('minimize');
  expect(calls).toContain('toggleMaximize');
  expect(calls).toContain('close');
  expect(calls).toContain('title:本地微博 - 第一位的微博');
});
