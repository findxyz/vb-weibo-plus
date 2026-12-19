import { writeFile } from 'node:fs/promises';
import { expect, test, chromium } from '@playwright/test';
import {
  setupPostHarness,
  calendarDay,
  completedHistory,
  imageFixture,
  scrollReadingToBottom,
} from './helpers/post-harness';

const post = setupPostHarness();

test('continuous_reading_appends_previous_available_day_without_replacing_reading_or_prefetching', async ({
  page,
}, testInfo) => {
  post.prepareContinuousReading();
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(8);
  expect(post.requests.filter((value) => value.startsWith('GET /post/list?'))).toHaveLength(1);
  await page
    .getByRole('article')
    .first()
    .evaluate((element) => element.setAttribute('data-retained', 'true'));
  await scrollReadingToBottom(page);
  await expect(page.getByRole('article')).toHaveCount(9);
  await expect(page.getByRole('article').first()).toHaveAttribute('data-retained', 'true');
  await expect(page.getByRole('article').last()).toContainText('前一个有微博日期的正文');
  await expect(page.getByRole('heading', { name: '2026-08-03', exact: true })).toBeVisible();
  expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(page.locator('.reading-date')).toHaveText('2026-08-05');
  await expect(page.getByLabel('博文总数')).toHaveText('共 9 条');
  const query = new URL(
    post.requests
      .filter((value) => value.startsWith('GET /post/list?'))
      .at(-1)!
      .slice(4),
    'http://fixture',
  );
  expect(Object.fromEntries(query.searchParams)).toEqual({
    page: '1',
    size: '9999',
    start: '2026-08-03 00:00:00',
    end: '2026-08-03 23:59:59',
  });
  await scrollReadingToBottom(page);
  await expect(page.getByRole('article')).toHaveCount(10);
  await expect(page.getByRole('article').last()).toContainText('跨月最早正文');
  await expect(page.getByText('已读到最早的微博。', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '加载更早微博', exact: true })).toHaveCount(0);
  const reads = [...post.requests];
  await scrollReadingToBottom(page);
  expect(post.requests).toEqual(reads);
  await page.screenshot({ path: testInfo.outputPath('continuous-reading.png') });
});

test('continuous_reading_serializes_scroll_requests_and_keeps_loaded_cards_visible', async ({
  page,
}) => {
  post.prepareContinuousReading();
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(8);
  post.holdResponse = true;
  post.holdPath = '/post/list';
  await scrollReadingToBottom(page);
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  let position = 0;
  try {
    for (let index = 0; index < 3; index++) await page.mouse.wheel(0, 100000);
    await expect(page.getByRole('article')).toHaveCount(8);
    await expect(page.getByRole('status')).toHaveText('正在加载更早微博……');
    expect(post.requests.filter((value) => value.startsWith('GET /post/list?'))).toHaveLength(2);
    position = await page.locator('.posts').evaluate((element) => element.scrollTop);
  } finally {
    post.holdResponse = false;
    post.releaseResponse?.();
  }
  await expect(page.getByRole('article')).toHaveCount(9);
  expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBe(position);
  expect(post.requests.filter((value) => value.startsWith('GET /post/list?'))).toHaveLength(2);
});

for (const input of ['keyboard', 'scrollbar']) {
  test(`continuous_reading_loads_after_scrolling_with_${input}`, async ({ page: defaultPage }) => {
    if (input === 'scrollbar') test.slow();
    const nativeBrowser =
      input === 'scrollbar'
        ? await chromium.launch({
            channel: process.env.PREVIEW_BROWSER_CHANNEL,
            ignoreDefaultArgs: ['--hide-scrollbars'],
          })
        : undefined;
    const page = nativeBrowser
      ? await nativeBrowser.newPage({ viewport: { width: 1280, height: 800 } })
      : defaultPage;
    if (nativeBrowser) page.on('pageerror', (error) => post.pageErrors.push(error.message));
    try {
      post.prepareContinuousReading();
      await page.goto(`${post.baseUrl}post/index.html`);
      await expect(page.getByRole('article')).toHaveCount(8);
      const feed = page.locator('.posts');
      if (input === 'keyboard') {
        await feed.focus();
        await page.keyboard.press('End');
      } else {
        const bounds = (await feed.boundingBox())!;
        const scrollbarWidth =
          bounds.width - (await feed.evaluate((element) => element.clientWidth));
        await page.mouse.move(bounds.x + bounds.width - scrollbarWidth / 2, bounds.y + 40);
        await page.mouse.down();
        await page.mouse.move(
          bounds.x + bounds.width - scrollbarWidth / 2,
          bounds.y + bounds.height - 20,
          { steps: 10 },
        );
        await page.mouse.up();
        expect(await feed.evaluate((element) => element.scrollTop)).toBeGreaterThan(1000);
      }
      await expect(page.getByRole('article')).toHaveCount(9);
    } finally {
      await nativeBrowser?.close();
    }
  });
}

