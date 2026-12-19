import { expect, test } from '@playwright/test';
import type { PostList } from '../src/post/queries';
import {
  setupPostHarness,
  calendarDay,
  imageFixture,
  selectCalendarOption,
} from './helpers/post-harness';

const post = setupPostHarness();

test('search_location_switches_shanghai_day_reveals_month_and_centers_exact_card', async ({
  page,
}) => {
  post.calendar.months.push(
    { month: '2026-07', count: 1, days: [{ date: '2026-07-10', count: 1 }] },
    { month: '2025-12', count: 30, days: [{ date: '2025-12-31', count: 30 }] },
  );
  const target = {
    ...post.posts.items[0],
    mblogId: 'result:a[0]"',
    createdAt: Date.parse('2025-12-30T17:00:00Z'),
    contentRaw: '跨年定位摘要',
    content: '目标完整正文',
  };
  post.searchPosts = { ...post.posts, total: 1, items: [target] };
  post.postsByDate['2025-12-31'] = {
    ...post.posts,
    total: 30,
    items: Array.from({ length: 30 }, (_, index) =>
      index === 15
        ? target
        : { ...target, mblogId: `other-${index}`, content: `其他完整正文 ${index}` },
    ),
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await selectCalendarOption(page, '选择月份', '7 月');
  await page.getByRole('searchbox', { name: '搜索博主' }).fill('第一');
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '高级搜索' });
  await dialog.getByLabel('关键词', { exact: true }).fill('定位');
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  const result = dialog.locator('.search-result');
  await expect(result).toContainText('跨年定位摘要');
  expect(await result.evaluate((element) => element.tagName)).toBe('BUTTON');
  await result.click();
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('button', { name: '高级搜索', exact: true })).toBeFocused();
  await expect(page.getByLabel('选择年份', { exact: true })).toHaveText('2025 年');
  await expect(page.getByLabel('选择月份', { exact: true })).toHaveText('12 月');
  await expect(calendarDay(page, '2025-12-31')).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('searchbox', { name: '搜索博主' })).toHaveValue('第一');
  const card = page.locator('.post-card').filter({ hasText: '目标完整正文' });
  await expect(card).toHaveClass(/flash-highlight/);
  await expect(page.locator('.post-card.flash-highlight')).toHaveCount(1);
  await expect
    .poll(async () =>
      card.evaluate((element) => {
        const card = element.getBoundingClientRect();
        const pane = element.closest('.posts')!.getBoundingClientRect();
        return Math.abs((card.top + card.bottom - pane.top - pane.bottom) / 2);
      }),
    )
    .toBeLessThan(3);
  const last = new URL(
    post.requests
      .filter((value) => value.startsWith('GET /post/list?'))
      .at(-1)!
      .slice(4),
    'http://fixture',
  );
  expect(Object.fromEntries(last.searchParams)).toEqual({
    page: '1',
    size: '9999',
    start: '2025-12-31 00:00:00',
    end: '2025-12-31 23:59:59',
  });
  await expect(card).not.toHaveClass(/flash-highlight/);
  await selectCalendarOption(page, '选择月份', '11 月');
  await expect(calendarDay(page, '2025-12-31')).toBeHidden();
});

