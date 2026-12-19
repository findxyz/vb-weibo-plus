import { readFileSync } from 'node:fs';
import { createServer as createHttpServer, type Server, type ServerResponse } from 'node:http';
import { fileURLToPath } from 'node:url';
import { expect, type Page, test } from '@playwright/test';
import {
  type AnalysisView,
  type ChatGroup,
  type ChatMessage,
  compareMessages,
} from '../../src/chat/api';
import { STORAGE_KEYS } from '../../src/shared/storage-keys';
import { startTestVite, type TestViteHandle } from './vite';

export const BASE_TIME = Date.parse('2026-08-05T00:00:00Z');
export const PNG_BYTES = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
export const MP4_BYTES = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
const VIDEO_FIXTURE_BYTES = readFileSync(
  fileURLToPath(new URL('../fixtures/history-video.mp4', import.meta.url)),
);
export const LONG_WEIBO_TEXT = `${'长微博的完整正文。'.repeat(40)}\n\n评论区可看论文全文。`;

export interface AnalysisHistoryItem {
  id: number;
  date: string;
  promptPreview: string;
  messageCount: number;
  createdAt: string;
}

export interface QaAgentItem {
  id: string;
  name: string;
  provider: string;
  commandPath: string;
  proxy: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
}

export interface QaSessionItem {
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
}

export interface QaStreamEventItem {
  type: string;
  sessionId: string;
  turnId?: number;
  stage?: string;
  delta?: string;
  answer?: string;
  message?: string;
}

export type AttitudesPayload = Record<
  string,
  { name?: string; count?: number; selected?: boolean }[]
>;

export interface ChatHarness {
  baseUrl: string;
  requests: string[];
  pageErrors: string[];
  writeRequests: string[];
  groups: ChatGroup[];
  groupsStatus: number;
  messagesByGid: Map<number, ChatMessage[]>;
  messagesStatus: Map<number, number>;
  holdPredicate: ((url: URL) => boolean) | null;
  held: { url: URL; send: () => void }[];
  mediaHoldMids: Set<number>;
  heldMedia: Map<number, () => void>;
  pollDelayMs: number;
  sendBodies: string[];
  sendStatus: number;
  onSend: (() => void) | null;
  mediaSendBodies: { url: string; body: string; contentType: string }[];
  mediaSendStatus: number;
  attitudesPayload: AttitudesPayload;
  attitudesStatus: number;
  syncStatus: number;
  autoCaptureBodies: string[];
  autoCaptureStatus: number;
  loginValid: boolean;
  qrStatus: number;
  qrHold: boolean;
  analysisItems: AnalysisHistoryItem[];
  analysisDetail: AnalysisView;
  analysisDeltas: string[];
  analysisDone: AnalysisView;
  analysisStreamError: string | null;
  analysisStreamBodies: string[];
  analysisStreamDelay: number;
  qaAgents: QaAgentItem[];
  qaSessions: QaSessionItem[];
  qaAskBodies: string[];
  qaStopBodies: string[];
  qaStreamEvents: QaStreamEventItem[];
  qaStreamDelay: number;
  openChat: (page: Page, lastGid?: number) => Promise<void>;
  releaseHeld: () => void;
  releaseMedia: (mid: number) => void;
}

export function makeGroup(gid: number, name: string, extra: Partial<ChatGroup> = {}): ChatGroup {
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

export function messageTime(mid: number) {
  return BASE_TIME + mid * 60000;
}

export function makeMessages(gid: number, count: number, label: string): ChatMessage[] {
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

export function mediaBody() {
  return (
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="180">' +
    '<rect width="320" height="180" fill="#9cc7e8"/></svg>'
  );
}

export async function atBottom(page: Page) {
  return page
    .locator('.messages')
    .evaluate((element) => element.scrollTop + element.clientHeight >= element.scrollHeight - 2);
}

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'Content-Type': 'application/json; charset=UTF-8' });
  response.end(JSON.stringify(body));
}

function parseQueryTime(value: string | null) {
  return value ? Date.parse(`${value.replace(' ', 'T')}+08:00`) : null;
}

