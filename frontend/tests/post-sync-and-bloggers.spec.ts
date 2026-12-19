import { expect, test } from '@playwright/test';
import { setupPostHarness, calendarDay, completedHistory } from './helpers/post-harness';

const post = setupPostHarness();

test('sync_history_restores_progress_after_reload_and_shows_partial_failure', async ({
  page,
}, testInfo) => {
  await page.setViewportSize({ width: 900, height: 560 });
  const task = {
    uid: 1,
    start: '2026-07-10',
    end: '2026-07-12',
    phase: 'RUNNING',
    currentDate: '2026-07-10',
    fetchedCount: 0,
    insertedCount: 0,
    failureReason: null as string | null,
  };
  let submitted = false;
  await page.route('**/post/range', (route) =>
    submitted ? route.fulfill({ json: task }) : route.fulfill({ status: 204 }),
  );
  await page.route('**/post/range?*', (route) => {
    submitted = true;
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  const entry = page.getByRole('button', { name: '同步历史', exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '同步历史微博' });
  await dialog.getByLabel('开始日期').fill(task.start);
  await dialog.getByLabel('结束日期').fill(task.end);
  await dialog.getByRole('button', { name: '开始同步' }).click();
  const progress = page.locator('.blogger-tools').getByRole('status');
  await expect(progress).toContainText('正在处理 2026-07-10');
  const meter = progress.getByRole('progressbar', { name: '已完成日期' });
  await expect(meter).toHaveAttribute('aria-valuemax', '3');
  await expect(meter).toHaveAttribute('aria-valuenow', '0');
  await expect(progress).toContainText('2026-07-10 至 2026-07-12');
  await expect(entry).toBeDisabled();
  await page.reload();
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(progress).toContainText('@第一位');
  await expect(entry).toBeDisabled();
  await expect(page.locator('.post-content')).toContainText('第一行');
  task.currentDate = '2026-07-11';
  await expect(progress).toContainText('正在处理 2026-07-11');
  await expect(meter).toHaveAttribute('aria-valuenow', '1');
  expect(await progress.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(
    true,
  );
  await page
    .locator('.bloggers-panel')
    .screenshot({ path: testInfo.outputPath('sync-running.png') });
  Object.assign(task, { phase: 'FAILED', insertedCount: 37, failureReason: '微博登录已失效。' });
  await expect(progress).toContainText('同步失败');
  await expect(meter).toHaveCount(0);
  await expect(progress).toContainText('2026-07-11');
  await expect(progress).toContainText('微博登录已失效');
  await expect(progress).toContainText('已新增 37 条');
  await expect(entry).toBeEnabled();
  await progress.screenshot({ path: testInfo.outputPath('history-progress.png') });
  await page.reload();
  await expect(progress).toContainText('同步失败');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

for (const outcome of ['conflict', 'network'] as const) {
  test(`sync_history_${outcome}_reconciles_with_the_server_without_reposting`, async ({ page }) => {
    let submissions = 0;
    await page.route('**/post/range', (route) =>
      submissions
        ? route.fulfill({
            json: {
              ...completedHistory(new URL('https://fixture/?uid=2')),
              start: '2026-07-10',
              end: '2026-07-11',
              phase: 'RUNNING',
              currentDate: '2026-07-10',
            },
          })
        : route.fulfill({ status: 204 }),
    );
    await page.route('**/post/range?*', (route) => {
      submissions += 1;
      return outcome === 'conflict' ? route.fulfill({ status: 409 }) : route.abort('failed');
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await page.getByRole('button', { name: '第一位', exact: true }).click();
    const entry = page.getByRole('button', { name: '同步历史', exact: true });
    await entry.click();
    await page.getByRole('button', { name: '开始同步' }).click();
    await expect(page.locator('.global-tip')).toContainText(
      outcome === 'conflict' ? '已有历史同步在运行' : '无法确认历史同步是否已提交',
    );
    const progress = page.locator('.blogger-tools').getByRole('status');
    await expect(progress).toContainText('@第二位');
    await expect(progress).toContainText('正在处理 2026-07-10');
    await expect(entry).toBeDisabled();
    expect(submissions).toBe(1);
    expect(post.writeRequests).toHaveLength(1);
    post.writeRequests = [];
  });
}

test('sync_history_submits_shanghai_snapshot_and_does_not_refresh_reading', async ({
  page,
}, testInfo) => {
  await page.clock.install({ time: new Date('2026-08-05T18:30:00Z') });
  const writes: URL[] = [];
  await page.route('**/post/range?*', (route) => {
    writes.push(new URL(route.request().url()));
    post.calendar = {
      months: [
        {
          month: '2026-08',
          count: 4,
          days: [
            { date: '2026-08-06', count: 1 },
            { date: '2026-08-05', count: 3 },
          ],
        },
      ],
    };
    post.historyTask = completedHistory(new URL(route.request().url()));
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(page.getByRole('button', { name: '同步历史', exact: true })).toBeDisabled();
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  const reading = post.requests.filter((value) => value.startsWith('GET /post/list?'));
  const calendarReads = post.requests.filter((value) => value.startsWith('GET /post/calendar'));
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '同步历史微博', exact: true });
  await expect(dialog.getByLabel('开始日期')).toHaveValue('2024-08-06');
  await expect(dialog.getByLabel('结束日期')).toHaveValue('2026-08-06');
  await expect(dialog.locator('.search-overlay-tip')).toContainText('@第二位');
  await dialog.getByLabel('开始日期').fill('');
  await dialog.getByRole('button', { name: '开始同步' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('请选择开始与结束日期。');
  expect(writes).toHaveLength(0);
  await dialog.getByLabel('开始日期').fill('2026-07-01');
  await dialog.getByLabel('结束日期').fill('2026-07-31');
  await dialog.getByRole('button', { name: '开始同步' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.sync-history-status')).toContainText('拉取 0 条，新增 0 条');
  await expect(page.getByRole('button', { name: '同步历史', exact: true })).toBeEnabled();
  await expect(page.locator('.dates-heading')).not.toContainText('同步完成');
  await expect(calendarDay(page, '2026-08-06')).toBeDisabled();
  await expect(calendarDay(page, '2026-08-05')).toHaveAttribute('aria-selected', 'true');
  await page.screenshot({ path: testInfo.outputPath('history-submitted.png') });
  await page.clock.fastForward(610000);
  await expect(page.locator('.sync-history-status')).toContainText('同步成功');
  expect(post.requests.filter((value) => value.startsWith('GET /post/calendar'))).toEqual(
    calendarReads,
  );
  expect(post.requests.filter((value) => value.startsWith('GET /post/list?'))).toEqual(reading);
  expect(Object.fromEntries(writes[0].searchParams)).toEqual({
    uid: '2',
    start: '2026-07-01 00:00:00',
    end: '2026-07-31 23:59:59',
  });
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('sync_history_leap_defaults_order_same_day_cancel_and_reset', async ({ page }) => {
  await page.clock.install({ time: new Date('2024-02-28T18:00:00Z') });
  const calls: string[] = [];
  await page.route('**/post/range?*', (route) => {
    calls.push(route.request().url());
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  const entry = page.getByRole('button', { name: '同步历史', exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '同步历史微博' });
  await expect(dialog.getByLabel('开始日期')).toHaveValue('2022-02-28');
  await expect(dialog.getByLabel('结束日期')).toHaveValue('2024-02-29');
  await dialog.getByLabel('开始日期').fill('2024-03-01');
  await dialog.getByRole('button', { name: '开始同步' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('开始日期不能晚于结束日期。');
  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  await entry.click();
  await expect(dialog.getByLabel('开始日期')).toHaveValue('2022-02-28');
  await expect(dialog.getByRole('alert')).toBeEmpty();
  await dialog.getByLabel('开始日期').press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  expect(calls).toHaveLength(0);
  await entry.click();
  await expect(dialog.getByLabel('开始日期')).toHaveValue('2022-02-28');
  await expect(dialog.getByRole('alert')).toBeEmpty();
  await dialog.getByLabel('开始日期').fill('2024-02-29');
  await dialog.getByLabel('结束日期').press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect.poll(() => calls.length).toBe(1);
  expect(new URL(calls[0]).searchParams.get('start')).toBe('2024-02-29 00:00:00');
  expect(new URL(calls[0]).searchParams.get('end')).toBe('2024-02-29 23:59:59');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('sync_history_pending_request_keeps_snapshot_and_does_not_refresh_a_new_scope', async ({
  page,
}) => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const calls: URL[] = [];
  await page.route('**/post/range?*', async (route) => {
    calls.push(new URL(route.request().url()));
    await gate;
    post.historyTask = completedHistory(new URL(route.request().url()));
    await route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  const entry = page.getByRole('button', { name: '同步历史', exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '同步历史微博' });
  await dialog.getByLabel('开始日期').fill('2026-01-01');
  await dialog.getByLabel('结束日期').fill('2026-01-02');
  await dialog.getByRole('button', { name: '开始同步' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(entry).toHaveAttribute('aria-disabled', 'true');
  await entry.press('Enter');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  await expect(page.locator('.post-content')).toContainText('第一行');
  const secondCalendar = post.requests.filter(
    (value) => value === 'GET /post/calendar?uid=2',
  ).length;
  finish();
  await expect(entry).toBeEnabled();
  await expect(page.locator('.sync-history-status')).toContainText('同步成功');
  expect(post.requests.filter((value) => value === 'GET /post/calendar?uid=2')).toHaveLength(
    secondCalendar,
  );
  expect(Object.fromEntries(calls[0].searchParams)).toEqual({
    uid: '1',
    start: '2026-01-01 00:00:00',
    end: '2026-01-02 23:59:59',
  });
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

for (const responseStatus of [500, 401]) {
  test(`sync_history_error_${responseStatus}_uses_expected_feedback_without_reposting`, async ({
    page,
  }) => {
    await page.clock.install();
    await page.route('**/post/range?*', (route) =>
      route.fulfill({ status: responseStatus, json: { msg: '本地采集失败' } }),
    );
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-content')).toContainText('第一行');
    await page.getByRole('button', { name: '第一位', exact: true }).click();
    await page.getByRole('button', { name: '同步历史', exact: true }).click();
    await page.getByRole('button', { name: '开始同步' }).click();
    if (responseStatus === 401) {
      await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
      await expect(page.locator('.global-tip')).toHaveCount(0);
    } else {
      await expect(page.locator('.global-tip')).toHaveText(
        '无法确认历史同步是否已提交：本地采集失败',
      );
      await page.clock.runFor(6100);
      await expect(page.locator('.global-tip')).toHaveCount(0);
    }
    await expect(page.getByRole('button', { name: '同步历史', exact: true })).toBeEnabled();
    expect(post.writeRequests).toHaveLength(1);
    post.writeRequests = [];
  });
}

test('sync_history_submission_does_not_read_calendar_or_repeat_post', async ({ page }) => {
  await page.route('**/post/range?*', (route) => {
    post.calendarStatus = 500;
    post.historyTask = completedHistory(new URL(route.request().url()));
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  const reads = [...post.requests];
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  await page.getByRole('button', { name: '开始同步' }).click();
  await expect(page.locator('.sync-history-status')).toContainText('同步成功');
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.locator('.post-content')).toContainText('第一行');
  expect(post.requests).toEqual(reads);
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('sync_history_empty_scope_shows_captured_data_only_after_manual_refresh', async ({ page }) => {
  post.calendarsByUid['1'] = { months: [] };
  await page.route('**/post/range?*', (route) => {
    post.calendarsByUid['1'] = post.calendar;
    post.historyTask = completedHistory(new URL(route.request().url()));
    return route.fulfill({ status: 204 });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('暂无有博文的日期');
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  await page.getByRole('button', { name: '开始同步' }).click();
  await expect(page.locator('.sync-history-status')).toContainText('同步成功');
  await expect(page.locator('.dates-list')).toContainText('暂无有博文的日期');
  await expect(page.locator('.post-content')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('.sync-history-status')).toContainText('同步成功');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await expect(page.locator('.post-content')).toContainText('第一行');
  await expect(calendarDay(page, '2026-08-05')).toHaveAttribute('aria-selected', 'true');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('sync_history_submission_timeout_releases_form_without_auto_retry', async ({ page }) => {
  await page.clock.install();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/post/range?*', async (route) => {
    await gate;
    await route.fulfill({ status: 204 }).catch(() => {});
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  await page.getByRole('button', { name: '开始同步' }).click();
  const entry = page.getByRole('button', { name: '同步历史', exact: true });
  await expect(entry).toHaveAttribute('aria-disabled', 'true');
  const reads = [...post.requests];
  await page.clock.runFor(16000);
  await expect(entry).toBeEnabled();
  await expect(page.locator('.global-tip')).toContainText('无法确认历史同步是否已提交：请求超时');
  await expect(page.locator('.sync-notice')).toHaveCount(0);
  await page.clock.runFor(6100);
  expect(post.requests).toEqual(reads);
  finish();
  await expect(page.locator('.global-tip')).toHaveCount(0);
  await entry.click();
  await expect(page.getByRole('dialog', { name: '同步历史微博' })).toBeVisible();
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('sync_history_dark_dialog_and_long_name_fit_minimum_window', async ({ page }, testInfo) => {
  post.bloggers[0] = { ...post.bloggers[0], screenName: '很长博主名称'.repeat(20) };
  await page.setViewportSize({ width: 900, height: 560 });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: post.bloggers[0].screenName, exact: true }).click();
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '同步历史微博' });
  await expect(dialog).toHaveCSS('background-color', 'oklch(1 0 0)');
  expect(await dialog.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
  await dialog.getByRole('button', { name: '开始同步' }).scrollIntoViewIfNeeded();
  await expect(dialog.getByRole('button', { name: '开始同步' })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('sync-history.png') });
});

test('sync_history_unmount_aborts_local_request_without_applying_late_result', async ({ page }) => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/post/range?*', async (route) => {
    await gate;
    await route.fulfill({ status: 204 }).catch(() => {});
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '第一位', exact: true }).click();
  await page.getByRole('button', { name: '同步历史', exact: true }).click();
  await page.getByRole('button', { name: '开始同步' }).click();
  await expect(page.getByRole('button', { name: '同步历史', exact: true })).toHaveAttribute(
    'aria-disabled',
    'true',
  );
  await page.goto('about:blank');
  finish();
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('add_blogger_validates_then_posts_uid_refreshes_and_selects_new_blogger', async ({ page }) => {
  const added = { uid: 1234567890, screenName: '新博主' };
  const calls: string[] = [];
  await page.route('**/post/bloggers?uid=*', async (route) => {
    calls.push(route.request().url());
    post.bloggers = [...post.bloggers, added];
    await route.fulfill({ json: added });
  });
  post.postsByUid[String(added.uid)] = {
    ...post.posts,
    total: 1,
    items: [{ ...post.posts.items[0], content: '新博主正文', blogger: added }],
  };
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('searchbox', { name: '搜索博主' }).fill('第一');
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: '添加博主', exact: true });
  const input = dialog.getByRole('textbox', { name: 'UID 或主页链接' });
  await expect(input).toBeFocused();
  await input.fill('abc');
  await input.press('Enter');
  await expect(dialog.getByRole('alert')).toContainText('无法识别');
  expect(calls).toHaveLength(0);
  await input.fill(' https://weibo.com/u/1234567890 ');
  await input.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('.feed-header h2')).toHaveText('新博主的微博');
  await expect(page.locator('.post-content')).toHaveText('新博主正文');
  await expect(page.getByRole('searchbox', { name: '搜索博主' })).toHaveValue('第一');
  expect(new URL(calls[0]).search).toBe('?uid=1234567890');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('add_blogger_accepts_numeric_and_short_homepage_forms_and_resets_on_reopen', async ({
  page,
}) => {
  const submitted: string[] = [];
  await page.route('**/post/bloggers?uid=*', (route) => {
    submitted.push(new URL(route.request().url()).searchParams.get('uid')!);
    return route.fulfill({ status: 500, json: { msg: '本地添加暂时失败' } });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  const entry = page.getByRole('button', { name: '添加博主', exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '添加博主', exact: true });
  const input = dialog.getByRole('textbox', { name: 'UID 或主页链接' });
  for (const [value, expected] of [
    [' 1234 ', '1234'],
    ['https://weibo.com/12345678?foo=bar', '12345678'],
  ]) {
    await input.fill(value);
    await dialog.getByRole('button', { name: '添加', exact: true }).click();
    await expect(dialog.getByRole('alert')).toContainText('本地添加暂时失败');
    expect(submitted.at(-1)).toBe(expected);
    await expect(input).toHaveValue(value);
  }
  expect(submitted).toHaveLength(2);
  await input.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(entry).toBeFocused();
  await entry.click();
  await expect(input).toHaveValue('');
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  expect(post.writeRequests).toHaveLength(2);
  post.writeRequests = [];
});

test('add_blogger_pending_cancel_keeps_one_write_and_preserves_later_selection', async ({
  page,
}) => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/post/bloggers?uid=*', async (route) => {
    await gate;
    post.bloggers.push({ uid: 1234, screenName: '添加完成' });
    await route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  const entry = page.getByRole('button', { name: '添加博主', exact: true });
  await entry.click();
  const dialog = page.getByRole('dialog', { name: '添加博主', exact: true });
  await dialog.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
  await dialog.getByRole('textbox', { name: 'UID 或主页链接' }).press('Enter');
  await expect(dialog.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
  await expect(dialog.getByRole('status')).toHaveText('正在添加并拉取微博…');
  await dialog.getByRole('textbox', { name: 'UID 或主页链接' }).press('Enter');
  await dialog.getByRole('button', { name: '关闭添加博主', exact: true }).click();
  await expect(entry).toBeFocused();
  await entry.press('Enter');
  await expect(dialog).toHaveCount(0);
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  finish();
  await expect(page.getByRole('button', { name: '添加完成', exact: true })).toBeVisible();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('add_blogger_list_refresh_failure_does_not_repeat_successful_post', async ({ page }) => {
  await page.route('**/post/bloggers?uid=*', (route) => {
    post.status = 500;
    return route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('alert')).toContainText('博主加载失败');
  await expect(page.locator('.feed-header h2')).toHaveText('全部微博');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('add_blogger_401_uses_login_recovery_without_reposting', async ({ page }) => {
  await page.route('**/post/bloggers?uid=*', (route) =>
    route.fulfill({ status: 401, json: { msg: '失效' } }),
  );
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '扫码登录', exact: true })).toBeVisible();
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('add_blogger_timeout_releases_submit_without_automatic_retry', async ({ page }) => {
  await page.clock.install();
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  await page.route('**/post/bloggers?uid=*', async (route) => {
    await gate;
    await route.fulfill({ json: {} }).catch(() => {});
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeDisabled();
  await page.clock.runFor(16000);
  await expect(page.getByRole('alert')).toContainText('请求超时');
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeEnabled();
  expect(post.writeRequests).toHaveLength(1);
  finish();
  post.writeRequests = [];
});

test('add_blogger_dark_modal_fits_minimum_viewport', async ({ page }, testInfo) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await expect(page.locator('.management-dialog')).toHaveCSS('width', '420px');
  await expect(page.locator('.management-dialog')).toHaveCSS('background-color', 'oklch(1 0 0)');
  await expect(page.locator('.management-dialog')).toHaveCSS('border-radius', '12px');
  await page.setViewportSize({ width: 900, height: 560 });
  await expect(page.getByRole('button', { name: '添加', exact: true })).toBeInViewport();
  await page.screenshot({ path: testInfo.outputPath('add-blogger.png') });
});

test('add_blogger_later_scope_selection_wins_while_list_refresh_is_pending', async ({ page }) => {
  await page.route('**/post/bloggers?uid=*', (route) => {
    post.bloggers.push({ uid: 1234, screenName: '刷新后博主' });
    post.holdPath = '/post/bloggers';
    post.holdResponse = true;
    return route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
  await page.getByRole('button', { name: '第二位', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  post.holdResponse = false;
  post.releaseResponse!();
  await expect(page.getByRole('button', { name: '刷新后博主', exact: true })).toBeVisible();
  await expect(page.locator('.feed-header h2')).toHaveText('第二位的微博');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

for (const navigation of ['date', 'search']) {
  test(`add_blogger_preserves_later_${navigation}_navigation_during_list_refresh`, async ({
    page,
  }) => {
    post.calendar.months[0].days.push({ date: '2026-08-04', count: 1 });
    post.searchPosts = {
      ...post.posts,
      total: 1,
      items: [{ ...post.posts.items[0], createdAt: Date.parse('2026-08-04T00:00:00Z') }],
    };
    await page.route('**/post/bloggers?uid=*', (route) => {
      post.bloggers.push({ uid: 1234, screenName: '添加后博主' });
      post.holdPath = '/post/bloggers';
      post.holdResponse = true;
      return route.fulfill({ json: {} });
    });
    await page.goto(`${post.baseUrl}post/index.html`);
    await expect(page.locator('.post-content')).toContainText('第一行');
    await page.getByRole('button', { name: '添加博主', exact: true }).click();
    await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('1234');
    await page.getByRole('button', { name: '添加', exact: true }).click();
    await expect(page.getByRole('dialog')).toHaveCount(0);
    await expect.poll(() => Boolean(post.releaseResponse)).toBe(true);
    if (navigation === 'date') await calendarDay(page, '2026-08-04').click();
    else {
      await page.getByRole('button', { name: '高级搜索', exact: true }).click();
      await page.getByLabel('关键词', { exact: true }).fill('第一');
      await page.getByRole('button', { name: '搜索', exact: true }).click();
      await page.locator('.search-result').click();
    }
    await expect(calendarDay(page, '2026-08-04')).toHaveAttribute('aria-selected', 'true');
    post.holdResponse = false;
    post.releaseResponse!();
    await expect(page.getByRole('button', { name: '添加后博主', exact: true })).toBeVisible();
    await expect(page.locator('.feed-header h2')).toHaveText('全部微博');
    await expect(calendarDay(page, '2026-08-04')).toHaveAttribute('aria-selected', 'true');
    expect(post.writeRequests).toHaveLength(1);
    post.writeRequests = [];
  });
}

test('add_blogger_preserves_submitted_leading_zeros_and_selects_canonical_uid', async ({
  page,
}) => {
  let submitted = '';
  await page.route('**/post/bloggers?uid=*', (route) => {
    submitted = new URL(route.request().url()).searchParams.get('uid')!;
    post.bloggers.push({ uid: 1234, screenName: '规范 UID 博主' });
    return route.fulfill({ json: {} });
  });
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.post-content')).toContainText('第一行');
  await page.getByRole('button', { name: '添加博主', exact: true }).click();
  await page.getByRole('textbox', { name: 'UID 或主页链接' }).fill('00001234');
  await page.getByRole('button', { name: '添加', exact: true }).click();
  await expect(page.locator('.feed-header h2')).toHaveText('规范 UID 博主的微博');
  expect(submitted).toBe('00001234');
  expect(post.writeRequests).toHaveLength(1);
  post.writeRequests = [];
});

test('post_add_blogger_dialog_closes_on_backdrop_click', async ({ page }) => {
  await page.goto(`${post.baseUrl}post/index.html`);
  await expect(page.locator('.blogger-list .blogger-name')).toHaveText(['第一位', '第二位']);

  const trigger = page.getByRole('button', { name: '添加博主', exact: true });
  await trigger.click();
  const dialog = page.getByRole('dialog', { name: '添加博主', exact: true });
  await expect(dialog).toBeVisible();

  await dialog.getByPlaceholder('UID 或主页链接').click();
  await expect(dialog).toBeVisible();

  await page.mouse.click(5, 5);
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
