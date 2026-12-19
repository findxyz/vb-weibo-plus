import { expect, test } from '@playwright/test';
import { setupChatHarness, atBottom, makeMessages, messageTime } from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_polls_new_messages_without_moving_the_viewport', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');
  const before = await page.locator('.messages').evaluate((element) => element.scrollTop);

  items.push(makeMessages(1, 61, '消息')[60]);
  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 4000 });
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(before);
  await expect(page.locator('[data-mid="61"]')).toHaveCount(0);

  await pill.click();
  await expect(page.locator('[data-mid="61"]')).toBeVisible();
  await expect(pill).toBeHidden();
  await expect.poll(() => atBottom(page)).toBe(true);
});

test('chat_starts_following_from_the_new_messages_button_and_stops_when_scrolling_up', async ({
  page,
}) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const pill = page.getByRole('button', { name: '有新消息', exact: true });
  const messages = page.locator('.messages');

  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();

  chat.mediaHoldMids.add(62);
  items.push({
    ...makeMessages(1, 62, '消息')[61],
    previewUrl: '/chat/media?gid=1&mid=62&variant=preview',
  });
  await expect(page.locator('[data-mid="62"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(pill).toBeHidden();
  await expect.poll(() => chat.heldMedia.has(62)).toBe(true);
  await page.keyboard.press('Shift');
  chat.releaseMedia(62);
  await expect(page.locator('[data-mid="62"] img')).toHaveJSProperty('naturalWidth', 320);
  await expect.poll(() => atBottom(page)).toBe(true);

  await messages.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => atBottom(page)).toBe(false);
  items.push(makeMessages(1, 63, '消息')[62]);
  await expect(pill).toBeVisible();
  await expect(page.locator('[data-mid="63"]')).toHaveCount(0);
});

test('chat_starts_following_when_the_user_scrolls_to_the_bottom', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const pill = page.getByRole('button', { name: '有新消息', exact: true });
  const messages = page.locator('.messages');
  await messages.hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(() => atBottom(page)).toBe(false);
  const readingPosition = await messages.evaluate((element) => element.scrollTop);

  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(pill).toBeVisible();
  expect(await messages.evaluate((element) => element.scrollTop)).toBe(readingPosition);

  await page.mouse.wheel(0, 1200);
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();
  items.push(makeMessages(1, 62, '消息')[61]);
  await expect(page.locator('[data-mid="62"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
});

test('chat_keeps_following_when_the_visible_page_loses_focus', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const bottom = page.getByRole('button', { name: '滚到最新消息', exact: true });
  await bottom.click();
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');
});

test('chat_closes_following_when_hidden_before_a_poll_returns', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const bottom = page.getByRole('button', { name: '滚到最新消息', exact: true });
  await bottom.click();
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');
  const messages = page.locator('.messages');
  const readingPosition = await messages.evaluate((element) => element.scrollTop);
  chat.holdPredicate = (url) =>
    url.pathname === '/chat/messages/cursor' && !url.searchParams.has('beforeMid');
  await expect.poll(() => chat.held.length).toBe(1);

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  items.push(makeMessages(1, 61, '消息')[60]);
  chat.holdPredicate = null;
  chat.releaseHeld();
  await expect(page.getByRole('button', { name: '有新消息', exact: true })).toBeVisible();
  expect(await messages.evaluate((element) => element.scrollTop)).toBe(readingPosition);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(bottom).toHaveAccessibleDescription('滚到最新消息并跟随');
});

test('chat_closes_following_when_switching_groups_or_reloading', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '群一'));
  const secondGroup = makeMessages(2, 60, '群二');
  chat.messagesByGid.set(2, secondGroup);
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('群一 60');
  await page.getByRole('button', { name: '滚到最新消息', exact: true }).click();

  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.message').last()).toContainText('群二 60');
  await expect.poll(() => atBottom(page)).toBe(true);
  secondGroup.push(makeMessages(2, 61, '群二')[60]);
  const pill = page.getByRole('button', { name: '有新消息', exact: true });
  await expect(pill).toBeVisible();
  await expect(page.locator('[data-mid="61"]')).toHaveCount(0);

  await pill.click();
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();
  await page.reload();
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
  secondGroup.push(makeMessages(2, 62, '群二')[61]);
  await expect(pill).toBeVisible();
  await expect(page.locator('[data-mid="62"]')).toHaveCount(0);
});

