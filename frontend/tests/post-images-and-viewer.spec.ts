import { expect, test } from '@playwright/test';
import { setupPostHarness, calendarDay, imageFixture } from './helpers/post-harness';

const post = setupPostHarness();

test('post_images_use_thumbnail_grid_and_original_fallback_before_viewing', async ({ page }) => {
  post.posts.items[0].pics = [
    {
      pid: 'p1',
      thumbnailWidth: 300,
      thumbnailHeight: 180,
      originalWidth: 1200,
      originalHeight: 720,
      thumbnailUrl: '/post/image?mblogId=local-1&pid=p1&variant=thumbnail',
      originalUrl: '/post/image?mblogId=local-1&pid=p1&variant=original',
    },
    {
      pid: 'p2',
      thumbnailWidth: 0,
      thumbnailHeight: 0,
      originalWidth: 300,
      originalHeight: 180,
      thumbnailUrl: '',
      originalUrl: '/post/image?mblogId=local-1&pid=p2&variant=original',
    },
  ];
  await page.goto(`${post.baseUrl}post/index.html`);
  const images = page.getByRole('img', { name: '微博图片', exact: true });
  await expect(images).toHaveCount(2);
  await expect(images.first()).toHaveAttribute(
    'src',
    '/post/image?mblogId=local-1&pid=p1&variant=thumbnail',
  );
  await expect(images.last()).toHaveAttribute(
    'src',
    '/post/image?mblogId=local-1&pid=p2&variant=original',
  );
  await expect
    .poll(() => images.first().evaluate((image) => (image as HTMLImageElement).naturalWidth))
    .toBe(300);
  await expect(page.locator('.post-pic').first()).toHaveCSS('width', '120px');
  await expect(page.locator('.post-pic').first()).toHaveCSS('height', '120px');
  await expect(page.locator('.post-pics')).toHaveCSS('gap', '6px');
  await expect(images.first()).toHaveAttribute('loading', 'lazy');
  await expect(images.first()).toHaveAttribute('decoding', 'async');
  await expect(images.first()).toHaveAttribute('width', '300');
  await expect(page.locator('.post-pic a, a.post-pic')).toHaveCount(0);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(post.requests.filter((value) => value.startsWith('GET /post/image'))).toEqual([
    'GET /post/image?mblogId=local-1&pid=p1&variant=thumbnail',
    'GET /post/image?mblogId=local-1&pid=p2&variant=original',
  ]);
});

test('image_viewer_zooms_long_images_with_wheel_and_drags_without_closing', async ({
  page,
}, testInfo) => {
  post.posts.items[0].pics = [imageFixture('long'), imageFixture('next')];
  await page.route(/\/post\/image\?.*pid=long.*variant=original/, (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="1800" height="12000"><defs><pattern id="text" width="300" height="120" patternUnits="userSpaceOnUse"><rect width="300" height="120" fill="white"/><text x="30" y="80" font-size="48">长图文字</text></pattern></defs><rect width="1800" height="12000" fill="url(#text)"/></svg>',
    }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  const trigger = page.getByRole('button', { name: '查看微博图片 1', exact: true });
  await trigger.click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  const image = viewer.getByRole('img', { name: '微博原图' });
  await expect(image).toBeVisible();
  const initial = (await image.boundingBox())!;
  const pointer = { x: initial.x + initial.width / 2, y: initial.y + initial.height / 4 };
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => (await image.boundingBox())!.height)
    .toBeGreaterThan(initial.height * 1.5);
  const zoomed = (await image.boundingBox())!;
  expect((pointer.y - zoomed.y) / zoomed.height).toBeCloseTo(0.25, 2);
  await page.mouse.down();
  await page.mouse.move(pointer.x + 80, pointer.y + 100, { steps: 5 });
  await page.mouse.up();
  await expect(viewer).toBeVisible();
  await expect.poll(async () => Math.round((await image.boundingBox())!.y - zoomed.y)).toBe(100);
  await page.mouse.wheel(0, -100000);
  await expect.poll(async () => (await image.boundingBox())!.height).toBeGreaterThanOrEqual(12000);
  await page.screenshot({ path: testInfo.outputPath('viewer-zoomed.png') });
  await page.mouse.wheel(0, 100000);
  await expect.poll(() => image.boundingBox()).toEqual(initial);
  await page.mouse.move(pointer.x, pointer.y);
  await page.mouse.wheel(0, -400);
  await expect
    .poll(async () => (await image.boundingBox())!.height)
    .toBeGreaterThan(initial.height);
  await page.keyboard.press('ArrowRight');
  await expect(viewer.locator('.viewer-counter')).toHaveText('2 / 2');
  await page.keyboard.press('ArrowLeft');
  await expect.poll(() => image.boundingBox()).toEqual(initial);
  await page.keyboard.press('Escape');
  await trigger.click();
  await expect.poll(() => image.boundingBox()).toEqual(initial);
});

