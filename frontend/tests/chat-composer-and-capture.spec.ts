import { expect, test } from '@playwright/test';
import {
  setupChatHarness,
  MP4_BYTES,
  PNG_BYTES,
  makeGroup,
  makeMessages,
} from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_sends_text_on_enter_and_refreshes_immediately', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  chat.onSend = () => {
    const extra = makeMessages(1, 61, '消息')[60];
    extra.text = '你好';
    items.push(extra);
  };
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  const input = page.getByRole('textbox', { name: '输入消息' });
  await input.fill('你好');
  await input.press('Enter');

  await expect.poll(() => chat.sendBodies.length).toBe(1);
  const body = new URLSearchParams(chat.sendBodies[0]);
  expect(body.get('gid')).toBe('1');
  expect(body.get('content')).toBe('你好');
  await expect(input).toHaveValue('');
  await expect(input).toBeFocused();
  await page.keyboard.insertText('下一条');
  await expect(input).toHaveValue('下一条');

  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 3000 });
  await pill.click();
  await expect(page.locator('[data-mid="61"]')).toContainText('你好');
});

test('chat_keeps_shift_enter_for_newlines_and_ignores_blank_text', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });

  await input.fill('第一行');
  await input.press('Shift+Enter');
  await input.type('第二行');
  expect(await input.inputValue()).toBe('第一行\n第二行');
  expect(chat.sendBodies).toHaveLength(0);

  await input.fill('   ');
  await input.press('Enter');
  await page.waitForTimeout(200);
  expect(chat.sendBodies).toHaveLength(0);
});

test('chat_ignores_enter_while_composing_with_ime', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });

  await input.fill('你好');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await page.waitForTimeout(200);
  expect(chat.sendBodies).toHaveLength(0);
  await expect(input).toHaveValue('你好');

  await input.press('Enter');
  await expect.poll(() => chat.sendBodies.length).toBe(1);
});

test('chat_keeps_the_text_when_sending_fails', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });
  const hint = page.locator('.composer-hint');

  chat.sendStatus = 500;
  await input.fill('失败内容');
  await input.press('Enter');
  await expect(hint).toHaveText('发送失败');
  await expect(input).toHaveValue('失败内容');
  await expect(input).toBeFocused();

  chat.sendStatus = 409;
  await input.press('Enter');
  await expect(hint).toHaveText('已发出但本地同步失败');
  await expect(input).toHaveValue('失败内容');
});

test('chat_inserts_emoji_at_the_cursor_and_closes_the_panel', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#f4a51d"/></svg>',
    }),
  );
  await chat.openChat(page);

  const input = page.getByRole('textbox', { name: '输入消息' });
  const trigger = page.getByRole('button', { name: '😊 表情' });
  const panel = page.getByRole('dialog', { name: '表情选择' });
  await input.fill('你好');
  await trigger.click();
  await expect(panel).toBeVisible();

  const doge = panel.locator('button[title="[doge]"]');
  await expect(doge).toHaveCount(1);
  await doge.click();
  await expect(input).toHaveValue('你好[doge]');
  await expect(input).toBeFocused();
  await expect(panel).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(input).toBeFocused();

  await trigger.click();
  await expect(panel.locator('button').first()).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(panel).toBeVisible();
  await page.locator('.group-header').click();
  await expect(panel).toBeHidden();
});

test('chat_sends_an_image_attachment_and_refreshes', async ({ page }) => {
  const items = makeMessages(1, 5, '消息');
  chat.messagesByGid.set(1, items);
  chat.onSend = () => {
    const extra = makeMessages(1, 6, '消息')[5];
    extra.text = '新图片';
    items.push(extra);
  };
  await chat.openChat(page);
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'pic.png',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });

  await expect(page.locator('.composer-attachment img')).toHaveCount(1);
  await expect(page.locator('.composer-attachment img')).toHaveAttribute('src', /^blob:/);
  await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveCount(0);
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送图片');
  await expect(page.locator('.composer-attachment')).toBeFocused();

  await page.locator('.composer-attachment').press('Enter');
  await expect.poll(() => chat.mediaSendBodies.length).toBe(1);
  expect(chat.mediaSendBodies[0].url).toBe('/chat/messages/sendImage');
  expect(chat.mediaSendBodies[0].contentType).toContain('multipart/form-data');
  expect(chat.mediaSendBodies[0].body).toContain('pic.png');
  expect(chat.mediaSendBodies[0].body).toContain('name="gid"');
  await expect(page.locator('.composer-attachment')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeVisible();
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送内容 / Shift+Enter 换行');

  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 3000 });
  await pill.click();
  await expect(page.locator('[data-mid="6"]')).toContainText('新图片');
});

