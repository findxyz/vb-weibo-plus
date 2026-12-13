import type { QueryClient } from '@tanstack/react-query';
import { fetchMessageWeiboText, HttpError, type ChatMessage } from './api';
import type { WeiboStatus, WeiboUrlObject } from './WeiboCard';

export const DEFAULT_ASK_PROMPT = '请解读一下这条内容';

const SYSTEM_SENDER = '粉丝群';
const WEIBO_CARD_TYPE = 14;
const HIDDEN_CAPTIONS = new Set(['分享图片', '分享视频', '[动画表情]']);

const shanghaiFormatter = new Intl.DateTimeFormat('sv-SE', {
  timeZone: 'Asia/Shanghai',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hour12: false,
});

function stripHtml(text: string | null | undefined) {
  return (text ?? '').replace(/<[^>]+>/g, '').trim();
}

export function weiboTextQueryKey(
  gid: number,
  mid: number,
  status: WeiboStatus,
  retweeted: boolean,
) {
  return ['chat', 'weibo-text', status.idstr || `${gid}:${mid}:${retweeted}`] as const;
}

export function getMessageWeiboCard(message: ChatMessage): WeiboUrlObject | null {
  if (message.mediaType !== WEIBO_CARD_TYPE) return null;
  const card = message.urlObjects?.[0] as WeiboUrlObject | undefined;
  return card?.status ? card : null;
}

export function canAskMessage(message: ChatMessage): boolean {
  if (message.senderName?.trim() === SYSTEM_SENDER) return false;
  if (message.fileUrl) return false;
  if (getMessageWeiboCard(message)) return true;
  const trimmed = message.text?.trim() ?? '';
  if (!trimmed) return false;
  const hasVideo = Boolean(message.videoUrl) && Boolean(message.previewUrl);
  const hasImage = Boolean(message.previewUrl) && !hasVideo;
  if ((hasVideo || hasImage) && HIDDEN_CAPTIONS.has(trimmed)) return false;
  return true;
}

export function formatShanghaiTime(timestamp: number): string {
  return shanghaiFormatter.format(new Date(timestamp));
}

async function resolveStatusText(
  gid: number,
  mid: number,
  status: WeiboStatus,
  retweeted: boolean,
  queryClient: QueryClient,
  signal: AbortSignal,
  onAuthExpired?: () => void,
): Promise<string> {
  const fallback = stripHtml(status.text);
  if (!status.isLongText) return fallback;
  try {
    const fullText = await queryClient.fetchQuery({
      queryKey: weiboTextQueryKey(gid, mid, status, retweeted),
      queryFn: ({ signal: querySignal }) =>
        fetchMessageWeiboText(gid, mid, AbortSignal.any([signal, querySignal]), retweeted),
      staleTime: Infinity,
    });
    return fullText.trim() || fallback;
  } catch (error) {
    if (signal.aborted) throw error;
    if (error instanceof HttpError && error.status === 401) onAuthExpired?.();
    return fallback;
  }
}

export async function buildMessageAskQuestion(
  message: ChatMessage,
  promptInput: string,
  queryClient: QueryClient,
  signal: AbortSignal,
  onAuthExpired?: () => void,
): Promise<string> {
  const prompt = promptInput.trim() || DEFAULT_ASK_PROMPT;
  const senderName = message.senderName?.trim() || '未知成员';
  const createdAtText = formatShanghaiTime(message.createdAt);
  const card = getMessageWeiboCard(message);
  if (!card?.status) {
    const body = message.text?.trim() ?? '';
    return `${prompt}\n\n【群聊消息】${senderName}（${createdAtText}）：\n${body}`;
  }

  const status = card.status;
  const retweeted = status.retweeted_status ?? null;
  const [outerText, retweetText] = await Promise.all([
    resolveStatusText(message.gid, message.mid, status, false, queryClient, signal, onAuthExpired),
    retweeted
      ? resolveStatusText(
          message.gid,
          message.mid,
          retweeted,
          true,
          queryClient,
          signal,
          onAuthExpired,
        )
      : Promise.resolve(''),
  ]);

  const lines: string[] = [
    prompt,
    '',
    `【群聊分享微博】由 ${senderName} 分享于 ${createdAtText}`,
    `微博作者：${status.user?.screen_name?.trim() || '未知博主'}`,
  ];
  if (outerText) {
    lines.push('微博正文：', outerText);
  }
  if (retweeted) {
    lines.push(
      '',
      `转发原微博（作者：${retweeted.user?.screen_name?.trim() || '未知博主'}）：`,
      retweetText || '（无正文）',
    );
  }
  const link = card.url_ori || card.info?.url_long || '';
  if (/^https?:\/\//i.test(link)) {
    lines.push('', `微博链接：${link}`);
  }
  return lines.join('\n');
}
