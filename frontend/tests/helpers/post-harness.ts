import { cp, mkdir, readFile, rm, symlink, unlink } from 'node:fs/promises';
import { createServer as createHttpServer, type Server } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { expect, type Page, test } from '@playwright/test';
import type { Blogger, PostImage, PostList } from '../../src/post/queries';
import { FRONTEND_ROOT, startTestVite, type TestViteHandle } from './vite';

export const approvedGeometry = JSON.parse(
  await readFile(new URL('../fixtures/post-geometry.json', import.meta.url), 'utf8'),
);

export function calendarDay(page: Page, date: string) {
  return page.getByRole('gridcell', { name: date, exact: true });
}

export async function selectCalendarOption(page: Page, label: string, optionLabel: string) {
  await page.getByLabel(label, { exact: true }).click();
  await page.getByRole('option', { name: optionLabel, exact: true }).click();
}

export function completedHistory(url: URL) {
  return {
    uid: Number(url.searchParams.get('uid')),
    start: url.searchParams.get('start')?.slice(0, 10),
    end: url.searchParams.get('end')?.slice(0, 10),
    phase: 'SUCCEEDED',
    currentDate: null,
    fetchedCount: 0,
    insertedCount: 0,
    failureReason: null,
  };
}

export function imageFixture(pid: string, overrides: Partial<PostImage> = {}): PostImage {
  return {
    pid,
    thumbnailWidth: 300,
    thumbnailHeight: 180,
    originalWidth: 1200,
    originalHeight: 720,
    thumbnailUrl: `/post/image?mblogId=local-1&pid=${pid}&variant=thumbnail`,
    originalUrl: `/post/image?mblogId=local-1&pid=${pid}&variant=original`,
    ...overrides,
  };
}

export async function scrollReadingToBottom(page: Page) {
  await page.locator('.posts').hover();
  await page.mouse.wheel(0, 100000);
}

export interface PostCalendarFixture {
  months: { month: string; count: number; days: { date: string; count: number }[] }[];
}

export interface PostHarness {
  baseUrl: string;
  apiProxyTarget: string;
  rootDir: string;
  requests: string[];
  bloggers: Blogger[];
  holdResponse: boolean;
  holdPath: string;
  releaseResponse: (() => void) | undefined;
  status: number;
  calendarStatus: number;
  listStatus: number;
  calendar: PostCalendarFixture;
  posts: PostList;
  calendarsByUid: Record<string, PostCalendarFixture>;
  postsByUid: Record<string, PostList>;
  postsByDate: Record<string, PostList>;
  holdUid: string | undefined;
  pageErrors: string[];
  writeRequests: string[];
  historyTask: ReturnType<typeof completedHistory> | null;
  holdOriginalPid: string | undefined;
  releaseOriginal: (() => void) | undefined;
  searchPosts: PostList;
  searchStatus: number;
  holdSearch: boolean;
  releaseSearch: (() => void) | undefined;
  loginPayload: unknown;
  loginStatus: number;
  prepareContinuousReading: () => void;
}

export interface PostHarnessOptions {
  hmrSandbox?: boolean;
}

async function createHmrSandbox(): Promise<string> {
  const workerId = process.env.TEST_PARALLEL_INDEX ?? '0';
  const sandboxDir = path.join(os.tmpdir(), `vb-weibo-plus-hmr-w${workerId}-${process.pid}`);
  await rm(sandboxDir, { recursive: true, force: true });
  await mkdir(path.join(sandboxDir, 'src'), { recursive: true });
  await Promise.all([
    symlink(
      path.join(FRONTEND_ROOT, 'node_modules'),
      path.join(sandboxDir, 'node_modules'),
      process.platform === 'win32' ? 'junction' : 'dir',
    ),
    cp(path.join(FRONTEND_ROOT, 'post'), path.join(sandboxDir, 'post'), { recursive: true }),
    cp(path.join(FRONTEND_ROOT, 'public'), path.join(sandboxDir, 'public'), { recursive: true }),
    cp(path.join(FRONTEND_ROOT, 'src', 'post'), path.join(sandboxDir, 'src', 'post'), {
      recursive: true,
    }),
    cp(path.join(FRONTEND_ROOT, 'src', 'shared'), path.join(sandboxDir, 'src', 'shared'), {
      recursive: true,
    }),
  ]);
  return sandboxDir;
}

