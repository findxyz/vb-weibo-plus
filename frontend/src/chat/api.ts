import { toQueryDateTime, toQueryEndTime } from '../shared/date';

export type ChatGroup = {
  gid: number;
  name: string;
  avatar: string;
  memberCount: number;
  maxMember: number;
  ownerId: number;
  admins: number[] | null;
  summary: string;
  groupType: number;
  latestSenderName: string;
  latestMessage: string;
  messageCount: number;
  autoCapture: boolean;
};

export type ChatMessage = {
  mid: number;
  gid: number;
  msgType: number;
  msgTypeName: string;
  mediaType: number;
  senderId: number;
  senderName: string;
  senderAvatar: string;
  text: string;
  urlObjects: unknown[] | null;
  picInfos: unknown[] | null;
  template: string | null;
  templateData: unknown;
  recallMids: string[] | null;
  recallBy: string | null;
  createdAt: number;
  savedAt: number;
  previewUrl: string;
  originalUrl: string;
  videoUrl: string;
  fileUrl: string;
  attitudes?: Attitude[];
};

export type Attitude = { name?: string; count?: number; selected?: boolean };

export type MessageCursor = { createdAt: number; mid: number };

export type MessagePage = {
  items: ChatMessage[];
  size: number;
  hasMore: boolean;
  nextBeforeCreatedAt: number | null;
  nextBeforeMid: number | null;
  nextAfterCreatedAt: number | null;
  nextAfterMid: number | null;
};

export const MESSAGE_PAGE_SIZE = 50;

export class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

async function readError(response: Response) {
  let message = `HTTP ${response.status}`;
  try {
    const body = (await response.json()) as { msg?: unknown };
    if (typeof body?.msg === 'string' && body.msg) message = body.msg;
  } catch {}
  return message;
}

async function getJson<T>(url: string, signal: AbortSignal): Promise<T> {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return (await response.json()) as T;
}

export async function sendText(gid: number, content: string) {
  const response = await fetch('/chat/messages/send', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ gid: String(gid), content }),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

async function postForm(url: string, form: FormData) {
  const response = await fetch(url, { method: 'POST', body: form });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

export function sendImage(gid: number, file: File) {
  const form = new FormData();
  form.append('gid', String(gid));
  form.append('file', file);
  return postForm('/chat/messages/sendImage', form);
}

export function sendVideo(gid: number, file: File) {
  const form = new FormData();
  form.append('gid', String(gid));
  form.append('file', file);
  return postForm('/chat/messages/sendVideo', form);
}

export function fetchGroups(signal: AbortSignal) {
  return getJson<ChatGroup[]>('/chat/groups', signal);
}

export type GroupAutoCaptureState = {
  gid: number;
  autoCapture: boolean;
};

export async function setGroupAutoCapture(
  gid: number,
  enabled: boolean,
): Promise<GroupAutoCaptureState> {
  const response = await fetch('/chat/groups/autoCapture', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ gid: String(gid), enabled: String(enabled) }),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  const body = (await response.json()) as Partial<GroupAutoCaptureState>;
  if (typeof body.gid !== 'number' || typeof body.autoCapture !== 'boolean') {
    throw new HttpError('自动同步响应格式异常', response.status);
  }
  return { gid: body.gid, autoCapture: body.autoCapture };
}

export function fetchLatestMessages(gid: number, size: number, signal: AbortSignal) {
  const query = new URLSearchParams({ gid: String(gid), size: String(size) });
  return getJson<MessagePage>(`/chat/messages/cursor?${query}`, signal);
}

export function fetchEarlierMessages(
  gid: number,
  size: number,
  cursor: MessageCursor,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({
    gid: String(gid),
    size: String(size),
    beforeCreatedAt: String(cursor.createdAt),
    beforeMid: String(cursor.mid),
  });
  return getJson<MessagePage>(`/chat/messages/cursor?${query}`, signal);
}

export function fetchNewerMessages(
  gid: number,
  size: number,
  cursor: MessageCursor,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({
    gid: String(gid),
    size: String(size),
    afterCreatedAt: String(cursor.createdAt),
    afterMid: String(cursor.mid),
  });
  return getJson<MessagePage>(`/chat/messages/cursor?${query}`, signal);
}

export function fetchAttitudes(gid: number, mids: number[], signal: AbortSignal) {
  const query = new URLSearchParams({ gid: String(gid), mids: mids.join(',') });
  return getJson<Record<string, Attitude[]>>(`/chat/attitudes?${query}`, signal);
}

export async function fetchMessageWeiboText(
  gid: number,
  mid: number,
  signal: AbortSignal,
  retweeted = false,
) {
  const query = new URLSearchParams({ gid: String(gid), mid: String(mid) });
  if (retweeted) query.set('retweeted', 'true');
  const result = await getJson<{ text: string }>(
    `/chat/messages/weiboText?${query}`,
    AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  );
  return result.text;
}

