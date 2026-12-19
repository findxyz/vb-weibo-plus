import { expect, test } from '@playwright/test';
import { setupChatHarness, atBottom, makeMessages } from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_has_no_return_celebration_even_with_saved_settings', async ({ page }) => {
  const items = makeMessages(1, 3, '消息');
  chat.messagesByGid.set(1, items);
  await page.addInitScript(() => {
    localStorage.setItem(
      'weibo-chat:celebration-roster',
      JSON.stringify({
        '1': { '101': { name: '成员1', avatar: '', interval: 1 } },
      }),
    );
  });
  await chat.openChat(page);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('[class*="celebration"]')).toHaveCount(0);
  await expect(page.getByTitle('设置回归庆祝')).toHaveCount(0);
  items.push({ ...items[0], mid: 999, createdAt: items[2].createdAt + 120000, text: '新的消息' });
  await expect(page.locator('.new-messages-button')).toBeVisible();
  await page.getByRole('button', { name: '有新消息', exact: true }).click();
  await expect(page.locator('.messages')).toContainText('新的消息');
  await expect(page.locator('[class*="celebration"]')).toHaveCount(0);
  expect(chat.requests.some((request) => request.includes('/chat/assets/monster/'))).toBe(false);
});

test('chat_uses_one_close_button_style_across_windows', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);

  const read = (selector: string) =>
    page.locator(selector).evaluate((button) => {
      const style = getComputedStyle(button);
      const icon = getComputedStyle(button, '::before');
      return {
        width: style.width,
        height: style.height,
        radius: style.borderRadius,
        shadow: style.boxShadow,
        background: style.backgroundImage,
        icon: icon.content,
        iconSize: icon.width,
      };
    });

  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const history = await read('.history-close');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.history-dialog')).not.toHaveJSProperty('open', true);

  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const analysis = await read('.analysis-close');
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.analysis-dialog')).not.toHaveJSProperty('open', true);

  expect(history).toEqual(analysis);
});

