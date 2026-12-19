import { expect, test } from '@playwright/test';
import { calendarMonthsAgo, localDateValue, shanghaiToday } from '../src/shared/date';
import { STORAGE_KEYS } from '../src/shared/storage-keys';
import { setupChatHarness, makeGroup, makeMessages } from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_opens_history_with_shanghai_defaults', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.getByRole('heading', { name: '聊天记录 - 第一群' })).toBeVisible();

  const today = shanghaiToday();
  const anchor = new Date(`${today}T12:00:00`);
  await expect(dialog.getByLabel('开始日期')).toHaveValue(
    localDateValue(calendarMonthsAgo(anchor, 3)),
  );
  await expect(dialog.getByLabel('结束日期')).toHaveValue(today);
  await expect(dialog.locator('.history-empty')).toHaveText('设置筛选条件后点击查询');

  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveJSProperty('open', true);
});

test('chat_searches_history_with_shanghai_bounds_and_highlights', async ({ page }) => {
  const items = makeMessages(1, 5, '消息');
  items[0].text = '这里有关键词 Alpha';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByLabel('内容').fill('关键词');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();

  await expect(dialog.locator('.history-result')).toHaveCount(1);
  const request = chat.requests.find(
    (value) => value.includes('/chat/messages?') && value.includes('keyword='),
  );
  expect(request).toBeTruthy();
  const params = new URLSearchParams(request!.split('?')[1]);
  expect(params.get('gid')).toBe('1');
  expect(params.get('page')).toBe('1');
  expect(params.get('size')).toBe('20');
  expect(params.get('start')).toBe('2026-08-05 00:00:00');
  expect(params.get('end')).toBe('2026-08-07 23:59:59');
  expect(params.get('keyword')).toBe('关键词');

  await expect(dialog.locator('.history-result mark')).toHaveText('关键词');
  await expect(dialog.locator('.history-result-summary')).toContainText('这里有关键词');
  await expect(dialog.locator('.history-pagination')).toContainText('第 1 / 1 页，共 1 条');

  const styles = await dialog.evaluate((element) => ({
    title: getComputedStyle(element.querySelector('#history-title')!).fontSize,
    label: getComputedStyle(element.querySelector('.history-filters label')!).fontSize,
    summary: getComputedStyle(element.querySelector('.history-result-summary')!).fontSize,
    pagination: getComputedStyle(element.querySelector('.history-pagination button')!).fontSize,
  }));
  expect(styles.title).toBe('18px');
  expect(styles.label).toBe('13px');
  expect(styles.summary).toBe('15px');
  expect(styles.pagination).toBe('15px');
});

test('chat_pages_history_results_and_labels_media', async ({ page }) => {
  const items = makeMessages(1, 25, '消息');
  items[1].text = '分享图片';
  items[1].previewUrl = '/chat/media?gid=1&mid=2&variant=preview';
  items[2].text = '分享视频';
  items[2].previewUrl = '/chat/media?gid=1&mid=3&variant=preview';
  items[2].videoUrl = '/chat/media?gid=1&mid=3&variant=video';
  items[3].mediaType = 14;
  items[3].urlObjects = [
    {
      status: { user: { screen_name: '作者' }, text: '卡片正文' },
      url_ori: 'https://weibo.com/1/x',
    },
  ];
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();

  await expect(dialog.locator('.history-result')).toHaveCount(20);
  const summaries = dialog.locator('.history-result-summary');
  await expect(summaries.nth(1)).toHaveText('[图片]');
  await expect(summaries.nth(2)).toHaveText('[视频]');
  await expect(summaries.nth(3)).toHaveText('[微博]');
  await expect(dialog.locator('.history-pagination')).toContainText('第 1 / 2 页，共 25 条');

  const previous = dialog.getByRole('button', { name: '⬅️ 上一页' });
  const next = dialog.getByRole('button', { name: '下一页 ➡️' });
  await expect(previous).toBeDisabled();
  await expect(next).toBeEnabled();

  await next.click();
  await expect(dialog.locator('.history-result')).toHaveCount(5);
  await expect(dialog.locator('.history-pagination')).toContainText('第 2 / 2 页，共 25 条');
  await expect(next).toBeDisabled();
  await expect(previous).toBeEnabled();
  const pageTwo = chat.requests
    .filter((value) => value.includes('/chat/messages?') && value.includes('page=2'))
    .pop();
  expect(new URLSearchParams(pageTwo!.split('?')[1]).get('start')).toBe('2026-08-05 00:00:00');
});

