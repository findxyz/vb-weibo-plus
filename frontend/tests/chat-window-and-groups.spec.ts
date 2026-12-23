import { expect, test } from '@playwright/test';
import { trimMessageCache } from '../src/chat/message-cache';
import {
  setupChatHarness,
  atBottom,
  makeGroup,
  makeMessages,
  messageTime,
} from './helpers/chat-harness';

const chat = setupChatHarness();

test('formal_chat_entry_refreshes_and_retires_the_preview_document', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '正式消息'));
  const response = await page.goto(`${chat.baseUrl}chat/index.html`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: '微博群聊 - 第一群' })).toBeVisible();
  await expect(page.locator('.messages')).toContainText('正式消息 3');
  await page.reload();
  await expect(page.locator('.messages')).toContainText('正式消息 3');
  expect((await page.request.get(`${chat.baseUrl}preview/chat/index.html`)).status()).toBe(404);
});

test('chat_selects_the_saved_group_and_lands_on_the_newest_messages', async ({
  page,
}, testInfo) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '群一'));
  chat.messagesByGid.set(2, makeMessages(2, 60, '群二'));
  await chat.openChat(page, 2);

  await expect(page.getByRole('heading', { name: '微博群聊 - 第二群' })).toBeVisible();
  await expect(page.locator('.group-row.active .group-name')).toHaveText('第二群');
  await expect(page.locator('.message')).toHaveCount(50);
  await expect(page.locator('.message').last()).toContainText('群二 60');
  await expect.poll(() => atBottom(page)).toBe(true);
  const polled = chat.requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(polled.slice(0, 2)).toEqual([
    'GET /chat/groups',
    'GET /chat/messages/cursor?gid=2&size=50',
  ]);

  await page.waitForTimeout(2500);
  const afterPoll = chat.requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(
    afterPoll
      .slice(2)
      .every(
        (value) =>
          value === 'GET /chat/groups' || value === 'GET /chat/messages/cursor?gid=2&size=50',
      ),
  ).toBe(true);
  expect(afterPoll.length).toBeGreaterThanOrEqual(3);

  await page.reload();
  await expect(page.locator('.message').last()).toContainText('群二 60');
  await expect.poll(() => atBottom(page)).toBe(true);
  await page.screenshot({ path: testInfo.outputPath('chat.png') });
});

test('chat_bounds_the_rendered_window_and_jumps_across_unloaded_messages', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 800, '消息'));
  await chat.openChat(page);

  await expect(page.locator('.message')).toHaveCount(50);
  await expect(page.locator('.message').last()).toHaveAttribute('data-mid', '800');

  // 连续向上翻页到 400 条，DOM 仍受 360 条窗口上限约束。
  for (let index = 1; index <= 7; index += 1) {
    await page.locator('.messages').evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() => chat.requests.filter((value) => value.includes('beforeMid=')).length)
      .toBe(index);
    await page.waitForTimeout(150);
  }
  await expect(page.locator('.message')).toHaveCount(360);
  await expect(page.locator('.message').first()).toHaveAttribute('data-mid', '401');

  // 跳到末尾再跳回顶部：跨越整段未渲染区间仍能定位到目标消息。
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = element.scrollHeight;
  });
  await expect(page.locator('[data-mid="800"]')).toBeInViewport();
  await expect(page.locator('.message')).toHaveCount(360);
  // 未渲染区间按实测高度回写占位：40 条已测消息的占位应小于按估算高度 112px 计的值。
  const topSpacer = await page
    .locator('.messages .list-spacer')
    .first()
    .evaluate((element) => Number.parseFloat((element as HTMLElement).style.height));
  expect(topSpacer).toBeGreaterThan(0);
  expect(topSpacer).toBeLessThan(40 * 112);
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.locator('[data-mid="401"]')).toBeInViewport();
});

test('chat_loads_earlier_messages_at_the_anchor_without_duplicate_requests', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 120, '消息'));
  chat.holdPredicate = (url) => url.searchParams.has('beforeMid');
  await chat.openChat(page);

  await expect(page.locator('.message').last()).toContainText('消息 120');
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => chat.held.length).toBe(1);
  const anchorTop = await page
    .locator('[data-mid="71"]')
    .evaluate((element) => element.getBoundingClientRect().top);

  const request = chat.held[0].url;
  expect(request.searchParams.get('gid')).toBe('1');
  expect(request.searchParams.get('size')).toBe('50');
  expect(request.searchParams.get('beforeMid')).toBe('71');
  expect(Number(request.searchParams.get('beforeCreatedAt'))).toBe(messageTime(71));

  await page.locator('.messages').evaluate((element) => element.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(200);
  expect(chat.held).toHaveLength(1);

  chat.releaseHeld();
  await expect
    .poll(async () => {
      const top = await page
        .locator('[data-mid="71"]')
        .evaluate((element) => element.getBoundingClientRect().top);
      return Math.abs(top - anchorTop);
    })
    .toBeLessThanOrEqual(1);
  await expect(page.locator('[data-mid="21"]')).toHaveCount(1);
});