for (const scenario of [
  'image_load',
  'image_error',
  'video_load',
  'long_post',
  'user_wheel',
  'user_keyboard',
]) {
  test(`search_location_settles_delayed_media_${scenario}`, async ({ page }) => {
    const target: PostList['items'][number] = {
      ...post.posts.items[0],
      mblogId: 'delayed-image',
      content: '遭拒后的目标完整正文',
      pics: [
        imageFixture(
          'delayed-center',
          scenario === 'image_error'
            ? {}
            : { thumbnailWidth: 0, thumbnailHeight: 0, originalWidth: 0, originalHeight: 0 },
        ),
      ],
    };
    if (scenario === 'video_load') {
      target.pics = null;
      target.video = {
        coverUrl: '/post/videoCover?mblogId=delayed-image',
        pageUrl: 'https://video.example.test/target',
      };
    }
    if (scenario === 'long_post') target.content += '\n长微博正文'.repeat(80);
    post.searchPosts = { ...post.posts, total: 1, items: [target] };
    let releaseImage: (() => Promise<void>) | undefined;
    await page.route(
      (url) =>
        url.searchParams.get('pid') === 'delayed-center' || url.pathname === '/post/videoCover',
      async (route) => {
        await new Promise<void>((resolve) => {
          releaseImage = async () => {
            releaseImage = undefined;
            await route.fulfill(
              scenario === 'image_error'
                ? { status: 404 }
                : {
                    contentType: 'image/svg+xml',
                    body: '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180" />',
                  },
            );
            resolve();
          };
        });
      },
    );
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.getByRole('article')).toHaveCount(1);
    post.postsByDate['2026-08-05'] = {
      ...post.posts,
      total: 30,
      items: Array.from({ length: 30 }, (_, index) =>
        index === 15 ? target : { ...post.posts.items[0], mblogId: `other-${index}` },
      ),
    };
    await page.getByRole('button', { name: '高级搜索', exact: true }).click();
    await page.getByLabel('关键词', { exact: true }).fill('遭拒');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    await page.locator('.search-result').click();
    const card = page.getByRole('article').filter({ hasText: '遭拒后的目标完整正文' });
    const centerOffset = () =>
      card.evaluate((element) => {
        const card = element.getBoundingClientRect();
        const pane = element.closest('.posts')!.getBoundingClientRect();
        return Math.abs((card.top + card.bottom - pane.top - pane.bottom) / 2);
      });
    try {
      await expect.poll(centerOffset).toBeLessThan(3);
      await expect.poll(() => Boolean(releaseImage)).toBe(true);
      const userScroll = scenario.startsWith('user_');
      if (userScroll) {
        const pane = page.locator('.posts');
        if (scenario === 'user_wheel') {
          await pane.hover();
          await page.mouse.wheel(0, 600);
        } else {
          await pane.focus();
          await page.keyboard.press('PageDown');
        }
        await expect.poll(centerOffset).toBeGreaterThan(200);
      }
      await releaseImage!();
      if (scenario === 'image_error') await expect(card.locator('.post-pic')).toBeHidden();
      else
        await expect
          .poll(() =>
            card
              .locator('.post-pic img, .post-video img')
              .evaluate((element) => (element as HTMLImageElement).naturalWidth),
          )
          .toBe(300);
      await page.evaluate(
        () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
      );
      if (userScroll) expect(await centerOffset()).toBeGreaterThan(200);
      else await expect.poll(centerOffset).toBeLessThan(3);
      expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
    } finally {
      await releaseImage?.();
    }
  });
}

test('search_location_keeps_scope_and_filter_reloads_same_day_with_enter_and_space', async ({
  page,
}) => {
  const target = {
    ...post.posts.items[0],
    mblogId: 'same-day',
    content: '完整同日正文',
    blogger: post.bloggers[1],
  };
  post.postsByUid['2'] = { ...post.posts, total: 1, items: [target] };
  post.searchPosts = { ...post.posts, total: 1, items: [{ ...target, contentRaw: '同日摘要' }] };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.post-content')).toHaveText('完整同日正文');
  await page.getByRole('searchbox', { name: '搜索博主' }).fill('第一');
  for (const key of ['Enter', 'Space']) {
    await page.getByRole('button', { name: '高级搜索', exact: true }).click();
    await page.getByLabel('关键词', { exact: true }).fill('同日');
    await page.getByRole('button', { name: '搜索', exact: true }).click();
    const result = page.locator('.search-result');
    await expect(result).toContainText('同日摘要');
    const count = post.requests.filter(
      (value) => value.startsWith('GET /post/list?') && !value.includes('keyword='),
    ).length;
    await result.focus();
    await result.press(key);
    await expect(page.locator('.post-card.flash-highlight')).toContainText('完整同日正文');
    expect(
      post.requests.filter(
        (value) => value.startsWith('GET /post/list?') && !value.includes('keyword='),
      ),
    ).toHaveLength(count + 1);
    const query = post.requests.filter((value) => value.startsWith('GET /post/list?')).at(-1)!;
    expect(query).toContain('uids=2');
    expect(query).not.toContain('keyword=');
    await expect(page.getByRole('searchbox', { name: '搜索博主' })).toHaveValue('第一');
    await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  }
  await calendarDay(page, '2026-08-05').click();
  await expect(page.locator('.post-content')).toHaveText('完整同日正文');
  await expect(page.locator('.flash-highlight')).toHaveCount(0);
});