test('chat_scroll_bottom_button_lands_on_the_newest_message', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 4000 });
  await page.locator('.scroll-bottom-button').click();
  await expect(page.locator('[data-mid="61"]')).toBeVisible();
  await expect(page.locator('.new-messages-button')).toBeHidden();
  items.push(makeMessages(1, 62, '消息')[61]);
  await expect(page.locator('[data-mid="62"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
});

test('chat_shows_a_follow_halo_and_respects_reduced_motion', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const bottom = page.getByRole('button', { name: '滚到最新消息', exact: true });
  const halo = () =>
    bottom.evaluate((element) => {
      const style = getComputedStyle(element, '::after');
      return { visible: style.content !== 'none', animated: style.animationName !== 'none' };
    });
  const buttonColor = await bottom.evaluate((element) => getComputedStyle(element).backgroundColor);
  await expect.poll(halo).toEqual({ visible: false, animated: false });

  await bottom.click();
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');
  await expect(bottom).toHaveCSS('background-color', buttonColor);
  await expect.poll(halo).toEqual({ visible: true, animated: true });

  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(halo).toEqual({ visible: true, animated: false });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('.messages').hover();
  await page.mouse.wheel(0, -400);
  await expect.poll(halo).toEqual({ visible: false, animated: false });
});

test('chat_stops_following_when_scrolling_up_as_a_message_grows', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const bottom = page.getByRole('button', { name: '滚到最新消息', exact: true });
  await bottom.click();
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');

  const messages = page.locator('.messages');
  await messages.hover();
  await messages.evaluate((container) => {
    container.addEventListener(
      'scroll',
      () => {
        container.querySelector<HTMLElement>('[data-mid="60"]')!.style.minHeight = '300px';
      },
      { capture: true, once: true },
    );
  });
  await page.mouse.wheel(0, -400);

  await expect(bottom).toHaveAccessibleDescription('滚到最新消息并跟随');
  await expect.poll(() => atBottom(page)).toBe(false);
});

test('chat_catches_up_after_returning_without_moving_the_viewport', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');
  const before = await page.locator('.messages').evaluate((element) => element.scrollTop);
  chat.pollDelayMs = 2000;

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  items.push(...makeMessages(1, 63, '消息').slice(60));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 6000 });
  expect(chat.requests.some((value) => value.includes('afterMid='))).toBe(true);
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(before);
});

test('chat_preserves_the_last_read_message_after_a_large_return_catch_up', async ({ page }) => {
  chat.messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await chat.openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const lastRead = page.locator('[data-mid="60"]');
  const before = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  chat.messagesByGid.set(1, makeMessages(1, 660, '消息'));
  const completed = page.waitForResponse((response) => response.url().includes('afterMid=610'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await completed;
  await expect(page.locator('.new-messages-button')).toBeVisible();
  await page.waitForTimeout(300);
  await expect(lastRead).toBeInViewport();
  const after = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
  expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
});

for (const initialCount of [3, 60]) {
  test(`chat_keeps_the_reading_position_while_unfocused_from_${initialCount}_messages`, async ({
    page,
  }) => {
    chat.messagesByGid.set(1, makeMessages(1, initialCount, '消息'));
    await chat.openChat(page);
    await expect.poll(() => atBottom(page)).toBe(true);
    const lastRead = page.locator(`[data-mid="${initialCount}"]`);
    const before = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    for (let batch = 1; batch <= 3; batch += 1) {
      const count = initialCount + batch * 100;
      chat.messagesByGid.set(1, makeMessages(1, count, '消息'));
      const completed = page.waitForResponse((response) =>
        response.url().includes('/chat/messages/cursor?'),
      );
      await completed;
      await page.waitForTimeout(100);
    }
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.waitForTimeout(300);
    await expect(lastRead).toBeInViewport();
    const after = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
    expect(Math.abs(after - before)).toBeLessThanOrEqual(1);
  });
}

test('chat_retries_a_failed_poll_and_recovers', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  chat.messagesStatus.set(1, 500);
  await page.waitForTimeout(1300);
  chat.messagesStatus.delete(1);
  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 9000 });
});