test('continuous_reading_expired_login_preserves_loaded_content_and_allows_recovery', async ({
  page,
}) => {
  post.prepareContinuousReading();
  await page.route('**/weibo/login/qr', async (route) => {
    post.listStatus = 200;
    await route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(8);
  post.listStatus = 401;
  await scrollReadingToBottom(page);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(8);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: '扫码登录', exact: true }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '加载更早微博', exact: true })).toBeEnabled();
  await page.getByRole('button', { name: '加载更早微博', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(9);
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('continuous_reading_retains_content_on_failure_and_requires_explicit_retry', async ({
  page,
}) => {
  post.prepareContinuousReading();
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(8);
  post.listStatus = 500;
  await scrollReadingToBottom(page);
  await expect(page.getByRole('alert')).toContainText('更早微博加载失败');
  await expect(page.getByRole('article')).toHaveCount(8);
  const reads = [...post.requests];
  await scrollReadingToBottom(page);
  expect(post.requests).toEqual(reads);
  post.listStatus = 200;
  await page.getByRole('button', { name: '重试加载更早微博', exact: true }).click();
  await expect(page.getByRole('article')).toHaveCount(9);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(post.requests.filter((value) => value.startsWith('GET /post/list?'))).toHaveLength(3);
});

for (const navigation of ['blogger', 'date']) {
  test(`continuous_reading_${navigation}_navigation_cancels_pending_append_and_discards_late_response`, async ({
    page,
  }) => {
    post.prepareContinuousReading();
    await page.addInitScript(() => {
      const original = window.fetch;
      window.fetch = (input, init) => {
        if (String(input).includes('start=2026-08-03'))
          init?.signal?.addEventListener('abort', () =>
            Object.assign(window, { earlierAborted: true }),
          );
        return original(input, init);
      };
    });
    post.calendarsByUid['2'] = {
      months: [{ month: '2026-06', count: 1, days: [{ date: '2026-06-01', count: 1 }] }],
    };
    post.postsByUid['2'] = {
      ...post.posts,
      total: 1,
      items: [{ ...post.posts.items[0], mblogId: 'new-scope', content: '新博主正文' }],
    };
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.getByRole('article')).toHaveCount(8);
    post.holdResponse = true;
    post.holdPath = '/post/list';
    await scrollReadingToBottom(page);
    await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
    const releaseOld = post.releaseResponse!;
    post.holdResponse = false;
    await (navigation === 'blogger'
      ? page.getByRole('button', { name: '第二位', exact: true })
      : calendarDay(page, '2026-08-05')
    ).click();
    await expect
      .poll(() =>
        page.evaluate(() =>
          Boolean((window as Window & { earlierAborted?: boolean }).earlierAborted),
        ),
      )
      .toBe(true);
    releaseOld();
    await expect(page.getByRole('article')).toHaveCount(navigation === 'blogger' ? 1 : 8);
    await expect(page.getByText('前一个有微博日期的正文', { exact: true })).toHaveCount(0);
    expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBe(0);
    if (navigation === 'blogger') {
      await expect(page.getByRole('article')).toContainText('新博主正文');
      await page.getByRole('button', { name: '全部博主', exact: true }).click();
      await expect(page.getByRole('article')).toHaveCount(8);
    }
  });
}

test('continuous_reading_short_days_support_wheel_keyboard_and_empty_day_continuation_in_scope', async ({
  page,
}) => {
  post.prepareContinuousReading();
  post.posts = { ...post.posts, total: 1, items: [post.posts.items[0]] };
  post.posts.items[0].content = '当天短微博';
  post.postsByDate['2026-08-03'] = { ...post.posts, total: 0, items: [] };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第一位的微博');
  await expect(page.getByRole('article')).toHaveCount(1);
  await scrollReadingToBottom(page);
  await expect(page.getByRole('heading', { name: '2026-08-03', exact: true })).toBeVisible();
  await expect(page.getByRole('article')).toHaveCount(1);
  await page.getByRole('button', { name: '加载更早微博', exact: true }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('article')).toHaveCount(2);
  const queries = post.requests.filter((value) => value.startsWith('GET /post/list?')).slice(-2);
  expect(queries.every((value) => value.includes('uids=1'))).toBe(true);
  await expect(page.getByText('已读到最早的微博。', { exact: true })).toBeVisible();
});

test('continuous_reading_search_restarts_at_target_without_programmatic_scroll_appending_days', async ({
  page,
}) => {
  post.prepareContinuousReading();
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(8);
  await scrollReadingToBottom(page);
  await expect(page.getByRole('article')).toHaveCount(9);
  post.searchPosts = {
    ...post.postsByDate['2026-08-03'],
    items: [
      {
        ...post.postsByDate['2026-08-03'].items[0],
        createdAt: Date.parse('2026-08-03T00:30:00Z'),
        contentRaw: '定位前一个日期',
      },
    ],
  };
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('定位');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await page.locator('.search-result').click();
  await expect(page.locator('.post-card.flash-highlight')).toContainText('前一个有微博日期的正文');
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.locator('.reading-date')).toHaveText('2026-08-03');
  expect(
    post.requests.filter(
      (value) => value.startsWith('GET /post/list?') && !value.includes('keyword='),
    ),
  ).toHaveLength(3);
  await scrollReadingToBottom(page);
  await expect(page.getByRole('article')).toHaveCount(2);
});

