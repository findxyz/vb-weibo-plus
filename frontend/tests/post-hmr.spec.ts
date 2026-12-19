import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { expect, test } from '@playwright/test';
import { setupPostHarness, imageFixture } from './helpers/post-harness';

const post = setupPostHarness({ hmrSandbox: true });

test('video_component_hot_updates_keep_the_open_image_viewer_and_document', async ({ page }) => {
  const component = path.join(post.rootDir, 'src/post/PostVideo.tsx');
  const originalComponent = await readFile(component, 'utf8');
  post.posts.items[0].pics = [imageFixture('mixed')];
  post.posts.items[0].video = {
    coverUrl: '/post/videoCover?mblogId=local-1',
    pageUrl: 'https://video.example.test/mixed',
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '查看微博图片 1', exact: true }).click();
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  await expect(viewer).toBeVisible();
  await page.evaluate(() => Object.assign(window, { videoDocument: 'original' }));
  try {
    await writeFile(component, originalComponent.replace('播放微博视频', '播放视频热更新'));
    await expect(page.locator('.post-video')).toHaveAttribute('aria-label', '播放视频热更新');
    await expect(viewer).toBeVisible();
    expect(
      await page.evaluate(() => (window as Window & { videoDocument?: string }).videoDocument),
    ).toBe('original');
    await page.waitForLoadState('networkidle');
  } finally {
    await writeFile(component, originalComponent);
  }
  await expect(page.locator('.post-video')).toHaveAttribute('aria-label', '播放微博视频');
  await page.keyboard.press('Escape');
});

test('image_viewer_closes_pending_loads_and_unmounts_without_leaving_a_modal', async ({ page }) => {
  const component = path.join(post.rootDir, 'src/post/PostPage.tsx');
  const originalComponent = await readFile(component, 'utf8');
  post.posts.items[0].pics = [imageFixture('slow'), imageFixture('fast')];
  post.holdOriginalPid = 'slow';
  await page.goto(`${post.baseUrl}post/index.html`);
  const viewer = page.getByRole('dialog', { name: '查看原图', exact: true });
  const opener = page.getByRole('button', { name: '查看微博图片 1', exact: true });
  try {
    await opener.click();
    await expect(viewer.getByRole('status')).toHaveText('');
    await expect.poll(() => Boolean(post.releaseOriginal)).toBe(true);
    await page.keyboard.press('Escape');
    await expect(viewer).toHaveCount(0);
    await expect(opener).toBeFocused();
    post.releaseOriginal?.();
    post.holdOriginalPid = undefined;
    await page.getByRole('button', { name: '查看微博图片 2', exact: true }).click();
    await expect(viewer.getByRole('img', { name: '微博原图' })).toBeVisible();
    await writeFile(
      component,
      'export default function PostPage() { return <h1>图片阅读已退出</h1>; }',
    );
    await expect(page.getByRole('heading', { name: '图片阅读已退出' })).toBeVisible();
    expect(await page.locator('dialog:modal').count()).toBe(0);
    await page.keyboard.press('ArrowRight');
    await page.waitForLoadState('networkidle');
  } finally {
    post.holdOriginalPid = undefined;
    post.releaseOriginal?.();
    await writeFile(component, originalComponent);
  }
  await expect(page.getByRole('img', { name: '微博图片', exact: true })).toHaveCount(2);
  await expect(viewer).toHaveCount(0);
  const before = post.requests.filter((value) => value.includes('variant=original')).length;
  await page.keyboard.press('ArrowRight');
  expect(post.requests.filter((value) => value.includes('variant=original'))).toHaveLength(before);
  await opener.focus();
  await page.keyboard.press('Space');
  await expect(viewer.locator('.viewer-counter')).toHaveText('1 / 2');
  await expect(viewer.locator('img')).toHaveAttribute('src', imageFixture('slow').originalUrl!);
  await page.keyboard.press('Escape');
});

test('component_unmount_aborts_its_inflight_http_query_and_remount_loads_fresh_data', async ({
  page,
}) => {
  const component = path.join(post.rootDir, 'src/post/PostPage.tsx');
  const original = await readFile(component, 'utf8');
  await page.addInitScript(() => {
    const originalFetch = window.fetch;
    window.fetch = (input, init) => {
      if (String(input).startsWith('/post/list?')) {
        init?.signal?.addEventListener('abort', () =>
          Object.assign(window, { readingAborted: true }),
        );
      }
      return originalFetch(input, init);
    };
  });
  post.holdResponse = true;
  post.holdPath = '/post/list';
  post.posts.items[0].content = '过期正文';
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.getByRole('status')).toHaveText('正在加载博文……');
  try {
    await writeFile(
      component,
      'export default function PostPage() { return <h1>阅读已退出</h1>; }',
    );
    await expect(page.getByRole('heading', { name: '阅读已退出' })).toBeVisible();
    await expect
      .poll(() =>
        page.evaluate(() => (window as Window & { readingAborted?: boolean }).readingAborted),
      )
      .toBe(true);
    await page.waitForLoadState('networkidle');
    post.releaseResponse?.();
    post.holdResponse = false;
    post.posts.items[0].content = '恢复后的正文';
  } finally {
    post.holdResponse = false;
    await writeFile(component, original);
    post.releaseResponse?.();
  }
  await expect(page.getByRole('article')).toContainText('恢复后的正文');
  await expect(page.getByRole('article')).not.toContainText('过期正文');
});

test('component_and_css_hot_updates_preserve_the_open_document', async ({ page }) => {
  const component = path.join(post.rootDir, 'src/post/PostPage.tsx');
  const stylesheet = path.join(post.rootDir, 'src/post/post.css');
  const originalComponent = await readFile(component, 'utf8');
  const originalStylesheet = await readFile(stylesheet, 'utf8');
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);
  await page.evaluate(() => Object.assign(window, { previewDocument: 'original' }));
  try {
    await writeFile(
      component,
      originalComponent.replace('<h2>博主管理</h2>', '<h2>本地微博热更新验证</h2>'),
    );
    await expect(page.getByRole('heading', { name: '本地微博热更新验证' })).toBeVisible();
    await writeFile(
      stylesheet,
      originalStylesheet.replace(
        /\.bloggers-heading h2,\s*\.dates-heading h2\s*\{[^}]*font-size:\s*16px;/,
        (match) => match.replace('font-size: 16px;', 'font-size: 17px;'),
      ),
    );
    await expect(page.getByRole('heading', { name: '本地微博热更新验证' })).toHaveCSS(
      'font-size',
      '17px',
    );
    expect(
      await page.evaluate(() => (window as Window & { previewDocument?: string }).previewDocument),
    ).toBe('original');
  } finally {
    await writeFile(component, originalComponent);
    await writeFile(stylesheet, originalStylesheet);
  }
  await expect(page.getByRole('heading', { name: '博主管理', exact: true })).toBeVisible();
});
