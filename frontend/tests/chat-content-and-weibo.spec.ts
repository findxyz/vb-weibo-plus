import { expect, test } from '@playwright/test';
import { setupChatHarness, LONG_WEIBO_TEXT, makeMessages } from './helpers/chat-harness';

const chat = setupChatHarness();

test('chat_links_urls_and_renders_known_emoji', async ({ page }) => {
  const items = makeMessages(1, 2, '消息');
  items[0].text = '前文 https://example.com/a?b=1。后文 [doge] [不存在] [/abc.png]';
  items[1].text = '结尾 https://example.com/x.';
  chat.messagesByGid.set(1, items);
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#f4a51d"/></svg>',
    }),
  );
  await page.route('https://img.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#086ce0"/></svg>',
    }),
  );
  await chat.openChat(page);

  const first = page.locator('[data-mid="1"]');
  await expect(first.locator('.bubble a')).toHaveAttribute('href', 'https://example.com/a?b=1');
  await expect(first.locator('.bubble a')).toHaveAttribute('target', '_blank');
  await expect(first.locator('.bubble a')).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(first.locator('.bubble a')).toHaveText('https://example.com/a?b=1');
  await expect(first.locator('.bubble')).toContainText('。后文');
  await expect(first.locator('.bubble')).toContainText('[不存在]');

  const emojis = first.locator('img.emoji');
  await expect(emojis).toHaveCount(2);
  await expect(emojis.first()).toHaveAttribute('alt', '[doge]');
  await expect(emojis.first()).toHaveAttribute('loading', 'lazy');
  await expect(emojis.first()).toHaveAttribute('src', /^https:\/\/face\.t\.sinajs\.cn\/.+/);
  await expect(emojis.last()).toHaveAttribute('alt', '[/abc.png]');
  await expect(emojis.last()).toHaveAttribute(
    'src',
    'https://img.t.sinajs.cn/t4/appstyle/expression/emimage/abc.png',
  );

  const second = page.locator('[data-mid="2"]');
  await expect(second.locator('.bubble a')).toHaveAttribute('href', 'https://example.com/x');
  await expect(second.locator('.bubble')).toContainText('结尾 https://example.com/x.');
});

test('chat_renders_file_downloads_and_weibo_share_cards', async ({ page }) => {
  const items = makeMessages(1, 3, '消息');
  items[0].fileUrl = '/chat/media?gid=1&mid=1&variant=file';
  items[0].text = '说明.txt';
  items[1].mediaType = 14;
  items[1].text = '分享微博';
  items[1].urlObjects = [
    {
      status: { user: { screen_name: '原作者' }, text: `<b>正文</b>${'字'.repeat(120)}完整结尾。` },
      url_ori: 'https://weibo.com/1/share',
    },
  ];
  items[2].mediaType = 14;
  items[2].text = '分享微博';
  items[2].urlObjects = [
    { status: { user: { screen_name: '另一个人' }, text: '正文' }, url_ori: 'javascript:alert(1)' },
  ];
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  const file = page.locator('[data-mid="1"] .file-download');
  await expect(file).toHaveAttribute('href', '/chat/media?gid=1&mid=1&variant=file');
  await expect(file).toHaveAttribute('download', '说明.txt');
  await expect(file).toHaveText('说明.txt');
  await expect(page.locator('[data-mid="1"] .bubble')).toHaveText('说明.txt');

  const card = page.locator('[data-mid="2"] .weibo-card');
  await expect(card.locator('.weibo-card-header .weibo-card-author')).toHaveText('原作者');
  await expect(card.locator('.weibo-card-header .weibo-card-badge')).toHaveText('微博');
  await expect(card.locator('.weibo-card-summary')).toHaveText(`正文${'字'.repeat(120)}完整结尾。`);
  await expect(card.locator('.weibo-card-header .weibo-card-link')).toHaveAttribute(
    'href',
    'https://weibo.com/1/share',
  );
  await expect(card.locator('.weibo-card-header .weibo-card-link')).toHaveAttribute(
    'rel',
    'noopener noreferrer',
  );
  await expect(card.locator('.weibo-card-header .weibo-card-link')).toHaveText('查看微博');

  await expect(page.locator('[data-mid="3"] .weibo-card-author')).toHaveText('另一个人');
  await expect(page.locator('[data-mid="3"] .weibo-card-link')).toHaveCount(0);
});