test('search_location_preempts_pending_day_and_ignores_its_late_response', async ({ page }) => {
  const target = {
    ...post.posts.items[0],
    mblogId: 'july',
    createdAt: Date.parse('2026-07-10T00:00:00Z'),
    content: '新的七月正文',
  };
  post.searchPosts = { ...post.posts, total: 1, items: [target] };
  post.postsByDate['2026-07-10'] = post.searchPosts;
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  post.holdResponse = true;
  post.holdPath = '/post/list';
  await calendarDay(page, '2026-08-05').click();
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  const releaseOld = post.releaseResponse!;
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('七月');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText('新的七月正文');
  post.holdResponse = false;
  await page.locator('.search-result').click();
  await expect(page.locator('.post-card.flash-highlight')).toContainText('新的七月正文');
  releaseOld();
  await expect(page.locator('.post-content')).toHaveText('新的七月正文');
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
    'aria-label',
    '2026-07-10',
  );
});

test('search_location_failed_day_retries_before_highlighting', async ({ page }) => {
  const target = { ...post.posts.items[0], mblogId: 'retry-day', content: '重试后的完整正文' };
  post.searchPosts = { ...post.posts, total: 1, items: [target] };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('重试');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText('重试后的完整正文');
  post.listStatus = 500;
  await page.locator('.search-result').click();
  await expect(page.getByRole('alert')).toContainText('博文加载失败');
  await expect(page.locator('.flash-highlight')).toHaveCount(0);
  post.listStatus = 200;
  post.posts = { ...post.posts, items: [target] };
  await page.getByRole('button', { name: '重试博文', exact: true }).click();
  await expect(page.locator('.post-card.flash-highlight')).toContainText('重试后的完整正文');
});

test('search_location_new_scope_discards_pending_target_and_cleanup_has_no_late_highlight', async ({
  page,
}) => {
  post.searchPosts = {
    ...post.posts,
    total: 1,
    items: [{ ...post.posts.items[0], mblogId: 'old-target', content: '旧目标' }],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('旧');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText('旧目标');
  post.holdResponse = true;
  post.holdPath = '/post/list';
  await page.locator('.search-result').click();
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  const releaseOld = post.releaseResponse!;
  post.holdResponse = false;
  post.postsByUid['2'] = {
    ...post.posts,
    total: 1,
    items: [
      {
        ...post.posts.items[0],
        mblogId: 'old-target',
        content: '新范围正文',
        blogger: post.bloggers[1],
      },
    ],
  };
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.post-content')).toHaveText('新范围正文');
  releaseOld();
  await expect(page.locator('.flash-highlight')).toHaveCount(0);
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
});

test('search_location_missing_target_does_not_highlight_another_card_or_scroll', async ({
  page,
}) => {
  post.searchPosts = {
    ...post.posts,
    total: 1,
    items: [{ ...post.posts.items[0], mblogId: 'missing', content: '缺失摘要' }],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('缺失');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText('缺失摘要');
  await page.locator('.search-result').click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('.flash-highlight')).toHaveCount(0);
  expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBe(0);
});

test('search_location_reduced_motion_uses_static_starry_highlight_then_clears', async ({
  page,
}, testInfo) => {
  await page.emulateMedia({ reducedMotion: 'reduce' });
  post.searchPosts = { ...post.posts, total: 1, items: post.posts.items };
  await page.goto(`${post.baseUrl}post/index.html`);
  const content = page.locator('.post-content');
  await expect(content).toContainText('第一行');
  const originalContent = (await content.boundingBox())!;
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('第一');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result')).toContainText('第一行');
  await page.locator('.search-result').click();
  const card = page.locator('.post-card');
  await expect(card).toHaveClass(/flash-highlight/);
  await expect(card).toHaveCSS('animation-name', 'none');
  await expect(card).toHaveCSS('background-color', 'oklch(0.945 0.036 258)');
  const feed = await page.locator('.posts').evaluate((element) => ({
    left: element.getBoundingClientRect().left + element.clientLeft,
    width: element.clientWidth,
  }));
  const highlight = (await card.boundingBox())!;
  expect(highlight.x).toBeCloseTo(feed.left, 0);
  expect(highlight.width).toBeCloseTo(feed.width, 0);
  const highlightedContent = (await content.boundingBox())!;
  expect(highlightedContent.x).toBeCloseTo(originalContent.x, 0);
  expect(highlightedContent.width).toBeCloseTo(originalContent.width, 0);
  await page.screenshot({ path: testInfo.outputPath('reduced-location.png') });
  await expect(card).not.toHaveClass(/flash-highlight/);
});

test('advanced_search_opens_with_shanghai_defaults_resets_and_restores_focus_without_querying', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-08-05T18:30:00Z') });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  const initialRequests = [...post.requests];
  const open = page.getByRole('button', { name: '高级搜索', exact: true });
  await expect(open).toBeVisible();
  await open.click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('关键词', { exact: true })).toBeFocused();
  await expect(dialog.getByLabel('起止日期', { exact: true })).toHaveValue('2010-01-01');
  await expect(dialog.getByLabel('至', { exact: true })).toHaveValue('2026-08-06');
  await expect(dialog).toContainText('在「全部博主」范围内搜索。');
  await dialog.getByLabel('关键词', { exact: true }).fill('尚未提交');
  await page.keyboard.press('Escape');
  await expect(dialog.getByLabel('关键词', { exact: true })).toHaveValue('');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await expect(dialog.getByLabel('关键词', { exact: true })).toHaveValue('');
  await expect(dialog.locator('.search-result')).toHaveCount(0);
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(open).toBeFocused();
  await open.click();
  await dialog.getByRole('button', { name: '关闭高级搜索' }).click();
  await expect(open).toBeFocused();
  expect(post.requests).toEqual(initialRequests);
});