export function setupPostHarness(options: PostHarnessOptions = {}): PostHarness {
  const { hmrSandbox = false } = options;
  let backend: Server | undefined;
  let vite: TestViteHandle | undefined;
  let sandboxDir: string | undefined;

  const state: PostHarness = {
    baseUrl: '',
    apiProxyTarget: '',
    rootDir: FRONTEND_ROOT,
    requests: [],
    bloggers: [
      { uid: 1, screenName: '第一位' },
      { uid: 2, screenName: '第二位' },
    ],
    holdResponse: false,
    holdPath: '/post/bloggers',
    releaseResponse: undefined,
    status: 200,
    calendarStatus: 200,
    listStatus: 200,
    calendar: {
      months: [{ month: '2026-08', count: 3, days: [{ date: '2026-08-05', count: 3 }] }],
    },
    posts: {
      items: [
        {
          mblogId: 'local-1',
          content: '第一行\n第二行<br>第三行',
          createdAt: Date.parse('2026-08-05T00:30:00Z'),
          blogger: { uid: 1, screenName: '第一位' },
        },
      ],
      page: 1,
      size: 9999,
      total: 3,
    },
    calendarsByUid: {},
    postsByUid: {},
    postsByDate: {},
    holdUid: undefined,
    pageErrors: [],
    writeRequests: [],
    historyTask: null,
    holdOriginalPid: undefined,
    releaseOriginal: undefined,
    searchPosts: {
      items: [],
      page: 1,
      size: 9999,
      total: 0,
    },
    searchStatus: 200,
    holdSearch: false,
    releaseSearch: undefined,
    loginPayload: { valid: true },
    loginStatus: 200,
    prepareContinuousReading() {
      state.calendar = {
        months: [
          {
            month: '2026-08',
            count: 9,
            days: [
              { date: '2026-08-05', count: 8 },
              { date: '2026-08-03', count: 1 },
            ],
          },
          { month: '2026-07', count: 1, days: [{ date: '2026-07-31', count: 1 }] },
        ],
      };
      state.posts = {
        ...state.posts,
        total: 8,
        items: Array.from({ length: 8 }, (_, index) => ({
          ...state.posts.items[0],
          mblogId: `latest-${index}`,
          content: `当天微博 ${index}\n${'阅读正文\n'.repeat(8)}`,
        })),
      };
      state.postsByDate['2026-08-03'] = {
        ...state.posts,
        total: 1,
        items: [
          {
            ...state.posts.items[0],
            mblogId: 'earlier',
            content: '前一个有微博日期的正文',
            createdAt: Date.parse('2026-08-03T00:30:00Z'),
          },
        ],
      };
      state.postsByDate['2026-07-31'] = {
        ...state.posts,
        total: 1,
        items: [
          {
            ...state.posts.items[0],
            mblogId: 'oldest',
            content: '跨月最早正文',
            createdAt: Date.parse('2026-07-31T00:30:00Z'),
          },
        ],
      };
    },
  };

  test.beforeAll(async () => {
    backend = createHttpServer((request, response) => {
      const url = new URL(request.url!, 'http://fixture');
      const reqPath = url.pathname;
      if (reqPath === '/weibo/release/current') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ currentVersion: 'dev' }));
        return;
      }
      if (reqPath === '/weibo/release/latest') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(
          JSON.stringify({
            currentVersion: 'dev',
            latestVersion: '',
            hasUpdate: false,
            releaseName: '',
            publishedAt: '',
            releaseNotes: '',
            releaseUrl: '',
            downloadUrl: '',
          }),
        );
        return;
      }
      if (reqPath === '/post/range' && request.method === 'GET') {
        response.writeHead(state.historyTask ? 200 : 204, { 'Content-Type': 'application/json' });
        response.end(state.historyTask ? JSON.stringify(state.historyTask) : undefined);
        return;
      }
      if (reqPath !== '/post/like') state.requests.push(`${request.method} ${request.url}`);
      if (reqPath === '/post/like') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify({ liked: false, count: 7 }));
        return;
      }
      if (reqPath === '/chat/groups') {
        response.writeHead(200, { 'Content-Type': 'application/json' });
        response.end('[]');
        return;
      }
      if (reqPath === '/weibo/login/status') {
        response.writeHead(state.loginStatus, { 'Content-Type': 'application/json' });
        response.end(JSON.stringify(state.loginPayload));
        return;
      }
      if (reqPath === '/post/list' && url.searchParams.has('keyword')) {
        const payload = JSON.stringify(
          state.searchStatus === 200 ? state.searchPosts : { msg: '本地搜索暂时不可用' },
        );
        const send = () => {
          response.writeHead(state.searchStatus, { 'Content-Type': 'application/json' });
          response.end(payload);
        };
        if (state.holdSearch) state.releaseSearch = send;
        else send();
        return;
      }
      if (reqPath === '/chat/image') {
        const imagePath = new URL(url.searchParams.get('url')!).pathname;
        const broken = imagePath.endsWith('/broken.svg');
        response.writeHead(broken ? 404 : 200, {
          'Content-Type': broken ? 'text/plain' : 'image/svg+xml',
        });
        const size = imagePath.startsWith('/large/') ? 300 : 48;
        response.end(
          broken
            ? 'Missing image'
            : `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><rect width="${size}" height="${size}" fill="red"/></svg>`,
        );
        return;
      }
      if (reqPath === '/post/videoCover') {
        const broken = url.searchParams.get('mblogId') === 'broken-video';
        response.writeHead(broken ? 404 : 200, {
          'Content-Type': broken ? 'text/plain' : 'image/svg+xml',
        });
        response.end(
          broken
            ? 'Missing cover'
            : '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"><rect width="300" height="180" fill="#f9d27c"/></svg>',
        );
        return;
      }
      if (reqPath === '/post/image') {
        const pid = url.searchParams.get('pid');
        const original = url.searchParams.get('variant') === 'original';
        const broken = pid === 'broken' || (pid === 'broken-original' && original);
        const send = () => {
          if (state.releaseOriginal === send) state.releaseOriginal = undefined;
          response.writeHead(broken ? 404 : 200, {
            'Content-Type': broken ? 'text/plain' : 'image/svg+xml',
            ...(broken ? {} : { 'Cache-Control': 'max-age=86400, private' }),
          });
          response.end(
            broken
              ? 'Missing image'
              : '<svg xmlns="http://www.w3.org/2000/svg" width="300" height="180"><rect width="300" height="180" fill="#f9d27c"/></svg>',
          );
        };
        if (original && pid === state.holdOriginalPid) state.releaseOriginal = send;
        else send();
        return;
      }
      const uid = url.searchParams.get('uid') ?? url.searchParams.get('uids') ?? 'all';
      if (reqPath === '/post/index.html' || reqPath === '/chat/index.html') {
        response.writeHead(200, { 'Content-Type': 'text/html; charset=UTF-8' });
        response.end(
          reqPath === '/chat/index.html' ? '<h1>后端群聊页面</h1>' : '<h1>后端正式页面</h1>',
        );
        return;
      }
      const responseStatus =
        reqPath === '/post/calendar'
          ? state.calendarStatus
          : reqPath === '/post/list'
            ? state.listStatus
            : state.status;
      const payload = JSON.stringify(
        responseStatus === 200
          ? reqPath === '/post/calendar'
            ? (state.calendarsByUid[uid] ?? state.calendar)
            : reqPath === '/post/list'
              ? (state.postsByDate[url.searchParams.get('start')?.slice(0, 10) ?? ''] ??
                state.postsByUid[uid] ??
                state.posts)
              : state.bloggers
          : responseStatus === 503
            ? state.bloggers
            : { msg: '本地读取暂时不可用' },
      );
      const send = () => {
        if (state.releaseResponse === send) state.releaseResponse = undefined;
        response.writeHead(responseStatus, { 'Content-Type': 'application/json' });
        response.end(payload);
      };
      if (
        state.holdResponse &&
        reqPath === state.holdPath &&
        (!state.holdUid || uid === state.holdUid)
      )
        state.releaseResponse = send;
      else send();
    });
    await new Promise<void>((resolve) => backend!.listen(0, '127.0.0.1', resolve));
    const address = backend.address();
    if (!address || typeof address === 'string') throw new Error('Missing HTTP server address');

    if (hmrSandbox) {
      sandboxDir = await createHmrSandbox();
      state.rootDir = sandboxDir;
    }

    state.apiProxyTarget = `http://127.0.0.1:${address.port}`;
    vite = await startTestVite({
      apiProxyTarget: state.apiProxyTarget,
      root: state.rootDir,
      hmr: hmrSandbox,
    });
    state.baseUrl = vite.baseUrl;
  });

  test.afterAll(async () => {
    await vite?.close();
    backend?.closeAllConnections();
    await new Promise<void>((resolve) => backend?.close(() => resolve()));
    if (sandboxDir) {
      await unlink(path.join(sandboxDir, 'node_modules')).catch(() => {});
      await rm(sandboxDir, { recursive: true, force: true });
    }
  });

  test.beforeEach(({ page }) => {
    state.requests = [];
    state.historyTask = null;
    state.bloggers = [
      { uid: 1, screenName: '第一位' },
      { uid: 2, screenName: '第二位' },
    ];
    state.holdResponse = false;
    state.holdPath = '/post/bloggers';
    state.releaseResponse = undefined;
    state.calendarsByUid = {};
    state.postsByUid = {};
    state.postsByDate = {};
    state.holdUid = undefined;
    state.status = 200;
    state.calendarStatus = 200;
    state.listStatus = 200;
    state.calendar = {
      months: [{ month: '2026-08', count: 3, days: [{ date: '2026-08-05', count: 3 }] }],
    };
    state.posts = {
      items: [
        {
          mblogId: 'local-1',
          content: '第一行\n第二行<br>第三行',
          createdAt: Date.parse('2026-08-05T00:30:00Z'),
          blogger: { uid: 1, screenName: '第一位' },
        },
      ],
      page: 1,
      size: 9999,
      total: 3,
    };
    state.pageErrors = [];
    state.writeRequests = [];
    state.holdOriginalPid = undefined;
    state.releaseOriginal = undefined;
    state.searchPosts = {
      ...state.posts,
      total: 1,
      items: [{ ...state.posts.items[0], mblogId: 'search-1', contentRaw: '检索命中关键词' }],
    };
    state.searchStatus = 200;
    state.holdSearch = false;
    state.releaseSearch = undefined;
    state.loginPayload = { valid: true };
    state.loginStatus = 200;
    page.on('pageerror', (error) => state.pageErrors.push(error.message));
    page.on('request', (request) => {
      if (!['GET', 'HEAD'].includes(request.method()))
        state.writeRequests.push(`${request.method()} ${request.url()}`);
    });
  });

  test.afterEach(() => {
    expect(state.pageErrors).toEqual([]);
    expect(state.writeRequests).toEqual([]);
  });

  return state;
}