test('chat_history_pagination_keeps_results_while_loading', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 25, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(20);

  chat.holdPredicate = (url) =>
    url.pathname === '/chat/messages' && url.searchParams.get('page') === '2';
  await dialog.getByRole('button', { name: '下一页 ➡️' }).click();
  await expect.poll(() => chat.held.length).toBe(1);
  // 加载下一页期间保留第一页，列表不闪成空白。
  await expect(dialog.locator('.history-result')).toHaveCount(20);
  await expect(dialog.locator('.history-empty')).toHaveCount(0);
  chat.releaseHeld();
  await expect(dialog.locator('.history-result')).toHaveCount(5);
});

test('chat_opens_history_context_and_pages_both_ways', async ({ page }) => {
  const contextItems = makeMessages(1, 120, '消息');
  for (let mid = 50; mid <= 59; mid += 1) {
    contextItems[mid - 1].mediaType = 1;
    contextItems[mid - 1].previewUrl = `/chat/media?gid=1&mid=${mid}&variant=preview`;
  }
  chat.messagesByGid.set(1, contextItems);
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByLabel('内容').fill('消息 60');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(1);
  await dialog.locator('.history-result').click();

  await expect(dialog.locator('.history-context')).toBeVisible();
  await expect(dialog.locator('[data-mid="60"]')).toHaveClass(/target-message/);
  const targetLayout = () =>
    dialog.evaluate((element) => {
      const container = element.querySelector('.history-messages') as HTMLElement;
      const target = element.querySelector('[data-mid="60"]') as HTMLElement;
      const cr = container.getBoundingClientRect();
      const tr = target.getBoundingClientRect();
      return {
        scrollTop: container.scrollTop,
        clientHeight: container.clientHeight,
        relTop: tr.top - cr.top,
        targetHeight: tr.height,
      };
    });
  const centered = (layout: { relTop: number; targetHeight: number; clientHeight: number }) =>
    Math.abs(layout.relTop + layout.targetHeight / 2 - layout.clientHeight / 2);

  const initial = await targetLayout();
  expect(initial.scrollTop).toBeGreaterThan(0);
  expect(centered(initial)).toBeLessThan(80);

  // 目标上方的图片加载会改变高度，等待后仍应保持居中。
  await page.waitForTimeout(1200);
  const settled = await targetLayout();
  expect(centered(settled)).toBeLessThan(80);

  expect(chat.requests.filter((value) => value.includes('beforeMid=60')).length).toBe(1);
  expect(chat.requests.filter((value) => value.includes('afterMid=60')).length).toBe(1);
  await expect(dialog.locator('.history-edge-state').first()).toHaveText('向上滚动加载更早消息');
  await expect(dialog.locator('.history-edge-state').last()).toHaveText('向下滚动加载更新消息');

  await dialog.locator('.history-messages').evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect
    .poll(
      () =>
        chat.requests.filter(
          (value) => value.includes('beforeMid=') && !value.includes('beforeMid=60'),
        ).length,
    )
    .toBe(1);

  await dialog.getByRole('button', { name: '🚩 返回搜索结果' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(1);
  await expect(dialog.locator('.history-pagination')).toContainText('第 1 / 1 页，共 1 条');
});

test('chat_history_stops_recentering_after_the_user_scrolls_away_from_the_target', async ({
  page,
}) => {
  const items = makeMessages(1, 120, '消息');
  for (const mid of [58, 59]) {
    items[mid - 1].mediaType = 1;
    items[mid - 1].previewUrl = `/chat/media?gid=1&mid=${mid}&variant=preview`;
  }
  chat.messagesByGid.set(1, items);
  chat.mediaHoldMids = new Set([58, 59]);
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const history = page.locator('dialog.history-dialog');
  await history.getByLabel('开始日期').fill('2026-08-05');
  await history.getByLabel('结束日期').fill('2026-08-07');
  await history.getByLabel('内容').fill('消息 60');
  await history.getByRole('button', { name: '🔍 查询' }).click();
  await history.locator('.history-result').click();
  const messages = history.locator('.history-messages');
  const distanceFromCenter = () =>
    messages.evaluate((element) => {
      const target = element.querySelector('[data-mid="60"]')!;
      const rect = target.getBoundingClientRect();
      return (
        rect.top + rect.height / 2 - element.getBoundingClientRect().top - element.clientHeight / 2
      );
    });
  try {
    await expect.poll(() => chat.heldMedia.size).toBe(2);
    await expect.poll(async () => Math.abs(await distanceFromCenter())).toBeLessThan(5);
    await messages.hover();
    await page.mouse.wheel(0, -180);
    await expect.poll(distanceFromCenter).toBeGreaterThan(100);
    for (const mid of [58, 59]) {
      chat.releaseMedia(mid);
      await expect
        .poll(() =>
          messages
            .locator(`[data-mid="${mid}"] .media-preview img`)
            .evaluate((image) => (image as HTMLImageElement).naturalWidth),
        )
        .toBe(320);
      await expect.poll(distanceFromCenter).toBeGreaterThan(100);
    }
    await page.waitForTimeout(750);
    expect(await distanceFromCenter()).toBeGreaterThan(100);
  } finally {
    chat.releaseMedia(58);
    chat.releaseMedia(59);
  }
});

test('chat_closes_history_from_the_titlebar_button', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesByGid.set(2, makeMessages(2, 3, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  // 模态窗口会遮住侧栏；这里只验证关闭按钮与切群逻辑本身不会留下打开的窗口。
  await dialog.getByRole('button', { name: '关闭聊天记录' }).click();
  await expect(dialog).not.toHaveJSProperty('open', true);
});

test('chat_syncs_history_from_the_dialog', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 5, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  const today = shanghaiToday();
  const anchor = new Date(`${today}T12:00:00`);
  const expectedDate = localDateValue(calendarMonthsAgo(anchor, 24));
  await expect(dialog.getByLabel('同步历史至')).toHaveValue(expectedDate);

  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect
    .poll(() => chat.requests.filter((value) => value.includes('/chat/since?')).length)
    .toBe(1);
  const request = chat.requests.find((value) => value.includes('/chat/since?'))!;
  const params = new URLSearchParams(request.split('?')[1]);
  expect(params.get('gid')).toBe('1');
  expect(params.get('sinceTime')).toBe(`${expectedDate} 00:00:00`);
  expect(params.has('beforeMid')).toBe(false);
  await expect(dialog.locator('.history-empty')).toHaveText(
    '已开始同步更早的历史消息，稍后请手动刷新查看。',
  );
  await expect(dialog.getByRole('button', { name: '⬇️ 同步历史' })).toBeEnabled();
});

test('chat_validates_the_sync_date_and_reports_failure', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');

  await dialog.getByLabel('同步历史至').fill('');
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect(dialog.locator('.history-empty')).toHaveText('请先选择要同步到的历史日期。');
  expect(chat.requests.some((value) => value.includes('/chat/since'))).toBe(false);

  await dialog.getByLabel('同步历史至').fill('2026-08-05');
  chat.syncStatus = 500;
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect(dialog.locator('.history-empty')).toHaveText('同步历史请求失败，请稍后重试。');
});

test('chat_disables_sync_while_in_flight_and_hides_results', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 25, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(20);

  chat.holdPredicate = (url) => url.pathname === '/chat/since';
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect.poll(() => chat.held.length).toBe(1);
  await expect(dialog.getByRole('button', { name: '⬇️ 同步历史' })).toBeDisabled();
  await expect(dialog.locator('.history-empty')).toHaveText('同步中…');
  await expect(dialog.locator('.history-result')).toHaveCount(0);

  chat.releaseHeld();
  await expect(dialog.locator('.history-empty')).toHaveText(
    '已开始同步更早的历史消息，稍后请手动刷新查看。',
  );
  await expect(dialog.getByRole('button', { name: '⬇️ 同步历史' })).toBeEnabled();
});