test('chat_sends_a_video_attachment', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.locator('input[accept="video/mp4"]').setInputFiles({
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    buffer: MP4_BYTES,
  });

  await expect(page.locator('.composer-attachment video')).toHaveCount(1);
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送视频');
  await page.locator('.composer-attachment').press('Enter');
  await expect.poll(() => chat.mediaSendBodies.length).toBe(1);
  expect(chat.mediaSendBodies[0].url).toBe('/chat/messages/sendVideo');
  expect(chat.mediaSendBodies[0].body).toContain('clip.mp4');
  await expect(page.locator('.composer-attachment')).toHaveCount(0);
});

test('chat_removes_a_pending_attachment', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'pic.png',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });
  await expect(page.locator('.composer-attachment')).toHaveCount(1);

  await page.getByRole('button', { name: '删除附件' }).click();
  await expect(page.locator('.composer-attachment')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeVisible();
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送内容 / Shift+Enter 换行');
});

test('chat_validates_attachment_type_and_size', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  const hint = page.locator('.composer-hint');

  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'note.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('x'),
  });
  await expect(hint).toHaveText('仅支持图片文件。');
  await expect(page.locator('.composer-attachment')).toHaveCount(0);

  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'huge.png',
    mimeType: 'image/png',
    buffer: Buffer.alloc(20 * 1024 * 1024 + 1),
  });
  await expect(hint).toHaveText('图片不能超过 20MB。');

  await page.locator('input[accept="video/mp4"]').setInputFiles({
    name: 'clip.mp4',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });
  await expect(hint).toHaveText('仅支持 MP4 视频文件。');
});

test('chat_keeps_the_attachment_when_media_send_fails', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'pic.png',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });
  chat.mediaSendStatus = 500;
  await page.locator('.composer-attachment').press('Enter');
  await expect(page.locator('.composer-hint')).toHaveText('附件发送失败');
  await expect(page.locator('.composer-attachment')).toHaveCount(1);
});

test('chat_pastes_an_image_into_the_attachment_flow', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  // 群选中前编辑器是禁用的，粘贴守卫会直接跳过。
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeEnabled();
  await page.evaluate(() => {
    const data = new DataTransfer();
    data.items.add(
      new File([new Uint8Array([137, 80, 78, 71])], 'paste.png', { type: 'image/png' }),
    );
    const textarea = document.querySelector('.composer textarea') as HTMLTextAreaElement;
    textarea.focus();
    const event = new ClipboardEvent('paste', { bubbles: true, cancelable: true });
    Object.defineProperty(event, 'clipboardData', { value: data });
    textarea.dispatchEvent(event);
  });

  await expect(page.locator('.composer-attachment img')).toHaveCount(1);
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送图片');
});

test('chat_loads_attitudes_only_after_enabling_the_toggle', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 5, '消息'));
  chat.attitudesPayload = {
    '1': [
      { name: 'doge', count: 3 },
      { name: '赞', count: 1, selected: true },
    ],
    '2': [{ name: '未知表情', count: 2 }],
    '3': [{ name: 'doge', count: 0 }],
  };
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#f4a51d"/></svg>',
    }),
  );
  await chat.openChat(page);

  const toggle = page.locator('.attitudes-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(chat.requests.some((value) => value.includes('/chat/attitudes'))).toBe(false);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const attitudeRequest = chat.requests.find((value) => value.includes('/chat/attitudes'));
  expect(attitudeRequest).toBeTruthy();
  const query = new URLSearchParams(attitudeRequest!.split('?')[1]);
  expect(query.get('gid')).toBe('1');
  expect(query.get('mids')).toBe('1,2,3,4,5');

  const chips = page.locator('[data-mid="1"] .attitude-chip');
  await expect(chips).toHaveCount(2);
  await expect(chips.first()).toHaveAttribute('title', 'doge');
  await expect(chips.first().locator('img')).toHaveAttribute('alt', 'doge');
  await expect(chips.nth(1)).toHaveClass(/selected/);
  await expect(page.locator('[data-mid="2"] .attitude-chip')).toContainText('未知表情');
  await expect(page.locator('[data-mid="3"] .attitude-chip')).toHaveCount(0);
});

