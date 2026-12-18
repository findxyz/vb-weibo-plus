import { createServer as createHttpServer, type Server, type ServerResponse } from 'node:http';
import { test, expect, type Locator, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { STORAGE_KEYS } from '../src/shared/storage-keys';
import { calendarMonthsAgo, localDateValue, shanghaiToday } from '../src/shared/date';
import {
  compareMessages,
  type AnalysisView,
  type ChatGroup,
  type ChatMessage,
} from '../src/chat/api';
import { trimMessageCache } from '../src/chat/message-cache';

const BASE_TIME = Date.parse('2026-08-05T00:00:00Z');
const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const LONG_WEIBO_TEXT = `${'长微博的完整正文。'.repeat(40)}\n\n评论区可看论文全文。`;

let backend: Server;
let vite: ViteDevServer;
let baseUrl: string;
let requests: string[];
let pageErrors: string[];
let writeRequests: string[];

let groups: ChatGroup[];
let groupsStatus: number;
let messagesByGid: Map<number, ChatMessage[]>;
let messagesStatus: Map<number, number>;
let holdPredicate: ((url: URL) => boolean) | null;
let held: { url: URL; send: () => void }[];
let mediaHoldMids: Set<number>;
let heldMedia: Map<number, () => void>;
let pollDelayMs: number;
let sendBodies: string[];
let sendStatus: number;
let onSend: (() => void) | null;
let mediaSendBodies: { url: string; body: string; contentType: string }[];
let mediaSendStatus: number;
let attitudesPayload: Record<string, { name?: string; count?: number; selected?: boolean }[]>;
let attitudesStatus: number;
let syncStatus: number;
let autoCaptureBodies: string[];
let autoCaptureStatus: number;
let loginValid: boolean;
let qrStatus: number;
let qrHold: boolean;
let analysisItems: {
  id: number;
  date: string;
  promptPreview: string;
  messageCount: number;
  createdAt: string;
}[];
let analysisDetail: AnalysisView;
let analysisDeltas: string[];
let analysisDone: AnalysisView;
let analysisStreamError: string | null;
let analysisStreamBodies: string[];
let analysisStreamDelay: number;
let qaAgents: {
  id: string;
  name: string;
  provider: string;
  commandPath: string;
  proxy: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
}[];
let qaSessions: {
  id: string;
  gid: number;
  title: string;
  agentId: string;
  provider: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
  turns: {
    id: number;
    question: string;
    answer: string;
    model: string;
    effort: string;
    status: string;
    createdAt: number;
  }[];
}[];
let qaAskBodies: string[];
let qaStopBodies: string[];
let qaStreamEvents: {
  type: string;
  sessionId: string;
  turnId?: number;
  stage?: string;
  delta?: string;
  answer?: string;
  message?: string;
}[];
let qaStreamDelay: number;

function makeGroup(gid: number, name: string, extra: Partial<ChatGroup> = {}): ChatGroup {
  return {
    gid,
    name,
    avatar: '',
    memberCount: 10,
    maxMember: 50,
    ownerId: 1,
    admins: [],
    summary: '',
    groupType: 0,
    latestSenderName: '',
    latestMessage: '',
    messageCount: 0,
    autoCapture: false,
    ...extra,
  };
}

function messageTime(mid: number) {
  return BASE_TIME + mid * 60000;
}

function makeMessages(gid: number, count: number, label: string): ChatMessage[] {
  return Array.from({ length: count }, (_, index) => {
    const mid = index + 1;
    return {
      mid,
      gid,
      msgType: 1,
      msgTypeName: '文本',
      mediaType: 0,
      senderId: 100 + (mid % 3),
      senderName: `成员${mid % 3}`,
      senderAvatar: '',
      text: `${label} ${mid}`,
      urlObjects: null,
      picInfos: null,
      template: null,
      templateData: null,
      recallMids: null,
      recallBy: null,
      createdAt: messageTime(mid),
      savedAt: messageTime(mid),
      previewUrl: '',
      originalUrl: '',
      videoUrl: '',
      fileUrl: '',
    };
  });
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=UTF-8' });
  response.end(JSON.stringify(body));
}

function buildPage(url: URL, gid: number) {
  const size = Number(url.searchParams.get('size'));
  const list = [...(messagesByGid.get(gid) ?? [])].sort(compareMessages);
  const beforeMid = url.searchParams.get('beforeMid');
  const afterMid = url.searchParams.get('afterMid');
  if (afterMid != null) {
    const afterIndex = list.findIndex((message) => message.mid > Number(afterMid));
    const start = afterIndex < 0 ? list.length : afterIndex;
    const slice = list.slice(start, start + size);
    const last = slice[slice.length - 1];
    const hasMore = start + size < list.length;
    return {
      group: groups.find((group) => group.gid === gid) ?? null,
      items: slice,
      size,
      hasMore,
      nextBeforeCreatedAt: null,
      nextBeforeMid: null,
      nextAfterCreatedAt: hasMore && last ? last.createdAt : null,
      nextAfterMid: hasMore && last ? last.mid : null,
    };
  }
  let slice: ChatMessage[];
  let hasMore: boolean;
  if (beforeMid != null) {
    const beforeIndex = list.findIndex((message) => message.mid === Number(beforeMid));
    const end = beforeIndex < 0 ? list.length : beforeIndex;
    slice = list.slice(Math.max(0, end - size), end);
    hasMore = end - size > 0;
  } else {
    slice = list.slice(Math.max(0, list.length - size));
    hasMore = list.length > slice.length;
  }
  const first = slice[0];
  return {
    group: groups.find((group) => group.gid === gid) ?? null,
    items: slice,
    size,
    hasMore,
    nextBeforeCreatedAt: hasMore && first ? first.createdAt : null,
    nextBeforeMid: hasMore && first ? first.mid : null,
    nextAfterCreatedAt: null,
    nextAfterMid: null,
  };
}

function mediaBody() {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">' +
    '<rect width="320" height="180" fill="#9cc7e8"/></svg>'
  );
}

function parseQueryTime(value: string | null) {
  return value ? Date.parse(`${value.replace(' ', 'T')}+08:00`) : null;
}

async function openChat(page: Page, lastGid?: number) {
  if (lastGid != null) {
    await page.addInitScript(
      ([key, value]: [string, number]) => {
        localStorage.setItem(key, String(value));
      },
      [STORAGE_KEYS.CHAT_LAST_GROUP, lastGid] as [string, number],
    );
  }
  await page.goto(`${baseUrl}chat/index.html`);
}

async function atBottom(page: Page) {
  return page
    .locator('.messages')
    .evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2);
}

function releaseHeld() {
  for (const { send } of held.splice(0)) send();
}

function releaseMedia(mid: number) {
  heldMedia.get(mid)?.();
  heldMedia.delete(mid);
}