test('chat_holds_the_true_bottom_while_images_load_and_stops_after_user_input', async ({
  page,
}) => {
  const items = makeMessages(1, 60, '消息');
  items[59].previewUrl = '/chat/media?gid=1&mid=60&variant=preview';
  items[49].previewUrl = '/chat/media?gid=1&mid=50&variant=preview';
  chat.messagesByGid.set(1, items);
  chat.mediaHoldMids = new Set([60, 50]);
  await chat.openChat(page);

  await expect(page.locator('[data-mid="60"] img')).toHaveCount(1);
  await expect.poll(() => chat.heldMedia.size).toBe(2);
  await expect.poll(() => atBottom(page)).toBe(true);

  chat.releaseMedia(60);
  await expect
    .poll(() =>
      page
        .locator('[data-mid="60"] img')
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(320);
  await expect.poll(() => atBottom(page)).toBe(true);

  await page.locator('.messages').hover();
  await page.mouse.wheel(0, -400);
  await page.waitForTimeout(120);
  const pausedAt = await page.locator('.messages').evaluate((element) => element.scrollTop);

  chat.releaseMedia(50);
  await expect
    .poll(() =>
      page
        .locator('[data-mid="50"] img')
        .evaluate((image) => (image as HTMLImageElement).naturalWidth),
    )
    .toBe(320);
  const after = await page.locator('.messages').evaluate((element) => element.scrollTop);
  // 收尾已结束：撑高不得把视口拽回底部（Chrome 的滚动锚定允许小幅补偿）。
  expect(after - pausedAt).toBeLessThan(200);
  await expect.poll(() => atBottom(page)).toBe(false);
});

test('chat_explains_an_empty_group_without_loading_earlier_pages', async ({ page }) => {
  chat.messagesByGid.set(1, []);
  await chat.openChat(page);

  await expect(page.locator('.message')).toHaveCount(0);
  await expect(page.locator('.messages').getByRole('status')).toHaveText('这个群还没有本地消息。');
  const polled = chat.requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(polled.slice(0, 2)).toEqual([
    'GET /chat/groups',
    'GET /chat/messages/cursor?gid=1&size=50',
  ]);
});

test('chat_explains_an_empty_group_list_without_requesting_messages', async ({ page }) => {
  chat.groups = [];
  await chat.openChat(page);

  await expect(page.getByRole('status')).toHaveText('暂无群聊数据');
  await expect(page.locator('.messages-state')).toHaveText('暂无群聊。');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '😊 表情' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /图片/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /视频/ })).toBeDisabled();
  const groupRequests = chat.requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(groupRequests.length).toBeGreaterThanOrEqual(1);
  expect(groupRequests.every((value) => value === 'GET /chat/groups')).toBe(true);
});

test('chat_filters_groups_locally_without_changing_the_conversation', async ({ page }) => {
  chat.groups = [
    makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '早上好' }),
    makeGroup(2, '第二群', { latestSenderName: '乙', latestMessage: '晚上好' }),
  ];
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);

  await expect(page.locator('.group-row .group-preview')).toHaveText(['甲：早上好', '乙：晚上好']);
  const search = page.getByPlaceholder('搜索群聊');
  await search.fill('第二');
  await expect(page.locator('.group-row').first()).toBeHidden();
  await expect(page.locator('.group-row').nth(1)).toBeVisible();
  await expect(page.locator('.message').last()).toContainText('消息 3');
  await expect(page.getByRole('heading', { name: '微博群聊 - 第一群' })).toBeVisible();

  await search.fill('晚上');
  await expect(page.locator('.group-row').nth(1)).toBeVisible();
  await expect(page.locator('.group-row').first()).toBeHidden();

  await search.fill('');
  await expect(page.locator('.group-row').first()).toBeVisible();
  await expect(page.locator('.group-row').nth(1)).toBeVisible();
});

