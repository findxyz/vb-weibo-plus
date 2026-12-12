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

export async function setAttitude(gid: number, mid: number, attitude: string, selected: boolean) {
  const response = await fetch('/chat/attitudes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      gid: String(gid),
      mid: String(mid),
      attitude,
      selected: String(selected),
    }),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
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
  videoIndex = 0,
) {
  const query = new URLSearchParams({ gid: String(gid), mid: String(mid), variant: 'weiboCover' });
  if (retweeted) query.set('retweeted', 'true');
  if (videoIndex > 0) query.set('videoIndex', String(videoIndex));
  const response = await fetch(`/chat/media?${query}`, {
    signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  const rawDuration = Number(response.headers.get('X-Weibo-Video-Duration') ?? '0');
  return {
    image: await response.blob(),
    pageUrl: response.headers.get('X-Weibo-Video-Url'),
    duration: Number.isFinite(rawDuration) && rawDuration > 0 ? Math.round(rawDuration) : 0,
  };
}

export function messageWeiboVideoUrl(gid: number, mid: number, retweeted: boolean, videoIndex = 0) {
  const query = new URLSearchParams({ gid: String(gid), mid: String(mid), variant: 'weiboVideo' });
  if (retweeted) query.set('retweeted', 'true');
  if (videoIndex > 0) query.set('videoIndex', String(videoIndex));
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

type ParsedSseEvent = { event: string; data: string };

async function readSseEvents(
  body: NonNullable<Response['body']>,
  onEvent: (parsed: ParsedSseEvent) => void,
) {
  const reader = body.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += value;
    const blocks = buffer.split(/\r?\n\r?\n/);
    buffer = blocks.pop() ?? '';
    for (const block of blocks) {
      const parsed = parseSseEvent(block);
      if (parsed) onEvent(parsed);
    }
  }
  if (buffer.trim()) {
    const parsed = parseSseEvent(buffer);
    if (parsed) onEvent(parsed);
  }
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
  let doneView: AnalysisView | null = null;
  await readSseEvents(response.body, (parsed) => {
    if (parsed.event === 'delta') onDelta(parsed.data);
    else if (parsed.event === 'done') doneView = JSON.parse(parsed.data) as AnalysisView;
    else if (parsed.event === 'error') throw new HttpError(parsed.data, 500);
  });
  return doneView;
}

export type GroupQaAgent = {
  id: string;
  name: string;
  provider: string;
  commandPath: string;
  proxy: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
};

export type GroupQaAgentInput = {
  name: string;
  provider: string;
  commandPath: string;
  proxy: string;
  model: string;
  effort: string;
};

export type GroupQaSessionSummary = {
  id: string;
  gid: number;
  title: string;
  agentId: string;
  provider: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
};

export type GroupQaSessionPage = {
  items: GroupQaSessionSummary[];
  page: number;
  size: number;
  total: number;
  hasMore: boolean;
};

export type GroupQaTurn = {
  id: number;
  question: string;
  answer: string;
  model: string;
  effort: string;
  status: string;
  createdAt: number;
};

export type GroupQaSession = {
  id: string;
  gid: number;
  title: string;
  agentId: string;
  provider: string;
  model: string;
  effort: string;
  createdAt: number;
  updatedAt: number;
  turns: GroupQaTurn[];
};

export type GroupQaOption = {
  value: string;
  name: string;
};

export type GroupQaAgentOptions = {
  models: GroupQaOption[];
  efforts: GroupQaOption[];
};

export type GroupQaStreamEvent = {
  type: string;
  sessionId: string;
  turnId?: number | null;
  stage?: string;
  delta?: string;
  answer?: string;
  message?: string;
};

export function fetchQaAgents(signal: AbortSignal) {
  return getJson<GroupQaAgent[]>('/chat/qa/agents', signal);
}

export async function createQaAgent(input: GroupQaAgentInput) {
  const response = await fetch('/chat/qa/agents', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return response.json() as Promise<GroupQaAgent>;
}

export async function updateQaAgent(id: string, input: GroupQaAgentInput) {
  const response = await fetch(`/chat/qa/agents/${encodeURIComponent(id)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(input),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return response.json() as Promise<GroupQaAgent>;
}

export async function deleteQaAgent(id: string) {
  const response = await fetch(`/chat/qa/agents/${encodeURIComponent(id)}`, {
    method: 'DELETE',
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

export async function fetchQaAgentOptions(id: string) {
  const response = await fetch(`/chat/qa/agents/${encodeURIComponent(id)}/models`);
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return response.json() as Promise<GroupQaAgentOptions>;
}

export async function probeQaAgentOptions(commandPath: string, proxy: string) {
  const response = await fetch('/chat/qa/agents/models', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ commandPath, proxy }),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
  return response.json() as Promise<GroupQaAgentOptions>;
}

export type GroupQaSessionScope = 'recent' | 'history';

export function fetchQaSessions(
  gid: number,
  scope: GroupQaSessionScope,
  page: number,
  size: number,
  signal: AbortSignal,
) {
  const params = new URLSearchParams({
    gid: String(gid),
    scope,
    page: String(page),
    size: String(size),
  });
  return getJson<GroupQaSessionPage>(`/chat/qa/sessions?${params}`, signal);
}

export function fetchQaSession(gid: number, sessionId: string, signal: AbortSignal) {
  const params = new URLSearchParams({ gid: String(gid) });
  return getJson<GroupQaSession>(
    `/chat/qa/sessions/${encodeURIComponent(sessionId)}?${params}`,
    signal,
  );
}

export async function stopQaTurn(gid: number, sessionId: string) {
  const response = await fetch('/chat/qa/stop', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gid, sessionId }),
  });
  if (!response.ok) throw new HttpError(await readError(response), response.status);
}

export async function streamQaTurn(
  gid: number,
  sessionId: string | null,
  agentId: string,
  question: string,
  signal: AbortSignal,
  onEvent: (event: GroupQaStreamEvent) => void,
) {
  const response = await fetch('/chat/qa/stream', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ gid, sessionId, agentId, question }),
    signal,
  });
  if (!response.ok || !response.body) {
    throw new HttpError(await readError(response), response.status);
  }
  await readSseEvents(response.body, (parsed) => {
    onEvent(JSON.parse(parsed.data) as GroupQaStreamEvent);
  });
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
