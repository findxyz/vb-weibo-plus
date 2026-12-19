import { expect, test } from '@playwright/test';
import type { Video } from '../src/post/queries';
import { setupPostHarness, calendarDay, imageFixture } from './helpers/post-harness';

const post = setupPostHarness();

test('post_metadata_keeps_backend_text_order_typography_and_empty_field_behavior', async ({
  page,
}) => {
  post.posts.items[0].region = '发布于 上海';
  post.posts.items[0].source = '<b>网页端</b>';
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-region')).toHaveText('发布于 上海');
  await expect(page.locator('.post-source')).toHaveText('<b>网页端</b>');
  await expect(page.locator('.post-source b')).toHaveCount(0);
  await expect(page.locator('.post-region')).toHaveCSS('font-size', '12px');
  await expect(page.locator('.post-region')).toHaveCSS('font-variant-numeric', 'tabular-nums');
  await expect(page.locator('.post-source')).toHaveCSS('font-size', '12px');
  expect(
    await page
      .locator('.post-region')
      .evaluate((element) => getComputedStyle(element, '::before').content),
  ).toBe('" · "');
  expect(
    await page
      .locator('.post-source')
      .evaluate((element) => getComputedStyle(element, '::before').content),
  ).toBe('" · 来自 "');
  expect(
    await page
      .locator('.post-meta > *')
      .evaluateAll((elements) => elements.map((element) => element.className)),
  ).toEqual(['post-time', 'post-region', 'post-source']);
  post.posts.items[0].region = null;
  post.posts.items[0].source = '';
  await page.reload();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.locator('.post-region, .post-source')).toHaveCount(0);
  await expect(page.locator('.post-header')).toContainText('第一位');
});

test('post_links_open_homepage_and_original_with_keyboard_and_preserve_reading_state', async ({
  page,
  context,
}) => {
  post.posts.items[0].postUrl = 'https://weibo.com/1/local-1';
  post.posts.items[0].content = Array(35).fill('本地长正文').join('\n');
  post.posts.items[0].blogger!.verified = true;
  await context.route('https://weibo.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Weibo fixture</h1>' }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  const homepage = page.getByRole('link', { name: '前往 第一位 的微博首页', exact: true });
  const original = page.getByRole('link', { name: '查看原文', exact: true });
  await expect(homepage).toHaveAttribute('href', 'https://weibo.com/u/1');
  await expect(homepage).toHaveText('第');
  await expect(page.locator('.post-author').getByLabel('已认证')).toBeVisible();
  await expect(page.locator('.blogger-row a, .post-author a')).toHaveCount(0);
  await expect(original).toHaveAttribute('href', post.posts.items[0].postUrl);
  for (const [index, link] of [homepage, original].entries()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener');
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    await link.hover();
    await expect(link).toHaveCSS('text-decoration-line', index ? 'underline' : 'none');
    await expect(link).toHaveCSS('text-decoration-style', 'solid');
    await link.focus();
    await expect(link).toBeFocused();
    await expect(link).toHaveCSS('outline-style', 'solid');
    await expect(link).toHaveCSS('outline-width', '2px');
    const scrollTop = await page.locator('.posts').evaluate((element) => element.scrollTop);
    if (index) expect(scrollTop).toBeGreaterThan(0);
    const opened = page.waitForEvent('popup');
    if (index) await page.keyboard.press('Enter');
    else await link.click();
    const popup = await opened;
    await popup.waitForLoadState();
    await expect(popup).toHaveURL(index ? post.posts.items[0].postUrl! : 'https://weibo.com/u/1');
    expect(await popup.evaluate(() => window.opener)).toBeNull();
    await popup.close();
    await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
    expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBe(scrollTop);
    await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
      'aria-label',
      '2026-08-05',
    );
    await expect(page.getByRole('button', { name: '全部博主', exact: true })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
  }
  expect(post.requests.filter((value) => value.startsWith('GET /post/list'))).toHaveLength(1);
});