test('chat_toggles_immersive_reading', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await expect(page.locator('.conversation')).not.toHaveClass(/immersive/);

  await page.getByRole('button', { name: '进入沉浸阅读' }).click();
  await expect(page.locator('.conversation')).toHaveClass(/immersive/);
  await expect(page.locator('.group-header')).toBeHidden();
  await expect(page.locator('.composer')).toBeHidden();
  expect(await page.evaluate(() => localStorage.getItem('weibo-chat:immersive'))).toBe('1');

  await page.reload();
  await expect(page.locator('.conversation')).toHaveClass(/immersive/);
  await page.getByRole('button', { name: '退出沉浸阅读' }).click();
  await expect(page.locator('.conversation')).not.toHaveClass(/immersive/);
  expect(await page.evaluate(() => localStorage.getItem('weibo-chat:immersive'))).toBe('0');
});

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 900, height: 560 },
]) {
  test(`chat_opens_the_dream_game_from_a_member_avatar_at_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
    chat.messagesByGid.get(1)![0].senderId = 1176117365;
    await chat.openChat(page);
    await page.locator('[data-sender-id="1176117365"]').first().hover();

    const popover = page.locator('.dream-popover');
    await expect(popover).toBeVisible({ timeout: 6000 });
    await expect(popover.getByRole('heading', { name: '盗梦空间' })).toBeVisible();
    await expect(popover).toContainText('是否进入盗梦空间？');
    const avatarBounds = (await page
      .locator('[data-sender-id="1176117365"]')
      .first()
      .boundingBox())!;
    const popoverBounds = (await popover.boundingBox())!;
    expect(popoverBounds.y + popoverBounds.height).toBeLessThanOrEqual(avatarBounds.y);
    expect(popoverBounds.x + popoverBounds.width / 2).toBeCloseTo(
      avatarBounds.x + avatarBounds.width / 2,
      0,
    );
    await popover.screenshot({ path: testInfo.outputPath('dream-entry.png') });
    await popover.getByRole('button', { name: '🌀 进入盗梦空间' }).click();

    const dialog = page.locator('dialog.dream-dialog');
    await expect(dialog).toHaveJSProperty('open', true);
    await expect(dialog.locator('iframe')).toHaveAttribute(
      'src',
      /\/chat\/dream\/1176117365\.html\?v=\d+/,
    );
    const geometry = await dialog.evaluate((element) => {
      const frame = element.querySelector('iframe')!.getBoundingClientRect();
      const stage = element.querySelector('.dream-stage')!.getBoundingClientRect();
      const bounds = element.getBoundingClientRect();
      return {
        frameWidth: frame.width,
        frameHeight: frame.height,
        bottomGap: bounds.bottom - frame.bottom,
        stageHeight: stage.height,
        dialogHeight: bounds.height,
      };
    });
    expect(geometry.frameHeight).toBeCloseTo((geometry.frameWidth * 480) / 512, 0);
    expect(Math.abs(geometry.bottomGap - 2)).toBeLessThanOrEqual(1);
    expect(geometry.stageHeight).toBeCloseTo(geometry.frameHeight, 0);
    await expect(dialog.locator('iframe').contentFrame().locator('#game')).toBeVisible();
    await dialog.screenshot({ path: testInfo.outputPath('dream-window.png') });
    await dialog.getByRole('button', { name: '关闭盗梦空间' }).click();
    await expect(dialog).not.toHaveJSProperty('open', true);
    await expect.poll(() => dialog.locator('iframe').getAttribute('src')).toBe('about:blank');
  });
}

test('chat_has_a_keyboard_accessible_switch_to_the_formal_post_page', async ({ page }) => {
  await chat.openChat(page);
  const control = page.getByRole('link', { name: '切换到本地微博', exact: true });
  await expect(control).toBeVisible();
  await expect(control).toHaveAttribute('href', '/post/index.html');
  expect(
    await control.evaluate((element) => getComputedStyle(element, '::before').backgroundImage),
  ).toContain('svg');
  await page.route('**/post/index.html', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'text/html',
      body: '<html><body>本地微博</body></html>',
    }),
  );
  await control.focus();
  await control.press('Enter');
  await expect(page).toHaveURL(/\/post\/index\.html$/);
});

test('chat_opens_a_member_weibo_profile_from_the_avatar', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  const avatar = page.locator('.message-avatar').first();
  await expect(avatar).toHaveAttribute('href', 'https://weibo.com/u/101');
  await expect(avatar).toHaveAttribute('target', '_blank');
  await expect(avatar).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(avatar).toHaveAttribute('aria-label', '查看成员1的微博主页');
});

test('chat_skips_avatars_without_a_dream_page', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await chat.openChat(page);
  await page.locator('[data-sender-id="102"]').first().hover();
  await page.waitForTimeout(3500);
  await expect(page.locator('.dream-popover')).toHaveCount(0);
});

test('chat_dream_can_rehover_after_an_interrupted_hover', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesByGid.get(1)![0].senderId = 1176117365;
  await chat.openChat(page);
  const avatar = page.locator('[data-sender-id="1176117365"]').first();
  await avatar.hover();
  await page.waitForTimeout(200);
  await page.mouse.move(20, 20);
  await avatar.hover();
  await expect(page.locator('.dream-popover')).toBeVisible({ timeout: 4000 });
});

test('chat_scrolling_cancels_a_pending_dream_probe', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/chat/dream/1176117365.html', async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: 'text/html', body: '<html>dream</html>' });
  });
  chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
  chat.messagesByGid.get(1)![0].senderId = 1176117365;
  await chat.openChat(page);
  const probe = page.waitForRequest((request) =>
    request.url().endsWith('/chat/dream/1176117365.html'),
  );
  await page.locator('[data-sender-id="1176117365"]').first().hover();
  await probe;
  await page.locator('.messages').evaluate((element) => element.dispatchEvent(new Event('scroll')));
  release();
  await page.waitForTimeout(150);
  await expect(page.locator('.dream-popover')).toHaveCount(0);
});

for (const viewport of [
  { width: 900, height: 560 },
  { width: 1280, height: 800 },
  { width: 1600, height: 900 },
]) {
  test(`chat_acceptance_combines_history_media_analysis_and_reading_at_${viewport.width}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize(viewport);
    const items = makeMessages(1, 60, '组合消息');
    items[59].text = '验收图片';
    items[59].previewUrl = '/chat/media?gid=1&mid=60&variant=preview';
    items[59].originalUrl = '/chat/media?gid=1&mid=60&variant=original';
    chat.messagesByGid.set(1, items);
    chat.analysisItems = [
      {
        id: 1,
        date: '2026-10-17',
        promptPreview: '验收分析',
        messageCount: 12,
        createdAt: '2026-10-17 09:00',
      },
    ];
    await chat.openChat(page);
    await expect(page.locator('.messages [data-mid="60"]')).toBeVisible();
    await expect.poll(() => atBottom(page)).toBe(true);
    await page.getByRole('searchbox', { name: '搜索群聊' }).fill('第一');
    await page.getByRole('textbox', { name: '输入消息' }).fill('保留的草稿');
    const scrollTop = await page.locator('.messages').evaluate((element) => element.scrollTop);

    const historyTrigger = page.getByRole('button', { name: '📜 聊天记录' });
    await historyTrigger.focus();
    await page.keyboard.press('Enter');
    const history = page.locator('dialog.history-dialog');
    await history.getByLabel('开始日期').fill('2026-08-05');
    await history.getByLabel('结束日期').fill('2026-08-07');
    await history.getByLabel('内容', { exact: true }).fill('验收图片');
    await history.getByRole('button', { name: '🔍 查询' }).click();
    await expect(history.locator('.history-result')).toHaveCount(1);
    await history.locator('.history-result').click();
    const imageTrigger = history
      .locator('[data-mid="60"]')
      .getByRole('button', { name: '查看原图' });
    await imageTrigger.click();
    const viewer = history.locator('dialog.image-viewer');
    await expect(viewer.getByAltText('消息原图')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(viewer).not.toHaveJSProperty('open', true);
    await expect(history).toHaveJSProperty('open', true);
    await expect(imageTrigger).toBeFocused();
    await history.screenshot({ path: testInfo.outputPath('history-context.png') });
    await page.keyboard.press('Escape');
    await expect(historyTrigger).toBeFocused();

    const analysisTrigger = page.getByRole('button', { name: '🤖 群聊分析' });
    await analysisTrigger.click();
    const analysis = page.locator('dialog.analysis-dialog');
    await analysis.locator('.analysis-item').click();
    await expect(analysis.locator('.analysis-detail-content h2')).toHaveText('结论');
    await analysis.screenshot({ path: testInfo.outputPath('analysis-detail.png') });
    await page.keyboard.press('Escape');
    await expect(analysisTrigger).toBeFocused();
    await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('保留的草稿');
    await expect(page.getByRole('searchbox', { name: '搜索群聊' })).toHaveValue('第一');
    expect(
      Math.abs(
        (await page.locator('.messages').evaluate((element) => element.scrollTop)) - scrollTop,
      ),
    ).toBeLessThanOrEqual(1);

    await page.getByRole('button', { name: '进入沉浸阅读' }).click();
    await expect(page.locator('.composer')).toBeHidden();
    await page.getByRole('button', { name: '退出沉浸阅读' }).click();
    await expect(page.getByRole('textbox', { name: '输入消息' })).toHaveValue('保留的草稿');
    const geometry = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      innerWidth,
      innerHeight,
    }));
    expect(geometry.width).toBeLessThanOrEqual(geometry.innerWidth);
    expect(geometry.height).toBeLessThanOrEqual(geometry.innerHeight);
    expect(chat.sendBodies).toEqual([]);
    expect(chat.requests.some((value) => value.startsWith('POST '))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('chat-combined.png') });
  });
}