test('chat_renders_shared_and_retweeted_weibo_emoji_like_group_messages', async ({ page }) => {
  const items = makeMessages(1, 2, '消息');
  const text = '正文[嘻嘻][话筒][话筒][不存在] https://example.com/[话筒]';
  items[0].text = text;
  items[1].mediaType = 14;
  items[1].urlObjects = [
    {
      status: {
        text: `<b>${text}</b>`,
        retweeted_status: { text },
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await chat.openChat(page);

  for (const body of [
    page.locator('[data-mid="1"] .bubble'),
    page.locator('[data-mid="2"] .weibo-card-summary').first(),
    page.locator('.weibo-card-retweet .weibo-card-summary'),
  ]) {
    const emojis = body.locator('img.emoji');
    await expect(emojis).toHaveCount(3);
    await expect(emojis.first()).toHaveAttribute('alt', '[嘻嘻]');
    await expect(emojis.nth(1)).toHaveAttribute('alt', '[话筒]');
    await expect(emojis.last()).toHaveAttribute('alt', '[话筒]');
    await expect(emojis.last()).toHaveJSProperty('naturalWidth', 16);
    await expect(body).toContainText('[不存在]');
    await expect(body.locator('a')).toHaveAttribute('href', 'https://example.com/[话筒]');
    await expect(body.locator('a img, b')).toHaveCount(0);
  }
});

test('chat_renders_emoji_when_shared_weibo_full_text_replaces_preview', async ({ page }) => {
  const items = makeMessages(1, 1, '分享微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    { status: { idstr: '5357643507961089', isLongText: true, text: '预览[嘻嘻]' } },
  ];
  chat.messagesByGid.set(1, items);
  let releaseResponse!: () => void;
  const pendingResponse = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route('**/chat/messages/weiboText?*', async (route) => {
    await pendingResponse;
    await route.fulfill({ json: { text: '完整正文[话筒][不存在]' } });
  });
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await chat.openChat(page);

  const body = page.locator('.weibo-card-summary');
  try {
    await expect(body.locator('img.emoji')).toHaveAttribute('alt', '[嘻嘻]');
    releaseResponse();
    await expect(body).toContainText('完整正文');
    await expect(body).toContainText('[不存在]');
    await expect(body.locator('img.emoji')).toHaveAttribute('alt', '[话筒]');
    await expect(body.locator('img.emoji')).toHaveJSProperty('naturalWidth', 16);
  } finally {
    releaseResponse();
  }
});

test('chat_shows_shared_weibo_avatar_and_all_pictures_with_original_viewer', async ({ page }) => {
  const items = makeMessages(1, 1, '分享微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '5357643507961089',
        text: '带有两张图片的微博。',
        user: { screen_name: '配图作者', avatar_large: 'https://tvax1.sinaimg.cn/author.jpg' },
        pic_ids: ['first-picture', 'second-picture'],
        original_pic: 'http://wx2.sinaimg.cn/large/first-picture.gif',
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  const card = page.locator('[data-mid="1"] .weibo-card');
  const avatar = card.locator('.weibo-card-avatar img');
  await expect(avatar).toHaveAttribute(
    'src',
    '/chat/image?url=https%3A%2F%2Ftvax1.sinaimg.cn%2Fauthor.jpg',
  );
  await expect(avatar).toHaveJSProperty('naturalWidth', 48);
  const pictures = card.getByRole('button', { name: /查看微博图片/ });
  await expect(pictures).toHaveCount(2);
  await expect(pictures.nth(1).locator('img')).toHaveAttribute(
    'src',
    '/chat/image?url=http%3A%2F%2Fwx2.sinaimg.cn%2Fbmiddle%2Fsecond-picture.jpg',
  );
  await expect(pictures.nth(1).locator('img')).toHaveJSProperty('naturalWidth', 48);
  await expect(pictures.nth(1)).toHaveCSS('width', '120px');
  await expect(pictures.nth(1)).toHaveCSS('height', '120px');
  await pictures.nth(1).click();
  const viewer = page.locator('.messages-shell dialog.image-viewer');
  await expect(viewer).toHaveJSProperty('open', true);
  await expect(viewer.locator('img')).toHaveAttribute(
    'src',
    '/chat/image?url=http%3A%2F%2Fwx2.sinaimg.cn%2Flarge%2Fsecond-picture.jpg',
  );
  await page.keyboard.press('Escape');
  await expect(pictures.nth(1)).toBeFocused();
  expect(chat.requests.filter((value) => /weiboText|\/weibo\/blog\//.test(value))).toEqual([]);
});

for (const context of ['messages', 'history'] as const) {
  test(`chat_shows_retweeted_weibo_avatar_and_pictures_in_${context}`, async ({ page }) => {
    const items = makeMessages(1, 1, '分享微博');
    items[0].mediaType = 14;
    items[0].urlObjects = [
      {
        status: {
          text: '转发时的评论。',
          user: { screen_name: '转发者' },
          retweeted_status: {
            text: '<b>原微博正文。</b>',
            user: {
              screen_name: '原作者',
              avatar_hd: 'https://tvax1.sinaimg.cn/original-author.jpg',
            },
            original_pic: 'http://wx3.sinaimg.cn/large/original-picture.gif',
          },
        },
      },
    ];
    chat.messagesByGid.set(1, items);
    await chat.openChat(page);
    const container =
      context === 'messages'
        ? page.locator('.messages-shell')
        : page.locator('dialog.history-dialog');
    if (context === 'history') {
      await page.getByRole('button', { name: '📜 聊天记录' }).click();
      await container.getByLabel('开始日期').fill('2026-08-05');
      await container.getByLabel('结束日期').fill('2026-08-07');
      await container.getByRole('button', { name: '🔍 查询' }).click();
      await container.locator('.history-result').click();
    }

    const card = container.locator('[data-mid="1"] .weibo-card');
    await expect(card.locator('.weibo-card-summary').first()).toHaveText('转发时的评论。');
    await expect(card.locator('.weibo-card-avatar').first()).toHaveText('转');
    const retweet = card.locator('.weibo-card-retweet');
    await expect(retweet.locator('.weibo-card-author')).toHaveText('原作者');
    await expect(retweet.locator('.weibo-card-avatar img')).toHaveAttribute(
      'src',
      '/chat/image?url=https%3A%2F%2Ftvax1.sinaimg.cn%2Foriginal-author.jpg',
    );
    await expect(retweet.locator('.weibo-card-summary')).toHaveText('原微博正文。');
    await expect(retweet.locator('.weibo-card-summary b')).toHaveCount(0);
    const picture = retweet.getByRole('button', { name: '查看微博图片 1', exact: true });
    await expect(picture.locator('img')).toHaveAttribute(
      'src',
      '/chat/image?url=http%3A%2F%2Fwx3.sinaimg.cn%2Fbmiddle%2Foriginal-picture.gif',
    );
    await picture.click();
    const viewer = container.locator('dialog.image-viewer');
    await expect(viewer).toHaveJSProperty('open', true);
    await expect(viewer.locator('img')).toHaveAttribute(
      'src',
      '/chat/image?url=http%3A%2F%2Fwx3.sinaimg.cn%2Flarge%2Foriginal-picture.gif',
    );
    await page.keyboard.press('Escape');
    await expect(picture).toBeFocused();
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);
  });
}

for (const context of ['messages', 'history'] as const) {
  for (const retweeted of [false, true]) {
    test(`chat_switches_shared_weibo_pictures_in_${context}_retweeted_${retweeted}`, async ({
      page,
    }, testInfo) => {
      const items = makeMessages(1, 1, '分享微博');
      items[0].mediaType = 14;
      const status = { text: '多图微博', pic_ids: ['first-picture', 'second-picture'] };
      items[0].urlObjects = [
        { status: retweeted ? { text: '转发', retweeted_status: status } : status },
      ];
      chat.messagesByGid.set(1, items);
      await chat.openChat(page);
      const container =
        context === 'messages'
          ? page.locator('.messages-shell')
          : page.locator('dialog.history-dialog');
      if (context === 'history') {
        await page.getByRole('button', { name: '📜 聊天记录' }).click();
        await container.getByLabel('开始日期').fill('2026-08-05');
        await container.getByLabel('结束日期').fill('2026-08-07');
        await container.getByRole('button', { name: '🔍 查询' }).click();
        await container.locator('.history-result').click();
      }
      const trigger = container.getByRole('button', { name: '查看微博图片 2', exact: true });
      await trigger.click();
      const viewer = container.locator('dialog.image-viewer');
      const image = viewer.getByAltText('消息原图');
      await expect(image).toHaveAttribute('src', /second-picture/);
      await expect(viewer.locator('.viewer-counter')).toHaveText('2 / 2');
      await viewer.getByRole('button', { name: '下一张', exact: true }).click();
      await expect(image).toHaveAttribute('src', /first-picture/);
      await expect(viewer.locator('.viewer-counter')).toHaveText('1 / 2');
      await viewer.getByRole('button', { name: '上一张', exact: true }).click();
      await expect(image).toHaveAttribute('src', /second-picture/);
      await page.keyboard.press('ArrowLeft');
      await expect(image).toHaveAttribute('src', /first-picture/);
      await page.keyboard.press('ArrowRight');
      await expect(image).toHaveAttribute('src', /second-picture/);
      await expect(image).toBeVisible();
      await viewer.screenshot({ path: testInfo.outputPath('weibo-gallery.png') });
      await page.keyboard.press('Escape');
      await expect(trigger).toBeFocused();
      await container.getByRole('button', { name: '查看微博图片 1', exact: true }).click();
      await expect(image).toHaveAttribute('src', /first-picture/);
      await expect(viewer.locator('.viewer-counter')).toHaveText('1 / 2');
    });
  }
}

test('chat_keeps_deleted_retweeted_weibo_readable_without_author_or_pictures', async ({ page }) => {
  const items = makeMessages(1, 1, '分享微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        text: '转发评论。',
        user: { screen_name: '转发者' },
        retweeted_status: { text: '抱歉，此微博已被删除。', user: null, pic_ids: null },
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  const retweet = page.locator('.weibo-card-retweet');
  await expect(retweet).toHaveText('抱歉，此微博已被删除。');
  await expect(retweet.locator('.weibo-card-avatar, img, button')).toHaveCount(0);
});

test('chat_loads_shared_long_weibo_in_full_and_reuses_it_across_cards', async ({ page }) => {
  const rawWeiboRequests: string[] = [];
  page.on('request', (request) => {
    if (new URL(request.url()).pathname.startsWith('/weibo/blog/'))
      rawWeiboRequests.push(request.url());
  });
  const items = makeMessages(1, 3, '分享微博');
  for (const item of items) {
    item.mediaType = 14;
    item.urlObjects = [
      {
        status: {
          idstr: '5357643507961089',
          isLongText: item.mid !== 3,
          user: { screen_name: '原作者' },
          text: '接口只返回了前半段。',
        },
        url_ori: 'https://weibo.com/1/share',
      },
    ];
  }
  chat.messagesByGid.set(1, items);
  chat.holdPredicate = (url) => url.pathname === '/chat/messages/weiboText';
  await chat.openChat(page);

  await expect(page.locator('[data-mid="1"] .weibo-card-summary')).toHaveText(
    '接口只返回了前半段。',
  );
  await expect(page.locator('[data-mid="1"] .weibo-card').getByRole('status')).toHaveText(
    '正在加载微博全文……',
  );
  chat.releaseHeld();
  await expect(page.locator('[data-mid="1"] .weibo-card-summary')).toHaveText(LONG_WEIBO_TEXT);
  await expect(page.locator('[data-mid="2"] .weibo-card-summary')).toHaveText(LONG_WEIBO_TEXT);
  await expect(page.locator('[data-mid="3"] .weibo-card-summary')).toHaveText(
    '接口只返回了前半段。',
  );
  expect(await page.locator('[data-mid="1"] .weibo-card-summary').textContent()).toBe(
    LONG_WEIBO_TEXT,
  );
  expect(chat.requests.filter((value) => value.includes('/chat/messages/weiboText'))).toEqual([
    'GET /chat/messages/weiboText?gid=1&mid=1',
  ]);
  expect(rawWeiboRequests).toEqual([]);
});

test('chat_loads_the_original_weibo_text_and_video_cover_inside_the_repost', async ({ page }) => {
  const items = makeMessages(1, 3, '分享微博');
  for (const item of items) item.mediaType = 14;
  const original = {
    idstr: '5357643507961089',
    isLongText: true,
    text: '内层预览 http://t.cn/example',
    page_info: { object_type: 'video' },
  };
  items[0].urlObjects = [{ status: { idstr: '11', text: '外层评论', retweeted_status: original } }];
  items[1].urlObjects = [{ status: { idstr: '12', text: '重复转发', retweeted_status: original } }];
  items[2].urlObjects = [
    {
      status: {
        idstr: '13',
        text: '视频分享',
        extend_info: { video_summary: { video_oid: 'video-id' } },
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  const coverRequests: URL[] = [];
  const originalVideoUrl = 'https://weibo.com/tv/show/1034:123';
  const sharedVideoUrl = 'https://weibo.com/tv/show/1034:456';
  let releaseCover = () => {};
  const coverReady = new Promise<void>((resolve) => {
    releaseCover = resolve;
  });
  const textRequests: URL[] = [];
  await page.route('**/chat/messages/weiboText?*', async (route) => {
    textRequests.push(new URL(route.request().url()));
    await route.fulfill(
      textRequests.length === 1
        ? { status: 503, json: { msg: '微博全文暂不可用。' } }
        : { json: { text: '内层完整正文。' } },
    );
  });
  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('variant') === 'weiboVideo') {
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    coverRequests.push(url);
    await coverReady;
    await route.fulfill({
      headers: {
        'Content-Type': 'image/svg+xml',
        'X-Weibo-Video-Url': url.searchParams.has('retweeted') ? originalVideoUrl : sharedVideoUrl,
      },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="240" height="600"/>',
    });
  });
  await page
    .context()
    .route('https://weibo.com/tv/show/**', (route) => route.fulfill({ body: 'video' }));
  await chat.openChat(page);

  const card = page.locator('[data-mid="1"] .weibo-card');
  const retweet = card.locator('.weibo-card-retweet');
  const cover = retweet.locator('.weibo-card-video-cover');
  let placeholderSize: [number, number];
  try {
    await expect(cover).toBeVisible();
    placeholderSize = await cover.evaluate((el) => [el.clientWidth, el.clientHeight]);
    expect(placeholderSize[1]).toBeGreaterThan(0);
  } finally {
    releaseCover();
  }
  await expect(card.locator(':scope > .weibo-card-summary')).toHaveText('外层评论');
  await expect(retweet.getByRole('alert')).toHaveCount(1);
  await expect(retweet.locator('.weibo-card-summary')).toHaveText(original.text);
  await retweet.getByRole('button', { name: '重试加载全文' }).click();
  await expect(retweet.locator('.weibo-card-summary')).toHaveText('内层完整正文。');
  expect(textRequests.map((url) => url.searchParams.get('retweeted'))).toEqual(['true', 'true']);
  for (const mid of [1, 2]) {
    const button = page
      .locator(`[data-mid="${mid}"] .weibo-card-retweet`)
      .getByRole('button', { name: '播放原微博视频' });
    await expect(button.locator('span')).toHaveText('▶');
    const picture = button.locator('img');
    await expect(picture).toHaveAttribute('data-loaded', 'true');
    const frame = (await button.boundingBox())!;
    const image = (await picture.boundingBox())!;
    expect(image.y + image.height).toBeLessThanOrEqual(frame.y + frame.height + 1);
  }
  const loadedSize = await cover.evaluate((el) => [el.clientWidth, el.clientHeight]);
  expect(loadedSize[1]).toBe(placeholderSize[1]);
  expect(loadedSize[0]).toBeLessThan(placeholderSize[0]);
  await expect(card.getByRole('button', { name: '播放微博视频', exact: true })).toHaveCount(0);
  await expect(
    page.locator('[data-mid="3"] .weibo-card').getByRole('button', { name: '播放微博视频' }),
  ).toBeVisible();
  const before = page.url();
  await retweet.getByRole('button', { name: '播放原微博视频' }).press('Enter');
  const player = retweet.locator('video');
  await expect(player).toHaveAttribute(
    'src',
    '/chat/media?gid=1&mid=1&variant=weiboVideo&retweeted=true',
  );
  await expect
    .poll(() => player.evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
  expect(page.context().pages()).toEqual([page]);
  await expect(page).toHaveURL(before);
  expect(
    coverRequests
      .map((url) => [url.searchParams.get('variant'), url.searchParams.get('retweeted')])
      .sort(),
  ).toEqual([
    ['weiboCover', null],
    ['weiboCover', 'true'],
  ]);
});

test('chat_weibo_card_renders_mixed_videos_and_images_with_unified_player', async ({ page }) => {
  const coverIndices: string[] = [];
  const items = makeMessages(1, 1, '混排微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '5375394012206524',
        text: '双视频加双图混排',
        biz_ids: [230444, 230444],
        pic_ids: ['picA', 'picB'],
      },
    },
  ];
  chat.messagesByGid.set(1, items);

  await page.route('**/chat/image?*', (route) =>
    route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200"/>',
    }),
  );
  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    const variant = url.searchParams.get('variant');
    const videoIndex = url.searchParams.get('videoIndex') ?? '0';
    if (variant === 'weiboVideo') {
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    coverIndices.push(videoIndex);
    await route.fulfill({
      headers: {
        'Content-Type': 'image/svg+xml',
        'X-Weibo-Video-Duration': videoIndex === '1' ? '6' : '9',
      },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"/>',
    });
  });

  await chat.openChat(page);

  const grid = page.locator('[data-mid="1"] .weibo-card-media-grid');
  await expect(grid).toHaveAttribute('data-columns', '4');
  await expect(grid.locator('.weibo-card-video-tile')).toHaveCount(2);
  await expect(grid.locator('.weibo-card-picture')).toHaveCount(2);
  await expect(grid.locator('.video-duration-badge').nth(0)).toHaveText('00:09');
  await expect(grid.locator('.video-duration-badge').nth(1)).toHaveText('00:06');
  expect(coverIndices.sort()).toEqual(['0', '1']);

  await grid.locator('.weibo-card-video-tile').nth(0).click();
  const playerBox = page.locator('[data-mid="1"] .weibo-card-mixed-player');
  await expect(playerBox).toBeVisible();
  expect(await playerBox.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight])).toEqual([
    356, 200,
  ]);
  await expect(grid).toHaveClass(/compact/);
  await expect(playerBox.locator('video')).toHaveAttribute(
    'src',
    '/chat/media?gid=1&mid=1&variant=weiboVideo',
  );

  await grid.locator('.weibo-card-video-tile').nth(1).click();
  await expect(playerBox.locator('video')).toHaveAttribute(
    'src',
    '/chat/media?gid=1&mid=1&variant=weiboVideo&videoIndex=1',
  );

  await page.locator('[data-mid="1"] .weibo-card-mixed-close').click();
  await expect(playerBox).toHaveCount(0);
  await expect(grid).not.toHaveClass(/compact/);
});

test('chat_keeps_playback_available_when_a_known_weibo_video_has_no_cover', async ({ page }) => {
  const items = makeMessages(1, 2, '分享微博');
  for (const item of items) item.mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '11',
        text: '没有封面的视频',
        extend_info: { video_summary: { video_oid: 'video-id' } },
      },
    },
  ];
  items[1].urlObjects = [{ status: { idstr: '12', text: '普通短链 https://t.cn/example' } }];
  chat.messagesByGid.set(1, items);
  let missingCovers = 0;
  await page.route('**/chat/media?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('variant') === 'weiboVideo') {
      return route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
    }
    missingCovers += 1;
    return route.fulfill({ status: 404 });
  });
  await chat.openChat(page);

  await expect.poll(() => missingCovers).toBe(1);
  await expect(page.locator('[data-mid="2"] .weibo-card-video-cover')).toHaveCount(0);
  const videoCard = page.locator('[data-mid="1"] .weibo-card');
  await videoCard.getByRole('button', { name: '播放微博视频' }).click();
  await expect
    .poll(() => videoCard.locator('video').evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
});