test('post_links_omit_unsafe_urls_and_invalid_uids_without_changing_avatar_fallback', async ({
  page,
}) => {
  const invalidUrls = [
    undefined,
    null,
    '',
    'javascript:alert(1)',
    'data:text/html,unsafe',
    'file:///tmp/test',
    '/relative',
    '//weibo.com/1/test',
    'https://[broken',
  ];
  const invalidUids = [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, NaN];
  post.posts.items = invalidUrls.map((postUrl, index) => ({
    ...post.posts.items[0],
    mblogId: `invalid-${index}`,
    postUrl,
    blogger:
      index === 0
        ? null
        : {
            uid: invalidUids[index % invalidUids.length],
            screenName: '占位博主',
            avatar: '/missing-avatar',
          },
  }));
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('article')).toHaveCount(invalidUrls.length);
  await expect(page.locator('.post-link, a.post-avatar')).toHaveCount(0);
  await expect(page.locator('.post-avatar').first()).toHaveText('?');
  await expect(page.locator('.post-avatar').last()).toHaveText('占');
  await expect(page.locator('.post-avatar[aria-hidden="true"]')).toHaveCount(invalidUrls.length);
  await expect(page.locator('.post-avatar img')).toHaveCount(0);
  post.posts.items = [
    {
      ...post.posts.items[1],
      mblogId: 'http-original',
      postUrl: 'http://weibo.com/1/plain',
      blogger: { uid: 1, screenName: '', avatar: '/missing-avatar' },
    },
  ];
  await page.reload();
  await expect(page.getByRole('link', { name: '查看原文', exact: true })).toHaveAttribute(
    'href',
    'http://weibo.com/1/plain',
  );
  await expect(page.getByRole('link', { name: '前往 博主 的微博首页', exact: true })).toHaveText(
    '?',
  );
});