export function setupChatHarness(): ChatHarness {
  let backend: Server | undefined;
  let vite: TestViteHandle | undefined;

  const state: ChatHarness = {
    baseUrl: '',
    requests: [],
    pageErrors: [],
    writeRequests: [],
    groups: [],
    groupsStatus: 200,
    messagesByGid: new Map(),
    messagesStatus: new Map(),
    holdPredicate: null,
    held: [],
    mediaHoldMids: new Set(),
    heldMedia: new Map(),
    pollDelayMs: 0,
    sendBodies: [],
    sendStatus: 200,
    onSend: null,
    mediaSendBodies: [],
    mediaSendStatus: 200,
    attitudesPayload: {},
    attitudesStatus: 200,
    syncStatus: 204,
    autoCaptureBodies: [],
    autoCaptureStatus: 200,
    loginValid: true,
    qrStatus: 200,
    qrHold: false,
    analysisItems: [],
    analysisDetail: {
      id: 1,
      gid: 1,
      date: '2026-10-17',
      prompt: '总结今天群聊',
      result: '## 结论\n\n- 要点一\n- 要点二',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    },
    analysisDeltas: [],
    analysisDone: {
      id: 1,
      gid: 1,
      date: '2026-10-17',
      prompt: '总结今天群聊',
      result: '',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    },
    analysisStreamError: null,
    analysisStreamBodies: [],
    analysisStreamDelay: 60,
    qaAgents: [],
    qaSessions: [],
    qaAskBodies: [],
    qaStopBodies: [],
    qaStreamEvents: [],
    qaStreamDelay: 40,
    async openChat(page: Page, lastGid?: number) {
      if (lastGid != null) {
        await page.addInitScript(
          ([key, value]: [string, number]) => {
            localStorage.setItem(key, String(value));
          },
          [STORAGE_KEYS.CHAT_LAST_GROUP, lastGid] as [string, number],
        );
      }
      await page.goto(`${state.baseUrl}chat/index.html`);
    },
    releaseHeld() {
      for (const { send } of state.held.splice(0)) send();
    },
    releaseMedia(mid: number) {
      state.heldMedia.get(mid)?.();
      state.heldMedia.delete(mid);
    },
  };

  function buildPage(url: URL, gid: number) {
    const size = Number(url.searchParams.get('size'));
    const list = [...(state.messagesByGid.get(gid) ?? [])].sort(compareMessages);
    const beforeMid = url.searchParams.get('beforeMid');
    const afterMid = url.searchParams.get('afterMid');
    if (afterMid != null) {
      const afterIndex = list.findIndex((message) => message.mid > Number(afterMid));
      const start = afterIndex < 0 ? list.length : afterIndex;
      const slice = list.slice(start, start + size);
      const last = slice[slice.length - 1];
      const hasMore = start + size < list.length;
      return {
        group: state.groups.find((group) => group.gid === gid) ?? null,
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
      group: state.groups.find((group) => group.gid === gid) ?? null,
      items: slice,
      size,
      hasMore,
      nextBeforeCreatedAt: hasMore && first ? first.createdAt : null,
      nextBeforeMid: hasMore && first ? first.mid : null,
      nextAfterCreatedAt: null,
      nextAfterMid: null,
    };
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
      state.requests.push(`${request.method} ${request.url}`);
      if (request.method === 'POST' && path === '/chat/groups/autoCapture') {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          state.autoCaptureBodies.push(body);
          const params = new URLSearchParams(body);
          const gid = Number(params.get('gid'));
          const enabled = params.get('enabled') === 'true';
          const send = () => {
            if (state.autoCaptureStatus !== 200) {
              sendJson(response, state.autoCaptureStatus, {
                msg: state.autoCaptureStatus === 404 ? '本地群聊不存在。' : '自动同步设置失败',
              });
              return;
            }
            state.groups = state.groups.map((group) =>
              group.gid === gid ? { ...group, autoCapture: enabled } : group,
            );
            sendJson(response, 200, { gid, autoCapture: enabled });
          };
          if (state.holdPredicate?.(url)) {
            state.held.push({ url, send });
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
            state.groupsStatus,
            state.groupsStatus === 200 ? state.groups : { msg: '本地群聊暂时不可用' },
          );
        if (state.holdPredicate?.(url)) {
          state.held.push({ url, send });
          return;
        }
        send();
        return;
      }
      if (path === '/weibo/login/status') {
        sendJson(response, 200, { valid: state.loginValid });
        return;
      }
      if (path === '/chat/messages/weiboText') {
        const send = () => sendJson(response, 200, { text: LONG_WEIBO_TEXT });
        if (state.holdPredicate?.(url)) {
          state.held.push({ url, send });
          return;
        }
        send();
        return;
      }
      if (request.method === 'POST' && path === '/weibo/login/qr') {
        const send = () => {
          if (state.qrStatus === 200) {
            sendJson(response, 200, {});
            return;
          }
          sendJson(response, state.qrStatus, { msg: '扫码登录失败' });
        };
        if (state.qrHold) {
          state.held.push({ url, send });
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
          items: state.analysisItems.slice(offset, offset + size),
          page,
          size,
          total: state.analysisItems.length,
        });
        return;
      }
      if (request.method === 'POST' && path === '/chat/analyses/stream') {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          state.analysisStreamBodies.push(body);
          response.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-store',
          });
          if (state.analysisStreamError) {
            response.write(`event: error\ndata: ${state.analysisStreamError}\n\n`);
            response.end();
            return;
          }
          let index = 0;
          const writeNext = () => {
            if (index < state.analysisDeltas.length) {
              response.write(`event: delta\ndata: ${state.analysisDeltas[index++]}\n\n`);
              setTimeout(writeNext, 60);
              return;
            }
            setTimeout(() => {
              response.write(`event: done\ndata: ${JSON.stringify(state.analysisDone)}\n\n`);
              response.end();
            }, 400);
          };
          setTimeout(writeNext, state.analysisStreamDelay);
        });
        return;
      }
      if (request.method === 'GET' && path.startsWith('/chat/analyses/')) {
        const id = Number(path.slice('/chat/analyses/'.length));
        if (!Number.isSafeInteger(id) || id <= 0) {
          sendJson(response, 404, { msg: '分析不存在' });
          return;
        }
        sendJson(response, 200, { ...state.analysisDetail, id });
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
          state.mediaSendBodies.push({ url: path, body, contentType });
          if (state.mediaSendStatus === 200) state.onSend?.();
          sendJson(
            response,
            state.mediaSendStatus,
            state.mediaSendStatus === 200 ? {} : { msg: '附件发送失败' },
          );
        });
        return;
      }
      if (request.method === 'POST' && path === '/chat/messages/send') {
        let body = '';
        request.on('data', (chunk) => {
          body += chunk;
        });
        request.on('end', () => {
          state.sendBodies.push(body);
          if (state.sendStatus === 200) state.onSend?.();
          sendJson(
            response,
            state.sendStatus,
            state.sendStatus === 200
              ? {}
              : {
                  msg: state.sendStatus === 409 ? '已发出但本地同步失败' : '发送失败',
                },
          );
        });
        return;
      }
      if (request.method === 'POST' && path === '/chat/since') {
        const send = () => {
          if (state.syncStatus === 204) {
            response.writeHead(204);
            response.end();
            return;
          }
          sendJson(response, state.syncStatus, { msg: '同步失败' });
        };
        if (state.holdPredicate?.(url)) {
          state.held.push({ url, send });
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
        const filtered = [...(state.messagesByGid.get(gid) ?? [])]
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
        if (state.holdPredicate?.(url)) {
          state.held.push({ url, send });
          return;
        }
        send();
        return;
      }
      if (path === '/chat/messages/cursor') {
        const gid = Number(url.searchParams.get('gid'));
        const status = state.messagesStatus.get(gid) ?? 200;
        const send = () => {
          if (status !== 200) {
            sendJson(response, status, { msg: '本地消息暂时不可用' });
            return;
          }
          sendJson(response, 200, buildPage(url, gid));
        };
        if (state.holdPredicate?.(url)) {
          state.held.push({ url, send });
          return;
        }
        const isLatest = !url.searchParams.has('beforeMid') && !url.searchParams.has('afterMid');
        if (isLatest && state.pollDelayMs > 0) {
          setTimeout(send, state.pollDelayMs);
          return;
        }
        send();
        return;
      }
      if (path === '/chat/qa/agents' && request.method === 'GET') {
        sendJson(response, 200, state.qaAgents);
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
          id: `agent-${state.qaAgents.length + 1}`,
          name: body.name,
          provider: body.provider,
          commandPath: body.commandPath,
          proxy: body.proxy ?? '',
          model: body.model ?? '',
          effort: body.effort ?? '',
          createdAt: BASE_TIME,
          updatedAt: BASE_TIME,
        };
        state.qaAgents = [created, ...state.qaAgents];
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
        state.qaAgents = state.qaAgents.map((item) => (item.id === id ? updated : item));
        sendJson(response, 200, updated);
        return;
      }
      if (path.startsWith('/chat/qa/agents/') && request.method === 'DELETE') {
        const id = decodeURIComponent(path.slice('/chat/qa/agents/'.length));
        state.qaAgents = state.qaAgents.filter((item) => item.id !== id);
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
        const all = state.qaSessions.filter((item) => {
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
        const found = state.qaSessions.find((item) => item.id === id && item.gid === gid);
        sendJson(response, found ? 200 : 404, found ?? { msg: '问答会话不存在。' });
        return;
      }
      if (path === '/chat/qa/stop' && request.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        state.qaStopBodies.push(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(204);
        response.end();
        return;
      }
      if (path === '/chat/qa/stream' && request.method === 'POST') {
        const chunks: Buffer[] = [];
        for await (const chunk of request) chunks.push(chunk as Buffer);
        state.qaAskBodies.push(Buffer.concat(chunks).toString('utf8'));
        response.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8' });
        for (const item of state.qaStreamEvents) {
          if (state.qaStreamDelay > 0)
            await new Promise((resolve) => setTimeout(resolve, state.qaStreamDelay));
          response.write(`event: ${item.type}\ndata: ${JSON.stringify(item)}\n\n`);
        }
        response.end();
        return;
      }
      if (path === '/chat/attitudes') {
        const mids = (url.searchParams.get('mids') ?? '').split(',');
        const result: AttitudesPayload = {};
        for (const mid of mids)
          if (state.attitudesPayload[mid]) result[mid] = state.attitudesPayload[mid];
        sendJson(
          response,
          state.attitudesStatus,
          state.attitudesStatus === 200 ? result : { msg: '表态读取失败' },
        );
        return;
      }
      if (path === '/chat/media') {
        const mid = Number(url.searchParams.get('mid'));
        const variant = url.searchParams.get('variant');
        const isVideo = variant === 'video' || variant === 'weiboVideo';
        const send = () => {
          response.writeHead(200, {
            'Content-Type': isVideo ? 'video/mp4' : 'image/svg+xml',
            'Cache-Control': 'max-age=86400, private',
          });
          response.end(isVideo ? VIDEO_FIXTURE_BYTES : mediaBody());
        };
        if (state.mediaHoldMids.has(mid)) {
          state.heldMedia.set(mid, send);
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
    await new Promise<void>((resolve) => backend!.listen(0, '127.0.0.1', resolve));
    const address = backend.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP server address');
    vite = await startTestVite({ apiProxyTarget: `http://127.0.0.1:${address.port}` });
    state.baseUrl = vite.baseUrl;
  });

  test.afterAll(async () => {
    await vite?.close();
    backend?.closeAllConnections();
    await new Promise<void>((resolve) => backend?.close(() => resolve()));
  });

  test.beforeEach(({ page }) => {
    state.requests = [];
    state.pageErrors = [];
    state.writeRequests = [];
    state.groups = [makeGroup(1, '第一群'), makeGroup(2, '第二群')];
    state.groupsStatus = 200;
    state.messagesByGid = new Map();
    state.messagesStatus = new Map();
    state.holdPredicate = null;
    state.held = [];
    state.mediaHoldMids = new Set();
    state.heldMedia = new Map();
    state.pollDelayMs = 0;
    state.sendBodies = [];
    state.sendStatus = 200;
    state.onSend = null;
    state.mediaSendBodies = [];
    state.mediaSendStatus = 200;
    state.attitudesPayload = {};
    state.attitudesStatus = 200;
    state.syncStatus = 204;
    state.autoCaptureBodies = [];
    state.autoCaptureStatus = 200;
    state.loginValid = true;
    state.qrStatus = 200;
    state.qrHold = false;
    state.analysisItems = [];
    state.analysisDetail = {
      id: 1,
      gid: 1,
      date: '2026-10-17',
      prompt: '总结今天群聊',
      result: '## 结论\n\n- 要点一\n- 要点二',
      messageCount: 12,
      createdAt: '2026-10-17 09:00',
    };
    state.analysisDeltas = ['## 结论\n\n', '- 要点一\n', '- 要点二'];
    state.analysisDone = { ...state.analysisDetail, result: state.analysisDeltas.join('') };
    state.analysisStreamError = null;
    state.analysisStreamBodies = [];
    state.analysisStreamDelay = 60;
    state.qaAgents = [];
    state.qaSessions = [];
    state.qaAskBodies = [];
    state.qaStopBodies = [];
    state.qaStreamEvents = [];
    state.qaStreamDelay = 40;
    page.on('pageerror', (error) => state.pageErrors.push(error.message));
    page.on('request', (request) => {
      if (['GET', 'HEAD'].includes(request.method())) return;
      if (request.method() === 'POST' && request.url().includes('/chat/messages/send')) return;
      if (request.method() === 'POST' && request.url().includes('/chat/since')) return;
      if (request.method() === 'POST' && request.url().includes('/weibo/login/qr')) return;
      if (request.method() === 'POST' && request.url().includes('/chat/analyses')) return;
      if (request.method() === 'POST' && request.url().includes('/chat/groups/autoCapture')) return;
      if (
        ['POST', 'PUT', 'DELETE'].includes(request.method()) &&
        request.url().includes('/chat/qa/')
      )
        return;
      state.writeRequests.push(`${request.method()} ${request.url()}`);
    });
  });

  test.afterEach(() => {
    expect(state.pageErrors).toEqual([]);
    expect(state.writeRequests).toEqual([]);
  });

  return state;
}