test('chat_refreshes_group_metadata_without_losing_selection', async ({ page }) => {
  chat.groups = [
    makeGroup(1, '第一群', { latestSenderName: '成员A', latestMessage: '早上好', messageCount: 3 }),
    makeGroup(2, '第二群', { latestSenderName: '', latestMessage: '一条消息', messageCount: 2 }),
  ];
  chat.messagesByGid.set(1, makeMessages(1, 5, '消息'));
  await chat.openChat(page);

  await expect(page.locator('.group-row').first()).toContainText('成员A：早上好');
  await expect(page.locator('.group-size')).toContainText('+ 3 条消息');
  await expect(page.locator('.current-message-count')).toHaveText('3');
  await expect(page.locator('.current-message-count')).not.toHaveClass(/size-flash/);
  const before = await page.locator('.messages').evaluate((element) => element.scrollTop);

  chat.groups[0] = makeGroup(1, '第一群', {
    latestSenderName: '成员B',
    latestMessage: '新内容',
    messageCount: 7,
  });
  await expect(page.locator('.group-row').first()).toContainText('成员B：新内容', {
    timeout: 4000,
  });
  await expect(page.locator('.group-size')).toContainText('+ 7 条消息');
  await expect(page.locator('.current-message-count')).toHaveText('7');
  // 消息数变化时数字闪一次，与旧页 size-flash 一致。
  await expect(page.locator('.current-message-count')).toHaveClass(/size-flash/);
  await expect(page.locator('.group-row').first()).toHaveAttribute('aria-current', 'true');
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(before);
  await expect(page.locator('.message').last()).toContainText('消息 5');
});

test('chat_keeps_the_group_list_when_a_metadata_refresh_fails', async ({ page }) => {
  chat.groups = [makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '旧' })];
  chat.messagesByGid.set(1, makeMessages(1, 1, '消息'));
  await chat.openChat(page);
  await expect(page.locator('.group-row')).toHaveCount(1);

  chat.groupsStatus = 503;
  await page.waitForTimeout(1600);
  await expect(page.locator('.group-row')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);

  chat.groups[0] = makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '新' });
  chat.groupsStatus = 200;
  await expect(page.locator('.group-row')).toContainText('甲：新', { timeout: 4000 });
});

test('chat_switch_group_ignores_the_late_response_of_the_previous_group', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '旧群'));
  chat.messagesByGid.set(2, makeMessages(2, 3, '新群'));
  chat.holdPredicate = (url) => url.searchParams.get('gid') === '1';
  await chat.openChat(page);

  await expect(page.locator('.messages').getByRole('status')).toHaveText('正在加载消息……');
  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.message').last()).toContainText('新群 3');
  chat.releaseHeld();
  await page.waitForTimeout(200);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.messages')).not.toContainText('旧群');
  await expect(page.getByRole('heading', { name: '微博群聊 - 第二群' })).toBeVisible();
});

test('chat_switch_group_discards_the_previous_groups_earlier_page_and_image', async ({ page }) => {
  const previous = makeMessages(1, 60, '旧群');
  previous[59].previewUrl = '/chat/media?gid=1&mid=60&variant=preview';
  chat.messagesByGid.set(1, previous);
  chat.messagesByGid.set(2, makeMessages(2, 3, '新群'));
  chat.mediaHoldMids = new Set([60]);
  chat.holdPredicate = (url) =>
    url.searchParams.get('gid') === '1' && url.searchParams.has('beforeMid');
  await chat.openChat(page);

  await expect(page.locator('.message').last()).toContainText('旧群 60');
  await expect.poll(() => chat.heldMedia.size).toBe(1);
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => chat.held.length).toBe(1);

  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.message').last()).toContainText('新群 3');
  chat.releaseHeld();
  chat.releaseMedia(60);
  await page.waitForTimeout(200);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.messages')).not.toContainText('旧群');
});

test('chat_group_list_failure_shows_a_retry_entry', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.groupsStatus = 503;
  await chat.openChat(page);

  await expect(page.getByRole('alert')).toContainText('群聊列表加载失败，请稍后重试。');
  chat.groupsStatus = 200;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.group-row')).toHaveCount(2);
  await expect(page.locator('.message').last()).toContainText('消息 3');
});

test('chat_message_failure_retries_when_the_group_is_selected_again', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesStatus.set(1, 500);
  await chat.openChat(page);

  await expect(page.getByRole('alert')).toContainText('消息加载失败，点击左侧群聊重试。');
  chat.messagesStatus.set(1, 200);
  await page.locator('.group-row').first().click();
  await expect(page.locator('.message').last()).toContainText('消息 3');
});