test.beforeAll(async () => {
  backend = createHttpServer(async (request, response) => {
    const url = new URL(request.url!, 'http://fixture');
    const path = url.pathname;
    if (path === '/weibo/release/current') {
      sendJson(response, 200, { currentVersion: 'dev' });
      return;
    }
    if (path === '/weibo/release/latest') {
      sendJson(response, 200, {
        currentVersion: 'dev',
        latestVersion: '',
        hasUpdate: false,
        releaseName: '',
        publishedAt: '',
        releaseNotes: '',
        releaseUrl: '',
        downloadUrl: '',
      });
      return;
    }
    requests.push(`${request.method} ${request.url}`);
    if (request.method === 'POST' && path === '/chat/groups/autoCapture') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        autoCaptureBodies.push(body);
        const params = new URLSearchParams(body);
        const gid = Number(params.get('gid'));
        const enabled = params.get('enabled') === 'true';
        const send = () => {
          if (autoCaptureStatus !== 200) {
            sendJson(response, autoCaptureStatus, {
              msg: autoCaptureStatus === 404 ? '本地群聊不存在。' : '自动同步设置失败',
            });
            return;
          }
          groups = groups.map((group) =>
            group.gid === gid ? { ...group, autoCapture: enabled } : group,
          );
          sendJson(response, 200, { gid, autoCapture: enabled });
        };
        if (holdPredicate?.(url)) {
          held.push({ url, send });
          return;
        }
        send();
      });
      return;
    }
    if (path === '/chat/groups') {
      const send = () =>
        sendJson(
          response,
          groupsStatus,
          groupsStatus === 200 ? groups : { msg: '本地群聊暂时不可用' },
        );
      if (holdPredicate?.(url)) {
        held.push({ url, send });
        return;
      }
      send();
      return;
    }
    if (path === '/weibo/login/status') {
      sendJson(response, 200, { valid: loginValid });
      return;
    }
    if (path === '/chat/messages/weiboText') {
      const send = () => sendJson(response, 200, { text: LONG_WEIBO_TEXT });
      if (holdPredicate?.(url)) {
        held.push({ url, send });
        return;
      }
      send();
      return;
    }
    if (request.method === 'POST' && path === '/weibo/login/qr') {
      const send = () => {
        if (qrStatus === 200) {
          sendJson(response, 200, {});
          return;
        }
        sendJson(response, qrStatus, { msg: '扫码登录失败' });
      };
      if (qrHold) {
        held.push({ url, send });
        return;
      }
      send();
      return;
    }
    if (path === '/weibo/login/qr/image') {
      response.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
      response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180">' +
          '<rect width="180" height="180" fill="#ffffff"/></svg>',
      );
      return;
    }
    if (path === '/chat/analyses' && request.method === 'GET') {
      const page = Number(url.searchParams.get('page')) || 1;
      const size = Number(url.searchParams.get('size')) || 20;
      const offset = (page - 1) * size;
      sendJson(response, 200, {
        items: analysisItems.slice(offset, offset + size),
        page,
        size,
        total: analysisItems.length,
      });
      return;
    }
    if (request.method === 'POST' && path === '/chat/analyses/stream') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        analysisStreamBodies.push(body);
        response.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-store',
        });
        if (analysisStreamError) {
          response.write(`event: error\ndata: ${analysisStreamError}\n\n`);
          response.end();
          return;
        }
        let index = 0;
        const writeNext = () => {
          if (index < analysisDeltas.length) {
            response.write(`event: delta\ndata: ${analysisDeltas[index++]}\n\n`);
            setTimeout(writeNext, 60);
            return;
          }
          setTimeout(() => {
            response.write(`event: done\ndata: ${JSON.stringify(analysisDone)}\n\n`);
            response.end();
          }, 400);
        };
        setTimeout(writeNext, analysisStreamDelay);
      });
      return;
    }
    if (request.method === 'GET' && path.startsWith('/chat/analyses/')) {
      const id = Number(path.slice('/chat/analyses/'.length));
      if (!Number.isSafeInteger(id) || id <= 0) {
        sendJson(response, 404, { msg: '分析不存在' });
        return;
      }
      sendJson(response, 200, { ...analysisDetail, id });
      return;
    }
    if (
      request.method === 'POST' &&
      (path === '/chat/messages/sendImage' || path === '/chat/messages/sendVideo')
    ) {
      let body = '';
      const contentType = request.headers['content-type'] ?? '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        mediaSendBodies.push({ url: path, body, contentType });
        if (mediaSendStatus === 200) onSend?.();
        sendJson(response, mediaSendStatus, mediaSendStatus === 200 ? {} : { msg: '附件发送失败' });
      });
      return;
    }
    if (request.method === 'POST' && path === '/chat/messages/send') {
      let body = '';
      request.on('data', (chunk) => {
        body += chunk;
      });
      request.on('end', () => {
        sendBodies.push(body);
        if (sendStatus === 200) onSend?.();
        sendJson(
          response,
          sendStatus,
          sendStatus === 200
            ? {}
            : {
                msg: sendStatus === 409 ? '已发出但本地同步失败' : '发送失败',
              },
        );
      });
      return;
    }
    if (request.method === 'POST' && path === '/chat/since') {
      const send = () => {
        if (syncStatus === 204) {
          response.writeHead(204);
          response.end();
          return;
        }
        sendJson(response, syncStatus, { msg: '同步失败' });
      };
      if (holdPredicate?.(url)) {
        held.push({ url, send });
        return;
      }
      send();
      return;
    }
    if (path === '/chat/messages') {
      const gid = Number(url.searchParams.get('gid'));
      const page = Number(url.searchParams.get('page')) || 1;
      const size = Number(url.searchParams.get('size')) || 20;
      const start = parseQueryTime(url.searchParams.get('start'));
      const end = parseQueryTime(url.searchParams.get('end'));
      const sender = url.searchParams.get('senderName');
      const keyword = url.searchParams.get('keyword');
      const filtered = [...(messagesByGid.get(gid) ?? [])]
        .sort(compareMessages)
        .filter((message) => {
          if (start != null && message.createdAt < start) return false;
          if (end != null && message.createdAt > end) return false;
          if (sender && message.senderName !== sender) return false;
          if (keyword && !(message.text ?? '').includes(keyword)) return false;
          return true;
        });
      const offset = (page - 1) * size;
      const send = () =>
        sendJson(response, 200, {
          group: null,
          items: filtered.slice(offset, offset + size),
          page,
          size,
          total: filtered.length,
        });
      if (holdPredicate?.(url)) {
        held.push({ url, send });
        return;
      }
      send();
      return;
    }
    if (path === '/chat/messages/cursor') {
      const gid = Number(url.searchParams.get('gid'));
      const status = messagesStatus.get(gid) ?? 200;
      const send = () => {
        if (status !== 200) {
          sendJson(response, status, { msg: '本地消息暂时不可用' });
          return;
        }
        sendJson(response, 200, buildPage(url, gid));
      };
      if (holdPredicate?.(url)) {
        held.push({ url, send });
        return;
      }
      const isLatest = !url.searchParams.has('beforeMid') && !url.searchParams.has('afterMid');
      if (isLatest && pollDelayMs > 0) {
        setTimeout(send, pollDelayMs);
        return;
      }
      send();
      return;
    }
    if (path === '/chat/qa/agents' && request.method === 'GET') {
      sendJson(response, 200, qaAgents);
      return;
    }
    if (path === '/chat/qa/agents' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        name: string;
        provider: string;
        commandPath: string;
        proxy: string;
        model: string;
        effort: string;
      };
      const created = {
        id: `agent-${qaAgents.length + 1}`,
        name: body.name,
        provider: body.provider,
        commandPath: body.commandPath,
        proxy: body.proxy ?? '',
        model: body.model ?? '',
        effort: body.effort ?? '',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME,
      };
      qaAgents = [created, ...qaAgents];
      sendJson(response, 200, created);
      return;
    }
    if (path === '/chat/qa/agents/models' && request.method === 'POST') {
      sendJson(response, 200, {
        models: [
          { value: 'neon-medium', name: 'Gemini 4 Neon (Medium)' },
          { value: 'neon-high', name: 'Gemini 4 Neon (High)' },
        ],
        efforts: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      });
      return;
    }
    if (
      path.startsWith('/chat/qa/agents/') &&
      path.endsWith('/models') &&
      request.method === 'GET'
    ) {
      sendJson(response, 200, {
        models: [
          { value: 'neon-medium', name: 'Gemini 4 Neon (Medium)' },
          { value: 'neon-high', name: 'Gemini 4 Neon (High)' },
        ],
        efforts: [
          { value: 'low', name: 'Low' },
          { value: 'medium', name: 'Medium' },
        ],
      });
      return;
    }
    if (path.startsWith('/chat/qa/agents/') && request.method === 'PUT') {
      const id = decodeURIComponent(path.slice('/chat/qa/agents/'.length));
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        name: string;
        provider: string;
        commandPath: string;
        proxy: string;
        model: string;
        effort: string;
      };
      const updated = {
        id,
        name: body.name,
        provider: body.provider,
        commandPath: body.commandPath,
        proxy: body.proxy ?? '',
        model: body.model ?? '',
        effort: body.effort ?? '',
        createdAt: BASE_TIME,
        updatedAt: BASE_TIME + 1000,
      };
      qaAgents = qaAgents.map((item) => (item.id === id ? updated : item));
      sendJson(response, 200, updated);
      return;
    }
    if (path.startsWith('/chat/qa/agents/') && request.method === 'DELETE') {
      const id = decodeURIComponent(path.slice('/chat/qa/agents/'.length));
      qaAgents = qaAgents.filter((item) => item.id !== id);
      response.writeHead(204);
      response.end();
      return;
    }
    if (path === '/chat/qa/sessions' && request.method === 'GET') {
      const gid = Number(url.searchParams.get('gid'));
      const scope = url.searchParams.get('scope') ?? 'all';
      const pageNum = Math.max(1, Number(url.searchParams.get('page') ?? '1'));
      const sizeNum = Math.max(1, Number(url.searchParams.get('size') ?? '5'));
      const cutoff = Date.now() - 3 * 24 * 60 * 60 * 1000;
      const all = qaSessions.filter((item) => {
        if (item.gid !== gid) return false;
        if (scope === 'recent') return item.updatedAt >= cutoff;
        if (scope === 'history') return item.updatedAt < cutoff;
        return true;
      });
      const startIndex = (pageNum - 1) * sizeNum;
      const slice = all
        .slice(startIndex, startIndex + sizeNum)
        .map(({ turns: _turns, ...summary }) => summary);
      sendJson(response, 200, {
        items: slice,
        page: pageNum,
        size: sizeNum,
        total: all.length,
        hasMore: startIndex + sizeNum < all.length,
      });
      return;
    }
    if (path.startsWith('/chat/qa/sessions/') && request.method === 'GET') {
      const id = decodeURIComponent(path.slice('/chat/qa/sessions/'.length));
      const gid = Number(url.searchParams.get('gid'));
      const found = qaSessions.find((item) => item.id === id && item.gid === gid);
      sendJson(response, found ? 200 : 404, found ?? { msg: '问答会话不存在。' });
      return;
    }
    if (path === '/chat/qa/stop' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      qaStopBodies.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(204);
      response.end();
      return;
    }
    if (path === '/chat/qa/stream' && request.method === 'POST') {
      const chunks: Buffer[] = [];
      for await (const chunk of request) chunks.push(chunk as Buffer);
      qaAskBodies.push(Buffer.concat(chunks).toString('utf8'));
      response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
      for (const item of qaStreamEvents) {
        if (qaStreamDelay > 0) await new Promise((resolve) => setTimeout(resolve, qaStreamDelay));
        response.write(`event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`);
      }
      response.end();
      return;
    }
    if (path === '/chat/attitudes') {
      const mids = (url.searchParams.get('mids') ?? '').split(',');
      const result: typeof attitudesPayload = {};
      for (const mid of mids) if (attitudesPayload[mid]) result[mid] = attitudesPayload[mid];
      sendJson(
        response,
        attitudesStatus,
        attitudesStatus === 200 ? result : { msg: '表态读取失败' },
      );
      return;
    }
    if (path === '/chat/media') {
      const mid = Number(url.searchParams.get('mid'));
      const send = () => {
        response.writeHead(200, {
          'Content-Type': 'image/svg+xml',
          'Cache-Control': 'max-age=86400, private',
        });
        response.end(mediaBody());
      };
      if (mediaHoldMids.has(mid)) {
        heldMedia.set(mid, send);
        return;
      }
      send();
      return;
    }
    if (path === '/chat/image') {
      response.writeHead(200, { 'Content-Type': 'image/svg+xml' });
      response.end(
        '<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48"><rect width="48" height="48" fill="#4ba7ec"/></svg>',
      );
      return;
    }
    response.writeHead(404);
    response.end();
  });
  await new Promise<void>((resolve) => backend.listen(0, '127.0.0.1', resolve));
  const address = backend.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP server address');
  process.env.API_PROXY_TARGET = `http://127.0.0.1:${address.port}`;
  vite = await createServer({ server: { host: '127.0.0.1', port: 0 } });
  await vite.listen();
  baseUrl = vite.resolvedUrls!.local[0];
});

test.afterAll(async () => {
  await vite?.close();
  await new Promise<void>((resolve) => backend?.close(() => resolve()));
  delete process.env.API_PROXY_TARGET;
});

test.beforeEach(({ page }) => {
  requests = [];
  pageErrors = [];
  writeRequests = [];
  groups = [makeGroup(1, '第一群'), makeGroup(2, '第二群')];
  groupsStatus = 200;
  messagesByGid = new Map();
  messagesStatus = new Map();
  holdPredicate = null;
  held = [];
  mediaHoldMids = new Set();
  heldMedia = new Map();
  pollDelayMs = 0;
  sendBodies = [];
  sendStatus = 200;
  onSend = null;
  mediaSendBodies = [];
  mediaSendStatus = 200;
  attitudesPayload = {};
  attitudesStatus = 200;
  syncStatus = 204;
  autoCaptureBodies = [];
  autoCaptureStatus = 200;
  loginValid = true;
  qrStatus = 200;
  qrHold = false;
  analysisItems = [];
  analysisDetail = {
    id: 1,
    gid: 1,
    date: '2026-10-17',
    prompt: '总结今天群聊',
    result: '## 结论\n\n- 要点一\n- 要点二',
    messageCount: 12,
    createdAt: '2026-10-17 09:00',
  };
  analysisDeltas = ['## 结论\n\n', '- 要点一\n', '- 要点二'];
  analysisDone = { ...analysisDetail, result: analysisDeltas.join('') };
  analysisStreamError = null;
  analysisStreamBodies = [];
  analysisStreamDelay = 60;
  qaAgents = [];
  qaSessions = [];
  qaAskBodies = [];
  qaStopBodies = [];
  qaStreamEvents = [];
  qaStreamDelay = 40;
  page.on('pageerror', (error) => pageErrors.push(error.message));
  page.on('request', (request) => {
    if (['GET', 'HEAD'].includes(request.method())) return;
    // 发送与历史采集是业务写操作，单独记录；其他写请求仍由 afterEach 拦截。
    if (request.method() === 'POST' && request.url().includes('/chat/messages/send')) return;
    if (request.method() === 'POST' && request.url().includes('/chat/since')) return;
    if (request.method() === 'POST' && request.url().includes('/weibo/login/qr')) return;
    if (request.method() === 'POST' && request.url().includes('/chat/analyses')) return;
    if (request.method() === 'POST' && request.url().includes('/chat/groups/autoCapture')) return;
    if (['POST', 'PUT', 'DELETE'].includes(request.method()) && request.url().includes('/chat/qa/'))
      return;
    writeRequests.push(`${request.method()} ${request.url()}`);
  });
});

test.afterEach(() => {
  expect(pageErrors).toEqual([]);
  expect(writeRequests).toEqual([]);
});

test('formal_chat_entry_refreshes_and_retires_the_preview_document', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '正式消息'));
  const response = await page.goto(`${baseUrl}chat/index.html`);
  expect(response?.status()).toBe(200);
  await expect(page.getByRole('heading', { name: '微博群聊 - 第一群' })).toBeVisible();
  await expect(page.locator('.messages')).toContainText('正式消息 3');
  await page.reload();
  await expect(page.locator('.messages')).toContainText('正式消息 3');
  expect((await page.request.get(`${baseUrl}preview/chat/index.html`)).status()).toBe(404);
});