for (const retweeted of [false, true]) {
  test(`image_viewer_keeps_preview_until_original_is_decoded_${retweeted ? 'retweeted' : 'own'}`, async ({
    page,
  }, testInfo) => {
    const picture = imageFixture('slow');
    if (retweeted)
      post.posts.items[0].retweeted = { screenName: '原作者', content: '原文', pics: [picture] };
    else post.posts.items[0].pics = [picture];
    post.holdOriginalPid = 'slow';
    await page.addInitScript(() => {
      const decode = HTMLImageElement.prototype.decode;
      const control = window as Window & { releaseImageDecode?: () => void };
      HTMLImageElement.prototype.decode = function () {
        if (!this.src.includes('variant=original')) return decode.call(this);
        return new Promise<void>((resolve) => {
          control.releaseImageDecode = () => {
            void decode.call(this).then(resolve);
          };
        });
      };
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await page
      .getByRole('button', { name: `查看${retweeted ? '转发' : ''}微博图片 1`, exact: true })
      .click();
    const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
    try {
      await expect(viewer.getByAltText('微博预览')).toBeVisible();
      await expect(viewer.getByAltText('微博预览')).toHaveAttribute('src', picture.thumbnailUrl!);
      await expect(viewer.getByRole('status')).toHaveText('');
      await expect.poll(() => Boolean(post.releaseOriginal)).toBe(true);
      post.releaseOriginal?.();
      await expect
        .poll(() =>
          viewer.getByAltText('微博原图').evaluate((image) => (image as HTMLImageElement).complete),
        )
        .toBe(true);
      await expect(viewer.getByAltText('微博预览')).toBeVisible();
      await expect(viewer.getByAltText('微博原图')).toBeHidden();
      await page.screenshot({ path: testInfo.outputPath('viewer-preview.png') });
      await page.evaluate(() =>
        (window as Window & { releaseImageDecode?: () => void }).releaseImageDecode?.(),
      );
      await expect(viewer.getByAltText('微博原图')).toBeVisible();
      await expect(viewer.getByAltText('微博预览')).toHaveCount(0);
      await page.screenshot({ path: testInfo.outputPath('viewer-original.png') });
    } finally {
      post.holdOriginalPid = undefined;
      post.releaseOriginal?.();
    }
  });
}

test('image_viewer_reuses_cached_original_without_flashing_preview', async ({ page }) => {
  const picture = imageFixture('cached');
  post.posts.items[0].pics = [picture];
  await page.goto(`${post.baseUrl}post/index.html`);
  const trigger = page.getByRole('button', { name: '查看微博图片 1', exact: true });
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  await trigger.click();
  await expect(viewer.getByAltText('微博原图')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const observed = window as Window & { previewFlashed?: boolean };
    observed.previewFlashed = false;
    new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes].some(
            (node) => node instanceof HTMLImageElement && node.alt === '微博预览',
          ),
        )
      )
        observed.previewFlashed = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await trigger.click();
  await expect(viewer.getByAltText('微博原图')).toBeVisible();
  expect(
    await page.evaluate(() => (window as Window & { previewFlashed?: boolean }).previewFlashed),
  ).toBe(false);
  expect(post.requests.filter((request) => request === `GET ${picture.originalUrl}`)).toHaveLength(
    1,
  );
});