test('chat_trims_after_a_large_catch_up_and_rejects_late_older_messages', async ({ page }) => {
  test.setTimeout(60000);
  chat.messagesByGid.set(1, makeMessages(1, 100, '压力消息'));
  await chat.openChat(page);
  await expect(page.locator('.message').last()).toContainText('压力消息 100');
  chat.holdPredicate = (url) =>
    url.pathname === '/chat/messages/cursor' && url.searchParams.has('beforeMid');
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => chat.held.length).toBe(1);
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    chat.messagesByGid.set(1, makeMessages(1, 5000, '压力消息'));
    const firstCatchUp = page.waitForResponse((response) =>
      response.url().includes('afterMid=4950'),
    );
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await firstCatchUp;
    await page.getByRole('button', { name: '滚到最新消息', exact: true }).click();
    await expect(page.locator('.message').last()).toContainText('压力消息 5000');
    await expect.poll(() => atBottom(page)).toBe(true);
    const anchor = await page.locator('.messages').evaluate((container) => {
      const top = container.getBoundingClientRect().top;
      const element = [...container.querySelectorAll<HTMLElement>('[data-mid]')].find(
        (item) => item.getBoundingClientRect().bottom > top,
      )!;
      return { mid: element.dataset.mid!, top: element.getBoundingClientRect().top };
    });
    await page.evaluate(() => {
      Object.defineProperty(document, 'hidden', { configurable: true, value: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });
    chat.messagesByGid.set(1, makeMessages(1, 20101, '压力消息'));
    const completed = page.waitForResponse((response) => response.url().includes('afterMid=20100'));
    await page.evaluate(() => {
      Reflect.deleteProperty(document, 'hidden');
      document.dispatchEvent(new Event('visibilitychange'));
    });
    await completed;
    await expect(page.getByRole('status').filter({ hasText: '收到 1 条新消息' })).toHaveText(
      '收到 1 条新消息',
    );
    const anchorTop = await page
      .locator(`[data-mid="${anchor.mid}"]`)
      .evaluate((element) => element.getBoundingClientRect().top);
    expect(Math.abs(anchorTop - anchor.top)).toBeLessThanOrEqual(1);
    chat.releaseHeld();
    await page.getByRole('button', { name: '滚到最新消息', exact: true }).click();
    await expect(page.locator('.message').last()).toContainText('压力消息 20101');
    await page.locator('.messages').evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event('scroll'));
    });
    await expect(page.locator('.message').first()).toHaveAttribute('data-mid', '2101');
    expect(await page.locator('.message').count()).toBeLessThanOrEqual(360);
    expect(chat.requests.filter((request) => request.includes('beforeMid=')).length).toBe(1);
  } finally {
    chat.releaseHeld();
  }
});

test('chat_announces_new_arrivals_without_making_the_message_list_live', async ({ page }) => {
  const items = makeMessages(1, 3, '消息');
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);
  await expect(page.locator('.message')).toHaveCount(3);
  items.push({ ...items[0], mid: 999, createdAt: messageTime(999), text: '第一条新消息' });
  const announcement = page.getByRole('status').filter({ hasText: '收到 1 条新消息' });
  await expect(announcement).toHaveText('收到 1 条新消息');
  await expect(announcement).toHaveAttribute('aria-live', 'polite');
  await expect(page.locator('.messages')).not.toHaveAttribute('aria-live');
  const repeated = announcement.evaluate(
    (element) =>
      new Promise<string>((resolve) => {
        const finish = (value: string) => {
          observer.disconnect();
          clearTimeout(timer);
          resolve(value);
        };
        const observer = new MutationObserver(() => finish(element.textContent ?? ''));
        observer.observe(element, { subtree: true, childList: true, characterData: true });
        const timer = setTimeout(() => finish('没有新的通报'), 4000);
      }),
  );
  items.push({ ...items[0], mid: 1000, createdAt: messageTime(1000), text: '第二条新消息' });
  expect(await repeated).toBe('收到 1 条新消息');
});