test('chat_selects_the_saved_group_and_lands_on_the_newest_messages', async ({
  page,
}, testInfo) => {
  messagesByGid.set(1, makeMessages(1, 60, '群一'));
  messagesByGid.set(2, makeMessages(2, 60, '群二'));
  await openChat(page, 2);

  await expect(page.getByRole('heading', { name: '微博群聊 - 第二群' })).toBeVisible();
  await expect(page.locator('.group-row.active .group-name')).toHaveText('第二群');
  await expect(page.locator('.message')).toHaveCount(50);
  await expect(page.locator('.message').last()).toContainText('群二 60');
  await expect.poll(() => atBottom(page)).toBe(true);
  const polled = requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(polled.slice(0, 2)).toEqual([
    'GET /chat/groups',
    'GET /chat/messages/cursor?gid=2&size=50',
  ]);

  await page.waitForTimeout(2500);
  const afterPoll = requests.filter((value) => !value.includes('/weibo/login/status'));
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
  messagesByGid.set(1, makeMessages(1, 800, '消息'));
  await openChat(page);

  await expect(page.locator('.message')).toHaveCount(50);
  await expect(page.locator('.message').last()).toHaveAttribute('data-mid', '800');

  // 连续向上翻页到 400 条，DOM 仍受 360 条窗口上限约束。
  for (let index = 1; index <= 7; index += 1) {
    await page.locator('.messages').evaluate((element) => {
      element.scrollTop = 0;
    });
    await expect
      .poll(() => requests.filter((value) => value.includes('beforeMid=')).length)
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
  messagesByGid.set(1, makeMessages(1, 120, '消息'));
  holdPredicate = (url) => url.searchParams.has('beforeMid');
  await openChat(page);

  await expect(page.locator('.message').last()).toContainText('消息 120');
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => held.length).toBe(1);
  const anchorTop = await page
    .locator('[data-mid="71"]')
    .evaluate((element) => element.getBoundingClientRect().top);

  const request = held[0].url;
  expect(request.searchParams.get('gid')).toBe('1');
  expect(request.searchParams.get('size')).toBe('50');
  expect(request.searchParams.get('beforeMid')).toBe('71');
  expect(Number(request.searchParams.get('beforeCreatedAt'))).toBe(messageTime(71));

  await page.locator('.messages').evaluate((element) => element.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(200);
  expect(held).toHaveLength(1);

  releaseHeld();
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
  messagesByGid.set(1, items);
  mediaHoldMids = new Set([60, 50]);
  await openChat(page);

  await expect(page.locator('[data-mid="60"] img')).toHaveCount(1);
  await expect.poll(() => heldMedia.size).toBe(2);
  await expect.poll(() => atBottom(page)).toBe(true);

  releaseMedia(60);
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

  releaseMedia(50);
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
  messagesByGid.set(1, []);
  await openChat(page);

  await expect(page.locator('.message')).toHaveCount(0);
  await expect(page.locator('.messages').getByRole('status')).toHaveText('这个群还没有本地消息。');
  const polled = requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(polled.slice(0, 2)).toEqual([
    'GET /chat/groups',
    'GET /chat/messages/cursor?gid=1&size=50',
  ]);
});

test('chat_explains_an_empty_group_list_without_requesting_messages', async ({ page }) => {
  groups = [];
  await openChat(page);

  await expect(page.getByRole('status')).toHaveText('暂无群聊数据');
  await expect(page.locator('.messages-state')).toHaveText('暂无群聊。');
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeDisabled();
  await expect(page.getByRole('button', { name: '😊 表情' })).toBeDisabled();
  await expect(page.getByRole('button', { name: /图片/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: /视频/ })).toBeDisabled();
  const groupRequests = requests.filter((value) => !value.includes('/weibo/login/status'));
  expect(groupRequests.length).toBeGreaterThanOrEqual(1);
  expect(groupRequests.every((value) => value === 'GET /chat/groups')).toBe(true);
});

test('chat_plays_video_in_place_without_navigation', async ({ page }) => {
  const items = makeMessages(1, 2, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[1].previewUrl = '/chat/media?gid=1&mid=2&variant=preview';
  items[1].videoUrl = '/chat/media?gid=1&mid=2&variant=video';
  items[1].mediaType = 10;
  items[1].text = '分享视频';
  messagesByGid.set(1, items);
  await openChat(page);

  await expect(page.locator('[data-mid="1"] button.media-preview')).toHaveCount(1);
  await expect(page.locator('[data-mid="1"] video')).toHaveCount(0);
  await expect(page.locator('[data-mid="2"] button.video-preview')).toHaveCount(1);
  await expect(page.locator('[data-mid="2"] button.video-preview span')).toHaveCount(1);
  await expect(page.locator('[data-mid="2"] .bubble')).toHaveCount(0);

  await page.locator('[data-mid="2"] button.video-preview').click();
  const video = page.locator('[data-mid="2"] video.message-video');
  await expect(video).toHaveAttribute('src', '/chat/media?gid=1&mid=2&variant=video');
  await expect(video).toHaveAttribute('controls', '');
  await expect(page.locator('[data-mid="2"] button.video-preview')).toHaveCount(0);
  expect(page.url()).toContain('/chat/index.html');
});

test('chat_opens_original_image_and_closes_with_escape_or_backdrop', async ({ page }) => {
  const items = makeMessages(1, 1, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  messagesByGid.set(1, items);
  await openChat(page);

  const trigger = page.locator('[data-mid="1"] button.media-preview');
  const dialog = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.locator('img')).toHaveAttribute(
    'src',
    '/chat/media?gid=1&mid=1&variant=original',
  );
  await expect(dialog.locator('img')).toBeVisible();
  await expect(dialog.locator('.image-viewer-state')).toHaveText('');
  const scrollTop = await page.locator('.messages').evaluate((element) => element.scrollTop);

  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveJSProperty('open', true);
  await expect(trigger).toBeFocused();
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(scrollTop);

  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await page.mouse.click(5, 5);
  await expect(dialog).not.toHaveJSProperty('open', true);
  await expect(page.locator('article.message[data-mid="1"]')).toBeVisible();
});

test('chat_reserves_gif_sticker_space_before_the_image_loads', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const gif = Buffer.from(
    '474946383961c8006400800000ff000000ff002c00000000010001000002024401003b',
    'hex',
  );
  const items = makeMessages(1, 2, '消息');
  items[0] = {
    ...items[0],
    text: '[动画表情]',
    mediaType: 15,
    previewUrl: '/chat/image?url=https%3A%2F%2Fwx3.sinaimg.cn%2Flarge%2Fslow-sticker.gif',
  };
  messagesByGid.set(1, items);
  let releaseGif!: () => void;
  const pendingGif = new Promise<void>((resolve) => {
    releaseGif = resolve;
  });
  await page.route('**/chat/image?*slow-sticker.gif', async (route) => {
    await pendingGif;
    await route.fulfill({ contentType: 'image/gif', body: gif });
  });
  await openChat(page);

  const preview = page.locator('[data-mid="1"] button.media-preview');
  const image = preview.locator('img');
  const nextMessage = page.locator('[data-mid="2"]');
  try {
    await expect(preview).toBeVisible();
    const before = (await preview.boundingBox())!;
    const nextBefore = (await nextMessage.boundingBox())!;
    expect(before.height).toBeGreaterThan(100);
    await expect(image).toHaveCSS('opacity', '0');

    releaseGif();
    await expect(image).toHaveJSProperty('naturalWidth', 200);
    await expect(image).toHaveCSS('transition-property', 'opacity');
    await expect(image).toHaveCSS('opacity', '1');
    const after = (await preview.boundingBox())!;
    expect(after.y).toBe(before.y);
    expect(after.height).toBe(before.height);
    expect(after.width).toBe(240);
    expect((await nextMessage.boundingBox())!.y).toBe(nextBefore.y);
  } finally {
    releaseGif();
  }
});

test('chat_loops_a_gif_sticker_after_its_first_playback', async ({ page }) => {
  const gif = Buffer.from(
    '47494638376101000100800000ff000000ff00' +
      '21f90400140000002c0000000001000100000202440100' +
      '21f90400140000002c00000000010001000002024c01003b',
    'hex',
  );
  const url = '/chat/image?url=https%3A%2F%2Fwx3.sinaimg.cn%2Flarge%2Fsticker.gif';
  const [message] = makeMessages(1, 1, '[动画表情]');
  messagesByGid.set(1, [{ ...message, mediaType: 15, previewUrl: url, originalUrl: url }]);
  await page.route('**/chat/image?*sticker.gif', (route) =>
    route.fulfill({ contentType: 'image/gif', body: gif }),
  );
  await openChat(page);

  async function expectLoop(image: Locator) {
    await expect(image).toBeVisible();
    await expect(image).toHaveJSProperty('naturalWidth', 1);
    await page.waitForTimeout(500);
    const frame = await image.screenshot();
    await expect
      .poll(async () => (await image.screenshot()).equals(frame), {
        timeout: 2000,
        intervals: [50, 50, 50],
      })
      .toBe(false);
  }

  const trigger = page.locator('article[data-mid="1"]').getByRole('button', { name: '查看原图' });
  await expectLoop(trigger.locator('img'));
  await trigger.click();
  await expectLoop(page.getByAltText('消息原图'));
});

for (const context of ['messages', 'history'] as const) {
  test(`chat_image_viewer_keeps_preview_until_original_is_decoded_in_${context}`, async ({
    page,
  }) => {
    const items = makeMessages(1, 1, '图片消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    messagesByGid.set(1, items);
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
    await openChat(page);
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
    const response = page.waitForResponse((url) => url.url().includes('variant=original'));
    await container.locator('[data-mid="1"] button.media-preview').click();
    await response;
    const viewer = container.locator('dialog.image-viewer');
    await expect
      .poll(() =>
        viewer.getByAltText('消息原图').evaluate((image) => (image as HTMLImageElement).complete),
      )
      .toBe(true);
    await expect(viewer.getByAltText('消息预览')).toBeVisible();
    await expect(viewer.getByAltText('消息原图')).toBeHidden();
    await page.evaluate(() =>
      (window as Window & { releaseImageDecode?: () => void }).releaseImageDecode?.(),
    );
    await expect(viewer.getByAltText('消息原图')).toBeVisible();
    await expect(viewer.getByAltText('消息预览')).toHaveCount(0);
  });

  test(`chat_image_viewer_shows_preview_while_original_is_pending_in_${context}`, async ({
    page,
  }) => {
    const items = makeMessages(1, 1, '图片消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    messagesByGid.set(1, items);
    let releaseOriginal!: () => void;
    const pending = new Promise<void>((resolve) => {
      releaseOriginal = resolve;
    });
    await page.route(/\/chat\/media\?.*variant=original/, async (route) => {
      await pending;
      await route.fulfill({ contentType: 'image/svg+xml', body: mediaBody() });
    });
    await openChat(page);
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
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    await expect
      .poll(() =>
        trigger.locator('img').evaluate((image) => (image as HTMLImageElement).naturalWidth),
      )
      .toBeGreaterThan(0);
    const viewer = container.locator('dialog.image-viewer');
    try {
      await trigger.click();
      await expect(viewer.getByAltText('消息预览')).toBeVisible({ timeout: 1000 });
      await expect(viewer.getByRole('status')).toHaveText('');
      await expect(viewer.getByAltText('消息原图')).toBeHidden();
      releaseOriginal();
      await expect(viewer.getByAltText('消息原图')).toBeVisible();
      await expect(viewer.getByAltText('消息预览')).toHaveCount(0);
      await expect(viewer.getByRole('status')).toHaveText('');
    } finally {
      releaseOriginal();
    }
  });
  test(`chat_image_viewer_zooms_and_drags_in_${context}`, async ({ page }) => {
    const items = makeMessages(1, 1, '长图消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    messagesByGid.set(1, items);
    await page.route(/\/chat\/media\?.*variant=original/, (route) =>
      route.fulfill({
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="2400" height="3600"><text x="30" y="80" font-size="48">群聊长图</text></svg>',
      }),
    );
    await openChat(page);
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
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    const viewer = container.locator('dialog.image-viewer');
    await trigger.click();
    const image = viewer.getByAltText('消息原图');
    await expect(image).toBeVisible();
    const initial = (await image.boundingBox())!;
    const scrollTop = await page.locator('.messages').evaluate((element) => element.scrollTop);
    await image.hover();
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => (await image.boundingBox())!.height)
      .toBeGreaterThan(initial.height * 1.5);
    const zoomed = (await image.boundingBox())!;
    await page.mouse.down();
    await page.mouse.move(720, 500, { steps: 5 });
    await page.mouse.up();
    await expect(viewer).toHaveJSProperty('open', true);
    await expect.poll(async () => Math.round((await image.boundingBox())!.x - zoomed.x)).toBe(80);
    await image.dblclick({ position: { x: zoomed.width / 2, y: zoomed.height / 2 } });
    await expect.poll(() => image.boundingBox()).toEqual(initial);
    await image.hover();
    await page.mouse.wheel(0, -400);
    await expect
      .poll(async () => (await image.boundingBox())!.height)
      .toBeGreaterThan(initial.height);
    await page.keyboard.press('Escape');
    await expect(trigger).toBeFocused();
    expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(
      scrollTop,
    );
    await trigger.click();
    await expect.poll(() => image.boundingBox()).toEqual(initial);
    await page.mouse.click(5, 5);
    await expect(viewer).not.toHaveJSProperty('open', true);
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);
  });

  test(`chat_image_viewer_closes_from_top_right_button_in_${context}`, async ({ page }) => {
    const items = makeMessages(1, 1, '带关闭按钮的原图');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
    messagesByGid.set(1, items);
    await openChat(page);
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
    const trigger = container.locator('[data-mid="1"] button.media-preview');
    const viewer = container.locator('dialog.image-viewer');
    const closeButton = viewer.getByRole('button', { name: '关闭原图', exact: true });
    await trigger.click();
    const image = viewer.getByAltText('消息原图');
    await expect(image).toBeVisible();
    await expect(closeButton).toBeVisible();
    const box = (await closeButton.boundingBox())!;
    expect(box.y).toBeCloseTo(16, 0);
    expect(box.x + box.width).toBeCloseTo(1280 - 16, 0);

    await closeButton.click();
    await expect(viewer).not.toHaveJSProperty('open', true);
    await expect(trigger).toBeFocused();
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);

    await trigger.click();
    await expect(image).toBeVisible();
    await image.hover();
    await page.mouse.wheel(0, -400);
    await closeButton.click();
    await expect(viewer).not.toHaveJSProperty('open', true);
    if (context === 'history') await expect(container).toHaveJSProperty('open', true);
  });
}

test('chat_cached_original_does_not_flash_a_preview_when_reopened', async ({ page }) => {
  const items = makeMessages(1, 1, '图片消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  messagesByGid.set(1, items);
  await openChat(page);
  const trigger = page.locator('.messages-shell [data-mid="1"] button.media-preview');
  const viewer = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.evaluate(() => {
    const observed = window as Window & { previewFlashed?: boolean };
    observed.previewFlashed = false;
    new MutationObserver((records) => {
      if (
        records.some((record) =>
          [...record.addedNodes].some(
            (node) => node instanceof HTMLImageElement && node.alt === '消息预览',
          ),
        )
      )
        observed.previewFlashed = true;
    }).observe(document.body, { childList: true, subtree: true });
  });
  await trigger.click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  expect(
    await page.evaluate(() => (window as Window & { previewFlashed?: boolean }).previewFlashed),
  ).toBe(false);
});

test('chat_reuses_original_image_when_reopened_from_history', async ({ page }) => {
  const items = makeMessages(1, 1, '图片消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  messagesByGid.set(1, items);
  await openChat(page);
  const viewer = page.locator('.messages-shell dialog.image-viewer');
  await page.locator('.messages-shell [data-mid="1"] button.media-preview').click();
  await expect(viewer.getByAltText('消息原图')).toBeVisible();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const history = page.locator('dialog.history-dialog');
  await history.getByLabel('开始日期').fill('2026-08-05');
  await history.getByLabel('结束日期').fill('2026-08-07');
  await history.getByRole('button', { name: '🔍 查询' }).click();
  await history.locator('.history-result').click();
  await history.locator('[data-mid="1"] button.media-preview').click();
  await expect(history.locator('dialog.image-viewer').getByAltText('消息原图')).toBeVisible();
  expect(requests.filter((request) => request === `GET ${items[0].originalUrl}`)).toHaveLength(1);
});

for (const close of ['button', 'escape'] as const) {
  test(`chat_stops_history_video_when_closed_by_${close}`, async ({ page }) => {
    const items = makeMessages(1, 1, '视频消息');
    items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
    items[0].videoUrl = '/tests/fixtures/history-video.mp4';
    messagesByGid.set(1, items);
    await openChat(page);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    const history = page.locator('dialog.history-dialog');
    await history.getByLabel('开始日期').fill('2026-08-05');
    await history.getByLabel('结束日期').fill('2026-08-07');
    await history.getByRole('button', { name: '🔍 查询' }).click();
    await history.locator('.history-result').click();
    await history.getByRole('button', { name: '播放视频' }).click();
    const video = await history
      .locator('video')
      .evaluateHandle((element) => element as HTMLVideoElement);
    await video.evaluate((element) => {
      element.loop = true;
      return element.play();
    });
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(false);
    if (close === 'button') await history.getByRole('button', { name: '关闭聊天记录' }).click();
    else await page.keyboard.press('Escape');
    await expect(history).not.toHaveJSProperty('open', true);
    await expect.poll(() => video.evaluate((element) => element.paused)).toBe(true);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    await expect(history.locator('video')).toHaveCount(0);
  });
}

test('chat_shows_viewer_load_failure_and_can_reopen', async ({ page }) => {
  const items = makeMessages(1, 1, '消息');
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  messagesByGid.set(1, items);
  await page.route(/\/chat\/media\?.*variant=original/, (route) =>
    route.fulfill({
      status: 404,
      contentType: 'text/plain',
      body: 'missing',
    }),
  );
  await openChat(page);

  const trigger = page.locator('[data-mid="1"] button.media-preview');
  const dialog = page.locator('.messages-shell dialog.image-viewer');
  await trigger.click();
  await expect(dialog.locator('.image-viewer-state')).toHaveText('原图加载失败，请关闭后重试。');
  await expect(dialog.locator('img')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(dialog).not.toHaveJSProperty('open', true);

  await trigger.click();
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.locator('.image-viewer-state')).toHaveText('原图加载失败，请关闭后重试。');
});

test('chat_links_urls_and_renders_known_emoji', async ({ page }) => {
  const items = makeMessages(1, 2, '消息');
  items[0].text = '前文 https://example.com/a?b=1。后文 [doge] [不存在] [/abc.png]';
  items[1].text = '结尾 https://example.com/x.';
  messagesByGid.set(1, items);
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
  await openChat(page);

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
  messagesByGid.set(1, items);
  await openChat(page);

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
  messagesByGid.set(1, items);
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await openChat(page);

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
  messagesByGid.set(1, items);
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
  await openChat(page);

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
  messagesByGid.set(1, items);
  await openChat(page);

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
  expect(requests.filter((value) => /weiboText|\/weibo\/blog\//.test(value))).toEqual([]);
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
    messagesByGid.set(1, items);
    await openChat(page);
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
      messagesByGid.set(1, items);
      await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);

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
  messagesByGid.set(1, items);
  holdPredicate = (url) => url.pathname === '/chat/messages/weiboText';
  await openChat(page);

  await expect(page.locator('[data-mid="1"] .weibo-card-summary')).toHaveText(
    '接口只返回了前半段。',
  );
  await expect(page.locator('[data-mid="1"] .weibo-card').getByRole('status')).toHaveText(
    '正在加载微博全文……',
  );
  releaseHeld();
  await expect(page.locator('[data-mid="1"] .weibo-card-summary')).toHaveText(LONG_WEIBO_TEXT);
  await expect(page.locator('[data-mid="2"] .weibo-card-summary')).toHaveText(LONG_WEIBO_TEXT);
  await expect(page.locator('[data-mid="3"] .weibo-card-summary')).toHaveText(
    '接口只返回了前半段。',
  );
  expect(await page.locator('[data-mid="1"] .weibo-card-summary').textContent()).toBe(
    LONG_WEIBO_TEXT,
  );
  expect(requests.filter((value) => value.includes('/chat/messages/weiboText'))).toEqual([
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
  messagesByGid.set(1, items);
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
  await openChat(page);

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

test('chat_video_frames_keep_fixed_height_and_adapt_width_without_letterboxing', async ({
  page,
}) => {
  const items = makeMessages(1, 6, '视频演示');
  items[0].mediaType = 14;
  items[0].urlObjects = [
    {
      status: {
        idstr: '1001',
        text: '竖屏微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[1].mediaType = 14;
  items[1].urlObjects = [
    {
      status: {
        idstr: '1002',
        text: '横屏微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[2].mediaType = 10;
  items[2].text = '分享视频';
  items[2].previewUrl = '/chat/media?gid=1&mid=3&variant=preview';
  items[2].videoUrl = '/chat/media?gid=1&mid=3&variant=video';
  items[3].mediaType = 10;
  items[3].text = '分享视频';
  items[3].previewUrl = '/chat/media?gid=1&mid=4&variant=preview';
  items[3].videoUrl = '/chat/media?gid=1&mid=4&variant=video';
  items[4].mediaType = 14;
  items[4].urlObjects = [
    {
      status: {
        idstr: '1003',
        text: '超宽微博视频',
        biz_ids: [230444],
      },
    },
  ];
  items[5].mediaType = 10;
  items[5].text = '分享视频';
  items[5].previewUrl = '/chat/media?gid=1&mid=6&variant=preview';
  items[5].videoUrl = '/chat/media?gid=1&mid=6&variant=video';
  messagesByGid.set(1, items);

  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    const mid = Number(url.searchParams.get('mid'));
    const variant = url.searchParams.get('variant');
    if (variant === 'video' || variant === 'weiboVideo') {
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    const svg =
      mid === 1 || mid === 3
        ? '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="160"/>'
        : mid === 5 || mid === 6
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="508" height="200"/>'
          : '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>';
    await route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: svg,
    });
  });

  await page.setViewportSize({ width: 1280, height: 1500 });
  await openChat(page);

  const portraitCard = page.locator('[data-mid="1"] .weibo-card-video-cover');
  const landscapeCard = page.locator('[data-mid="2"] .weibo-card-video-cover');
  const portraitDirect = page.locator('[data-mid="3"] button.video-preview');
  const landscapeDirect = page.locator('[data-mid="4"] button.video-preview');
  const ultrawideCard = page.locator('[data-mid="5"] .weibo-card-video-cover');
  const ultrawideDirect = page.locator('[data-mid="6"] button.video-preview');

  await portraitCard.scrollIntoViewIfNeeded();
  await expect(portraitCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(landscapeCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(portraitDirect.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(landscapeDirect.locator('img')).toHaveAttribute('data-loaded', 'true');
  await ultrawideCard.scrollIntoViewIfNeeded();
  await expect(ultrawideCard.locator('img')).toHaveAttribute('data-loaded', 'true');
  await expect(ultrawideDirect.locator('img')).toHaveAttribute('data-loaded', 'true');

  await expect
    .poll(() => portraitCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([113, 200]);
  await expect
    .poll(() => landscapeCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => portraitDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([113, 200]);
  await expect
    .poll(() => landscapeDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => ultrawideCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect
    .poll(() => ultrawideDirect.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]))
    .toEqual([356, 200]);
  await expect(ultrawideCard).toHaveAttribute('data-fit', 'contain');
  await expect(ultrawideCard.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect(ultrawideDirect).toHaveAttribute('data-fit', 'contain');
  await expect(ultrawideDirect.locator('img')).toHaveCSS('object-fit', 'contain');
  await expect(landscapeDirect).not.toHaveAttribute('data-fit', 'contain');
  await expect(landscapeDirect.locator('img')).toHaveCSS('object-fit', 'cover');

  await portraitDirect.click();
  const directPlayer = page.locator('[data-mid="3"] video.message-video');
  await expect(directPlayer).toBeVisible();
  await expect(directPlayer).toHaveAttribute('playsinline', '');
  expect(
    await directPlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await portraitCard.locator('button.video-preview').click();
  await expect(portraitCard.locator('video')).toBeVisible();
  expect(
    await portraitCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await ultrawideDirect.click();
  const ultrawideDirectPlayer = page.locator('[data-mid="6"] video.message-video');
  await expect(ultrawideDirectPlayer).toBeVisible();
  expect(
    await ultrawideDirectPlayer.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
  await ultrawideCard.locator('button.video-preview').click();
  await expect(ultrawideCard.locator('video')).toBeVisible();
  expect(
    await ultrawideCard.evaluate((el: HTMLElement) => [el.offsetWidth, el.offsetHeight]),
  ).toEqual([356, 200]);
});

test('chat_direct_video_falls_back_to_cover_and_status_on_playback_error', async ({ page }) => {
  let failVideo = true;
  const items = makeMessages(1, 1, '分享视频');
  items[0].mediaType = 10;
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].videoUrl = '/chat/media?gid=1&mid=1&variant=video';
  messagesByGid.set(1, items);

  await page.route('**/chat/media?*', async (route) => {
    const url = new URL(route.request().url());
    const variant = url.searchParams.get('variant');
    if (variant === 'video') {
      if (failVideo) {
        await route.fulfill({ status: 502, contentType: 'text/plain', body: 'upstream error' });
        return;
      }
      await route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
      return;
    }
    await route.fulfill({
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"/>',
    });
  });

  await openChat(page);

  const preview = page.locator('[data-mid="1"] button.video-preview');
  await expect(preview.locator('img')).toHaveAttribute('data-loaded', 'true');
  await preview.click();
  await expect(page.locator('[data-mid="1"] [role="status"]')).toHaveText('视频播放失败。');
  await expect(preview).toBeVisible();
  await expect(page.locator('[data-mid="1"] video.message-video')).toHaveCount(0);

  failVideo = false;
  await preview.click();
  await expect(page.locator('[data-mid="1"] [role="status"]')).toHaveCount(0);
  await expect(page.locator('[data-mid="1"] video.message-video')).toBeVisible();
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
  messagesByGid.set(1, items);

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

  await openChat(page);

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
  messagesByGid.set(1, items);
  let missingCovers = 0;
  await page.route('**/chat/media?*', (route) => {
    if (new URL(route.request().url()).searchParams.get('variant') === 'weiboVideo') {
      return route.fulfill({ path: 'tests/fixtures/history-video.mp4', contentType: 'video/mp4' });
    }
    missingCovers += 1;
    return route.fulfill({ status: 404 });
  });
  await openChat(page);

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
  messagesByGid.set(1, items);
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
  await openChat(page);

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
  messagesByGid.set(1, items);
  const text =
    '<img src=x onerror="window.weiboAttack=1"><script>window.weiboAttack=2</script>完整结尾。';
  await page.route('**/chat/messages/weiboText?*', (route) => route.fulfill({ json: { text } }));
  await openChat(page);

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
  messagesByGid.set(1, items);
  let attempts = 0;
  await page.route('**/chat/messages/weiboText?*', (route) => {
    attempts += 1;
    return route.fulfill(
      attempts === 1
        ? { status: 503, json: { msg: '微博全文暂不可用。' } }
        : { json: { text: LONG_WEIBO_TEXT } },
    );
  });
  await openChat(page);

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
  messagesByGid.set(1, items);
  await openChat(page);

  const bubble = page.locator('[data-mid="1"] .bubble');
  await expect(bubble).toContainText('<script>window.attack=1</script>');
  await expect(bubble.locator('script, img')).toHaveCount(0);
  expect(
    await page.evaluate(() => (window as Window & { attack?: number }).attack),
  ).toBeUndefined();
});

test('chat_polls_new_messages_without_moving_the_viewport', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  messagesByGid.set(1, items);
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const pill = page.getByRole('button', { name: '有新消息', exact: true });
  const messages = page.locator('.messages');

  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(page.locator('[data-mid="61"]')).toBeInViewport();

  mediaHoldMids.add(62);
  items.push({
    ...makeMessages(1, 62, '消息')[61],
    previewUrl: '/chat/media?gid=1&mid=62&variant=preview',
  });
  await expect(page.locator('[data-mid="62"]')).toBeInViewport();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(pill).toBeHidden();
  await expect.poll(() => heldMedia.has(62)).toBe(true);
  await page.keyboard.press('Shift');
  releaseMedia(62);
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
  messagesByGid.set(1, items);
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const bottom = page.getByRole('button', { name: '滚到最新消息', exact: true });
  await bottom.click();
  await expect(bottom).toHaveAccessibleDescription('正在跟随新消息');
  const messages = page.locator('.messages');
  const readingPosition = await messages.evaluate((element) => element.scrollTop);
  holdPredicate = (url) =>
    url.pathname === '/chat/messages/cursor' && !url.searchParams.has('beforeMid');
  await expect.poll(() => held.length).toBe(1);

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  items.push(makeMessages(1, 61, '消息')[60]);
  holdPredicate = null;
  releaseHeld();
  await expect(page.getByRole('button', { name: '有新消息', exact: true })).toBeVisible();
  expect(await messages.evaluate((element) => element.scrollTop)).toBe(readingPosition);
  await page.evaluate(() => {
    Reflect.deleteProperty(document, 'hidden');
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(bottom).toHaveAccessibleDescription('滚到最新消息并跟随');
});

test('chat_closes_following_when_switching_groups_or_reloading', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 60, '群一'));
  const secondGroup = makeMessages(2, 60, '群二');
  messagesByGid.set(2, secondGroup);
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');
  const before = await page.locator('.messages').evaluate((element) => element.scrollTop);
  pollDelayMs = 2000;

  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  items.push(...makeMessages(1, 63, '消息').slice(60));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));

  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 6000 });
  expect(requests.some((value) => value.includes('afterMid='))).toBe(true);
  expect(await page.locator('.messages').evaluate((element) => element.scrollTop)).toBe(before);
});

test('chat_preserves_the_last_read_message_after_a_large_return_catch_up', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await openChat(page);
  await expect.poll(() => atBottom(page)).toBe(true);
  const lastRead = page.locator('[data-mid="60"]');
  const before = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
  await page.evaluate(() => window.dispatchEvent(new Event('blur')));
  messagesByGid.set(1, makeMessages(1, 660, '消息'));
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
    messagesByGid.set(1, makeMessages(1, initialCount, '消息'));
    await openChat(page);
    await expect.poll(() => atBottom(page)).toBe(true);
    const lastRead = page.locator(`[data-mid="${initialCount}"]`);
    const before = await lastRead.evaluate((element) => element.getBoundingClientRect().top);
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    for (let batch = 1; batch <= 3; batch += 1) {
      const count = initialCount + batch * 100;
      messagesByGid.set(1, makeMessages(1, count, '消息'));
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
  messagesByGid.set(1, items);
  await openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  messagesStatus.set(1, 500);
  await page.waitForTimeout(1300);
  messagesStatus.delete(1);
  items.push(makeMessages(1, 61, '消息')[60]);
  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 9000 });
});

test('chat_filters_groups_locally_without_changing_the_conversation', async ({ page }) => {
  groups = [
    makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '早上好' }),
    makeGroup(2, '第二群', { latestSenderName: '乙', latestMessage: '晚上好' }),
  ];
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);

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
  groups = [
    makeGroup(1, '第一群', { latestSenderName: '成员A', latestMessage: '早上好', messageCount: 3 }),
    makeGroup(2, '第二群', { latestSenderName: '', latestMessage: '一条消息', messageCount: 2 }),
  ];
  messagesByGid.set(1, makeMessages(1, 5, '消息'));
  await openChat(page);

  await expect(page.locator('.group-row').first()).toContainText('成员A：早上好');
  await expect(page.locator('.group-size')).toContainText('+ 3 条消息');
  await expect(page.locator('.current-message-count')).toHaveText('3');
  await expect(page.locator('.current-message-count')).not.toHaveClass(/size-flash/);
  const before = await page.locator('.messages').evaluate((element) => element.scrollTop);

  groups[0] = makeGroup(1, '第一群', {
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
  groups = [makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '旧' })];
  messagesByGid.set(1, makeMessages(1, 1, '消息'));
  await openChat(page);
  await expect(page.locator('.group-row')).toHaveCount(1);

  groupsStatus = 503;
  await page.waitForTimeout(1600);
  await expect(page.locator('.group-row')).toHaveCount(1);
  await expect(page.getByRole('alert')).toHaveCount(0);

  groups[0] = makeGroup(1, '第一群', { latestSenderName: '甲', latestMessage: '新' });
  groupsStatus = 200;
  await expect(page.locator('.group-row')).toContainText('甲：新', { timeout: 4000 });
});

test('chat_sends_text_on_enter_and_refreshes_immediately', async ({ page }) => {
  const items = makeMessages(1, 60, '消息');
  messagesByGid.set(1, items);
  onSend = () => {
    const extra = makeMessages(1, 61, '消息')[60];
    extra.text = '你好';
    items.push(extra);
  };
  await openChat(page);
  await expect(page.locator('.message').last()).toContainText('消息 60');

  const input = page.getByRole('textbox', { name: '输入消息' });
  await input.fill('你好');
  await input.press('Enter');

  await expect.poll(() => sendBodies.length).toBe(1);
  const body = new URLSearchParams(sendBodies[0]);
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });

  await input.fill('第一行');
  await input.press('Shift+Enter');
  await input.type('第二行');
  expect(await input.inputValue()).toBe('第一行\n第二行');
  expect(sendBodies).toHaveLength(0);

  await input.fill('   ');
  await input.press('Enter');
  await page.waitForTimeout(200);
  expect(sendBodies).toHaveLength(0);
});

test('chat_ignores_enter_while_composing_with_ime', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });

  await input.fill('你好');
  await input.dispatchEvent('keydown', { key: 'Enter', isComposing: true });
  await input.dispatchEvent('keydown', { key: 'Enter', keyCode: 229 });
  await page.waitForTimeout(200);
  expect(sendBodies).toHaveLength(0);
  await expect(input).toHaveValue('你好');

  await input.press('Enter');
  await expect.poll(() => sendBodies.length).toBe(1);
});

test('chat_keeps_the_text_when_sending_fails', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息' });
  const hint = page.locator('.composer-hint');

  sendStatus = 500;
  await input.fill('失败内容');
  await input.press('Enter');
  await expect(hint).toHaveText('发送失败');
  await expect(input).toHaveValue('失败内容');
  await expect(input).toBeFocused();

  sendStatus = 409;
  await input.press('Enter');
  await expect(hint).toHaveText('已发出但本地同步失败');
  await expect(input).toHaveValue('失败内容');
});

test('chat_inserts_emoji_at_the_cursor_and_closes_the_panel', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#f4a51d"/></svg>',
    }),
  );
  await openChat(page);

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
  messagesByGid.set(1, items);
  onSend = () => {
    const extra = makeMessages(1, 6, '消息')[5];
    extra.text = '新图片';
    items.push(extra);
  };
  await openChat(page);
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
  await expect.poll(() => mediaSendBodies.length).toBe(1);
  expect(mediaSendBodies[0].url).toBe('/chat/messages/sendImage');
  expect(mediaSendBodies[0].contentType).toContain('multipart/form-data');
  expect(mediaSendBodies[0].body).toContain('pic.png');
  expect(mediaSendBodies[0].body).toContain('name="gid"');
  await expect(page.locator('.composer-attachment')).toHaveCount(0);
  await expect(page.getByRole('textbox', { name: '输入消息' })).toBeVisible();
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送内容 / Shift+Enter 换行');

  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 3000 });
  await pill.click();
  await expect(page.locator('[data-mid="6"]')).toContainText('新图片');
});