test('chat_shell_keeps_the_blue_skeuomorphic_geometry_at_minimum_window', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await page.setViewportSize({ width: 900, height: 560 });
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  const metrics = await page.evaluate(() => {
    const titlebar = document.querySelector('.titlebar')!.getBoundingClientRect();
    const panel = document.querySelector('.groups-panel')!.getBoundingClientRect();
    const bubble = getComputedStyle(document.querySelector('.bubble')!);
    const messages = document.querySelector('.messages')!;
    const composer = getComputedStyle(document.querySelector('.composer textarea')!);
    const search = getComputedStyle(document.querySelector('.search-box input')!);
    const historyButton = document
      .querySelector('.composer-tools .history-open')!
      .getBoundingClientRect();
    const videoButton = document
      .querySelectorAll('.composer-tools button')[2]
      .getBoundingClientRect();
    const lastButton = document
      .querySelector('.composer-tools button:last-of-type')!
      .getBoundingClientRect();
    const tools = document.querySelector('.composer-tools')!.getBoundingClientRect();
    return {
      titlebarHeight: titlebar.height,
      panelWidth: panel.width,
      bubbleRadius: bubble.borderRadius,
      bubbleBorder: bubble.borderTopColor,
      bodyBackground: getComputedStyle(document.body).backgroundColor,
      overflowY: getComputedStyle(messages).overflowY,
      scrollWidth: document.documentElement.scrollWidth,
      composerFontFamily: composer.fontFamily,
      composerFontSize: composer.fontSize,
      searchFontFamily: search.fontFamily,
      historyGap: historyButton.left - videoButton.right,
      lastButtonOffsetRight: tools.right - lastButton.right,
    };
  });

  expect(metrics.titlebarHeight).toBe(38);
  expect(metrics.panelWidth).toBe(280);
  expect(metrics.bubbleRadius).toBe('4px');
  expect(metrics.bubbleBorder).toBe('rgb(167, 189, 205)');
  expect(metrics.bodyBackground).toBe('rgb(185, 216, 242)');
  expect(metrics.overflowY).toBe('auto');
  expect(metrics.scrollWidth).toBeLessThanOrEqual(900);
  // 输入框与搜索框沿用页面字体，不使用浏览器默认的等宽字体。
  expect(metrics.composerFontFamily).toContain('Tahoma');
  expect(metrics.composerFontSize).toBe('15px');
  expect(metrics.searchFontFamily).toContain('Tahoma');
  // 聊天记录与分析按钮靠右；聊天记录不再紧贴视频按钮，最右按钮与行右内边距一致。
  expect(metrics.historyGap).toBeGreaterThan(40);
  expect(metrics.lastButtonOffsetRight).toBeGreaterThanOrEqual(0);
  expect(metrics.lastButtonOffsetRight).toBeLessThanOrEqual(12);
});

test('chat_trims_message_and_height_caches_to_the_legacy_limit', () => {
  const items = makeMessages(1, 20001, '压力消息');
  const messages = new Map(items.map((item) => [item.mid, item]));
  const heights = new Map(items.map((item) => [item.mid, 96]));
  const retained = trimMessageCache(items, messages, heights);
  expect(retained).toHaveLength(18000);
  expect(retained[0].mid).toBe(2002);
  expect(retained[retained.length - 1].mid).toBe(20001);
  expect(messages.size).toBe(18000);
  expect(heights.size).toBe(18000);
  expect(messages.has(1)).toBe(false);
  expect(heights.has(1)).toBe(false);
});

test('chat_does_not_trim_before_exceeding_the_legacy_limit', () => {
  const items = makeMessages(1, 20000, '压力消息');
  const messages = new Map(items.map((item) => [item.mid, item]));
  const heights = new Map([[1, 96]]);
  expect(trimMessageCache(items, messages, heights)).toBe(items);
  expect(messages.size).toBe(20000);
  expect(heights.get(1)).toBe(96);
});