test('advanced_search_validates_and_sends_trimmed_keyword_scope_dates_and_optional_bounds', async ({
  page,
}) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  await expect(page.locator('.post-content')).toContainText('第一行');
  const readingRequests = post.requests.filter((value) => !value.includes('keyword='));
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  await expect(dialog).toContainText('在「@第二位」范围内搜索。');
  const keyword = dialog.getByLabel('关键词', { exact: true });
  const submit = dialog.getByRole('button', { name: '搜索', exact: true });
  await keyword.fill('   ');
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('请输入关键词。');
  await keyword.fill('  关键词  ');
  await dialog.getByLabel('起止日期', { exact: true }).fill('2026-08-31');
  await dialog.getByLabel('至', { exact: true }).fill('2026-08-01');
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('开始日期不能晚于结束日期。');
  expect(post.requests.filter((value) => value.includes('keyword='))).toEqual([]);
  await dialog.getByLabel('起止日期', { exact: true }).fill('2026-08-01');
  await dialog.getByLabel('至', { exact: true }).fill('2026-08-31');
  await keyword.press('Enter');
  await expect(dialog.getByRole('status')).toHaveText('找到 1 条结果');
  const query = new URL(
    post.requests.find((value) => value.includes('keyword='))!.slice(4),
    'http://fixture',
  ).searchParams;
  expect(Object.fromEntries(query)).toEqual({
    keyword: '关键词',
    page: '1',
    size: '1000',
    uids: '2',
    start: '2026-08-01 00:00:00',
    end: '2026-08-31 23:59:59',
  });
  await dialog.getByLabel('起止日期', { exact: true }).fill('');
  await dialog.getByLabel('至', { exact: true }).fill('');
  await submit.click();
  await expect
    .poll(() => post.requests.filter((value) => value.includes('keyword=')).length)
    .toBe(2);
  await expect(dialog.getByRole('status')).toHaveText('找到 1 条结果');
  const unbounded = new URL(
    post.requests
      .filter((value) => value.includes('keyword='))
      .at(-1)!
      .slice(4),
    'http://fixture',
  ).searchParams;
  expect(Object.fromEntries(unbounded)).toEqual({
    keyword: '关键词',
    page: '1',
    size: '1000',
    uids: '2',
  });
  expect(post.requests.filter((value) => !value.includes('keyword='))).toEqual(readingRequests);
  await dialog.getByRole('button', { name: '关闭高级搜索' }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
});