test('image_viewer_opens_original_on_demand_and_escape_restores_the_picture_focus', async ({
  page,
}) => {
  post.posts.items[0].pics = [imageFixture('single')];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('img', { name: '微博图片', exact: true })).toBeVisible();
  expect(post.requests.some((value) => value.includes('variant=original'))).toBe(false);
  const picture = page.getByRole('button', { name: '查看微博图片 1', exact: true });
  await picture.focus();
  await page.keyboard.press('Enter');
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  await expect(viewer).toBeVisible();
  await expect(viewer.getByRole('img', { name: '微博原图' })).toHaveAttribute(
    'src',
    imageFixture('single').originalUrl!,
  );
  await expect
    .poll(() =>
      viewer.locator('img').evaluate((element) => (element as HTMLImageElement).naturalWidth),
    )
    .toBe(300);
  await expect(viewer.getByRole('button', { name: '关闭原图', exact: true })).toHaveCount(1);
  await expect(viewer.locator('.viewer-prev, .viewer-next')).toHaveCount(0);
  await expect(viewer.locator('.viewer-counter')).toHaveCount(0);
  await viewer.locator('img').click();
  await expect(viewer).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(viewer).toHaveCount(0);
  await expect(picture).toBeFocused();
  await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
  await expect(calendarDay(page, '2026-08-05')).toHaveAttribute('aria-selected', 'true');
});

test('image_viewer_cycles_with_buttons_and_arrows_and_keeps_retweet_groups_separate', async ({
  page,
}) => {
  post.posts.items[0].pics = [
    imageFixture('p1'),
    imageFixture('p2'),
    imageFixture('p3', { originalUrl: 'javascript:window.viewerAttack=1' }),
  ];
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '原文',
    pics: [imageFixture('r1'), imageFixture('r2')],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  const opener = page.getByRole('button', { name: '查看微博图片 2', exact: true });
  const thumbnail = opener.locator('img');
  await thumbnail.hover();
  await expect(thumbnail).toHaveCSS('cursor', 'pointer');
  await opener.click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  const counter = viewer.locator('.viewer-counter');
  await expect(counter).toHaveText('2 / 3');
  await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('p2').originalUrl!);
  expect(post.requests.filter((value) => value.includes('variant=original'))).toEqual([
    'GET ' + imageFixture('p2').originalUrl,
  ]);
  await expect(viewer).toHaveAttribute('aria-modal', 'true');
  expect(await viewer.evaluate((element) => element.matches(':popover-open'))).toBe(true);
  await page.locator('.all-bloggers').evaluate((element) => (element as HTMLElement).focus());
  await expect
    .poll(() => viewer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Tab');
  await expect
    .poll(() => viewer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await page.keyboard.press('Shift+Tab');
  await expect
    .poll(() => viewer.evaluate((element) => element.contains(document.activeElement)))
    .toBe(true);
  await viewer.getByRole('button', { name: '下一张' }).click();
  await expect(counter).toHaveText('3 / 3');
  await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('p3').thumbnailUrl!);
  await viewer.getByRole('button', { name: '下一张' }).click();
  await expect(counter).toHaveText('1 / 3');
  await viewer.getByRole('button', { name: '上一张' }).click();
  await expect(counter).toHaveText('3 / 3');
  await page.keyboard.press('ArrowLeft');
  await expect(counter).toHaveText('2 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(counter).toHaveText('3 / 3');
  expect(
    await page.evaluate(() => (window as Window & { viewerAttack?: number }).viewerAttack),
  ).toBeUndefined();
  await viewer.click({ position: { x: 8, y: 8 } });
  await expect(viewer).toHaveCount(0);
  await expect(opener).toBeFocused();
  const retweetOpener = page.getByRole('button', { name: '查看转发微博图片 2', exact: true });
  const retweetThumbnail = retweetOpener.locator('img');
  await retweetThumbnail.hover();
  await expect(retweetThumbnail).toHaveCSS('cursor', 'pointer');
  await retweetOpener.click();
  await expect(counter).toHaveText('2 / 2');
  await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('r2').originalUrl!);
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
});