for (const width of [1280, 1600]) {
  test(`post_complete_metadata_cards_keep_footer_and_original_at_${width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 900 });
    post.posts.items[0] = {
      ...post.posts.items[0],
      source: '网页端',
      region: '发布于 上海',
      postUrl: 'https://weibo.com/1/local-1',
    };
    post.posts.items.push({
      ...post.posts.items[0],
      mblogId: 'pure',
      content: '',
      postUrl: 'https://weibo.com/1/pure',
      retweeted: { screenName: '原作者', content: '转发正文' },
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('article')).toHaveCount(2);
    for (const card of await page.locator('article').all()) {
      const content = (await card.locator('.post-content, .post-retweet').boundingBox())!;
      const footer = (await card.locator('.post-actions').boundingBox())!;
      expect(footer.y).toBeGreaterThanOrEqual(content.y + content.height);
      await expect(card.locator('.post-time')).toHaveCSS('font-size', '12px');
      await expect(card.locator('.post-region')).toHaveText('发布于 上海');
    }
    expect(
      await page
        .locator('.posts')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    const pure = page.locator('article').last();
    await expect(pure).toHaveClass('post-card pure-retweet');
    await expect(pure.locator('.post-avatar, .post-content')).toHaveCount(0);
    await expect(pure.locator('.post-link')).toHaveAttribute('href', 'https://weibo.com/1/pure');
    await expect(pure.locator('.post-region')).toHaveText('发布于 上海');
    await expect(pure.locator('.post-source')).toHaveText('网页端');
    await page.screenshot({ path: testInfo.outputPath('react-metadata.png') });
    post.posts.items[0].source = '长来源'.repeat(100);
    post.posts.items[1].source = null;
    post.posts.items[1].region = '';
    await page.reload();
    const source = page.locator('.post-source');
    await expect(source).toHaveText(post.posts.items[0].source);
    await expect(source).toHaveCSS('text-overflow', 'ellipsis');
    expect(await source.evaluate((element) => element.scrollWidth > element.clientWidth)).toBe(
      true,
    );
    await expect(pure.locator('.post-source, .post-region')).toHaveCount(0);
  });
}

test('video_card_plays_in_place_with_native_controls', async ({ page, context }) => {
  post.posts.items[0].video = {
    coverUrl: '/post/videoCover?mblogId=local-1',
    pageUrl: 'https://video.example.test/watch/outer',
  };
  await context.route('https://video.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Video fixture</h1>' }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  const link = page.getByRole('button', { name: '播放微博视频', exact: true });
  await expect(link).toBeVisible();
  await expect(link.locator('img')).toHaveAttribute('loading', 'lazy');
  await expect(link.locator('img')).toHaveAttribute('decoding', 'async');
  await expect
    .poll(() =>
      link.locator('img').evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(300);
  await expect(link.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect
    .poll(() =>
      link.evaluate((element: HTMLElement) => [element.offsetWidth, element.offsetHeight]),
    )
    .toEqual([333, 200]);
  const cover = (await link.locator('img').boundingBox())!;
  const play = (await link.locator('.post-video-play').boundingBox())!;
  expect(play.x + play.width / 2).toBeCloseTo(cover.x + cover.width / 2, 1);
  expect(play.y + play.height / 2).toBeCloseTo(cover.y + cover.height / 2, 1);
  await page.route('**/post/video?*', (route) =>
    route.fulfill({
      path: 'tests/fixtures/history-video.mp4',
      contentType: 'video/mp4',
    }),
  );
  await link.click();
  const player = page.locator('.post-card video');
  await expect(player).toHaveAttribute('src', '/post/video?mblogId=local-1');
  await expect(player).toHaveAttribute('controls', '');
  await expect(player).toHaveAttribute('playsinline', '');
  expect(await player.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([
    356, 200,
  ]);
  await expect
    .poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
  expect(context.pages()).toEqual([page]);
  await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
    'aria-label',
    '2026-08-05',
  );
  await expect(page.locator('iframe, .image-viewer')).toHaveCount(0);
  expect(post.requests.filter((value) => value.startsWith('GET /post/videoCover'))).toEqual([
    'GET /post/videoCover?mblogId=local-1',
  ]);
});

test('video_retweets_deduplicate_only_the_same_playable_page_and_keep_pure_layout', async ({
  page,
}) => {
  post.posts.items[0].video = {
    coverUrl: '/post/videoCover?mblogId=local-1',
    pageUrl: 'https://video.example.test/same',
  };
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '转发视频',
    video: {
      coverUrl: '/post/videoCover?mblogId=local-1&retweeted=true',
      pageUrl: 'https://video.example.test/same',
    },
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('button', { name: '播放转发视频', exact: true })).toBeVisible();
  await expect(page.locator('.post-body > .post-video')).toHaveCount(0);
  await expect(page.locator('.post-retweet .post-video img')).toHaveAttribute(
    'src',
    '/post/videoCover?mblogId=local-1&retweeted=true',
  );
  expect(post.requests.filter((value) => value.startsWith('GET /post/videoCover'))).toEqual([
    'GET /post/videoCover?mblogId=local-1&retweeted=true',
  ]);
  post.posts.items[0].retweeted.video!.pageUrl = 'https://video.example.test/different';
  await page.reload();
  await expect(page.locator('.post-video')).toHaveCount(2);
  post.posts.items[0].video = null;
  post.posts.items[0].content = '';
  await page.reload();
  await expect(page.locator('.pure-retweet')).toBeVisible();
  await expect(page.locator('.post-avatar')).toHaveCount(0);
  await expect(page.locator('.post-retweet .post-video')).toBeVisible();
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
});

test('failed_video_cover_keeps_a_visible_clickable_and_keyboard_accessible_placeholder', async ({
  page,
  context,
}) => {
  post.posts.items[0].video = {
    coverUrl: '/post/videoCover?mblogId=broken-video',
    pageUrl: 'https://video.example.test/fallback',
  };
  await context.route('https://video.example.test/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<h1>Video fixture</h1>' }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  const link = page.getByRole('button', { name: '播放微博视频', exact: true });
  await expect(link.locator('img[hidden]')).toHaveCount(1);
  await expect(link).toBeVisible();
  const rectangle = (await link.boundingBox())!;
  expect(rectangle.width).toBe(267);
  expect(rectangle.height).toBe(200);
  await page.route('**/post/video?*', (route) =>
    route.fulfill({
      path: 'tests/fixtures/history-video.mp4',
      contentType: 'video/mp4',
    }),
  );
  await link.press('Enter');
  const player = page.locator('.post-card video');
  await expect(player).toBeVisible();
  await expect
    .poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
  expect(context.pages()).toEqual([page]);
  await expect(page.locator('.post-avatar')).toBeVisible();
  await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
});

test('video_cards_skip_incomplete_or_unsafe_sources_and_do_not_hide_a_valid_outer_video', async ({
  page,
}) => {
  const invalid: (Video | null)[] = [
    null,
    {},
    { pageUrl: 'https://video.example.test/only-page' },
    { coverUrl: '/post/videoCover?mblogId=local-1' },
    { pageUrl: 'javascript:window.videoAttack=1', coverUrl: '/post/videoCover?mblogId=local-1' },
    {
      pageUrl: 'https://video.example.test/valid',
      coverUrl: 'data:image/svg+xml,<svg onload="window.videoAttack=2"/>',
    },
    { pageUrl: 'file:///video', coverUrl: '/post/videoCover?mblogId=local-1' },
    { pageUrl: 'https://', coverUrl: '/post/videoCover?mblogId=local-1' },
    { pageUrl: 'https://video.example.test/valid', coverUrl: '/post/bloggers' },
  ];
  for (const video of invalid) {
    post.posts.items[0].video = video;
    post.posts.items[0].retweeted = { screenName: '原作者', content: '原文', video };
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-content')).toContainText('第一行');
    await expect(page.locator('.post-video')).toHaveCount(0);
  }
  expect(post.requests.some((value) => value.startsWith('GET /post/videoCover'))).toBe(false);
  expect(
    await page.evaluate(() => (window as Window & { videoAttack?: number }).videoAttack),
  ).toBeUndefined();
  post.posts.items[0].video = {
    pageUrl: 'https://video.example.test/valid',
    coverUrl: `${post.apiProxyTarget}/post/videoCover?mblogId=local-1`,
  };
  post.posts.items[0].retweeted!.video = {
    pageUrl: 'https://video.example.test/valid',
    coverUrl: 'javascript:window.videoAttack=3',
  };
  await page.reload();
  await expect(page.getByRole('button', { name: '播放微博视频', exact: true })).toBeVisible();
  await expect(page.locator('.post-retweet .post-video')).toHaveCount(0);
});

test('video_and_image_cards_keep_their_own_interactions_and_reading_order', async ({ page }) => {
  post.posts.items[0].pics = [imageFixture('mixed')];
  post.posts.items[0].video = {
    coverUrl: '/post/videoCover?mblogId=local-1',
    pageUrl: 'https://video.example.test/mixed',
  };
  await page.route('**/post/video?*', (route) =>
    route.fulfill({
      path: 'tests/fixtures/history-video.mp4',
      contentType: 'video/mp4',
    }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  const image = page.getByRole('img', { name: '微博图片', exact: true });
  await expect(image).toBeVisible();
  const video = page.getByRole('button', { name: '播放微博视频', exact: true });
  await expect(video).toBeVisible();
  const videoBox = await video.boundingBox();
  const imageBox = await image.boundingBox();
  expect(videoBox).not.toBeNull();
  expect(imageBox).not.toBeNull();
  if (videoBox && imageBox) {
    expect(Math.abs(videoBox.y - imageBox.y)).toBeLessThanOrEqual(2);
    expect(videoBox.x).toBeLessThan(imageBox.x);
  }
  await image.click();
  await expect(page.getByRole('dialog', { name: '查看原图' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(video).toBeVisible();
  await video.click();
  const player = page.locator('.post-mixed-player');
  await expect(player).toBeVisible();
  expect(await player.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([
    356, 200,
  ]);
  await expect(page.locator('.post-media-grid')).toHaveClass(/compact/);
  await page.locator('.post-mixed-close').click();
  await expect(player).toHaveCount(0);
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
});

test('long_video_feed_loads_covers_on_demand_without_prefetching_video_pages', async ({ page }) => {
  let videoPageRequests = 0;
  page.on('request', (request) => {
    if (request.url().startsWith('https://video.example.test/')) videoPageRequests++;
  });
  post.posts.items = Array.from({ length: 40 }, (_, index) => ({
    ...post.posts.items[0],
    mblogId: `video-${index}`,
    video: {
      coverUrl: `/post/videoCover?mblogId=video-${index}`,
      pageUrl: `https://video.example.test/${index}`,
    },
  }));
  await page.goto(`${post.baseUrl}post/index.html`);
  const first = page.locator('.post-video img').first();
  const last = page.locator('.post-video img').last();
  await expect
    .poll(() => first.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  expect(post.requests.some((value) => value.includes('mblogId=video-39'))).toBe(false);
  const date = calendarDay(page, '2026-08-05');
  const dateTop = (await date.boundingBox())!.y;
  await last.scrollIntoViewIfNeeded();
  await expect
    .poll(() => last.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  expect(post.requests.some((value) => value.includes('mblogId=video-39'))).toBe(true);
  expect(videoPageRequests).toBe(0);
  expect((await date.boundingBox())!.y).toBe(dateTop);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
]) {
  test(`video_layout_preserves_media_dimensions_at_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    post.posts.items[0].video = {
      coverUrl: '/post/videoCover?mblogId=local-1',
      pageUrl: 'https://video.example.test/outer',
    };
    post.posts.items[0].retweeted = {
      screenName: '原作者',
      content: '转发视频',
      video: {
        coverUrl: '/post/videoCover?mblogId=local-1&retweeted=true',
        pageUrl: 'https://video.example.test/retweet',
      },
    };
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-video')).toHaveCount(2);
    await expect
      .poll(() =>
        page
          .locator('.post-video img')
          .last()
          .evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBe(300);
    await expect(page.locator('.post-video img').first()).toHaveAttribute('data-loaded', 'true');
    await expect(page.locator('.post-video img').last()).toHaveAttribute('data-loaded', 'true');
    for (const video of await page.locator('.post-video').all()) {
      expect(await video.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([
        333, 200,
      ]);
      await expect(video.locator('img')).toHaveCSS('object-fit', 'cover');
      const cover = (await video.boundingBox())!;
      const play = (await video.locator('.post-video-play').boundingBox())!;
      expect(play.x + play.width / 2).toBeCloseTo(cover.x + cover.width / 2, 1);
      expect(play.y + play.height / 2).toBeCloseTo(cover.y + cover.height / 2, 1);
    }
    expect(
      await page
        .locator('.posts')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await expect(page.locator('.post-video-play span').first()).toHaveCSS('width', '48px');
    await page.screenshot({ path: testInfo.outputPath('video-react.png') });
  });
}

test('post_video_frames_keep_fixed_height_and_adapt_width_like_weibo_card', async ({ page }) => {
  post.posts = {
    ...post.posts,
    total: 3,
    items: [
      {
        ...post.posts.items[0],
        mblogId: 'portrait-video',
        content: '竖屏微博视频',
        video: {
          coverUrl: '/post/videoCover?mblogId=portrait-video',
          pageUrl: 'https://video.example.test/portrait',
        },
      },
      {
        ...post.posts.items[0],
        mblogId: 'landscape-video',
        content: '横屏微博视频',
        video: {
          coverUrl: '/post/videoCover?mblogId=landscape-video',
          pageUrl: 'https://video.example.test/landscape',
        },
      },
      {
        ...post.posts.items[0],
        mblogId: 'ultrawide-video',
        content: '超宽微博视频',
        video: {
          coverUrl: '/post/videoCover?mblogId=ultrawide-video',
          pageUrl: 'https://video.example.test/ultrawide',
        },
      },
    ],
  };

  await page.route('**/post/videoCover?*', async (route) => {
    const url = new URL(route.request().url());
    const id = url.searchParams.get('mblogId');
    await route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body:
        id === 'portrait-video'
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"/>'
          : id === 'ultrawide-video'
            ? '<svg xmlns="http://www.w3.org/2000/svg" width="508" height="200"/>'
            : '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>',
    });
  });
  await page.route('**/post/video?*', (route) =>
    route.fulfill({
      path: 'tests/fixtures/history-video.mp4',
      contentType: 'video/mp4',
    }),
  );

  await page.goto(`${post.baseUrl}post/index.html`);
  const covers = page.locator('.post-video');
  await expect(covers).toHaveCount(3);
  await expect(covers.nth(0).locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(covers.nth(1).locator('img')).toHaveAttribute('data-loaded', 'true');
  await covers.nth(2).scrollIntoViewIfNeeded();
  await expect(covers.nth(2).locator('img')).toHaveAttribute('data-loaded', 'true');

  await expect
    .poll(() => covers.nth(0).evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([113, 200]);
  await expect
    .poll(() => covers.nth(1).evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => covers.nth(2).evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect(covers.nth(2)).toHaveAttribute('data-fit', 'contain');
  await expect(covers.nth(2).locator('img')).toHaveCSS('object-fit', 'contain');

  await covers.nth(0).click();
  const portraitPlayer = page.locator('.post-card video.post-video-player').first();
  await expect(portraitPlayer).toBeVisible();
  expect(
    await portraitPlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);

  await page.locator('.post-video[data-fit="contain"]').click();
  const ultrawidePlayer = page.locator('.post-card video.post-video-player').last();
  await expect(ultrawidePlayer).toBeVisible();
  expect(
    await ultrawidePlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
});

test('avatars_and_verified_names_use_existing_fields_and_fall_back_safely', async ({ page }) => {
  const directReads: string[] = [];
  await page.route('https://avatar.test/**', (route) => {
    directReads.push(route.request().url());
    return route.fulfill({ status: 403, contentType: 'text/html', body: 'Forbidden' });
  });
  post.bloggers[0] = {
    uid: 1,
    screenName: '第一位',
    avatar: 'https://avatar.test/valid.svg?size=48&variant=small',
    verified: true,
  };
  post.posts.items[0].blogger = post.bloggers[0];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-avatar img')).toBeVisible();
  await expect
    .poll(() =>
      page.locator('.post-avatar img').evaluate((img) => (img as HTMLImageElement).naturalWidth),
    )
    .toBe(48);
  await expect(page.locator('.blogger-list .blogger-avatar img')).toHaveAttribute(
    'src',
    `/chat/image?${new URLSearchParams({ url: post.bloggers[0].avatar! })}`,
  );
  expect(directReads).toEqual([]);
  await expect(page.locator('.post-author').getByRole('img', { name: '已认证' })).toBeVisible();
  await expect(page.locator('.blogger-name').getByRole('img', { name: '已认证' })).toBeVisible();
  await expect(page.locator('.blogger-list .blogger-avatar').last()).toHaveText('第');
  await expect(page.locator('.blogger-list .blogger-avatar').last()).toHaveCSS('font-size', '14px');
  await expect(page.locator('.blogger-list .blogger-avatar').last()).toHaveCSS(
    'line-height',
    '14px',
  );
  for (const avatar of [
    'https://avatar.test/broken.svg',
    'javascript:window.avatarAttack=1',
    'not a URL',
  ]) {
    post.bloggers[0].avatar = avatar;
    await page.reload();
    await expect(page.locator('.post-avatar')).toHaveText('第');
    await expect(page.locator('.post-avatar img')).toHaveCount(0);
    await expect(page.locator('.blogger-list .blogger-avatar').first()).toHaveText('第');
  }
  expect(
    await page.evaluate(() => (window as Window & { avatarAttack?: number }).avatarAttack),
  ).toBeUndefined();
  post.posts.items[0].blogger = null;
  await page.reload();
  await expect(page.locator('.post-avatar')).toHaveText('?');
  await expect(page.locator('.post-author')).toHaveText('未知博主');
});

test('lazy_avatars_load_when_scrolled_into_view', async ({ page }) => {
  post.bloggers = Array.from({ length: 40 }, (_, index) => ({
    uid: index + 1,
    screenName: `博主 ${index + 1}`,
    avatar: `https://avatar.test/valid.svg?sidebar=${index}`,
  }));
  post.posts.items = Array.from({ length: 20 }, (_, index) => ({
    ...post.posts.items[0],
    mblogId: `avatar-scroll-${index}`,
    content: `长正文 ${index}\n${'占位行\n'.repeat(12)}`,
    blogger: {
      uid: 1,
      screenName: '小大饼',
      avatar: `https://avatar.test/valid.svg?card=${index}`,
    },
  }));
  post.posts.total = 20;
  await page.goto(`${post.baseUrl}post/index.html`);
  const lastCardAvatar = page.locator('article').last().locator('.post-avatar');
  await lastCardAvatar.scrollIntoViewIfNeeded();
  await expect(lastCardAvatar).toHaveAttribute('data-loading-status', 'loaded');
  await expect
    .poll(() =>
      lastCardAvatar
        .locator('img')
        .evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(48);
  const lastBloggerAvatar = page.locator('.blogger-list .blogger-avatar').last();
  await lastBloggerAvatar.scrollIntoViewIfNeeded();
  await expect(lastBloggerAvatar).toHaveAttribute('data-loading-status', 'loaded');
  await expect
    .poll(() =>
      lastBloggerAvatar
        .locator('img')
        .evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(48);
});