test('acceptance_chat_control_opens_formal_chat_with_mouse_and_keyboard', async ({
  page,
}, testInfo) => {
  const destination = `${post.baseUrl}chat/index.html`;
  for (const action of ['click', 'Enter', 'Space']) {
    await page.goto(`${post.baseUrl}post/index.html`);
    const control = page.getByRole('button', { name: '切换到微博群聊', exact: true });
    await expect(control).toBeVisible();
    if (action === 'click') await control.click();
    else {
      await control.focus();
      await control.press(action);
    }
    await expect(page).toHaveURL(destination);
    await expect(page.getByRole('heading', { name: '微博群聊', exact: true })).toBeVisible();
  }
});

test('acceptance_reading_announces_loaded_items_without_making_the_feed_live', async ({ page }) => {
  await page.clock.install();
  post.posts = {
    ...post.posts,
    total: 9,
    items: [post.posts.items[0], { ...post.posts.items[0], mblogId: 'second-item' }],
  };
  post.holdResponse = true;
  post.holdPath = '/post/list';
  await page.goto(`${post.baseUrl}post/index.html`);
  const announcement = page.locator('.reading-announcement');
  await expect(announcement).toHaveAttribute('aria-live', 'polite');
  await expect(announcement).toHaveAttribute('aria-atomic', 'true');
  await expect(announcement).toBeEmpty();
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  post.holdResponse = false;
  post.releaseResponse!();
  await expect(announcement).toHaveText('已加载 2 条微博');
  await expect(page.locator('.posts')).not.toHaveAttribute('aria-live', /.+/);
  post.holdResponse = true;
  await calendarDay(page, '2026-08-05').click();
  await expect(announcement).toBeEmpty();
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  post.holdResponse = false;
  post.releaseResponse!();
  await expect(announcement).toHaveText('已加载 2 条微博');
  const reads = [...post.requests];
  await page.clock.runFor(3000);
  expect(post.requests).toEqual(reads);
  post.listStatus = 500;
  await calendarDay(page, '2026-08-05').click();
  await expect(page.getByRole('alert')).toContainText('博文加载失败');
  await expect(announcement).toBeEmpty();
});