test('image_viewer_isolates_late_failure_and_can_navigate_or_close_after_an_error', async ({
  page,
}) => {
  post.posts.items[0].pics = [imageFixture('broken-original'), imageFixture('fast')];
  post.holdOriginalPid = 'broken-original';
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看微博图片 1', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  try {
    await expect(viewer.getByRole('status')).toHaveText('');
    await expect.poll(() => Boolean(post.releaseOriginal)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
    const firstBroken = page.waitForResponse((response) =>
      response.url().includes('pid=broken-original'),
    );
    post.releaseOriginal?.();
    await firstBroken;
    await expect(viewer.getByRole('status')).toHaveText('');
    await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('fast').originalUrl!);
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.getByRole('status')).toHaveText('');
    await expect.poll(() => Boolean(post.releaseOriginal)).toBe(true);
    post.releaseOriginal?.();
    await expect(viewer.getByRole('status')).toHaveText('图片加载失败');
    await expect(viewer.getByRole('img', { name: '微博原图' })).toHaveCount(0);
    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
    await page.keyboard.press('Escape');
    post.holdOriginalPid = undefined;
    await page.getByRole('button', { name: '查看微博图片 1', exact: true }).click();
    await expect(viewer.getByRole('status')).toHaveText('图片加载失败');
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
  } finally {
    post.holdOriginalPid = undefined;
    post.releaseOriginal?.();
  }
});

test('image_viewer_late_success_cannot_replace_the_current_picture', async ({ page }) => {
  post.posts.items[0].pics = [imageFixture('slow'), imageFixture('fast')];
  post.holdOriginalPid = 'slow';
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看微博图片 1', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  try {
    await expect.poll(() => Boolean(post.releaseOriginal)).toBe(true);
    await page.keyboard.press('ArrowRight');
    await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
    post.releaseOriginal?.();
    await expect(viewer.getByRole('status')).toHaveText('');
    await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('fast').originalUrl!);
    post.holdOriginalPid = undefined;
    await page.keyboard.press('ArrowLeft');
    await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
    await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('slow').originalUrl!);
    await page.keyboard.press('Escape');
  } finally {
    post.holdOriginalPid = undefined;
    post.releaseOriginal?.();
  }
});