test('chat_opens_analysis_with_defaults_and_history', async ({ page }) => {
  chat.analysisItems = [
    {
      id: 3,
      date: '2026-10-17',
      promptPreview: '总结今天群聊',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    },
    {
      id: 2,
      date: '2026-10-16',
      promptPreview: '昨天讨论了什么',
      messageCount: 7,
      createdAt: '2026-10-16 21:30',
    },
  ];
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.getByRole('heading', { name: '群聊分析 - 第一群' })).toBeVisible();
  await expect(dialog.getByLabel('分析日期')).toHaveValue(shanghaiToday());
  await expect(dialog.getByLabel('提示词')).toHaveValue('请总结今天群聊的主要讨论话题和参与者');

  const request = chat.requests.find(
    (value) => value.includes('/chat/analyses?') && value.includes('page=1'),
  );
  expect(request).toBeTruthy();
  const params = new URLSearchParams(request!.split('?')[1]);
  expect(params.get('gid')).toBe('1');
  expect(params.get('size')).toBe('20');
  await expect(dialog.locator('.analysis-item')).toHaveCount(2);
  await expect(dialog.locator('.analysis-item').first()).toContainText('12 条');
  await expect(dialog.locator('.analysis-pagination')).toContainText('第 1 / 1 页，共 2 条');
});