test('chat_detects_shared_weibo_video_from_biz_ids_without_page_info', async ({ page }) => {
  const items = makeMessages(1, 2, '分享微博');
  for (const item of items) item.mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '5374153906717096',
        text: '只有 biz_ids 的视频 http://t.cn/AXHTOHEO',
        biz_ids: [230444],
      },
    },
  ];
  items[1].urlObjects = [
    {
      status: {
        idstr: '5325300754027355',
        text: '非视频短链 http://t.cn/RV9q7Y5',
        biz_ids: [100101],
      },
    },
  ];
  chat.messagesByGid.set(1, items);
  const coverMids: string[] = [];
  await page.route('**/chat/media?*', (route) => {
    const url = new URL(route.request().url());
    if (url.searchParams.get('variant') === 'weiboVideo') {
      return route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
    }
    coverMids.push(url.searchParams.get('mid') ?? '');
    return route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>',
    });
  });
  await chat.openChat(page);

  const videoCard = page.locator('[data-mid="1"] .weibo-card');
  const button = videoCard.getByRole('button', { name: '播放微博视频' });
  await expect(button.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(page.locator('[data-mid="2"] .weibo-card-video-cover')).toHaveCount(0);
  expect(coverMids).toEqual(['1']);
  await button.click();
  await expect
    .poll(() => videoCard.locator('video').evaluate((el: HTMLVideoElement) => el.currentTime))
    .toBeGreaterThan(0);
});