test('pure_retweet_layout_waits_for_absence_of_outer_media', async ({ page }) => {
  post.posts.items[0].content = '';
  post.posts.items[0].retweeted = { screenName: '原作者', content: '原文' };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-card.pure-retweet')).toBeVisible();
  await expect(page.locator('.post-avatar')).toHaveCount(0);
  post.posts.items[0].pics = [{ pid: 'unavailable' }];
  await page.reload();
  await expect(page.locator('.post-avatar')).toBeVisible();
  await expect(page.locator('.pure-retweet')).toHaveCount(0);
  post.posts.items[0].pics = [];
  post.posts.items[0].video = {
    pageUrl: 'https://example.com/video',
    coverUrl: 'https://example.com/cover',
  };
  await page.reload();
  await expect(page.locator('.post-avatar')).toBeVisible();
  post.posts.items[0].video.coverUrl = null;
  await page.reload();
  await expect(page.locator('.pure-retweet')).toBeVisible();
  await expect(page.locator('.post-avatar')).toHaveCount(0);
});

test('retweet_text_keeps_outer_comment_and_reads_original_author_and_safe_links', async ({
  page,
}, testInfo) => {
  post.posts.items[0].content = '外层评论 https://outer.example.com.';
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '<b>原文第一行</b>\n第二行<br>第三行 https://example.com. //@原文用户: 文本',
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('article')).toHaveCount(1);
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
  await expect(page.locator('.post-content')).toHaveText('外层评论 https://outer.example.com.');
  const original = page.getByRole('complementary', { name: '转发正文', exact: true });
  await expect(original).toContainText('@原作者');
  await expect(original).toContainText('原文第一行');
  await expect(original.getByRole('link', { name: 'https://example.com' })).toHaveAttribute(
    'href',
    'https://example.com',
  );
  await expect(original.getByRole('link', { name: '@原文用户' })).toHaveAttribute(
    'href',
    'https://weibo.com/n/原文用户',
  );
  for (const link of [
    page.locator('.post-content').getByRole('link'),
    original.getByRole('link', { name: 'https://example.com' }),
  ]) {
    await page.mouse.move(0, 0);
    await expect(link).toHaveCSS('text-decoration-line', 'none');
    await link.hover();
    await expect(link).toHaveCSS('text-decoration-line', 'underline');
    await expect(link).toHaveCSS('text-decoration-style', 'solid');
  }
  await page.mouse.move(0, 0);
  await expect(original.locator('.post-retweet-content')).toHaveCSS('white-space', 'pre-wrap');
  await expect(page.locator('.post-content')).toHaveCSS('font-size', '15px');
  await expect(page.locator('.post-content')).toHaveCSS('line-height', '24px');
  await expect(original.locator('.post-retweet-content')).toHaveCSS('font-size', '14px');
  await expect(original.locator('.post-retweet-content')).toHaveCSS('line-height', '24px');
  const bodyFont =
    'QuoteFallback, system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, Cantarell, "Noto Sans", sans-serif';
  await expect(page.locator('.post-content')).toHaveCSS('font-family', bodyFont);
  await expect(original.locator('.post-retweet-content')).toHaveCSS('font-family', bodyFont);
  await expect(page.locator('.post-author')).toHaveCSS(
    'font-family',
    'system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif',
  );
  await expect(page.locator('.date-item[aria-label="2026-08-05"]')).toHaveAttribute(
    'aria-selected',
    'true',
  );
  expect(
    post.requests
      .filter((value) => value !== 'GET /weibo/login/status')
      .map((value) => value.split('?')[0]),
  ).toEqual(['GET /post/bloggers', 'GET /post/calendar', 'GET /post/list']);
  await page.screenshot({ path: testInfo.outputPath('retweet-reading.png') });
});

