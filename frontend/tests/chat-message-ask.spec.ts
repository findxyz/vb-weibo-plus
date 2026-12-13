import { expect, test, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';

let vite: ViteDevServer;
let baseUrl: string;

test.beforeAll(async () => {
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = vite.resolvedUrls!.local[0];
});

test.afterAll(async () => {
  await vite?.close();
});

const SAMPLE_GROUP = {
  gid: 1,
  name: 'LinkNow',
  avatar: '',
  memberCount: 3,
  maxMember: 200,
  ownerId: 10,
  admins: [],
  summary: '',
  groupType: 1,
  latestSenderName: '成员甲',
  latestMessage: '测试消息',
  messageCount: 5,
  autoCapture: true,
};

const SAMPLE_AGENT = {
  id: 'agent-1',
  name: '主力智能体',
  provider: 'acp',
  commandPath: 'C:/tools/agent.exe acp',
  proxy: '',
  model: 'neon-high',
  effort: 'high',
  createdAt: 1797070000000,
  updatedAt: 1797070000000,
};

function sseBody(events: unknown[]) {
  return events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join('');
}

async function mockCommonRoutes(page: Page) {
  await page.route('**/weibo/login/status', (route) => route.fulfill({ json: { valid: true } }));
  await page.route('**/weibo/release/current', (route) =>
    route.fulfill({ json: { currentVersion: 'weibo-plus-20261213.01' } }),
  );
  await page.route('**/weibo/release/latest**', (route) =>
    route.fulfill({
      json: {
        currentVersion: 'weibo-plus-20261213.01',
        latestVersion: 'weibo-plus-20261213.01',
        hasUpdate: false,
        releaseUrl: 'https://github.com/findxyz/vb-weibo-plus/releases',
        downloadUrl: null,
        assetName: null,
        publishedAt: null,
        notes: '',
      },
    }),
  );
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"/>',
    }),
  );
  await page.route(
    (url) => url.pathname === '/chat/groups',
    (route) => route.fulfill({ json: [SAMPLE_GROUP] }),
  );
  await page.route(
    (url) => url.pathname === '/chat/attitudes',
    (route) => route.fulfill({ json: {} }),
  );
  await page.route(
    (url) => url.pathname === '/chat/qa/sessions',
    (route) => route.fulfill({ json: { items: [], page: 1, size: 50, total: 0, hasMore: false } }),
  );
}