test('chat_sends_a_video_attachment', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await page.locator('input[accept="video/mp4"]').setInputFiles({
    name: 'clip.mp4',
    mimeType: 'video/mp4',
    buffer: MP4_BYTES,
  });

  await expect(page.locator('.composer-attachment video')).toHaveCount(1);
  await expect(page.locator('.composer-hint')).toHaveText('按下 Enter 发送视频');
  await page.locator('.composer-attachment').press('Enter');
  await expect.poll(() => mediaSendBodies.length).toBe(1);
  expect(mediaSendBodies[0].url).toBe('/chat/messages/sendVideo');
  expect(mediaSendBodies[0].body).toContain('clip.mp4');
  await expect(page.locator('.composer-attachment')).toHaveCount(0);
});

test('chat_removes_a_pending_attachment', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await page.locator('input[accept="image/*"]').setInputFiles({
    name: 'pic.png',
    mimeType: 'image/png',
    buffer: PNG_BYTES,
  });
  mediaSendStatus = 500;
  await page.locator('.composer-attachment').press('Enter');
  await expect(page.locator('.composer-hint')).toHaveText('附件发送失败');
  await expect(page.locator('.composer-attachment')).toHaveCount(1);
});

test('chat_pastes_an_image_into_the_attachment_flow', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 5, '消息'));
  attitudesPayload = {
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
  await openChat(page);

  const toggle = page.locator('.attitudes-toggle');
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  expect(requests.some((value) => value.includes('/chat/attitudes'))).toBe(false);

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
  const attitudeRequest = requests.find((value) => value.includes('/chat/attitudes'));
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
  messagesByGid.set(1, items);
  attitudesPayload = { '1': [{ name: 'doge', count: 2 }] };
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await openChat(page);

  const toggle = page.locator('.attitudes-toggle');
  await toggle.click();
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);

  await page.reload();
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');

  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
  const requestCount = requests.filter((value) => value.includes('/chat/attitudes')).length;
  items.push(makeMessages(1, 6, '消息')[5]);
  await expect(page.locator('.new-messages-button')).toBeVisible({ timeout: 4000 });
  await page.waitForTimeout(400);
  expect(requests.filter((value) => value.includes('/chat/attitudes')).length).toBe(requestCount);
});