for (const operation of ['query', 'capture']) {
  test(`chat_acceptance_closing_history_cancels_pending_${operation}`, async ({ page }) => {
    chat.messagesByGid.set(1, makeMessages(1, 3, '消息'));
    await chat.openChat(page);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    const history = page.locator('dialog.history-dialog');
    const path = operation === 'query' ? '/chat/messages' : '/chat/since';
    const aborted: string[] = [];
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname === path) aborted.push(request.url());
    });
    chat.holdPredicate = (url) => url.pathname === path;
    await history
      .getByRole('button', { name: operation === 'query' ? '🔍 查询' : '⬇️ 同步历史' })
      .click();
    await expect.poll(() => chat.held.length).toBe(1);
    await history.getByRole('button', { name: '关闭聊天记录' }).click();
    await expect(history).not.toHaveJSProperty('open', true);
    try {
      await expect.poll(() => aborted.length, { timeout: 2000 }).toBe(1);
    } finally {
      chat.releaseHeld();
    }
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    await expect(history.locator('.history-empty')).toHaveText('设置筛选条件后点击查询');
    await expect(history.getByRole('button', { name: '⬇️ 同步历史' })).toBeEnabled();
  });
}

test('chat_acceptance_preserves_the_window_logo_and_favicon', async ({ page }) => {
  await chat.openChat(page);
  await expect(page.locator('.title-logo img')).toBeVisible();
  await expect
    .poll(() =>
      page.locator('.title-logo img').evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0);
  await expect(page.locator('head link[rel="icon"]')).toHaveAttribute('type', 'image/svg+xml');
  const href = await page.locator('head link[rel="icon"]').getAttribute('href');
  const response = await page.request.get(new URL(href!, page.url()).href);
  expect(response.ok()).toBe(true);
  expect(response.headers()['content-type']).toContain('image/svg+xml');
});

test('chat_acceptance_shows_the_current_group_number_after_switching', async ({ page }) => {
  await chat.openChat(page);
  await expect(page.locator('.group-number')).toContainText('群号：1');
  await page.locator('.group-row').filter({ hasText: '第二群' }).click();
  await expect(page.locator('.group-number')).toContainText('群号：2');
  await expect(page.locator('.group-number')).not.toContainText('群号：1');
});