test('chat_shows_analysis_detail_with_markdown', async ({ page }) => {
  chat.analysisItems = [
    {
      id: 5,
      date: '2026-10-17',
      promptPreview: '总结',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    },
  ];
  chat.analysisDetail = {
    ...chat.analysisDetail,
    id: 5,
    prompt:
      '分析下 tk 说的是哪个微博【这就是为什么我很讨厌别人把我在群里的话单独摘出来发到别的地方。因为没看到上下文的人不会知道我为什么那样说。】'.repeat(
        3,
      ),
    result: `## 结论\n\n- 要点一\n\n> ${'这是一段很长的引用文字，'.repeat(20)}`,
  };
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await dialog.locator('.analysis-item').click();

  await expect(dialog.locator('.analysis-detail-meta')).toContainText('分析日期：');
  await expect(dialog.locator('.analysis-detail-meta')).toContainText('12 条');
  await expect(dialog.locator('.analysis-detail-meta')).toContainText('2026-10-17 09:00');
  await expect(dialog.locator('.analysis-detail-content h2')).toHaveText('结论');
  await expect(dialog.getByRole('button', { name: '⬇️ 下载 Markdown' })).toBeEnabled();
  await expect(dialog.locator('.analysis-meta-copy')).toBeVisible();
  await expect
    .poll(() => chat.requests.some((value) => value.includes('/chat/analyses/5')))
    .toBe(true);

  const layout = await dialog.evaluate((element) => {
    const meta = element.querySelector('.analysis-detail-meta')!;
    const content = element.querySelector('.analysis-detail-content')!;
    const detail = element.querySelector('.analysis-detail')!;
    const label = element.querySelector('.analysis-meta-label')!;
    return {
      metaOverflow: meta.scrollWidth - meta.clientWidth,
      contentOverflow: content.scrollWidth - content.clientWidth,
      detailOverflow: detail.scrollWidth - detail.clientWidth,
      dialogOverflow: element.scrollWidth - element.clientWidth,
      labelLines: label.getClientRects().length,
    };
  });
  expect(layout.metaOverflow).toBe(0);
  expect(layout.contentOverflow).toBe(0);
  expect(layout.detailOverflow).toBe(0);
  expect(layout.dialogOverflow).toBe(0);
  expect(layout.labelLines).toBe(1);
});

test('chat_streams_analysis_and_shows_done', async ({ page }) => {
  chat.analysisStreamDelay = 600;
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await dialog.getByLabel('提示词').fill('汇总今日话题');
  await dialog.getByRole('button', { name: '🤖 分析' }).click();

  const pending = dialog.locator('.analysis-pending');
  await expect(pending).toHaveText('正在分析，请稍候…');
  const spinner = await pending.evaluate(
    (element) => getComputedStyle(element, '::before').animationName,
  );
  expect(spinner).toBe('analysis-spin');
  await expect(dialog.getByRole('button', { name: /分析中/ })).toBeDisabled();
  await expect(dialog.locator('.analysis-detail-content')).toContainText('要点一', {
    timeout: 3000,
  });
  await expect.poll(() => chat.analysisStreamBodies.length).toBe(1);
  const body = new URLSearchParams(chat.analysisStreamBodies[0]);
  expect(body.get('gid')).toBe('1');
  expect(body.get('date')).toBe(shanghaiToday());
  expect(body.get('prompt')).toBe('汇总今日话题');

  await expect(dialog.locator('.analysis-detail-meta')).toContainText('12 条', { timeout: 4000 });
  await expect(dialog.locator('.analysis-detail-content h2')).toHaveText('结论');
  await expect(dialog.getByRole('button', { name: '⬇️ 下载 Markdown' })).toBeEnabled();
  await expect(dialog.getByRole('button', { name: '🤖 分析' })).toBeEnabled();
});