test('chat_loads_attitudes_for_new_messages', async ({ page }) => {
  const items = makeMessages(1, 5, '消息');
  messagesByGid.set(1, items);
  attitudesPayload = { '6': [{ name: 'doge', count: 1 }] };
  await page.route('https://face.t.sinajs.cn/**', (route) =>
    route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"/>',
    }),
  );
  await openChat(page);
  await page.locator('.attitudes-toggle').click();

  items.push(makeMessages(1, 6, '消息')[5]);
  const pill = page.locator('.new-messages-button');
  await expect(pill).toBeVisible({ timeout: 4000 });
  await expect.poll(() => requests.some((value) => value.includes('mids=6'))).toBe(true);
  await pill.click();
  await expect(page.locator('[data-mid="6"] .attitude-chip')).toHaveCount(1);
});

test('chat_keeps_messages_when_attitudes_fail', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  attitudesStatus = 500;
  await openChat(page);
  await page.locator('.attitudes-toggle').click();
  await page.waitForTimeout(300);

  await expect(page.locator('.message').last()).toContainText('消息 3');
  await expect(page.locator('.attitude-chip')).toHaveCount(0);
});

test('chat_opens_history_with_shanghai_defaults', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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
  messagesByGid.set(1, items);
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByLabel('内容').fill('关键词');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();

  await expect(dialog.locator('.history-result')).toHaveCount(1);
  const request = requests.find(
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
  messagesByGid.set(1, items);
  await openChat(page);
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
  const pageTwo = requests
    .filter((value) => value.includes('/chat/messages?') && value.includes('page=2'))
    .pop();
  expect(new URLSearchParams(pageTwo!.split('?')[1]).get('start')).toBe('2026-08-05 00:00:00');
});