test('chat_renders_shared_weibo_full_text_as_literal_text', async ({ page }) => {
  const items = makeMessages(1, 1, '分享微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    { status: { idstr: '5357643507961089', isLongText: true, text: '前半段。' } },
  ];
  chat.messagesByGid.set(1, items);
  const text =
    '<img src=x onerror="window.weiboAttack=1"><script>window.weiboAttack=2</script>完整结尾。';
  await page.route('**/chat/messages/weiboText?*', (route) => route.fulfill({ json: { text } }));
  await chat.openChat(page);

  const body = page.locator('.weibo-card-summary');
  await expect(body).toHaveText(text);
  await expect(body.locator('img, script')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { weiboAttack?: number }).weiboAttack),
  ).toBeUndefined();
});

test('chat_marks_shared_long_weibo_as_preview_after_failure_and_retries_on_click', async ({
  page,
}) => {
  const items = makeMessages(1, 1, '分享微博');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    { status: { idstr: '5357643507961089', isLongText: true, text: '接口只返回了前半段。' } },
  ];
  chat.messagesByGid.set(1, items);
  let attempts = 0;
  await page.route('**/chat/messages/weiboText?*', (route) => {
    attempts += 1;
    return route.fulfill(
      attempts === 1
        ? { status: 503, json: { msg: '微博全文暂不可用。' } }
        : { json: { text: LONG_WEIBO_TEXT } },
    );
  });
  await chat.openChat(page);

  const card = page.locator('.weibo-card');
  await expect(card.getByRole('alert')).toContainText('微博全文加载失败，当前仅显示预览。');
  await expect(card.locator('.weibo-card-summary')).toHaveText('接口只返回了前半段。');
  expect(attempts).toBe(1);
  await card.getByRole('button', { name: '重试加载全文', exact: true }).click();
  await expect(card.locator('.weibo-card-summary')).toHaveText(LONG_WEIBO_TEXT);
  await expect(card.getByRole('alert')).toHaveCount(0);
  expect(attempts).toBe(2);
});

test('chat_keeps_markup_in_message_text_literal', async ({ page }) => {
  const items = makeMessages(1, 1, '消息');
  items[0].text = '<script>window.attack=1</script><img src=x onerror="window.attack=2">';
  chat.messagesByGid.set(1, items);
  await chat.openChat(page);

  const bubble = page.locator('[data-mid="1"] .bubble');
  await expect(bubble).toContainText('<script>window.attack=1</script>');
  await expect(bubble.locator('script, img')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { attack?: number }).attack),
  ).toBeUndefined();
});