test('chat_message_ask_text_and_weibo_opens_new_phoenix_session', async ({ page }) => {
  await mockCommonRoutes(page);
  await page.route(
    (url) => url.pathname === '/chat/qa/agents',
    (route) => route.fulfill({ json: [SAMPLE_AGENT] }),
  );

  const weiboTextRequests: string[] = [];
  await page.route(
    (url) => url.pathname === '/chat/messages/weiboText',
    (route) => {
      const url = new URL(route.request().url());
      weiboTextRequests.push(url.search);
      const isRetweeted = url.searchParams.get('retweeted') === 'true';
      return route.fulfill({
        json: {
          text: isRetweeted
            ? '这是内层原微博的完整长文内容，包含关键细节。'
            : '这是外层转发微博的完整长文评语。',
        },
      });
    },
  );

  const qaAskPayloads: Array<{
    gid: number;
    sessionId: string | null;
    agentId: string;
    question: string;
  }> = [];
  let sessionCounter = 0;
  await page.route(
    (url) => url.pathname === '/chat/qa/stream',
    (route) => {
      const payload = route.request().postDataJSON() as {
        gid: number;
        sessionId: string | null;
        agentId: string;
        question: string;
      };
      qaAskPayloads.push(payload);
      sessionCounter += 1;
      const sid = payload.sessionId ?? `session-${sessionCounter}`;
      return route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: sseBody([
          { type: 'stage', sessionId: sid, turnId: sessionCounter, stage: 'thinking' },
          {
            type: 'delta',
            sessionId: sid,
            turnId: sessionCounter,
            delta: `成步堂回答 ${sessionCounter}`,
          },
          {
            type: 'done',
            sessionId: sid,
            turnId: sessionCounter,
            answer: `成步堂回答 ${sessionCounter}`,
          },
        ]),
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) =>
      route.fulfill({
        json: {
          items: [
            {
              mid: 200,
              gid: 1,
              msgType: 322,
              msgTypeName: '新人入群',
              mediaType: 0,
              senderId: 0,
              senderName: '粉丝群',
              senderAvatar: '',
              text: '系统防诈骗提示',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797124800000,
              savedAt: 1797124800000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '',
            },
            {
              mid: 201,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 0,
              senderId: 10,
              senderName: '成员甲',
              senderAvatar: '',
              text: '这条群聊讨论信息量很大',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797124900000,
              savedAt: 1797124900000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '',
            },
            {
              mid: 202,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 14,
              senderId: 11,
              senderName: '成员乙',
              senderAvatar: '',
              text: 'http://weibo.com/100/AbCd',
              urlObjects: [
                {
                  url_ori: 'https://weibo.com/100/AbCd',
                  status: {
                    idstr: '5550001',
                    isLongText: true,
                    user: { screen_name: '外层博主' },
                    text: '外层截断预览…',
                    retweeted_status: {
                      idstr: '5550002',
                      isLongText: true,
                      user: { screen_name: '原博作者' },
                      text: '内层截断预览…',
                    },
                  },
                },
              ],
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797125000000,
              savedAt: 1797125000000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '',
            },
            {
              mid: 203,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 1,
              senderId: 12,
              senderName: '成员丙',
              senderAvatar: '',
              text: '分享图片',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797125100000,
              savedAt: 1797125100000,
              previewUrl: '/chat/media?gid=1&mid=203&variant=preview',
              originalUrl: '/chat/media?gid=1&mid=203&variant=original',
              videoUrl: '',
              fileUrl: '',
            },
            {
              mid: 204,
              gid: 1,
              msgType: 321,
              msgTypeName: '普通消息',
              mediaType: 5,
              senderId: 13,
              senderName: '成员丁',
              senderAvatar: '',
              text: '日报.pdf',
              urlObjects: null,
              picInfos: null,
              template: null,
              templateData: null,
              recallMids: null,
              recallBy: null,
              createdAt: 1797125200000,
              savedAt: 1797125200000,
              previewUrl: '',
              originalUrl: '',
              videoUrl: '',
              fileUrl: '/chat/media?gid=1&mid=204&variant=file',
            },
          ],
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      }),
  );

  await page.route('**/chat/media**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80"/>',
    }),
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="201"]')).toBeVisible();

  await expect(page.locator('[data-mid="200"] .message-ask-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="203"] .message-ask-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="204"] .message-ask-trigger')).toHaveCount(0);
  await expect(page.locator('[data-mid="201"] .message-ask-trigger')).toHaveCount(1);
  await expect(page.locator('[data-mid="202"] .message-ask-trigger')).toHaveCount(1);

  await page.locator('.attitudes-toggle').click();
  await expect(page.locator('[data-mid="201"] .attitude-add-trigger')).toHaveCount(1);
  await expect(page.locator('[data-mid="201"] .message-ask-trigger')).toHaveCSS('opacity', '0');

  await page.locator('[data-mid="201"] .message-body-row').hover();
  await expect(page.locator('[data-mid="201"] .message-ask-trigger')).toHaveCSS('opacity', '1');
  await expect(page.locator('[data-mid="201"] .message-ask-trigger')).toBeEnabled();

  const askBox = await page.locator('[data-mid="201"] .message-ask-trigger').boundingBox();
  const attitudeBox = await page.locator('[data-mid="201"] .attitude-add-trigger').boundingBox();
  expect(askBox).not.toBeNull();
  expect(attitudeBox).not.toBeNull();
  expect(Math.abs(askBox!.y - attitudeBox!.y)).toBeLessThanOrEqual(2);
  expect(askBox!.x).toBeLessThan(attitudeBox!.x);

  await page.locator('.phoenix-companion-button').click();
  await page.locator('.phoenix-qa-input').fill('旧会话里的普通提问');
  await page.locator('.phoenix-qa-input').press('Enter');
  await expect(page.locator('.phoenix-qa-answer')).toContainText('成步堂回答 1');
  await page.locator('.phoenix-qa-close').click();
  await expect(page.locator('.phoenix-qa-dialog')).toHaveCount(0);

  await page.locator('[data-mid="201"] .message-body-row').hover();
  await page.locator('[data-mid="201"] .message-ask-trigger').click();

  const askPopover = page.locator('.message-ask-popover');
  await expect(askPopover).toBeVisible();
  await expect(askPopover.locator('.message-ask-input')).toHaveValue('请解读一下这条内容');

  await askPopover.locator('.message-ask-submit').click();
  await expect(askPopover).toHaveCount(0);
  await expect(page.locator('.phoenix-qa-dialog')).toBeVisible();
  await expect(page.locator('.phoenix-qa-turn')).toHaveCount(1);
  await expect(page.locator('.phoenix-qa-answer')).toContainText('成步堂回答 2');

  expect(qaAskPayloads).toHaveLength(2);
  expect(qaAskPayloads[1].sessionId).toBeNull();
  expect(qaAskPayloads[1].question).toContain('请解读一下这条内容');
  expect(qaAskPayloads[1].question).toContain('成员甲');
  expect(qaAskPayloads[1].question).toContain('这条群聊讨论信息量很大');

  await page.locator('.phoenix-qa-close').click();
  await page.locator('[data-mid="202"] .message-body-row').hover();
  await page.locator('[data-mid="202"] .message-ask-trigger').click();

  await expect(askPopover).toBeVisible();
  await expect(askPopover.locator('.message-ask-note')).toHaveText('将自动附带微博及转发原文');
  await askPopover.locator('.message-ask-input').fill('请分析这条转发微博的核心观点');
  await askPopover.locator('.message-ask-input').press('Enter');

  await expect(askPopover).toHaveCount(0);
  await expect(page.locator('.phoenix-qa-dialog')).toBeVisible();
  await expect(page.locator('.phoenix-qa-answer')).toContainText('成步堂回答 3');

  expect(weiboTextRequests.length).toBeGreaterThanOrEqual(2);
  expect(qaAskPayloads).toHaveLength(3);
  expect(qaAskPayloads[2].sessionId).toBeNull();
  expect(qaAskPayloads[2].question).toContain('请分析这条转发微博的核心观点');
  expect(qaAskPayloads[2].question).toContain('成员乙');
  expect(qaAskPayloads[2].question).toContain('外层博主');
  expect(qaAskPayloads[2].question).toContain('这是外层转发微博的完整长文评语。');
  expect(qaAskPayloads[2].question).toContain('原博作者');
  expect(qaAskPayloads[2].question).toContain('这是内层原微博的完整长文内容，包含关键细节。');
  expect(qaAskPayloads[2].question).toContain('https://weibo.com/100/AbCd');
});