for (const viewport of [
  { width: 900, height: 560 },
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
]) {
  test(`acceptance_combined_post_workflow_at_${viewport.width}`, async ({ page }, testInfo) => {
    await page.setViewportSize(viewport);
    post.calendarsByUid['2'] = {
      months: [
        { month: '2026-07', count: 1, days: [{ date: '2026-07-10', count: 1 }] },
        { month: '2026-06', count: 1, days: [{ date: '2026-06-30', count: 1 }] },
      ],
    };
    const target = {
      ...post.posts.items[0],
      mblogId: 'acceptance-target',
      blogger: post.bloggers[1],
      createdAt: Date.parse('2026-06-29T18:00:00Z'),
      content: '目标完整正文<br>安全链接 https://example.com/local.',
      contentRaw: '安全 <b>命中</b>',
      pics: [imageFixture('flow-1'), imageFixture('flow-2'), imageFixture('flow-3')],
      retweeted: {
        screenName: '原作者',
        content: '转发正文',
        video: {
          pageUrl: 'https://video.example.test/flow',
          coverUrl: '/post/videoCover?mblogId=flow',
        },
      },
    };
    post.searchPosts = { ...post.posts, total: 1, items: [target] };
    post.postsByUid['2'] = {
      ...post.posts,
      total: 1,
      items: [{ ...post.posts.items[0], content: '第二位七月正文', blogger: post.bloggers[1] }],
    };
    post.postsByDate['2026-06-30'] = { ...post.posts, total: 1, items: [target] };
    const added = { uid: 1234, screenName: '新增博主', verified: true };
    post.calendarsByUid['1234'] = {
      months: [{ month: '2026-05', count: 1, days: [{ date: '2026-05-12', count: 1 }] }],
    };
    post.postsByUid['1234'] = {
      ...post.posts,
      total: 1,
      items: [
        {
          ...post.posts.items[0],
          blogger: added,
          content: '新增博主本地正文',
          createdAt: Date.parse('2026-05-12T00:00:00Z'),
        },
      ],
    };
    const mutationParams: [string, Record<string, string>][] = [];
    await page.route('**/weibo/login/qr', (route) => {
      post.searchStatus = 200;
      return route.fulfill({ json: {} });
    });
    await page.route('**/post/bloggers?uid=*', (route) => {
      mutationParams.push(['add', Object.fromEntries(new URL(route.request().url()).searchParams)]);
      post.bloggers = [...post.bloggers, added];
      return route.fulfill({ json: added });
    });
    await page.route('**/post/range?*', (route) => {
      mutationParams.push([
        'range',
        Object.fromEntries(new URL(route.request().url()).searchParams),
      ]);
      post.calendarsByUid['1234'].months.unshift({
        month: '2026-06',
        count: 1,
        days: [{ date: '2026-06-01', count: 1 }],
      });
      post.historyTask = completedHistory(new URL(route.request().url()));
      return route.fulfill({ status: 204 });
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-content')).toContainText('第一行');
    await page.getByRole('searchbox', { name: '搜索博主' }).fill('第二');
    await page.getByRole('button', { name: '第二位', exact: true }).click();
    await expect(page.locator('.post-content')).toHaveText('第二位七月正文');
    post.searchStatus = 401;
    await page.getByRole('button', { name: '高级搜索', exact: true }).click();
    await page.getByLabel('关键词', { exact: true }).fill('命中');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await page.getByRole('button', { name: '扫码登录', exact: true }).click();
    await expect(page.locator('.login-expired')).toHaveCount(0);
    await page.getByRole('button', { name: '高级搜索', exact: true }).click();
    await page.getByLabel('关键词', { exact: true }).fill('命中');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(page.locator('.search-result-snippet')).toHaveText('安全 <b>命中</b>');
    await page.locator('.search-result').press('Enter');
    await expect(calendarDay(page, '2026-06-30')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.post-content')).toContainText('目标完整正文');
    await expect(page.locator('.post-retweet-content')).toHaveText('转发正文');
    const picture = page.locator('.post-pic').nth(1);
    await picture.click();
    const viewer = page.getByRole('dialog', { name: '查看原图' });
    await expect(viewer.locator('.viewer-counter')).toHaveText('2 / 3');
    await page.keyboard.press('ArrowRight');
    await expect(viewer.locator('.viewer-counter')).toHaveText('3 / 3');
    await page.keyboard.press('Escape');
    await expect(picture).toBeFocused();
    await expect(page.getByRole('searchbox', { name: '搜索博主' })).toHaveValue('第二');
    await page.screenshot({ path: testInfo.outputPath('combined-media.png') });
    await writeFile(
      testInfo.outputPath('media-bounds.json'),
      JSON.stringify(
        await page
          .locator(
            '.posts, .post-card, .post-body, .post-pics, .post-pic, .post-retweet, .post-video, .post-video img',
          )
          .evaluateAll((elements) =>
            elements.map((element) => {
              const bounds = element.getBoundingClientRect();
              return {
                className: element.className,
                width: bounds.width,
                right: bounds.right,
                scrollWidth: element.scrollWidth,
                clientWidth: element.clientWidth,
                columns: getComputedStyle(element).gridTemplateColumns,
              };
            }),
          ),
        null,
        2,
      ),
    );
    expect(
      await page
        .locator('.posts')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await page.getByRole('button', { name: '添加博主', exact: true }).click();
    await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('https://weibo.com/u/1234');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.locator('.feed-header h2')).toHaveText('新增博主的微博');
    await expect(page.locator('.post-content')).toHaveText('新增博主本地正文');
    const dayReads = post.requests.filter(
      (value) => value.startsWith('GET /post/list?') && !value.includes('keyword='),
    );
    await page.getByRole('button', { name: '同步历史', exact: true }).click();
    await page.getByLabel('开始日期', { exact: true }).fill('2026-01-01');
    await page.getByLabel('结束日期', { exact: true }).fill('2026-06-30');
    await page.getByRole('button', { name: '开始同步', exact: true }).click();
    const progress = page.locator('.blogger-tools').getByRole('status');
    await expect(progress).toContainText('@新增博主');
    await expect(progress).toContainText('同步成功');
    await expect(calendarDay(page, '2026-05-12')).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('.post-content')).toHaveText('新增博主本地正文');
    expect(
      post.requests.filter(
        (value) => value.startsWith('GET /post/list?') && !value.includes('keyword='),
      ),
    ).toEqual(dayReads);
    expect(mutationParams).toEqual([
      ['add', { uid: '1234' }],
      ['range', { uid: '1234', start: '2026-01-01 00:00:00', end: '2026-06-30 23:59:59' }],
    ]);
    expect(post.writeRequests.map((value) => new URL(value.slice(5)).pathname)).toEqual([
      '/weibo/login/qr',
      '/post/bloggers',
      '/post/range',
    ]);
    post.writeRequests = [];
    await page.screenshot({ path: testInfo.outputPath('combined-complete.png') });
  });
}

test('acceptance_minimum_media_preserves_square_tiles_single_image_and_failed_video_ratio', async ({
  page,
}) => {
  await page.setViewportSize({ width: 900, height: 560 });
  post.posts = {
    ...post.posts,
    total: 3,
    items: [
      { ...post.posts.items[0], mblogId: 'single-minimum', pics: [imageFixture('single-minimum')] },
      {
        ...post.posts.items[0],
        mblogId: 'retweet-minimum',
        source: '很长来源'.repeat(60),
        retweeted: {
          screenName: '原作者',
          content: '转发图片',
          pics: Array.from({ length: 3 }, (_, index) => imageFixture(`minimum-${index}`)),
          video: {
            coverUrl: '/post/videoCover?mblogId=broken-video',
            pageUrl: 'https://video.example.test/minimum',
          },
        },
      },
      {
        ...post.posts.items[0],
        mblogId: 'pure-minimum',
        content: '',
        retweeted: {
          screenName: '原作者',
          content: '纯转发',
          pics: Array.from({ length: 3 }, (_, index) => imageFixture(`pure-minimum-${index}`)),
        },
      },
    ],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-card')).toHaveCount(3);
  await page.locator('.post-video').scrollIntoViewIfNeeded();
  await expect(page.locator('.post-video')).toHaveClass(/cover-failed/);
  expect(
    await page.locator('.posts').evaluate((element) => element.scrollWidth <= element.clientWidth),
  ).toBe(true);
  for (const selector of ['.post-retweet-pic', '.post-video.cover-failed']) {
    for (const element of await page.locator(selector).all()) {
      const bounds = await element.boundingBox();
      expect(bounds!.width / bounds!.height).toBeCloseTo(1, 2);
    }
  }
  expect(
    await page
      .locator('.post-pics.one-image .post-pic')
      .evaluate(
        (element) =>
          element.getBoundingClientRect().right <=
          element.closest('.post-card')!.getBoundingClientRect().right,
      ),
  ).toBe(true);
});