test('chat_history_pagination_keeps_results_while_loading', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 25, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(20);

  holdPredicate = (url) =>
    url.pathname === '/chat/messages' && url.searchParams.get('page') === '2';
  await dialog.getByRole('button', { name: '下一页 ➡️' }).click();
  await expect.poll(() => held.length).toBe(1);
  // 加载下一页期间保留第一页，列表不闪成空白。
  await expect(dialog.locator('.history-result')).toHaveCount(20);
  await expect(dialog.locator('.history-empty')).toHaveCount(0);
  releaseHeld();
  await expect(dialog.locator('.history-result')).toHaveCount(5);
});

test('chat_opens_history_context_and_pages_both_ways', async ({ page }) => {
  const contextItems = makeMessages(1, 120, '消息');
  for (let mid = 50; mid <= 59; mid += 1) {
    contextItems[mid - 1].mediaType = 1;
    contextItems[mid - 1].previewUrl = `/chat/media?gid=1&mid=${mid}&variant=preview`;
  }
  messagesByGid.set(1, contextItems);
  await openChat(page);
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

  expect(requests.filter((value) => value.includes('beforeMid=60')).length).toBe(1);
  expect(requests.filter((value) => value.includes('afterMid=60')).length).toBe(1);
  await expect(dialog.locator('.history-edge-state').first()).toHaveText('向上滚动加载更早消息');
  await expect(dialog.locator('.history-edge-state').last()).toHaveText('向下滚动加载更新消息');

  await dialog.locator('.history-messages').evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect
    .poll(
      () =>
        requests.filter((value) => value.includes('beforeMid=') && !value.includes('beforeMid=60'))
          .length,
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
  messagesByGid.set(1, items);
  mediaHoldMids = new Set([58, 59]);
  await openChat(page);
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
    await expect.poll(() => heldMedia.size).toBe(2);
    await expect.poll(async () => Math.abs(await distanceFromCenter())).toBeLessThan(5);
    await messages.hover();
    await page.mouse.wheel(0, -180);
    await expect.poll(distanceFromCenter).toBeGreaterThan(100);
    for (const mid of [58, 59]) {
      releaseMedia(mid);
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
    releaseMedia(58);
    releaseMedia(59);
  }
});

test('chat_closes_history_from_the_titlebar_button', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesByGid.set(2, makeMessages(2, 3, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  // 模态窗口会遮住侧栏；这里只验证关闭按钮与切群逻辑本身不会留下打开的窗口。
  await dialog.getByRole('button', { name: '关闭聊天记录' }).click();
  await expect(dialog).not.toHaveJSProperty('open', true);
});

test('chat_syncs_history_from_the_dialog', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 5, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  const today = shanghaiToday();
  const anchor = new Date(`${today}T12:00:00`);
  const expectedDate = localDateValue(calendarMonthsAgo(anchor, 24));
  await expect(dialog.getByLabel('同步历史至')).toHaveValue(expectedDate);

  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect
    .poll(() => requests.filter((value) => value.includes('/chat/since?')).length)
    .toBe(1);
  const request = requests.find((value) => value.includes('/chat/since?'))!;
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');

  await dialog.getByLabel('同步历史至').fill('');
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect(dialog.locator('.history-empty')).toHaveText('请先选择要同步到的历史日期。');
  expect(requests.some((value) => value.includes('/chat/since'))).toBe(false);

  await dialog.getByLabel('同步历史至').fill('2026-08-05');
  syncStatus = 500;
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect(dialog.locator('.history-empty')).toHaveText('同步历史请求失败，请稍后重试。');
});

test('chat_disables_sync_while_in_flight_and_hides_results', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 25, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '📜 聊天记录' }).click();
  const dialog = page.locator('dialog.history-dialog');
  await dialog.getByLabel('开始日期').fill('2026-08-05');
  await dialog.getByLabel('结束日期').fill('2026-08-07');
  await dialog.getByRole('button', { name: '🔍 查询' }).click();
  await expect(dialog.locator('.history-result')).toHaveCount(20);

  holdPredicate = (url) => url.pathname === '/chat/since';
  await dialog.getByRole('button', { name: '⬇️ 同步历史' }).click();
  await expect.poll(() => held.length).toBe(1);
  await expect(dialog.getByRole('button', { name: '⬇️ 同步历史' })).toBeDisabled();
  await expect(dialog.locator('.history-empty')).toHaveText('同步中…');
  await expect(dialog.locator('.history-result')).toHaveCount(0);

  releaseHeld();
  await expect(dialog.locator('.history-empty')).toHaveText(
    '已开始同步更早的历史消息，稍后请手动刷新查看。',
  );
  await expect(dialog.getByRole('button', { name: '⬇️ 同步历史' })).toBeEnabled();
});

test('chat_shows_login_expired_and_pauses_polling', async ({ page }) => {
  loginValid = false;
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);

  const panel = page.locator('.login-expired');
  await expect(panel).toBeVisible();
  await expect(panel.locator('.panel-state').first()).toHaveText('登录已失效');
  await expect(panel.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(page.locator('.message')).toHaveCount(3);

  await page.waitForTimeout(300);
  const cursorCount = requests.filter((value) => value.includes('/chat/messages/cursor')).length;
  const groupsCount = requests.filter((value) => value === 'GET /chat/groups').length;
  await page.waitForTimeout(1400);
  expect(requests.filter((value) => value.includes('/chat/messages/cursor')).length).toBe(
    cursorCount,
  );
  expect(requests.filter((value) => value === 'GET /chat/groups').length).toBe(groupsCount);
});

test('chat_scans_qr_and_reinitializes', async ({ page }) => {
  loginValid = false;
  qrHold = true;
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await expect(page.locator('.login-expired')).toBeVisible();

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect.poll(() => held.length).toBe(1);
  const button = page.locator('.login-expired button');
  await expect(button).toBeDisabled();
  await expect(button).toHaveText('📱 扫码中…');

  await expect(page.locator('.login-expired img')).toBeVisible({ timeout: 6000 });
  const groupsBefore = requests.filter((value) => value === 'GET /chat/groups').length;
  loginValid = true;
  releaseHeld();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect
    .poll(() => requests.filter((value) => value === 'GET /chat/groups').length)
    .toBeGreaterThan(groupsBefore);
  await expect(page.locator('.message')).toHaveCount(3);

  const cursorBefore = requests.filter((value) => value.includes('/chat/messages/cursor')).length;
  await page.waitForTimeout(1500);
  expect(
    requests.filter((value) => value.includes('/chat/messages/cursor')).length,
  ).toBeGreaterThan(cursorBefore);
});

test('chat_retries_unready_qr_images_quickly_and_stops_after_login', async ({ page }) => {
  await page.clock.install();
  loginValid = false;
  qrHold = true;
  let imageStatus = 204;
  let imageRequests = 0;
  await page.route('**/weibo/login/qr/image?*', (route) => {
    imageRequests++;
    return route.fulfill({
      status: imageStatus,
      contentType: 'image/svg+xml',
      body:
        imageStatus === 200
          ? '<svg xmlns="http://www.w3.org/2000/svg" width="180" height="180"/>'
          : '',
    });
  });
  await openChat(page);
  const panel = page.locator('.login-expired');
  await panel.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect.poll(() => held.length).toBe(1);
  await page.clock.runFor(3100);
  await expect.poll(() => imageRequests).toBe(1);
  await expect(panel.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 500;
  await page.clock.runFor(1100);
  await expect.poll(() => imageRequests).toBe(2);
  await expect(panel.locator('.qr-loading')).toHaveText('正在获取二维码…');
  imageStatus = 200;
  await page.clock.runFor(1100);
  await expect(panel.getByAltText('扫码登录二维码')).toBeVisible();
  const image = await panel.getByAltText('扫码登录二维码').getAttribute('src');
  const loadedCount = imageRequests;
  await page.clock.runFor(9000);
  expect(imageRequests).toBe(loadedCount);
  imageStatus = 500;
  await page.clock.runFor(1100);
  await expect.poll(() => imageRequests).toBeGreaterThan(loadedCount);
  await expect(panel.getByAltText('扫码登录二维码')).toHaveAttribute('src', image!);
  loginValid = true;
  releaseHeld();
  await expect(panel).toHaveCount(0);
  const stoppedCount = imageRequests;
  await page.clock.runFor(30000);
  expect(imageRequests).toBe(stoppedCount);
  expect(requests.filter((value) => value === 'POST /weibo/login/qr')).toHaveLength(1);
});

test('chat_reports_qr_login_failure_and_restores_the_button', async ({ page }) => {
  loginValid = false;
  qrStatus = 500;
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);

  const panel = page.locator('.login-expired');
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(panel.locator('.panel-state').nth(1)).toHaveText('扫码登录失败，请重新扫码。');
  await expect(panel.getByRole('button', { name: '📱 扫码登录' })).toBeEnabled();
  await expect(panel.locator('.qr-loading')).toHaveText('暂无二维码');
});

test('chat_does_not_show_login_panel_when_valid', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.login-expired')).toHaveCount(0);
});