test('image_viewer_keeps_duplicate_and_hidden_entries_in_gallery_order', async ({ page }) => {
  post.posts.items[0].pics = [imageFixture('broken'), imageFixture('same'), imageFixture('same')];
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-pic[hidden]')).toHaveCount(1);
  await page.getByRole('button', { name: '查看微博图片 3', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  await expect(viewer.locator('.viewer-counter')).toHaveText('3 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.getByRole('status')).toHaveText('图片加载失败');
  await expect(viewer.locator('.viewer-counter')).toHaveText('1 / 3');
  await page.keyboard.press('ArrowRight');
  await expect(viewer.locator('.viewer-counter')).toHaveText('2 / 3');
  await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
  await page.keyboard.press('Escape');
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 900, height: 560 },
]) {
  test(`image_viewer_preserves_fullscreen_geometry_at_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    post.posts.items[0].pics = [imageFixture('v1'), imageFixture('v2')];
    const measure = () =>
      page
        .locator(
          '.image-viewer, .image-viewer img, .viewer-close, .viewer-prev, .viewer-next, .viewer-counter',
        )
        .evaluateAll((elements) =>
          elements.map((element) => {
            const rect = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            return {
              x: rect.x,
              y: rect.y,
              width: rect.width,
              height: rect.height,
              border: style.borderStyle === 'none' ? 'none' : style.border,
              background: style.background,
              font: style.font,
              objectFit: style.objectFit,
              shadow: style.boxShadow,
            };
          }),
        );
    await page.goto(`${post.baseUrl}post/index.html`);
    await page.getByRole('button', { name: '查看微博图片 2', exact: true }).click();
    await expect(page.locator('.image-viewer img')).toBeVisible();
    const [viewer, image, closeButton, prev, next, counter] = await measure();
    expect({ x: viewer.x, y: viewer.y, width: viewer.width, height: viewer.height }).toEqual({
      x: 0,
      y: 0,
      width: viewport.width,
      height: viewport.height,
    });
    expect(image.objectFit).toBe('contain');
    expect(image.width).toBeCloseTo(300, 0);
    expect(image.height).toBeCloseTo(180, 0);
    expect(image.x + image.width / 2).toBeCloseTo(viewport.width / 2, 1);
    expect(image.y + image.height / 2).toBeCloseTo(viewport.height / 2, 1);
    expect(closeButton.y).toBeCloseTo(16, 0);
    expect(closeButton.x + closeButton.width).toBeCloseTo(viewport.width - 16, 0);
    expect(closeButton.width).toBeCloseTo(40, 0);
    expect(closeButton.height).toBeCloseTo(40, 0);
    expect(prev.x).toBeCloseTo(16, 0);
    expect(prev.width).toBeCloseTo(48, 0);
    expect(prev.height).toBeCloseTo(48, 0);
    expect(prev.y + prev.height / 2).toBeCloseTo(viewport.height / 2, 1);
    expect(next.x + next.width).toBeCloseTo(viewport.width - 16, 0);
    expect(next.width).toBeCloseTo(48, 0);
    expect(next.height).toBeCloseTo(48, 0);
    expect(next.y + next.height / 2).toBeCloseTo(viewport.height / 2, 1);
    expect(counter.x + counter.width / 2).toBeCloseTo(viewport.width / 2, 1);
    expect(counter.y + counter.height).toBeCloseTo(viewport.height - 16, 1);
    expect(
      await page
        .locator('.posts')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('viewer-react.png') });
    await page.keyboard.press('Escape');
  });
}

test('image_viewer_closes_from_top_right_button_for_single_and_zoomed_images', async ({ page }) => {
  post.posts.items[0].pics = [imageFixture('single-close')];
  await page.goto(`${post.baseUrl}post/index.html`);
  const opener = page.getByRole('button', { name: '查看微博图片 1', exact: true });
  await opener.click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  const closeButton = viewer.getByRole('button', { name: '关闭原图', exact: true });
  const image = viewer.getByAltText('微博原图');
  await expect(image).toBeVisible();
  await expect(closeButton).toBeVisible();
  const box = (await closeButton.boundingBox())!;
  expect(box.y).toBeCloseTo(16, 0);
  expect(box.x + box.width).toBeCloseTo(1280 - 16, 0);

  await closeButton.click();
  await expect(viewer).toHaveCount(0);
  await expect(opener).toBeFocused();

  await opener.click();
  await expect(image).toBeVisible();
  await image.hover();
  await page.mouse.wheel(0, -400);
  await closeButton.click();
  await expect(viewer).toHaveCount(0);
  await expect(opener).toBeFocused();
});

test('single_post_image_preserves_ratio_and_uses_known_fallback_dimensions', async ({ page }) => {
  post.posts.items[0].pics = [
    imageFixture('single', {
      thumbnailWidth: 0,
      thumbnailHeight: 0,
      originalWidth: 300,
      originalHeight: 180,
    }),
  ];
  await page.goto(`${post.baseUrl}post/index.html`);
  const image = page.getByRole('img', { name: '微博图片', exact: true });
  await expect(image).toBeVisible();
  await expect
    .poll(() => image.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  await expect(page.locator('.post-pics.one-image')).toHaveCSS('grid-template-columns', '320px');
  await expect(image).toHaveCSS('object-fit', 'contain');
  await expect(image).toHaveCSS('max-height', '320px');
  await expect(image).toHaveAttribute('width', '300');
  await expect(image).toHaveAttribute('height', '180');
  const rect = (await image.boundingBox())!;
  expect(rect.width / rect.height).toBeCloseTo(300 / 180, 2);
});

test('retweet_images_follow_original_text_and_keep_the_small_grid_for_pure_retweets', async ({
  page,
}, testInfo) => {
  post.posts.items[0].content = '';
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '转发原文',
    pics: [imageFixture('r1'), imageFixture('r2')],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  const images = page.getByRole('img', { name: '转发微博图片', exact: true });
  await expect(images).toHaveCount(2);
  await expect
    .poll(() => images.first().evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  await expect(page.locator('.post-retweet-pic').first()).toHaveCSS('width', '100px');
  await expect(page.locator('.post-retweet-pic').first()).toHaveCSS('height', '100px');
  await expect(page.locator('.post-retweet-pics')).toHaveCSS('gap', '4px');
  await expect(page.locator('.post-retweet-pic').first()).toHaveCSS(
    'background-color',
    'oklch(1 0 0)',
  );
  await expect(images.first()).not.toHaveAttribute('width');
  await expect(page.locator('.post-card.pure-retweet')).toBeVisible();
  await expect(page.locator('.post-avatar')).toHaveCount(0);
  const text = (await page.locator('.post-retweet-content').boundingBox())!;
  expect((await images.first().boundingBox())!.y).toBeGreaterThan(text.y + text.height);
  await page.screenshot({ path: testInfo.outputPath('pure-retweet-images.png') });
  post.posts.items[0].content = '外层评论';
  post.posts.items[0].pics = [imageFixture('outer')];
  post.posts.items[0].retweeted.pics = [imageFixture('r1')];
  await page.reload();
  await expect(page.getByRole('img', { name: '微博图片', exact: true })).toHaveCount(1);
  await expect(images).toHaveCount(1);
  await expect(page.locator('.post-retweet-pic')).toHaveCSS('width', '100px');
  await expect(page.locator('.post-avatar')).toBeVisible();
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
});

test('failed_and_unsafe_images_do_not_break_other_images_or_pure_retweet_classification', async ({
  page,
}) => {
  const invalid = [
    imageFixture('missing', { thumbnailUrl: null, originalUrl: null }),
    imageFixture('unsafe', {
      thumbnailUrl: 'javascript:window.imageAttack=1',
      originalUrl: 'data:image/svg+xml,<svg onload="window.imageAttack=2"/>',
    }),
    imageFixture('other-endpoint', { thumbnailUrl: '/post/bloggers', originalUrl: null }),
  ];
  post.posts.items[0].content = '';
  post.posts.items[0].pics = [
    imageFixture('broken'),
    imageFixture('good'),
    imageFixture('good'),
    ...invalid,
    imageFixture('fallback', {
      thumbnailUrl: 'javascript:window.imageAttack=3',
      originalUrl: `${post.apiProxyTarget}/post/image?mblogId=local-1&pid=fallback&variant=original`,
    }),
  ];
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '原文仍可读',
    pics: [imageFixture('broken'), imageFixture('good'), ...invalid],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-pic[hidden]')).toHaveCount(1);
  await expect(page.locator('.post-retweet-pic[hidden]')).toHaveCount(1);
  await expect(page.locator('.post-pic[hidden]')).toHaveCSS('display', 'none');
  await expect(page.getByRole('img', { name: '微博图片', exact: true })).toHaveCount(3);
  await expect(page.getByRole('img', { name: '转发微博图片', exact: true })).toHaveCount(1);
  await expect(page.locator('.post-retweet-content')).toHaveText('原文仍可读');
  await expect(page.locator('.post-avatar')).toBeVisible();
  await expect(page.locator('.pure-retweet')).toHaveCount(0);
  await expect(page.getByLabel('博文总数')).toHaveText('共 3 条');
  expect(
    await page.evaluate(() => (window as Window & { imageAttack?: number }).imageAttack),
  ).toBeUndefined();
  expect(
    post.requests.filter(
      (value) => value.startsWith('GET /post/image') && value.includes('pid=broken'),
    ),
  ).toHaveLength(1);
  await page.getByRole('button', { name: '全部博主', exact: true }).click();
  await expect(page.locator('.post-retweet-content')).toHaveText('原文仍可读');
  await expect(page.locator('.post-pic[hidden]')).toHaveCount(1);
  post.posts.items[0].pics = invalid;
  post.posts.items[0].retweeted.pics = null;
  await page.reload();
  await expect(page.locator('.post-avatar')).toBeVisible();
  await expect(page.locator('.post-pics, .post-retweet-pics')).toHaveCount(0);
  post.posts.items[0].pics = null;
  await page.reload();
  await expect(page.locator('.pure-retweet')).toBeVisible();
  await expect(page.locator('.post-retweet-content')).toHaveText('原文仍可读');
});

test('long_image_feed_loads_thumbnails_as_it_scrolls_without_moving_navigation', async ({
  page,
}) => {
  post.posts.items = Array.from({ length: 40 }, (_, index) => ({
    ...post.posts.items[0],
    mblogId: `lazy-${index}`,
    pics: [imageFixture(`lazy-${index}`)],
  }));
  await page.goto(`${post.baseUrl}post/index.html`);
  const first = page.getByRole('img', { name: '微博图片', exact: true }).first();
  const last = page.getByRole('img', { name: '微博图片', exact: true }).last();
  await expect
    .poll(() => first.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  expect(post.requests.some((value) => value.includes('pid=lazy-39'))).toBe(false);
  const date = calendarDay(page, '2026-08-05');
  const dateTop = (await date.boundingBox())!.y;
  await last.scrollIntoViewIfNeeded();
  await expect
    .poll(() => last.evaluate((element) => (element as HTMLImageElement).naturalWidth))
    .toBe(300);
  expect(post.requests.some((value) => value.includes('pid=lazy-39'))).toBe(true);
  expect(post.requests.some((value) => value.includes('variant=original'))).toBe(false);
  expect((await date.boundingBox())!.y).toBe(dateTop);
  expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  expect(await page.evaluate(() => document.scrollingElement!.scrollTop)).toBe(0);
  await last.click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
  const readingPosition = await page.locator('.posts').evaluate((element) => element.scrollTop);
  await page.keyboard.press('Escape');
  await expect(
    page.getByRole('button', { name: '查看微博图片 1', exact: true }).last(),
  ).toBeFocused();
  expect(await page.locator('.posts').evaluate((element) => element.scrollTop)).toBe(
    readingPosition,
  );
  expect((await date.boundingBox())!.y).toBe(dateTop);
});

for (const mode of ['single', 'multiple', 'retweet'] as const) {
  test(`image_layout_preserves_media_dimensions_${mode}`, async ({ page }, testInfo) => {
    const pics = [
      imageFixture('same-1'),
      imageFixture('same-2'),
      imageFixture('same-3'),
      imageFixture('same-4'),
    ];
    if (mode === 'retweet') {
      post.posts.items[0].content = '';
      post.posts.items[0].retweeted = { screenName: '原作者', content: '图片之前的原文', pics };
    } else post.posts.items[0].pics = mode === 'single' ? pics.slice(0, 1) : pics;
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect
      .poll(() =>
        page
          .locator('article img')
          .last()
          .evaluate((element) => (element as HTMLImageElement).naturalWidth),
      )
      .toBe(300);
    for (const tile of await page.locator('.post-pic, .post-retweet-pic').all()) {
      const rect = (await tile.boundingBox())!;
      if (mode === 'single') expect(rect.width / rect.height).toBeCloseTo(300 / 180, 1);
      else {
        expect(rect.width).toBe(mode === 'retweet' ? 100 : 120);
        expect(rect.height).toBe(rect.width);
      }
    }
    expect(
      await page
        .locator('.posts')
        .evaluate((element) => element.scrollWidth <= element.clientWidth),
    ).toBe(true);
    await page.screenshot({ path: testInfo.outputPath('react-images.png') });
  });
}

test('inline_picture_links_open_the_viewer_on_the_same_page_through_the_proxy', async ({
  page,
  context,
}) => {
  const outer = 'https://wx3.sinaimg.cn/large/outer.jpg?size=large&key=a%2Bb';
  const retweeted = 'https://wx4.sinaimg.cn/large/retweeted.jpg';
  post.posts.items[0].content =
    '正文<br>'.repeat(35) +
    `<a href="${outer.replaceAll('&', '&amp;')}" target="_blank"><span>查看图片</span></a>`;
  post.posts.items[0].retweeted = {
    screenName: '原作者',
    content: '<a href="//wx4.sinaimg.cn/large/retweeted.jpg" data-pid="retweeted">查看图片</a>',
  };
  const directReads: string[] = [];
  await context.route('https://*.sinaimg.cn/**', (route) => {
    directReads.push(route.request().url());
    return route.fulfill({ status: 403, contentType: 'text/html', body: '<h1>403 Forbidden</h1>' });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  const pane = page.locator('.posts');
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  for (const [selector, url] of [
    ['.post-content', outer],
    ['.post-retweet-content', retweeted],
  ]) {
    const link = page.locator(selector).getByRole('link', { name: '查看图片' });
    const proxyPath = `/chat/image?${new URLSearchParams({ url })}`;
    await expect(link).toHaveAttribute('href', proxyPath);
    await expect(link).toHaveAttribute('aria-haspopup', 'dialog');
    await link.scrollIntoViewIfNeeded();
    const before = await pane.evaluate((el) => el.scrollTop);
    expect(before).toBeGreaterThan(0);
    if (url === outer) await link.locator('span').click();
    else await link.press('Enter');
    await expect(viewer).toBeVisible();
    const image = viewer.getByAltText('微博原图');
    await expect(image).toHaveAttribute('src', proxyPath);
    await expect(image).toBeVisible();
    expect(context.pages()).toEqual([page]);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(link).toBeFocused();
    expect(await pane.evaluate((el) => el.scrollTop)).toBe(before);
    await expect(page).toHaveURL(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.date-item[aria-selected="true"]')).toHaveAttribute(
      'aria-label',
      '2026-08-05',
    );
  }
  expect(directReads).toEqual([]);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  expect(post.requests.filter((value) => value.startsWith('GET /chat/image'))).toEqual(
    [outer, retweeted].map((url) => `GET /chat/image?${new URLSearchParams({ url })}`),
  );
});

test('inline_picture_proxy_leaves_ordinary_links_and_unsafe_addresses_to_existing_sanitization', async ({
  page,
}) => {
  post.posts.items[0].content =
    '<a href="https://example.test/page" data-pid="ordinary">网页</a>' +
    '<a href="https://wx3.sinaimg.cn.evil.test/large/fake.jpg" data-pid="fake">相似域名</a>' +
    '<a href="https://wx3.sinaimg.cn/large/plain.jpg">普通图片链接</a>' +
    '<a href="/n/用户" data-pid="mention">用户</a>' +
    '<a href="javascript:window.pictureAttack=1" data-pid="unsafe">恶意地址</a>';
  await page.goto(`${post.baseUrl}post/index.html`);
  const content = page.locator('.post-content');
  await expect(content.getByRole('link', { name: '网页', exact: true })).toHaveAttribute(
    'href',
    'https://example.test/page',
  );
  await expect(content.getByRole('link', { name: '相似域名' })).toHaveAttribute(
    'href',
    'https://wx3.sinaimg.cn.evil.test/large/fake.jpg',
  );
  await expect(content.getByRole('link', { name: '普通图片链接' })).toHaveAttribute(
    'href',
    'https://wx3.sinaimg.cn/large/plain.jpg',
  );
  await expect(content.getByRole('link', { name: '用户', exact: true })).toHaveAttribute(
    'href',
    'https://weibo.com/n/用户',
  );
  await expect(content.locator('[data-pid="unsafe"]')).not.toHaveAttribute('href');
  expect(post.requests.filter((value) => value.startsWith('GET /chat/image'))).toEqual([]);
  expect(
    await page.evaluate(() => (window as Window & { pictureAttack?: number }).pictureAttack),
  ).toBeUndefined();
});