test('pure_retweet_omits_empty_outer_body_and_handles_missing_original_information', async ({
  page,
}) => {
  post.posts.items[0].content = '';
  post.posts.items[0].retweeted = { screenName: null, content: '纯转发原文' };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-retweet')).toContainText('纯转发原文');
  await expect(page.locator('.post-retweet-author')).toHaveText('@未知用户');
  await expect(page.locator('.post-content')).toHaveCount(0);
  await expect(page.locator('.post-header')).toContainText('第一位');
  await expect(page.locator('.post-meta time')).toHaveText('2026-08-05 08:30');
  post.posts.items[0].retweeted = { screenName: '', content: null };
  await page.reload();
  await expect(page.locator('.post-retweet-author')).toHaveText('@未知用户');
  await expect(page.locator('.post-retweet-content')).toHaveText('');
  await expect(page.getByRole('article')).not.toContainText('原帖已删除');
  post.posts.items[0].content = '普通正文';
  post.posts.items[0].retweeted = null;
  await page.reload();
  await expect(page.locator('.post-content')).toHaveText('普通正文');
  await expect(page.locator('.post-retweet')).toHaveCount(0);
});

test('retweet_body_blocks_executable_markup_and_author_name_stays_literal_text', async ({
  page,
}) => {
  const author = '<img src=x onerror="window.retweetAttack=8">';
  post.posts.items[0].retweeted = {
    screenName: author,
    content:
      '<script>window.retweetAttack=1</script><svg onload="window.retweetAttack=2"></svg><a href="javascript:window.retweetAttack=3">危险链接</a><iframe srcdoc="<script>parent.retweetAttack=4</script>"></iframe><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onerror="window.retweetAttack=5"><b>安全原文</b>',
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-retweet-author')).toHaveText(`@${author}`);
  await expect(page.locator('.post-retweet-author img')).toHaveCount(0);
  const original = page.locator('.post-retweet-content');
  await expect(original).toContainText('安全原文');
  await expect(
    original.locator('script, svg, iframe, [onload], [onerror], a[href^="javascript:"]'),
  ).toHaveCount(0);
  await original.locator('img').evaluate((element) => element.dispatchEvent(new Event('error')));
  expect(
    await page.evaluate(() => (window as Window & { retweetAttack?: number }).retweetAttack),
  ).toBeUndefined();
});

test('retweet_sanitizer_failure_uses_plain_text_and_keeps_navigation', async ({ page }) => {
  const raw = 'inner-marker &lt;img src=x onerror="window.retweetAttack=1"&gt;<b>降级原文</b>';
  post.posts.items[0].retweeted = { screenName: '原作者', content: raw };
  await page.addInitScript(() => {
    DOMParser.prototype.parseFromString = () => {
      throw new Error('Text parser unavailable');
    };
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-retweet-content')).toHaveText(raw);
  await expect(page.locator('.post-retweet-content img, .post-retweet-content b')).toHaveCount(0);
  await expect(page.locator('.post-content')).toHaveText(post.posts.items[0].content);
  await expect(page.locator('.post-content br')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { retweetAttack?: number }).retweetAttack),
  ).toBeUndefined();
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.getByRole('button', { name: '第二位', exact: true })).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.locator('.post-retweet-content')).toHaveText(raw);
});