test('chat_persists_attitudes_and_stops_requesting_after_turning_it_off', async ({ page }) => {
  const items = makeMessages(1, 5, '消息');
  chat.messagesByGid.set(1, items);
  chat.attitudesPayload = { '1': [{ name: 'doge', count: 2 }] };
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await chat.openChat(page);

  const toggle = page.locator('.attitudes-toggle');
  await toggle.click();
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);

  await page.reload();
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
  const requestCount = chat.requests.filter((value) => value.includes('/chat/attitudes')).length;
  items.push(makeMessages(1, 6, '消息')[5]);
  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 4000 });
  await page.waitForTimeout(400);
  expect(chat.requests.filter((value) => value.includes('/chat/attitudes')).length).toBe(
    requestCount,
  );
});

test('chat_loads_attitudes_for_new_messages', async ({ page }) => {
  const items = makeMessages(1, 5, '消息');
  chat.messagesByGid.set(1, items);
  chat.attitudesPayload = { '6': [{ name: 'doge', count: 1 }] };
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await chat.openChat(page);
  await page.locator('.attitudes-toggle').click();

  items.push(makeMessages(1, 6, '消息')[5]);
  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 4000 });
  await expect.poll(() => chat.requests.some((value) => value.includes('mids=6'))).toBe(true);
  await pill.click();
  await expect(page.locator('[data-mid="6"] .attitude-chip')).toHaveCount(1);
});

test('chat_keeps_messages_when_attitudes_fail', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.attitudesStatus = 500;
  await chat.openChat(page);
  await page.locator('.attitudes-toggle').click();
  await page.waitForTimeout(300);

  await expect(page.locator('.message').last()).toContainText('消息 3');
  await expect(page.locator('.attitude-chip')).toHaveCount(0);
});

test('chat_an_old_group_send_does_not_refresh_the_new_group', async ({ page }) => {
  await page.clock.install();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/chat/messages/send', async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
  chat.messagesByGid.set(1, makeMessages(1, 3, '旧群'));
  chat.messagesByGid.set(2, makeMessages(2, 3, '新群'));
  await chat.openChat(page);
  const sending = page.waitForRequest((request) => request.url().endsWith('/chat/messages/send'));
  await page.getByRole('textbox', { name: '输入消息', exact: true }).fill('本地替身消息');
  await page.getByRole('textbox', { name: '输入消息', exact: true }).press('Enter');
  await sending;
  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.messages')).toContainText('新群 3');
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  const reads = () =>
    chat.requests.filter((request) => request.includes('/chat/messages/cursor?gid=2')).length;
  const before = reads();
  const response = page.waitForResponse((item) => item.url().endsWith('/chat/messages/send'));
  release();
  await response;
  await expect(page.locator('.composer-hint')).toContainText('按下 Enter');
  await page.waitForTimeout(200);
  expect(reads()).toBe(before);
});

test('chat_auto_capture_renders_header_switch_sidebar_count_and_badges', async ({ page }) => {
  chat.groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  chat.messagesByGid.set(2, makeMessages(2, 2, '群二消息'));
  await chat.openChat(page);

  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 1 个自动同步');
  await expect(page.locator('.group-row .group-name')).toHaveText(['第一群', '第二群']);
  await expect(page.locator('.group-row').getByRole('switch')).toHaveCount(0);

  const firstRow = page.locator('.group-row').nth(0);
  const secondRow = page.locator('.group-row').nth(1);
  await expect(firstRow.locator('.group-auto-capture-badge')).toHaveCount(0);
  await expect(secondRow.locator('.group-auto-capture-badge')).toHaveText('同步中');
  await expect(secondRow.locator('.group-auto-capture-dot')).toHaveCount(1);

  const toggle = page.locator('.group-header').getByRole('switch', { name: '自动同步' });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(toggle).toHaveAttribute('title', '开启后后台自动拉取新消息');

  await secondRow.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});