test('advanced_search_snippets_keep_order_plain_text_first_highlight_and_submitted_keyword', async ({
  page,
  context,
}) => {
  const raw = '前'.repeat(35) + 'Needle' + '后'.repeat(35) + ' Needle';
  post.searchPosts = {
    ...post.posts,
    total: 4,
    items: [
      { ...post.posts.items[0], mblogId: 'first', contentRaw: raw },
      {
        ...post.posts.items[0],
        mblogId: 'fallback',
        contentRaw: null,
        content: '<b>Needle</b> &lt;img src=x onerror=window.searchAttack=1&gt;',
        blogger: null,
      },
      {
        ...post.posts.items[0],
        mblogId: 'literal',
        contentRaw: '<script>Needle</script><a href="https://bad.example.test/">文字</a>',
      },
      { ...post.posts.items[0], mblogId: 'no-match', contentRaw: '没有匹配'.repeat(30) },
    ],
  };
  const external: string[] = [];
  await context.route('https://bad.example.test/**', (route) => {
    external.push(route.request().url());
    return route.abort();
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  const keyword = dialog.getByLabel('关键词', { exact: true });
  post.holdSearch = true;
  await keyword.fill('needle');
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('搜索中…');
  await keyword.fill('等待中改了输入');
  await expect.poll(() => Boolean(post.releaseSearch)).toBe(true);
  post.holdSearch = false;
  post.releaseSearch!();
  await expect(dialog.getByRole('status')).toHaveText('找到 4 条结果');
  const snippets = dialog.locator('.search-result-snippet');
  await expect(snippets).toHaveText([
    '…' + '前'.repeat(30) + 'Needle' + '后'.repeat(30) + '…',
    'Needle <img src=x onerror=window.sea…',
    '<script>Needle</script><a href="https://bad.…',
    '没有匹配'.repeat(20),
  ]);
  await expect(snippets.first().locator('mark')).toHaveText('Needle');
  await expect(dialog.locator('.search-result-meta').nth(1)).toHaveText(
    '2026-08-05 08:30 · 未知博主',
  );
  await expect(
    dialog.locator('.search-result b, .search-result img, .search-result a, .search-result script'),
  ).toHaveCount(0);
  await expect(dialog.locator('.search-result button')).toHaveCount(0);
  expect(external).toEqual([]);
  expect(
    await page.evaluate(() => (window as Window & { searchAttack?: number }).searchAttack),
  ).toBeUndefined();
});

test('advanced_search_empty_limit_and_error_allow_explicit_same_condition_retry', async ({
  page,
}) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  const keyword = dialog.getByLabel('关键词', { exact: true });
  const submit = dialog.getByRole('button', { name: '搜索', exact: true });
  post.searchStatus = 500;
  await keyword.fill('条件');
  await submit.click();
  await expect(dialog.getByRole('alert')).toHaveText('搜索失败：本地搜索暂时不可用');
  await expect(submit).toBeEnabled();
  expect(post.requests.filter((value) => value.includes('keyword='))).toHaveLength(1);
  post.searchStatus = 200;
  post.searchPosts = { ...post.searchPosts, items: [], total: 0 };
  await submit.click();
  await expect(dialog.locator('.search-empty')).toHaveText('未找到匹配微博');
  await expect(dialog.locator('.search-result')).toHaveCount(0);
  for (const total of [1000, 1001]) {
    post.searchPosts = { ...post.posts, total };
    await submit.click();
    await expect(dialog.getByRole('status')).toHaveText(
      total === 1000 ? '找到 1000 条结果' : '已达上限（1001 条），请缩小范围',
    );
  }
  const queries = post.requests.filter((value) => value.includes('keyword='));
  expect(queries).toHaveLength(4);
  expect(queries.every((value) => value === queries[0])).toBe(true);
  expect(new URL(queries[0].slice(4), 'http://fixture').searchParams.has('uids')).toBe(false);
});

test('advanced_search_close_cancels_old_request_and_reopen_isolates_next_search', async ({
  page,
}) => {
  const canceled: string[] = [];
  page.on('requestfailed', (request) => {
    if (request.url().includes('keyword=')) canceled.push(request.url());
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  const readingRequests = post.requests.filter((value) => !value.includes('keyword='));
  const open = page.getByRole('button', { name: '高级搜索', exact: true });
  await open.click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  post.holdSearch = true;
  await dialog.getByLabel('关键词', { exact: true }).fill('旧请求');
  await dialog.getByLabel('关键词', { exact: true }).press('Enter');
  const submit = dialog.getByRole('button', { name: '搜索', exact: true });
  await expect(submit).toBeDisabled();
  await dialog.getByLabel('关键词', { exact: true }).press('Enter');
  await expect.poll(() => Boolean(post.releaseSearch)).toBe(true);
  const oldResponse = post.releaseSearch!;
  await dialog.getByRole('button', { name: '关闭高级搜索' }).click();
  await expect.poll(() => canceled.length).toBe(1);
  await expect(open).toBeFocused();
  post.holdSearch = false;
  post.searchPosts.items[0].contentRaw = '新请求结果';
  await open.click();
  await expect(dialog.locator('.search-result')).toHaveCount(0);
  await dialog.getByLabel('关键词', { exact: true }).fill('新请求');
  await submit.click();
  await expect(dialog.locator('.search-result-snippet')).toHaveText('新请求结果');
  oldResponse();
  await expect(dialog.locator('.search-result-snippet')).toHaveText('新请求结果');
  expect(post.requests.filter((value) => value.includes('keyword='))).toHaveLength(2);
  expect(post.requests.filter((value) => !value.includes('keyword='))).toEqual(readingRequests);
});

for (const viewport of [
  { width: 900, height: 560 },
  { width: 1280, height: 800 },
]) {
  test(`advanced_search_long_results_stay_inside_viewport_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    post.searchPosts.items = Array.from({ length: 30 }, (_, index) => ({
      ...post.searchPosts.items[0],
      mblogId: `search-${index}`,
      contentRaw: `关键词结果 ${index}`,
    }));
    post.searchPosts.total = 30;
    await page.goto(`${post.baseUrl}post/index.html`);
    await page.getByRole('button', { name: '高级搜索', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
    await dialog.getByLabel('关键词', { exact: true }).fill('关键词');
    await dialog.getByRole('button', { name: '搜索', exact: true }).click();
    await expect(dialog.locator('.search-result')).toHaveCount(30);
    const window = (await dialog.locator('.search-overlay-window').boundingBox())!;
    expect(window.height).toBeLessThanOrEqual(viewport.height * 0.8);
    expect(window.x).toBeGreaterThanOrEqual(0);
    expect(window.y).toBeGreaterThanOrEqual(0);
    expect(window.x + window.width).toBeLessThanOrEqual(viewport.width);
    const body = dialog.locator('.search-overlay-body');
    expect(await body.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(
      true,
    );
    await body.hover();
    await page.mouse.wheel(0, 1500);
    await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
    await page.screenshot({ path: testInfo.outputPath('search-results.png') });
  });
}

test('advanced_search_timeout_releases_submit_without_restarting_reading', async ({ page }) => {
  await page.clock.install();
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  const readingRequests = [...post.requests];
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '高级搜索', exact: true });
  post.holdSearch = true;
  await dialog.getByLabel('关键词', { exact: true }).fill('超时');
  await dialog.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(dialog.getByRole('status')).toHaveText('搜索中…');
  await page.clock.runFor(31000);
  await expect(dialog.getByRole('alert')).toContainText('请求超时，请稍后重试');
  await expect(dialog.getByRole('button', { name: '搜索', exact: true })).toBeEnabled();
  expect(post.requests.filter((value) => !value.includes('keyword='))).toEqual(readingRequests);
});

test('advanced_search_dark_form_and_result_keep_readable_controls', async ({ page }, testInfo) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '高级搜索', exact: true }).click();
  await page.getByLabel('关键词', { exact: true }).fill('关键词');
  await page.getByRole('button', { name: '搜索', exact: true }).click();
  await expect(page.locator('.search-result mark')).toHaveText('关键词');
  await expect(page.locator('.search-overlay-window')).toHaveCSS('width', '520px');
  await expect(page.locator('.search-overlay-window')).toHaveCSS(
    'background-color',
    'oklch(1 0 0)',
  );
  await expect(page.locator('.search-result-snippet')).toHaveCSS(
    'color',
    'oklch(0.147 0.004 49.3)',
  );
  await expect(page.locator('.search-result')).toHaveCSS('cursor', 'pointer');
  await expect(page.locator('.search-result-meta')).toHaveCSS(
    'font-variant-numeric',
    'tabular-nums',
  );
  await page.screenshot({ path: testInfo.outputPath('starry-search.png') });
});