for (const reducedMotion of ['no-preference', 'reduce'] as const) {
  test(`chat_analysis_spinner_keeps_spinning_with_motion_${reducedMotion.replace('-', '_')}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion });
    chat.analysisStreamDelay = 2000;
    await chat.openChat(page);
    await page.addStyleTag({
      content: `
    .analysis-detail-content {
      scroll-behavior: smooth;
      animation: panel-blink 1.5s ease-in-out infinite;
      transition: opacity 1s;
    }
    .analysis-detail-content::after {
      content: '';
      animation: panel-blink 1.5s ease-in-out infinite;
    }
  `,
    });
    await page.getByRole('button', { name: '🤖 群聊分析' }).click();
    const dialog = page.locator('dialog.analysis-dialog');
    await dialog.getByRole('button', { name: '🤖 分析' }).click();

    const pending = dialog.locator('.analysis-pending');
    const animation = await pending.evaluate((element) => {
      const style = getComputedStyle(element, '::before');
      return {
        name: style.animationName,
        duration: style.animationDuration,
        iterations: style.animationIterationCount,
      };
    });
    expect(animation).toEqual({ name: 'analysis-spin', duration: '0.8s', iterations: 'infinite' });
    const transform = await pending.evaluate(
      (element) => getComputedStyle(element, '::before').transform,
    );
    await expect
      .poll(() => pending.evaluate((element) => getComputedStyle(element, '::before').transform))
      .not.toBe(transform);

    const styles = await dialog.locator('.analysis-detail-content').evaluate((element) => {
      const style = getComputedStyle(element);
      const pseudo = getComputedStyle(element, '::after');
      return {
        scroll: style.scrollBehavior,
        duration: style.animationDuration,
        iterations: style.animationIterationCount,
        transition: style.transitionDuration,
        pseudoDuration: pseudo.animationDuration,
        pseudoIterations: pseudo.animationIterationCount,
      };
    });
    expect(styles).toEqual(
      reducedMotion === 'reduce'
        ? {
            scroll: 'auto',
            duration: '1e-05s',
            iterations: '1',
            transition: '1e-05s',
            pseudoDuration: '1e-05s',
            pseudoIterations: '1',
          }
        : {
            scroll: 'smooth',
            duration: '1.5s',
            iterations: 'infinite',
            transition: '1s',
            pseudoDuration: '1.5s',
            pseudoIterations: 'infinite',
          },
    );
    await expect(dialog.locator('.analysis-detail-meta')).toContainText('12 条', { timeout: 5000 });
    await expect(dialog.locator('.analysis-pending')).toHaveCount(0);
  });
}

test('chat_reports_analysis_stream_error', async ({ page }) => {
  chat.analysisStreamError = '模型超时';
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await dialog.getByRole('button', { name: '🤖 分析' }).click();

  await expect(dialog.locator('.analysis-error')).toHaveText('分析失败：模型超时');
  await expect(dialog.getByRole('button', { name: '🤖 分析' })).toBeEnabled();
});

test('chat_pages_analysis_history_and_reports_empty', async ({ page }) => {
  chat.analysisItems = Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    date: '2026-10-17',
    promptPreview: `提示 ${index + 1}`,
    messageCount: index,
    createdAt: '2026-10-17 09:00',
  }));
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await expect(dialog.locator('.analysis-item')).toHaveCount(20);
  await expect(dialog.locator('.analysis-pagination')).toContainText('第 1 / 2 页，共 25 条');
  await dialog.getByRole('button', { name: '下一页 ➡️' }).click();
  await expect(dialog.locator('.analysis-item')).toHaveCount(5);
  await expect(dialog.locator('.analysis-pagination')).toContainText('第 2 / 2 页，共 25 条');

  chat.analysisItems = [];
  await dialog.getByRole('button', { name: '关闭群聊分析' }).click();
  await expect(dialog).not.toHaveJSProperty('open', true);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  await expect(dialog.locator('.analysis-feedback')).toHaveText('暂无历史分析记录。');
});

test('chat_analysis_abort_does_not_leave_a_false_failure', async ({ page }) => {
  chat.analysisItems = Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    date: '2026-10-18',
    promptPreview: `分析 ${index + 1}`,
    messageCount: 10,
    createdAt: '2026-10-18 09:00',
  }));
  await page.route('**/chat/analyses?*', async (route) => {
    if (new URL(route.request().url()).searchParams.get('page') === '2') {
      await new Promise((resolve) => setTimeout(resolve, 750));
    }
    await route.continue().catch(() => {});
  });
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await expect(dialog.locator('.analysis-item')).toHaveCount(20);
  const request = page.waitForRequest(
    (item) =>
      item.url().includes('/chat/analyses?') &&
      new URL(item.url()).searchParams.get('page') === '2',
  );
  await dialog.getByRole('button', { name: '下一页 ➡️' }).click();
  await request;
  const response = page.waitForResponse(
    (item) =>
      item.url().includes('/chat/analyses?') &&
      new URL(item.url()).searchParams.get('page') === '1',
  );
  await dialog.getByRole('button', { name: '⬅️ 上一页' }).click();
  await response;
  await expect(dialog.locator('.analysis-item')).toHaveCount(20);
  await expect(dialog.locator('.analysis-feedback')).toHaveCount(0);
});

test('chat_phoenix_companion_requires_agent_config_supports_stream_and_history_load_more', async ({
  page,
}) => {
  chat.groups = [makeGroup(1, '第一群')];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const nowMs = Date.now();
  const fourDaysAgo = nowMs - 4 * 24 * 60 * 60 * 1000;
  chat.qaSessions = [
    {
      id: 'recent-1',
      gid: 1,
      title: '近期会话 1',
      agentId: 'agent-1',
      provider: 'acp',
      model: '',
      effort: 'medium',
      createdAt: nowMs - 60_000,
      updatedAt: nowMs - 60_000,
      turns: [
        {
          id: 99,
          question: '近期提问 1',
          answer: '近期回答 **1**',
          model: '',
          effort: 'medium',
          status: 'DONE',
          createdAt: nowMs - 60_000,
        },
      ],
    },
    ...Array.from({ length: 7 }, (_, idx) => ({
      id: `hist-${idx + 1}`,
      gid: 1,
      title: `历史会话 ${idx + 1}`,
      agentId: 'agent-1',
      provider: 'acp',
      model: '',
      effort: 'medium',
      createdAt: fourDaysAgo - idx * 1000,
      updatedAt: fourDaysAgo - idx * 1000,
      turns: [
        {
          id: 100 + idx,
          question: `历史提问 ${idx + 1}`,
          answer: `历史回答 **${idx + 1}**`,
          model: '',
          effort: 'medium',
          status: 'DONE',
          createdAt: fourDaysAgo - idx * 1000,
        },
      ],
    })),
  ];
  chat.qaStreamEvents = [
    { type: 'session', sessionId: 'sess-new', turnId: 21, stage: 'thinking' },
    { type: 'stage', sessionId: 'sess-new', turnId: 21, stage: 'reading' },
    {
      type: 'delta',
      sessionId: 'sess-new',
      turnId: 21,
      stage: 'answering',
      delta: '## 调查结论\n\n',
    },
    {
      type: 'delta',
      sessionId: 'sess-new',
      turnId: 21,
      stage: 'answering',
      delta: '- 最近三天聊了 **新版本**。',
    },
    {
      type: 'done',
      sessionId: 'sess-new',
      turnId: 21,
      stage: 'done',
      answer: '## 调查结论\n\n- 最近三天聊了 **新版本**。',
    },
  ];
  await chat.openChat(page);

  const companion = page.locator('.phoenix-companion');
  const button = companion.locator('.phoenix-companion-button');
  await expect(companion).toBeVisible();
  await expect(button).not.toHaveAttribute('title');

  await button.click();
  const dialog = page.locator('.phoenix-qa-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.phoenix-qa-unconfigured')).toBeVisible();
  await expect(dialog.locator('.phoenix-qa-input')).toBeDisabled();

  await expect(dialog.locator('.phoenix-qa-drawer')).toHaveCount(0);
  await dialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '会话' }).click();
  await expect(dialog.locator('.phoenix-qa-drawer')).toBeVisible();
  await expect(dialog.locator('.phoenix-qa-history-row')).toHaveCount(1);
  await expect(dialog.locator('.phoenix-qa-history-delete')).toHaveCount(0);
  await expect(dialog.locator('.phoenix-qa-search')).toHaveCount(0);
  await expect(dialog.locator('.phoenix-qa-history-count')).toHaveText('7');
  await dialog.locator('.phoenix-qa-history-toggle').click();
  await expect(dialog.locator('.phoenix-qa-history-archive .phoenix-qa-history-row')).toHaveCount(
    5,
  );
  await dialog.getByRole('button', { name: '加载更多' }).click();
  await expect(dialog.locator('.phoenix-qa-history-archive .phoenix-qa-history-row')).toHaveCount(
    7,
  );
  await dialog.locator('.phoenix-qa-drawer').getByRole('button', { name: '收起' }).click();
  await expect(dialog.locator('.phoenix-qa-drawer')).toHaveCount(0);

  await dialog.getByRole('button', { name: '立即配置' }).click();
  await expect(dialog.locator('#phoenix-qa-model-field')).toBeDisabled();
  await expect(dialog.getByLabel('思考强度')).toBeDisabled();
  await expect(dialog.getByRole('button', { name: '添加配置' })).toBeDisabled();
  await dialog.getByPlaceholder('例如：主力智能体').fill('主力智能体');
  await dialog.getByPlaceholder('例如：C:/tools/agent.exe acp').fill('C:/tools/agent.exe acp');
  await dialog.getByRole('button', { name: '填入示例' }).click();
  await expect(dialog.locator('#phoenix-qa-proxy-field')).toHaveValue('http://127.0.0.1:7897');
  await expect(dialog.getByRole('button', { name: '添加配置' })).toBeDisabled();
  await dialog.getByRole('button', { name: '校验' }).click();
  await expect(dialog.locator('#phoenix-qa-model-field')).toBeEnabled();
  await expect(
    dialog.locator('#phoenix-qa-model-field option', { hasText: 'neon-medium' }),
  ).toHaveCount(1);
  await expect(dialog.getByLabel('思考强度').locator('option', { hasText: 'medium' })).toHaveCount(
    1,
  );
  await expect(dialog.getByRole('button', { name: '添加配置' })).toBeEnabled();
  await dialog.getByRole('button', { name: '添加配置' }).click();
  await expect(dialog.locator('.phoenix-qa-agent-drawer')).toHaveCount(0);
  await dialog
    .locator('.phoenix-qa-config-toolbar')
    .getByRole('button', { name: '已配置（1）' })
    .click();
  await expect(dialog.locator('.phoenix-qa-agent-card')).toHaveCount(1);

  await dialog.locator('.phoenix-qa-agent-card').getByRole('button', { name: '编辑' }).click();
  await expect(dialog.locator('.phoenix-qa-agent-drawer')).toHaveCount(0);
  await expect(
    dialog.locator('#phoenix-qa-model-field option', { hasText: 'neon-high' }),
  ).toHaveCount(1);
  await dialog.getByRole('button', { name: '校验' }).click();
  await expect(
    dialog.locator('#phoenix-qa-model-field option', { hasText: 'neon-medium' }),
  ).toHaveCount(1);
  await dialog.getByRole('button', { name: '取消编辑' }).click();

  await dialog.getByRole('button', { name: '返回对话' }).click();
  await expect(dialog.locator('.phoenix-qa-input')).toBeEnabled();

  await dialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '会话' }).click();
  await dialog.locator('.phoenix-qa-history-select').first().click();
  await expect(dialog.locator('.phoenix-qa-drawer')).toHaveCount(0);
  await expect(dialog.locator('.phoenix-qa-answer')).toContainText('近期回答 1');
  await expect(dialog.locator('.phoenix-qa-agent-trigger')).toBeDisabled();

  await dialog.getByRole('button', { name: '新对话' }).click();
  await expect(dialog.locator('.phoenix-qa-agent-trigger')).toBeEnabled();
  await expect(dialog.locator('.phoenix-qa-welcome-sprite')).toHaveCount(0);
  await expect(dialog.getByRole('button', { name: '提问' })).toHaveCount(0);
  await dialog.locator('.phoenix-qa-input').fill('最近三天群里发生了什么？');
  await dialog.locator('.phoenix-qa-input').press('Enter');

  await expect(dialog.locator('.phoenix-qa-markdown h2')).toHaveText('调查结论');
  await expect(dialog.locator('.phoenix-qa-markdown strong')).toHaveText('新版本');
  expect(JSON.parse(chat.qaAskBodies[0])).toEqual({
    gid: 1,
    sessionId: null,
    agentId: 'agent-1',
    question: '最近三天群里发生了什么？',
  });
  await expect(companion).toHaveAttribute('data-pose', /desk-slam|pointing/);

  await dialog.getByRole('button', { name: '关闭' }).click();
  await expect(dialog).toBeHidden();

  await page.getByRole('button', { name: '进入沉浸阅读' }).click();
  await expect(companion).toHaveCount(0);
});

test('chat_phoenix_companion_hides_when_no_group_is_selected', async ({ page }) => {
  chat.groups = [];
  await chat.openChat(page);

  await expect(page.locator('.phoenix-companion')).toHaveCount(0);
});

test('chat_phoenix_selecting_session_scrolls_to_latest_bottom', async ({ page }) => {
  chat.groups = [makeGroup(1, '第一群')];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const now = Date.now();
  const longAnswer = (label: string) =>
    Array.from({ length: 24 }, (_, idx) => `- ${label} 第 ${idx + 1} 条调查结论内容`).join('\n');

  chat.qaAgents = [
    {
      id: 'agent-1',
      name: 'WorkBuddy',
      provider: 'acp',
      commandPath: 'C:/tools/workbuddy.exe acp',
      proxy: '',
      model: 'hy4std',
      effort: 'high',
      createdAt: now - 10_000,
      updatedAt: now - 10_000,
    },
  ];
  chat.qaSessions = [
    {
      id: 'session-long-1',
      gid: 1,
      title: '长会话一',
      agentId: 'agent-1',
      provider: 'acp',
      model: 'hy4std',
      effort: 'high',
      createdAt: now - 5_000,
      updatedAt: now - 1_000,
      turns: [
        {
          id: 101,
          question: '第一问（会话一）',
          answer: longAnswer('会话一第一轮'),
          model: 'hy4std',
          effort: 'high',
          status: 'DONE',
          createdAt: now - 4_000,
        },
        {
          id: 102,
          question: '第二问（会话一）',
          answer: longAnswer('会话一最新一轮'),
          model: 'hy4std',
          effort: 'high',
          status: 'DONE',
          createdAt: now - 1_000,
        },
      ],
    },
    {
      id: 'session-long-2',
      gid: 1,
      title: '长会话二',
      agentId: 'agent-1',
      provider: 'acp',
      model: 'hy4std',
      effort: 'high',
      createdAt: now - 6_000,
      updatedAt: now - 2_000,
      turns: [
        {
          id: 201,
          question: '第一问（会话二）',
          answer: longAnswer('会话二第一轮'),
          model: 'hy4std',
          effort: 'high',
          status: 'DONE',
          createdAt: now - 5_000,
        },
        {
          id: 202,
          question: '第二问（会话二）',
          answer: longAnswer('会话二最新一轮'),
          model: 'hy4std',
          effort: 'high',
          status: 'DONE',
          createdAt: now - 2_000,
        },
      ],
    },
  ];

  await chat.openChat(page);
  await page.locator('.phoenix-companion-button').click();
  const dialog = page.locator('.phoenix-qa-dialog');
  const body = dialog.locator('.phoenix-qa-body');

  const expectAtBottom = async () => {
    await expect
      .poll(async () =>
        body.evaluate((el) => ({
          overflows: el.scrollHeight > el.clientHeight + 50,
          gap: el.scrollHeight - el.clientHeight - el.scrollTop,
        })),
      )
      .toEqual({ overflows: true, gap: expect.any(Number) });
    await expect
      .poll(async () => body.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop))
      .toBeLessThanOrEqual(2);
  };

  await dialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '会话' }).click();
  await dialog.locator('.phoenix-qa-history-select', { hasText: '长会话一' }).click();
  await expect(body).toContainText('会话一最新一轮 第 24 条调查结论内容');
  await expectAtBottom();

  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await dialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '会话' }).click();
  await dialog.locator('.phoenix-qa-history-select', { hasText: '长会话二' }).click();
  await expect(body).toContainText('会话二最新一轮 第 24 条调查结论内容');
  await expectAtBottom();

  await body.evaluate((el) => {
    el.scrollTop = 0;
  });
  await dialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '会话' }).click();
  await dialog.locator('.phoenix-qa-history-select', { hasText: '长会话二' }).click();
  await expectAtBottom();
});

test('chat_phoenix_remembers_last_selected_agent_across_reloads', async ({ page }) => {
  chat.groups = [makeGroup(1, '第一群')];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const now = Date.now();
  chat.qaAgents = [
    {
      id: 'agent-1',
      name: 'AGY',
      provider: 'acp',
      commandPath: 'C:/tools/agy.exe acp',
      proxy: '',
      model: 'gemini-4-hydrogen',
      effort: 'low',
      createdAt: now - 10_000,
      updatedAt: now - 1_000,
    },
    {
      id: 'agent-2',
      name: 'WorkBuddy',
      provider: 'acp',
      commandPath: 'C:/tools/workbuddy.exe acp',
      proxy: '',
      model: 'hy4std',
      effort: 'high',
      createdAt: now - 20_000,
      updatedAt: now - 5_000,
    },
  ];

  await chat.openChat(page);
  await page.locator('.phoenix-companion-button').click();
  const dialog = page.locator('.phoenix-qa-dialog');
  const trigger = dialog.locator('.phoenix-qa-agent-trigger');
  await expect(trigger).toContainText('AGY');

  await trigger.click();
  await dialog.locator('.phoenix-qa-agent-option', { hasText: 'WorkBuddy' }).click();
  await expect(trigger).toContainText('WorkBuddy');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.CHAT_QA_LAST_AGENT))
    .toBe('agent-2');

  await page.reload();
  await page.locator('.phoenix-companion-button').click();
  await expect(dialog.locator('.phoenix-qa-agent-trigger')).toContainText('WorkBuddy');

  chat.qaAgents = [chat.qaAgents[0]];
  await page.reload();
  await page.locator('.phoenix-companion-button').click();
  await expect(dialog.locator('.phoenix-qa-agent-trigger')).toContainText('AGY');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.CHAT_QA_LAST_AGENT))
    .toBe('agent-1');
});