export async function fetchMessageWeiboCover(
  gid: number,
  mid: number,
  retweeted: boolean,
  signal: AbortSignal,
) {
  const query = new URLSearchParams({ gid: String(gid), mid: String(mid), variant: 'weiboCover' });
  if (retweeted) query.set('retweeted', 'true');
  const response = await fetch(`/chat/media?${query}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return { image: await response.blob(), pageUrl: response.headers.get('X-Weibo-Video-Url') };
}

export function messageWeiboVideoUrl(gid: number, mid: number, retweeted: boolean) {
  const query = new URLSearchParams({ gid: String(gid), mid: String(mid), variant: 'weiboVideo' });
  if (retweeted) query.set('retweeted', 'true');
  return `/chat/media?${query}`;
}

export async function fetchLoginStatus(signal: AbortSignal) {
  const response = await fetch('/weibo/login/status', { cache: 'no-store', signal });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return response.json() as Promise<{ valid?: unknown }>;
}

export async function startQrLogin(signal: AbortSignal) {
  const response = await fetch('/weibo/login/qr', {
    method: 'POST',
    signal: AbortSignal.any([signal, AbortSignal.timeout(360_000)]),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

export type AnalysisSummary = {
  id: number;
  date: string;
  promptPreview?: string;
  messageCount: number;
  createdAt: string;
};

export type AnalysisView = {
  id: number;
  gid: number;
  date: string;
  prompt: string;
  result: string;
  messageCount: number;
  createdAt: string;
};

export type AnalysisPage = { items: AnalysisSummary[]; page: number; size: number; total: number };

export function fetchAnalyses(gid: number, page: number, size: number, signal: AbortSignal) {
  const params = new URLSearchParams({ gid: String(gid), page: String(page), size: String(size) });
  return getJson<AnalysisPage>(`/chat/analyses?${params}`, signal);
}

export function fetchAnalysis(id: number, signal: AbortSignal) {
  return getJson<AnalysisView>(`/chat/analyses/${id}`, signal);
}

function parseSseEvent(block: string) {
  let event = 'message';
  const dataLines: string[] = [];
  for (const rawLine of block.split('\n')) {
    const line = rawLine.replace(/\r$/, '');
    if (line.startsWith('event:')) event = line.slice(6).trim();
    else if (line.startsWith('data:')) dataLines.push(line.slice(5).replace(/^ /, ''));
  }
  return dataLines.length ? { event, data: dataLines.join('\n') } : null;
}

export async function streamAnalysis(
  gid: number,
  date: string,
  prompt: string,
  signal: AbortSignal,
  onDelta: (chunk: string) => void,
) {
  const response = await fetch('/chat/analyses/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ gid: String(gid), date, prompt }),
    signal,
  });
  if (!response.ok || !response.body) {
    throw new HttpError(await readError(response), response.status);
  }
  const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  let doneView: AnalysisView | null = null;
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const parsed = parseSseEvent(block);
      if (!parsed) continue;
      if (parsed.event === 'delta') onDelta(parsed.data);
      else if (parsed.event === 'done') doneView = JSON.parse(parsed.data) as AnalysisView;
      else if (parsed.event === 'error') throw new HttpError(parsed.data, 500);
    }
  }
  return doneView;
}

export type HistoryFilters = { start: string; end: string; sender: string; keyword: string };
export type HistoryPage = { items: ChatMessage[]; page: number; size: number; total: number };

export function queryHistoryMessages(
  gid: number,
  filters: HistoryFilters,
  page: number,
  size: number,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({ gid: String(gid), page: String(page), size: String(size) });
  const start = toQueryDateTime(filters.start);
  const end = toQueryEndTime(filters.end);
  if (start) params.set('start', start);
  if (end) params.set('end', end);
  if (filters.sender) params.set('senderName', filters.sender);
  if (filters.keyword) params.set('keyword', filters.keyword);
  return getJson<HistoryPage>(`/chat/messages?${params}`, signal);
}

export async function syncHistory(gid: number, sinceTime: string, signal: AbortSignal) {
  const query = new URLSearchParams({ gid: String(gid), sinceTime });
  const response = await fetch(`/chat/since?${query}`, { method: 'POST', signal });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

export function nextBeforeCursor(page: MessagePage): MessageCursor | null {
  if (!page.hasMore) return null;
  return page.nextBeforeCreatedAt != null && page.nextBeforeMid != null
    ? { createdAt: page.nextBeforeCreatedAt, mid: page.nextBeforeMid }
    : null;
}

export function nextAfterCursor(page: MessagePage): MessageCursor | null {
  if (!page.hasMore) return null;
  return page.nextAfterCreatedAt != null && page.nextAfterMid != null
    ? { createdAt: page.nextAfterCreatedAt, mid: page.nextAfterMid }
    : null;
}

export function compareMessages(left: ChatMessage, right: ChatMessage) {
  return left.createdAt - right.createdAt || left.mid - right.mid;
}