test('chat_opens_analysis_with_defaults_and_history', async ({ page }) => {
  analysisItems = [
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await expect(dialog).toHaveJSProperty('open', true);
  await expect(dialog.getByRole('heading', { name: '群聊分析 - 第一群' })).toBeVisible();
  await expect(dialog.getByLabel('分析日期')).toHaveValue(shanghaiToday());
  await expect(dialog.getByLabel('提示词')).toHaveValue('请总结今天群聊的主要讨论话题和参与者');

  const request = requests.find(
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
  analysisItems = [
    {
      id: 5,
      date: '2026-10-17',
      promptPreview: '总结',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    },
  ];
  analysisDetail = {
    ...analysisDetail,
    id: 5,
    prompt:
      '分析下 tk 说的是哪个微博【这就是为什么我很讨厌别人把我在群里的话单独摘出来发到别的地方。因为没看到上下文的人不会知道我为什么那样说。】'.repeat(
        3,
      ),
    result: `## 结论\n\n- 要点一\n\n> ${'这是一段很长的引用文字，'.repeat(20)}`,
  };
  await openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await dialog.locator('.analysis-item').click();

  await expect(dialog.locator('.analysis-detail-meta')).toContainText('分析日期：');
  await expect(dialog.locator('.analysis-detail-meta')).toContainText('12 条');
  await expect(dialog.locator('.analysis-detail-meta')).toContainText('2026-10-17 09:00');
  await expect(dialog.locator('.analysis-detail-content h2')).toHaveText('结论');
  await expect(dialog.getByRole('button', { name: '⬇️ 下载 Markdown' })).toBeEnabled();
  await expect(dialog.locator('.analysis-meta-copy')).toBeVisible();
  await expect.poll(() => requests.some((value) => value.includes('/chat/analyses/5'))).toBe(true);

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
  analysisStreamDelay = 600;
  await openChat(page);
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
  await expect.poll(() => analysisStreamBodies.length).toBe(1);
  const body = new URLSearchParams(analysisStreamBodies[0]);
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
    analysisStreamDelay = 2000;
    await openChat(page);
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
  analysisStreamError = '模型超时';
  await openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await dialog.getByRole('button', { name: '🤖 分析' }).click();

  await expect(dialog.locator('.analysis-error')).toHaveText('分析失败：模型超时');
  await expect(dialog.getByRole('button', { name: '🤖 分析' })).toBeEnabled();
});

test('chat_pages_analysis_history_and_reports_empty', async ({ page }) => {
  analysisItems = Array.from({ length: 25 }, (_, index) => ({
    id: index + 1,
    date: '2026-10-17',
    promptPreview: `提示 ${index + 1}`,
    messageCount: index,
    createdAt: '2026-10-17 09:00',
  }));
  await openChat(page);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  const dialog = page.locator('dialog.analysis-dialog');
  await expect(dialog.locator('.analysis-item')).toHaveCount(20);
  await expect(dialog.locator('.analysis-pagination')).toContainText('第 1 / 2 页，共 25 条');
  await dialog.getByRole('button', { name: '下一页 ➡️' }).click();
  await expect(dialog.locator('.analysis-item')).toHaveCount(5);
  await expect(dialog.locator('.analysis-pagination')).toContainText('第 2 / 2 页，共 25 条');

  analysisItems = [];
  await dialog.getByRole('button', { name: '关闭群聊分析' }).click();
  await expect(dialog).not.toHaveJSProperty('open', true);
  await page.getByRole('button', { name: '🤖 群聊分析' }).click();
  await expect(dialog.locator('.analysis-feedback')).toHaveText('暂无历史分析记录。');
});

test('chat_has_no_return_celebration_even_with_saved_settings', async ({ page }) => {
  const items = makeMessages(1, 3, '消息');
  messagesByGid.set(1, items);
  await page.addInitScript(() => {
    localStorage.setItem(
      'weibo-chat:celebration-roster',
      JSON.stringify({
        '1': { '101': { name: '成员1', avatar: '', interval: 1 } },
      }),
    );
  });
  await openChat(page);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('[class*="celebration"]')).toHaveCount(0);
  await expect(page.getByTitle('设置回归庆祝')).toHaveCount(0);
  items.push({ ...items[0], mid: 999, createdAt: items[2].createdAt + 120000, text: '新的消息' });
  await expect(page.locator('.new-messages-button')).toBeVisible();
  await page.getByRole('button', { name: '有新消息', exact: true }).click();
  await expect(page.locator('.messages')).toContainText('新的消息');
  await expect(page.locator('[class*="celebration"]')).toHaveCount(0);
  expect(requests.some((request) => request.includes('/chat/assets/monster/'))).toBe(false);
});

test('chat_uses_one_close_button_style_across_windows', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);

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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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
    messagesByGid.set(1, makeMessages(1, 3, '消息'));
    messagesByGid.get(1)![0].senderId = 1176117365;
    await openChat(page);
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
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  const avatar = page.locator('.message-avatar').first();
  await expect(avatar).toHaveAttribute('href', 'https://weibo.com/u/101');
  await expect(avatar).toHaveAttribute('target', '_blank');
  await expect(avatar).toHaveAttribute('rel', 'noopener noreferrer');
  await expect(avatar).toHaveAttribute('aria-label', '查看成员1的微博主页');
});

test('chat_skips_avatars_without_a_dream_page', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await page.locator('[data-sender-id="102"]').first().hover();
  await page.waitForTimeout(3500);
  await expect(page.locator('.dream-popover')).toHaveCount(0);
});

test('chat_switch_group_ignores_the_late_response_of_the_previous_group', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '旧群'));
  messagesByGid.set(2, makeMessages(2, 3, '新群'));
  holdPredicate = (url) => url.searchParams.get('gid') === '1';
  await openChat(page);

  await expect(page.locator('.messages').getByRole('status')).toHaveText('正在加载消息……');
  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.message').last()).toContainText('新群 3');
  releaseHeld();
  await page.waitForTimeout(200);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.messages')).not.toContainText('旧群');
  await expect(page.getByRole('heading', { name: '微博群聊 - 第二群' })).toBeVisible();
});

test('chat_switch_group_discards_the_previous_groups_earlier_page_and_image', async ({ page }) => {
  const previous = makeMessages(1, 60, '旧群');
  previous[59].previewUrl = '/chat/media?gid=1&mid=60&variant=preview';
  messagesByGid.set(1, previous);
  messagesByGid.set(2, makeMessages(2, 3, '新群'));
  mediaHoldMids = new Set([60]);
  holdPredicate = (url) => url.searchParams.get('gid') === '1' && url.searchParams.has('beforeMid');
  await openChat(page);

  await expect(page.locator('.message').last()).toContainText('旧群 60');
  await expect.poll(() => heldMedia.size).toBe(1);
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect.poll(() => held.length).toBe(1);

  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.message').last()).toContainText('新群 3');
  releaseHeld();
  releaseMedia(60);
  await page.waitForTimeout(200);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('.messages')).not.toContainText('旧群');
});

test('chat_group_list_failure_shows_a_retry_entry', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  groupsStatus = 503;
  await openChat(page);

  await expect(page.getByRole('alert')).toContainText('群聊列表加载失败，请稍后重试。');
  groupsStatus = 200;
  await page.getByRole('button', { name: '重试' }).click();
  await expect(page.locator('.group-row')).toHaveCount(2);
  await expect(page.locator('.message').last()).toContainText('消息 3');
});
test('chat_message_failure_retries_when_the_group_is_selected_again', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesStatus.set(1, 500);
  await openChat(page);

  await expect(page.getByRole('alert')).toContainText('消息加载失败，点击左侧群聊重试。');
  messagesStatus.set(1, 200);
  await page.locator('.group-row').first().click();
  await expect(page.locator('.message').last()).toContainText('消息 3');
});

test('chat_shell_keeps_the_blue_skeuomorphic_geometry_at_minimum_window', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 60, '消息'));
  await page.setViewportSize({ width: 900, height: 560 });
  await openChat(page);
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

test('chat_trims_after_a_large_catch_up_and_rejects_late_older_messages', async ({ page }) => {
  test.setTimeout(60000);
  messagesByGid.set(1, makeMessages(1, 100, '压力消息'));
  await openChat(page);
  await expect(page.locator('.message').last()).toContainText('压力消息 100');
  holdPredicate = (url) =>
    url.pathname === '/chat/messages/cursor' && url.searchParams.has('beforeMid');
  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
    element.dispatchEvent(new Event('scroll'));
  });
  await expect.poll(() => held.length).toBe(1);
  try {
    await page.evaluate(() => window.dispatchEvent(new Event('blur')));
    messagesByGid.set(1, makeMessages(1, 5000, '压力消息'));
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
    messagesByGid.set(1, makeMessages(1, 20101, '压力消息'));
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
    releaseHeld();
    await page.getByRole('button', { name: '滚到最新消息', exact: true }).click();
    await expect(page.locator('.message').last()).toContainText('压力消息 20101');
    await page.locator('.messages').evaluate((element) => {
      element.scrollTop = 0;
      element.dispatchEvent(new Event('scroll'));
    });
    await expect(page.locator('.message').first()).toHaveAttribute('data-mid', '2101');
    expect(await page.locator('.message').count()).toBeLessThanOrEqual(360);
    expect(requests.filter((request) => request.includes('beforeMid=')).length).toBe(1);
  } finally {
    releaseHeld();
  }
});

test('chat_announces_new_arrivals_without_making_the_message_list_live', async ({ page }) => {
  const items = makeMessages(1, 3, '消息');
  messagesByGid.set(1, items);
  await openChat(page);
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

test('chat_respects_reduced_motion_for_login_feedback', async ({ page }) => {
  loginValid = false;
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await openChat(page);
  const state = page.locator('.login-expired .panel-state').first();
  await expect(state).toBeVisible();
  const duration = await state.evaluate((element) =>
    parseFloat(getComputedStyle(element).animationDuration),
  );
  expect(duration).toBeLessThan(0.001);
});

test('chat_business_401_opens_login_recovery', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesStatus.set(1, 401);
  loginValid = true;
  await openChat(page);
  await expect(page.locator('.messages-state')).toContainText('本地消息暂时不可用');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 1500 });
});

test('chat_does_not_let_a_late_valid_status_hide_a_business_401', async ({ page }) => {
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/weibo/login/status', async (route) => {
    await gate;
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{"valid":true}' });
  });
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesStatus.set(1, 401);
  await openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  const response = page.waitForResponse((item) => item.url().endsWith('/weibo/login/status'));
  release();
  await response;
  await page.waitForTimeout(150);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
});

test('chat_opens_login_recovery_after_a_send_401', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  sendStatus = 401;
  await openChat(page);
  const input = page.getByRole('textbox', { name: '输入消息', exact: true });
  await input.fill('本地替身消息');
  await input.press('Enter');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(input).toHaveValue('本地替身消息');
});

test('chat_backs_off_group_failures_and_resets_after_recovery', async ({ page }) => {
  await page.clock.install();
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await expect(page.locator('.messages')).toContainText('消息 3');
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  const reads = () => requests.filter((request) => request === 'GET /chat/groups').length;
  groupsStatus = 500;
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
  groupsStatus = 200;
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 3);
  await page.waitForTimeout(50);
  await page.clock.runFor(1000);
  await expect.poll(reads).toBe(before + 4);
});

test('chat_expired_login_does_not_refresh_groups_on_focus', async ({ page }) => {
  await page.clock.install();
  await page.clock.pauseAt(new Date());
  loginValid = false;
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  const before = requests.filter((request) => request === 'GET /chat/groups').length;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await page.waitForTimeout(250);
  expect(requests.filter((request) => request === 'GET /chat/groups').length).toBe(before);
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
  messagesByGid.set(1, makeMessages(1, 3, '旧群'));
  messagesByGid.set(2, makeMessages(2, 3, '新群'));
  await openChat(page);
  const sending = page.waitForRequest((request) => request.url().endsWith('/chat/messages/send'));
  await page.getByRole('textbox', { name: '输入消息', exact: true }).fill('本地替身消息');
  await page.getByRole('textbox', { name: '输入消息', exact: true }).press('Enter');
  await sending;
  await page.locator('.group-row', { hasText: '第二群' }).click();
  await expect(page.locator('.messages')).toContainText('新群 3');
  await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100));
  const reads = () =>
    requests.filter((request) => request.includes('/chat/messages/cursor?gid=2')).length;
  const before = reads();
  const response = page.waitForResponse((item) => item.url().endsWith('/chat/messages/send'));
  release();
  await response;
  await expect(page.locator('.composer-hint')).toContainText('按下 Enter');
  await page.waitForTimeout(200);
  expect(reads()).toBe(before);
});