test('chat_backs_off_group_failures_and_resets_after_recovery', async ({ page }) => {
  await page.clock.install();
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await expect(page.locator('.messages')).toContainText('消息 3');
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 2000));
  const reads = () => chat.requests.filter((request) => request === 'GET /chat/groups').length;
  chat.groupsStatus = 500;
  const before = reads();
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 1);
  await page.waitForTimeout(50);
  await page.clock.runFor(1000);
  expect(reads()).toBe(before + 1);
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 2);
  await page.waitForTimeout(50);
  await page.clock.runFor(3000);
  expect(reads()).toBe(before + 2);
  chat.groupsStatus = 200;
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 3);
  await page.waitForTimeout(50);
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 4);
});

test('chat_disables_browser_autocomplete_on_all_inputs_and_forms', async ({ page }) => {
  chat.groups = [makeGroup(1, '第一群')];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await chat.openChat(page);
  await expect(page.locator('.message')).toHaveCount(2);

  const missingAutocomplete = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('form, input:not([type="file"]), textarea')]
        .filter((el) => el.getAttribute('autocomplete') !== 'off')
        .map((el) => `${el.tagName.toLowerCase()}#${el.id || el.className}`),
    );

  expect(await missingAutocomplete()).toEqual([]);

  await page.getByRole('button', { name: /聊天记录/ }).click();
  await expect(page.getByRole('dialog', { name: /聊天记录/ })).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
  await page.getByRole('button', { name: '关闭聊天记录' }).click();

  await page.getByRole('button', { name: /群聊分析/ }).click();
  await expect(page.getByRole('dialog', { name: /群聊分析/ })).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
  await page.getByRole('button', { name: '关闭群聊分析' }).click();

  await page.locator('.phoenix-companion-button').click();
  const qaDialog = page.locator('.phoenix-qa-dialog');
  await expect(qaDialog).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
  await qaDialog.locator('.phoenix-qa-topbar').getByRole('button', { name: '配置' }).click();
  await expect(qaDialog.locator('#phoenix-qa-command-field')).toBeVisible();
  expect(await missingAutocomplete()).toEqual([]);
});