test('rich_text_removes_executable_content_and_preserves_links_and_line_breaks', async ({
  page,
}) => {
  post.posts.items[0].content =
    '<script>window.attack=1</script><svg onload="window.attack=2"></svg><a href="javascript:window.attack=3">危险链接</a><iframe srcdoc="<script>parent.attack=4</script>"></iframe><img src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7" onerror="window.attack=5"><b>正常正文</b>\n第二行<br>第三行 https://example.com/A_(B). //@测试用户: 文本 <a href="/n/现有用户">现有用户</a> <a href="//weibo.com/u/1">主页</a>';
  await page.goto(`${post.baseUrl}post/index.html`);
  const content = page.locator('.post-content');
  await expect(content).toContainText('正常正文');
  await expect(
    content.locator('script, svg, iframe, [onload], [onerror], [onclick], a[href^="javascript:"]'),
  ).toHaveCount(0);
  await content.locator('img').evaluate((element) => element.dispatchEvent(new Event('error')));
  expect(
    await page.evaluate(() => (window as Window & { attack?: number }).attack),
  ).toBeUndefined();
  await expect(content.getByRole('link', { name: 'https://example.com/A_(B)' })).toHaveAttribute(
    'href',
    'https://example.com/A_(B)',
  );
  await expect(content.getByRole('link', { name: '@测试用户' })).toHaveAttribute(
    'href',
    'https://weibo.com/n/测试用户',
  );
  await expect(content.getByRole('link', { name: '现有用户' })).toHaveAttribute(
    'href',
    'https://weibo.com/n/现有用户',
  );
  await expect(content.getByRole('link', { name: '主页' })).toHaveAttribute(
    'href',
    'https://weibo.com/u/1',
  );
  for (const link of await content.locator('a').all()) {
    await expect(link).toHaveAttribute('target', '_blank');
    await expect(link).toHaveAttribute('rel', 'noopener');
  }
  await expect(content).toHaveCSS('white-space', 'pre-wrap');
  await expect(content.locator('br')).toHaveCount(1);
  const emoji = await content.locator('img').boundingBox();
  const fontSize = await content.evaluate((element) =>
    parseFloat(getComputedStyle(element).fontSize),
  );
  expect(emoji!.width).toBeCloseTo(fontSize * 1.3, 1);
  expect(emoji!.height).toBeCloseTo(fontSize * 1.3, 1);
});

test('sanitizer_failure_renders_escaped_text_without_reinterpreting_markup', async ({ page }) => {
  post.posts.items[0].content =
    'fallback-marker &lt;img src=x onerror="window.attack=1"&gt;<b>安全降级</b>';
  await page.addInitScript(() => {
    DOMParser.prototype.parseFromString = () => {
      throw new Error('Sanitizer unavailable');
    };
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toHaveText(post.posts.items[0].content);
  await expect(page.locator('.post-content img, .post-content b')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { attack?: number }).attack),
  ).toBeUndefined();
});