test('chat_message_ask_disabled_when_unconfigured_or_busy_and_hidden_in_immersive_and_history', async ({
  page,
}) => {
  await mockCommonRoutes(page);

  let agents: (typeof SAMPLE_AGENT)[] = [];
  await page.route(
    (url) => url.pathname === '/chat/qa/agents',
    (route) => route.fulfill({ json: agents }),
  );

  const releaseStream: { current: (() => void) | null } = { current: null };
  await page.route(
    (url) => url.pathname === '/chat/qa/stream',
    async (route) => {
      await new Promise<void>((resolve) => {
        releaseStream.current = resolve;
      });
      await route.fulfill({
        status: 200,
        contentType: 'text/event-stream; charset=utf-8',
        body: sseBody([{ type: 'done', sessionId: 'session-busy', turnId: 1, answer: '思考完毕' }]),
      });
    },
  );

  const message = {
    mid: 301,
    gid: 1,
    msgType: 321,
    msgTypeName: '普通消息',
    mediaType: 0,
    senderId: 10,
    senderName: '成员甲',
    senderAvatar: '',
    text: '边界测试消息',
    urlObjects: null,
    picInfos: null,
    template: null,
    templateData: null,
    recallMids: null,
    recallBy: null,
    createdAt: 1797124900000,
    savedAt: 1797124900000,
    previewUrl: '',
    originalUrl: '',
    videoUrl: '',
    fileUrl: '',
  };

  await page.route(
    (url) => url.pathname === '/chat/messages/cursor',
    (route) => {
      const url = new URL(route.request().url());
      const hasCursor = url.searchParams.has('beforeMid') || url.searchParams.has('afterMid');
      return route.fulfill({
        json: {
          items: hasCursor ? [] : [message],
          size: 50,
          hasMore: false,
          nextBeforeCreatedAt: null,
          nextBeforeMid: null,
          nextAfterCreatedAt: null,
          nextAfterMid: null,
        },
      });
    },
  );

  await page.route(
    (url) => url.pathname === '/chat/messages',
    (route) =>
      route.fulfill({
        json: {
          items: [message],
          page: 1,
          size: 20,
          total: 1,
        },
      }),
  );

  await page.goto(`${baseUrl}chat/index.html`);
  await expect(page.locator('[data-mid="301"]')).toBeVisible();

  await page.locator('[data-mid="301"] .message-body-row').hover();
  const askButton = page.locator('[data-mid="301"] .message-ask-trigger');
  await expect(askButton).toBeDisabled();
  await expect(askButton).toHaveAttribute('title', '请先在成步堂中配置智能体。');

  agents = [SAMPLE_AGENT];
  await page.locator('.phoenix-companion-button').click();
  await expect(page.locator('.phoenix-qa-input')).toBeEnabled();
  await expect(askButton).toBeEnabled();

  await page.locator('.phoenix-qa-input').fill('挂起中的问题');
  await page.locator('.phoenix-qa-input').press('Enter');
  await expect(askButton).toBeDisabled();
  await expect(askButton).toHaveAttribute('title', '成步堂正在思考中，请稍候。');

  releaseStream.current?.();
  await expect(page.locator('.phoenix-qa-answer')).toContainText('思考完毕');
  await expect(askButton).toBeEnabled();
  await page.locator('.phoenix-qa-close').click();

  await page.locator('.history-open').click();
  const historyDialog = page.locator('.history-dialog');
  await expect(historyDialog).toBeVisible();
  await historyDialog.getByRole('button', { name: /查询/ }).click();
  await historyDialog.locator('.history-result').first().click();
  await expect(historyDialog.locator('[data-mid="301"]')).toBeVisible();
  await expect(historyDialog.locator('.message-ask-trigger')).toHaveCount(0);
  await historyDialog.locator('.history-close').click();

  await page.locator('.window-control.immersive').click();
  await expect(page.locator('.message-ask-trigger')).toHaveCount(0);

  await page.locator('.window-control.immersive').click();
  await expect(page.locator('[data-mid="301"] .message-ask-trigger')).toHaveCount(1);
});