test('chat_dialogs_close_on_backdrop_or_outside_click', async ({ page }) => {
  const items = makeMessages(1, 2, '弹窗测试消息');
  items[1].senderId = 1176117365;
  chat.messagesByGid.set(1, items);

  await chat.openChat(page);

  await page.locator('.history-open').click();
  const historyDialog = page.locator('dialog.history-dialog');
  await expect(historyDialog).toHaveJSProperty('open', true);
  const historyBox = (await historyDialog.boundingBox())!;
  await page.mouse.move(historyBox.x + 80, historyBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await expect(historyDialog).toHaveJSProperty('open', true);
  await page.mouse.click(5, 5);
  await expect(historyDialog).not.toHaveJSProperty('open', true);

  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const analysisDialog = page.locator('dialog.analysis-dialog');
  await expect(analysisDialog).toHaveJSProperty('open', true);
  const analysisBox = (await analysisDialog.boundingBox())!;
  await page.mouse.move(analysisBox.x + 80, analysisBox.y + 80);
  await page.mouse.down();
  await page.mouse.move(5, 5);
  await page.mouse.up();
  await expect(analysisDialog).toHaveJSProperty('open', true);
  await page.mouse.click(5, 5);
  await expect(analysisDialog).not.toHaveJSProperty('open', true);

  await page.locator('.phoenix-companion-button').click();
  const qaDialog = page.locator('.phoenix-qa-dialog');
  await expect(qaDialog).toBeVisible();
  await qaDialog.locator('.phoenix-qa-titlebar').click();
  await expect(qaDialog).toBeVisible();
  await page.locator('.titlebar').click();
  await expect(qaDialog).toHaveCount(0);

  const avatar = page.locator('[data-sender-id="1176117365"]').first();
  await avatar.hover();
  const dreamPopover = page.locator('.dream-popover');
  await expect(dreamPopover).toBeVisible({ timeout: 6000 });
  await page.locator('.titlebar').click();
  await expect(dreamPopover).toHaveCount(0);

  await page.mouse.move(5, 5);
  await avatar.hover();
  await expect(dreamPopover).toBeVisible({ timeout: 6000 });
  await dreamPopover.getByRole('button', { name: '🌀 进入盗梦空间' }).click();
  const dreamDialog = page.locator('dialog.dream-dialog');
  await expect(dreamDialog).toHaveJSProperty('open', true);
  await page.mouse.click(5, 5);
  await expect(dreamDialog).not.toHaveJSProperty('open', true);
});

test('chat_desktop_titlebar_uses_36px_height_and_bridges_window_controls', async ({ page }) => {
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
  chat.messagesByGid.set(1, makeMessages(1, 2, '桌面消息'));
  await chat.openChat(page);

  const app = page.locator('.app.desktop-window');
  await expect(app).toHaveAttribute('data-maximized', 'true');
  const titlebarBox = await page.locator('.titlebar').boundingBox();
  expect(titlebarBox?.height).toBe(36);

  const immersiveButton = page.locator('.window-control.immersive');
  const toggleLink = page.getByRole('link', { name: '切换到本地微博', exact: true });
  const minimizeButton = page.getByRole('button', { name: '最小化', exact: true });
  const restoreButton = page.getByRole('button', { name: '还原', exact: true });
  const closeButton = page.getByRole('button', { name: '关闭', exact: true });
  await expect(immersiveButton).toBeVisible();
  await expect(toggleLink).toBeVisible();
  await expect(minimizeButton).toBeVisible();
  await expect(restoreButton).toBeVisible();
  await expect(closeButton).toBeVisible();

  const immersiveBox = await immersiveButton.boundingBox();
  const toggleBox = await toggleLink.boundingBox();
  const minimizeBox = await minimizeButton.boundingBox();
  const restoreBox = await restoreButton.boundingBox();
  const closeBox = await closeButton.boundingBox();
  expect(
    titlebarBox && immersiveBox && toggleBox && minimizeBox && restoreBox && closeBox,
  ).toBeTruthy();
  if (titlebarBox && immersiveBox && toggleBox && minimizeBox && restoreBox && closeBox) {
    for (const box of [immersiveBox, toggleBox, minimizeBox, restoreBox, closeBox]) {
      expect(box.y).toBe(titlebarBox.y);
      expect(box.height).toBe(titlebarBox.height);
    }
    expect(toggleBox.x).toBe(immersiveBox.x + immersiveBox.width);
    expect(restoreBox.x).toBe(minimizeBox.x + minimizeBox.width);
    expect(closeBox.x).toBe(restoreBox.x + restoreBox.width);
    expect(closeBox.x + closeBox.width).toBe(titlebarBox.x + titlebarBox.width);
  }

  await minimizeButton.click();
  await restoreButton.click();
  await closeButton.click();

  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('desktop-window-state', { detail: { maximized: false } }));
  });
  await expect(app).not.toHaveAttribute('data-maximized', 'true');
  await expect(page.getByRole('button', { name: '最大化', exact: true })).toBeVisible();

  const calls = await page.evaluate(
    () => (window as unknown as { __desktopCalls: string[] }).__desktopCalls,
  );
  expect(calls).toContain('syncState');
  expect(calls).toContain('minimize');
  expect(calls).toContain('toggleMaximize');
  expect(calls).toContain('close');
  expect(calls.some((entry) => entry === 'title:微博群聊 - 第一群')).toBe(true);
});

test('chat_download_notice_reveals_file_in_desktop_mode', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 1, '消息'));
  await page.addInitScript(() => {
    const calls: string[] = [];
    (window as unknown as { __desktopReveals: string[] }).__desktopReveals = calls;
    (
      window as unknown as {
        __WEIBO_DESKTOP__: {
          maximized: boolean;
          drag: () => void;
          resizeNorth: () => void;
          minimize: () => void;
          toggleMaximize: () => void;
          close: () => void;
          setTitle: (title: string) => void;
          syncState: () => void;
          revealDownload: (path: string) => void;
        };
      }
    ).__WEIBO_DESKTOP__ = {
      maximized: true,
      drag() {},
      resizeNorth() {},
      minimize() {},
      toggleMaximize() {},
      close() {},
      setTitle() {},
      syncState() {},
      revealDownload(path: string) {
        calls.push(path);
      },
    };
  });
  await chat.openChat(page);

  const samplePath = 'C:\\Users\\demo\\Downloads\\2026-12-23-群聊分析.md';
  await page.evaluate((detail) => {
    window.dispatchEvent(new CustomEvent('desktop-download-complete', { detail }));
  }, samplePath);

  const notice = page.locator('.download-notice');
  await expect(notice).toBeVisible();
  await expect(notice.locator('.download-notice-name')).toHaveText('2026-12-23-群聊分析.md');
  await expect(notice.locator('.download-notice-dir')).toHaveText('C:\\Users\\demo\\Downloads');

  await notice.getByRole('button', { name: '定位文件' }).click();
  const reveals = await page.evaluate(
    () => (window as unknown as { __desktopReveals: string[] }).__desktopReveals,
  );
  expect(reveals).toEqual([samplePath]);
});