test('chat_analysis_abort_does_not_leave_a_false_failure', async ({ page }) => {
  analysisItems = Array.from({ length: 25 }, (_, index) => ({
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  await openChat(page);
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

test('chat_dream_can_rehover_after_an_interrupted_hover', async ({ page }) => {
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesByGid.get(1)![0].senderId = 1176117365;
  await openChat(page);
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
  messagesByGid.set(1, makeMessages(1, 3, '消息'));
  messagesByGid.get(1)![0].senderId = 1176117365;
  await openChat(page);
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
    messagesByGid.set(1, items);
    analysisItems = [
      {
        id: 1,
        date: '2026-10-17',
        promptPreview: '验收分析',
        messageCount: 12,
        createdAt: '2026-10-17 09:00',
      },
    ];
    await openChat(page);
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
    expect(sendBodies).toEqual([]);
    expect(requests.some((value) => value.startsWith('POST '))).toBe(false);
    await page.screenshot({ path: testInfo.outputPath('chat-combined.png') });
  });
}

for (const operation of ['query', 'capture']) {
  test(`chat_acceptance_closing_history_cancels_pending_${operation}`, async ({ page }) => {
    messagesByGid.set(1, makeMessages(1, 3, '消息'));
    await openChat(page);
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    const history = page.locator('dialog.history-dialog');
    const path = operation === 'query' ? '/chat/messages' : '/chat/since';
    const aborted: string[] = [];
    page.on('requestfailed', (request) => {
      if (new URL(request.url()).pathname === path) aborted.push(request.url());
    });
    holdPredicate = (url) => url.pathname === path;
    await history
      .getByRole('button', { name: operation === 'query' ? '🔍 查询' : '⬇️ 同步历史' })
      .click();
    await expect.poll(() => held.length).toBe(1);
    await history.getByRole('button', { name: '关闭聊天记录' }).click();
    await expect(history).not.toHaveJSProperty('open', true);
    try {
      await expect.poll(() => aborted.length, { timeout: 2000 }).toBe(1);
    } finally {
      releaseHeld();
    }
    await page.getByRole('button', { name: '📜 聊天记录' }).click();
    await expect(history.locator('.history-empty')).toHaveText('设置筛选条件后点击查询');
    await expect(history.getByRole('button', { name: '⬇️ 同步历史' })).toBeEnabled();
  });
}

test('chat_acceptance_preserves_the_window_logo_and_favicon', async ({ page }) => {
  await openChat(page);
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
  await openChat(page);
  await expect(page.locator('.group-number')).toContainText('群号：1');
  await page.locator('.group-row').filter({ hasText: '第二群' }).click();
  await expect(page.locator('.group-number')).toContainText('群号：2');
  await expect(page.locator('.group-number')).not.toContainText('群号：1');
});

test('chat_auto_capture_renders_header_switch_sidebar_count_and_badges', async ({ page }) => {
  groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  messagesByGid.set(2, makeMessages(2, 2, '群二消息'));
  await openChat(page);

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
  groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: false }),
  ];
  await openChat(page);

  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 0 个自动同步');
  await expect(page.locator('.group-auto-capture-badge')).toHaveCount(0);
});

test('chat_auto_capture_toggles_on_and_off_and_disables_while_in_flight', async ({ page }) => {
  groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await openChat(page);

  const toggle = page.locator('.group-header').getByRole('switch', { name: '自动同步' });
  const firstRow = page.locator('.group-row').nth(0);
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  // 拦住切换请求与后续群列表轮询，验证请求中禁用且成功后直接更新缓存。
  holdPredicate = (url) =>
    url.pathname === '/chat/groups/autoCapture' || url.pathname === '/chat/groups';
  await toggle.click();
  await expect
    .poll(() => held.filter((item) => item.url.pathname === '/chat/groups/autoCapture').length)
    .toBe(1);
  await expect(toggle).toBeDisabled();
  await toggle.click({ force: true });
  await page.waitForTimeout(100);
  expect(autoCaptureBodies).toEqual(['gid=1&enabled=true']);

  for (let index = held.length - 1; index >= 0; index -= 1) {
    if (held[index].url.pathname === '/chat/groups/autoCapture') {
      held.splice(index, 1)[0].send();
    }
  }
  await expect(toggle).toBeEnabled();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 2 个自动同步');
  await expect(firstRow.locator('.group-auto-capture-badge')).toHaveText('同步中');

  holdPredicate = null;
  releaseHeld();
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 1 个自动同步');
  await expect(firstRow.locator('.group-auto-capture-badge')).toHaveCount(0);
  expect(autoCaptureBodies).toEqual(['gid=1&enabled=true', 'gid=1&enabled=false']);
});

test('chat_auto_capture_keeps_state_on_failure_and_clears_error_on_retry_or_switch', async ({
  page,
}) => {
  groups = [
    makeGroup(1, '第一群', { autoCapture: false }),
    makeGroup(2, '第二群', { autoCapture: true }),
  ];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  messagesByGid.set(2, makeMessages(2, 2, '群二消息'));
  autoCaptureStatus = 500;
  await openChat(page);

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
  autoCaptureStatus = 404;
  await toggle.click();
  await expect(error).toContainText('本地群聊不存在');
  await expect(toggle).toHaveAttribute('aria-checked', 'false');

  autoCaptureStatus = 200;
  await toggle.click();
  await expect(error).toHaveCount(0);
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(page.locator('.groups-heading span')).toHaveText('2 个群聊 · 2 个自动同步');
});

test('chat_auto_capture_switch_hides_in_immersive_mode', async ({ page }) => {
  groups = [makeGroup(1, '第一群', { autoCapture: true })];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await openChat(page);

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

test('chat_phoenix_companion_requires_agent_config_supports_stream_and_history_load_more', async ({
  page,
}) => {
  groups = [makeGroup(1, '第一群')];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const nowMs = Date.now();
  const fourDaysAgo = nowMs - 4 * 24 * 60 * 60 * 1000;
  qaSessions = [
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
  qaStreamEvents = [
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
  await openChat(page);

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
  expect(JSON.parse(qaAskBodies[0])).toEqual({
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
  groups = [];
  await openChat(page);

  await expect(page.locator('.phoenix-companion')).toHaveCount(0);
});

test('chat_phoenix_selecting_session_scrolls_to_latest_bottom', async ({ page }) => {
  groups = [makeGroup(1, '第一群')];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const now = Date.now();
  const longAnswer = (label: string) =>
    Array.from({ length: 24 }, (_, idx) => `- ${label} 第 ${idx + 1} 条调查结论内容`).join('\n');

  qaAgents = [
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
  qaSessions = [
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

  await openChat(page);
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
  groups = [makeGroup(1, '第一群')];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  const now = Date.now();
  qaAgents = [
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

  await openChat(page);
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

  qaAgents = [qaAgents[0]];
  await page.reload();
  await page.locator('.phoenix-companion-button').click();
  await expect(dialog.locator('.phoenix-qa-agent-trigger')).toContainText('AGY');
  await expect
    .poll(() => page.evaluate((key) => localStorage.getItem(key), STORAGE_KEYS.CHAT_QA_LAST_AGENT))
    .toBe('agent-1');
});

test('chat_disables_browser_autocomplete_on_all_inputs_and_forms', async ({ page }) => {
  groups = [makeGroup(1, '第一群')];
  messagesByGid.set(1, makeMessages(1, 2, '群一消息'));
  await openChat(page);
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

test('chat_qr_login_recovery_preserves_reading_position_and_shows_new_messages', async ({
  page,
}) => {
  messagesByGid.set(1, makeMessages(1, 80, '历史消息'));
  await openChat(page);
  await expect(page.locator('.message')).toHaveCount(50);

  await page.locator('.messages').evaluate((element) => {
    element.scrollTop = 0;
  });
  await expect(page.locator('[data-mid="25"]')).toBeVisible();
  await page.locator('[data-mid="25"]').scrollIntoViewIfNeeded();
  const anchorBefore = await page
    .locator('[data-mid="25"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  const scrollBefore = await page.locator('.messages').evaluate((element) => element.scrollTop);

  loginValid = false;
  messagesStatus.set(1, 401);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 5000 });

  messagesStatus.delete(1);
  loginValid = true;
  const fresh = makeMessages(1, 5, '失效期间新消息').map((item, index) => ({
    ...item,
    mid: 81 + index,
    createdAt: messageTime(81 + index),
    savedAt: messageTime(81 + index),
    text: `失效期间新消息 ${81 + index}`,
  }));
  messagesByGid.set(1, [...(messagesByGid.get(1) ?? []), ...fresh]);

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.getByRole('button', { name: '有新消息' })).toBeVisible();

  await expect(page.locator('[data-mid="25"]')).toBeVisible();
  const anchorAfter = await page
    .locator('[data-mid="25"]')
    .evaluate((element) => element.getBoundingClientRect().top);
  const scrollAfter = await page.locator('.messages').evaluate((element) => element.scrollTop);
  expect(Math.abs(anchorAfter - anchorBefore)).toBeLessThanOrEqual(2);
  expect(Math.abs(scrollAfter - scrollBefore)).toBeLessThanOrEqual(2);
  expect(await atBottom(page)).toBe(false);
});

test('chat_qr_login_recovery_auto_follows_new_messages_when_following_at_bottom', async ({
  page,
}) => {
  messagesByGid.set(1, makeMessages(1, 60, '群聊消息'));
  await openChat(page);
  await expect(page.locator('[data-mid="60"]')).toBeVisible();

  const followButton = page.getByRole('button', { name: '滚到最新消息' });
  await followButton.click();
  await expect(followButton).toHaveAttribute('data-following', 'true');
  expect(await atBottom(page)).toBe(true);

  loginValid = false;
  messagesStatus.set(1, 401);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible({ timeout: 5000 });

  messagesStatus.delete(1);
  loginValid = true;
  const fresh = makeMessages(1, 3, '恢复后新消息').map((item, index) => ({
    ...item,
    mid: 61 + index,
    createdAt: messageTime(61 + index),
    savedAt: messageTime(61 + index),
    text: `恢复后新消息 ${61 + index}`,
  }));
  messagesByGid.set(1, [...(messagesByGid.get(1) ?? []), ...fresh]);

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.locator('[data-mid="63"]')).toBeVisible();
  await expect.poll(() => atBottom(page)).toBe(true);
  await expect(followButton).toHaveAttribute('data-following', 'true');
});

test('chat_qr_login_recovery_retries_failed_media_weibo_card_and_attitudes_in_place', async ({
  page,
}) => {
  await page.addInitScript((key: string) => {
    localStorage.setItem(key, '1');
  }, STORAGE_KEYS.CHAT_ATTITUDES);

  let expired = true;
  const items = makeMessages(1, 3, '媒体恢复');
  items[0].mediaType = 1;
  items[0].text = '分享图片';
  items[0].previewUrl = '/chat/media?gid=1&mid=1&variant=preview';
  items[0].originalUrl = '/chat/media?gid=1&mid=1&variant=original';
  items[1].mediaType = 10;
  items[1].text = '分享视频';
  items[1].previewUrl = '/chat/media?gid=1&mid=2&variant=preview';
  items[1].videoUrl = '/chat/media?gid=1&mid=2&variant=video';
  items[2].mediaType = 14;
  items[2].urlObjects = [
    {
      status: {
        idstr: '9001',
        isLongText: true,
        text: '长微博预览',
        biz_ids: [230444],
      },
    },
  ];
  messagesByGid.set(1, items);
  attitudesStatus = 401;
  attitudesPayload = {
    '1': [{ name: '赞', count: 2, selected: false }],
  };
  loginValid = false;

  await page.route('**/chat/media?*', async (route) => {
    if (expired) {
      await route.fulfill({ status: 401, contentType: 'text/plain', body: 'expired' });
      return;
    }
    await route.fulfill({
      status: 200,
      headers: { 'Content-Type': 'image/svg+xml' },
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180"><rect width="320" height="180" fill="#086ce0"/></svg>',
    });
  });
  await page.route('**/chat/messages/weiboText?*', async (route) => {
    if (expired) {
      await route.fulfill({
        status: 401,
        contentType: 'application/json',
        body: JSON.stringify({ msg: '登录已失效' }),
      });
      return;
    }
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ text: LONG_WEIBO_TEXT }),
    });
  });

  await openChat(page);
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();
  await expect(page.locator('[data-mid="1"] button.media-preview')).toBeHidden();
  await expect(page.locator('[data-mid="2"] button.video-preview img')).toBeHidden();
  await expect(page.locator('[data-mid="3"] .weibo-card [role="alert"]')).toContainText(
    '微博全文加载失败',
  );
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(0);

  expired = false;
  loginValid = true;
  attitudesStatus = 200;

  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);

  await expect(page.locator('[data-mid="1"] button.media-preview')).toBeVisible();
  await expect
    .poll(() =>
      page
        .locator('[data-mid="1"] button.media-preview img')
        .evaluate((el) => (el as HTMLImageElement).naturalWidth),
    )
    .toBe(320);
  await expect(page.locator('[data-mid="2"] button.video-preview img')).toHaveAttribute(
    'data-loaded',
    'true',
  );
  await expect(page.locator('[data-mid="3"] .weibo-card-summary')).toContainText(
    '评论区可看论文全文。',
  );
  await expect(page.locator('[data-mid="3"] .weibo-card-video-cover img')).toHaveAttribute(
    'data-loaded',
    'true',
  );
  await expect(page.locator('[data-mid="1"] .attitude-chip')).toHaveCount(1);
});

test('chat_qr_login_recovery_reloads_initial_messages_when_initial_load_errored', async ({
  page,
}) => {
  messagesByGid.set(1, makeMessages(1, 3, '首屏消息'));
  messagesStatus.set(1, 401);
  loginValid = false;

  await openChat(page);
  await expect(page.locator('.messages-state')).toContainText('本地消息暂时不可用');
  await expect(page.getByRole('button', { name: '📱 扫码登录' })).toBeVisible();

  messagesStatus.delete(1);
  loginValid = true;
  await page.getByRole('button', { name: '📱 扫码登录' }).click();
  await expect(page.locator('.login-expired')).toHaveCount(0);
  await expect(page.locator('.message')).toHaveCount(3);
  await expect(page.locator('[data-mid="3"]')).toContainText('首屏消息 3');
});