test('chat_auto_capture_shows_zero_enabled_count_when_groups_exist', async ({ page }) => {
  chat.groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: false }),
  ];
  await chat.openChat(page);

  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 0 个自动同步');
  await expect(page.locator('.group-auto-capture-badge')).toHaveCount(0);
});

test('chat_auto_capture_toggles_on_and_off_and_disables_while_in_flight', async ({ page }) => {
  chat.groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await chat.openChat(page);

  const toggle = page.locator('.group-header').getByRole('switch', { name: '自动同步' });
  const firstRow = page.locator('.group-row').nth(0);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  // 拦住切换请求与后续群列表轮询，验证请求中禁用且成功后直接更新缓存。
  chat.holdPredicate = (url) =>
    url.pathname === '/chat/groups/autoCapture' || url.pathname === '/chat/groups';
  await toggle.click();
  await expect
    .poll(() => chat.held.filter((item) => item.url.pathname === '/chat/groups/autoCapture').length)
    .toBe(1);
  await expect(toggle).toBeDisabled();
  await toggle.click({ force: true });
  await page.waitForTimeout(100);
  expect(chat.autoCaptureBodies).toEqual(['gid=1&enabled=true']);

  for (let index = chat.held.length - 1; index >= 0; index -= 1) {
    if (chat.held[index].url.pathname === '/chat/groups/autoCapture') {
      chat.held.splice(index, 1)[0].send();
    }
  }
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 2 个自动同步');
  await expect(firstRow.locator('.group-auto-capture-badge')).toHaveText('同步中');

  chat.holdPredicate = null;
  chat.releaseHeld();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 1 个自动同步');
  await expect(firstRow.locator('.group-auto-capture-badge')).toHaveCount(0);
  expect(chat.autoCaptureBodies).toEqual(['gid=1&enabled=true', 'gid=1&enabled=false']);
});

test('chat_auto_capture_keeps_state_on_failure_and_clears_error_on_retry_or_switch', async ({
  page,
}) => {
  chat.groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  chat.messagesByGid.set(2, makeMessages(2, 2, '群二消息'));
  chat.autoCaptureStatus = 500;
  await chat.openChat(page);

  const toggle = page.locator('.group-header').getByRole('switch', { name: '自动同步' });
  const error = page.locator('.group-header-actions').getByRole('alert');
  await toggle.click();

  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 1 个自动同步');
  await expect(page.locator('.group-row').nth(0).locator('.group-auto-capture-badge')).toHaveCount(
    0,
  );
  await expect(error).toBeVisible();
  await expect(error).toContainText('自动同步设置失败');

  // 切换群聊后清除当前错误提示。
  await page.locator('.group-row').nth(1).click();
  await expect(error).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  // 切回后再次失败，再重试成功时清除错误并更新状态。
  await page.locator('.group-row').nth(0).click();
  await expect(error).toHaveCount(0);
  chat.autoCaptureStatus = 404;
  await toggle.click();
  await expect(error).toContainText('本地群聊不存在');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  chat.autoCaptureStatus = 200;
  await toggle.click();
  await expect(error).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 2 个自动同步');
});

test('chat_auto_capture_switch_hides_in_immersive_mode', async ({ page }) => {
  chat.groups = [makeGroup(1, '第一群', { autoCapture: true })];
  chat.messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await chat.openChat(page);

  const toggle = page.locator('.group-header').getByRole('switch', { name: '自动同步' });
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');

  await page.getByRole('button', { name: '进入沉浸阅读' }).click();
  await expect(page.locator('.group-header')).toBeHidden();
  await expect(toggle).toBeHidden();

  await page.getByRole('button', { name: '退出沉浸阅读' }).click();
  await expect(toggle).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
});
