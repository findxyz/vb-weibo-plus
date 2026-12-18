import { useInfiniteQuery, useQuery, type InfiniteData } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import { epochToShanghaiDate, toQueryDateTime, toQueryEndTime } from '../shared/date';

export type Blogger = {
  uid: number;
  screenName: string;
  avatar?: string | null;
  verified?: boolean;
};
export type PostImage = {
  pid: string;
  thumbnailUrl?: string | null;
  originalUrl?: string | null;
  thumbnailWidth?: number;
  thumbnailHeight?: number;
  originalWidth?: number;
  originalHeight?: number;
};
export type Video = { pageUrl?: string | null; coverUrl?: string | null };
export type Calendar = {
  months: { month: string; count: number; days: { date: string; count: number }[] }[];
};
export type Retweet = {
  screenName: string | null;
  content: string | null;
  pics?: PostImage[] | null;
  video?: Video | null;
};
export type Post = {
  mblogId: string;
  content: string;
  contentRaw?: string | null;
  createdAt: number;
  blogger: Blogger | null;
  retweeted?: Retweet | null;
  pics?: PostImage[] | null;
  video?: Video | null;
  source?: string | null;
  region?: string | null;
  postUrl?: string | null;
  commentsCount?: number;
};
export type PostCommentUser = {
  uid: number;
  screenName: string;
  avatar?: string | null;
  profileUrl?: string | null;
  verified?: boolean;
};
export type PostCommentReplyTarget = {
  commentId: string;
  uid: number;
  screenName: string;
};
export type PostComment = {
  id: string;
  rootId: string;
  content: string;
  contentRaw?: string | null;
  createdAt: number;
  region?: string | null;
  liked: boolean;
  likeCount: number;
  author: boolean;
  likedByAuthor: boolean;
  user: PostCommentUser;
  pics?: PostImage[] | null;
  replyCount: number;
  replies?: PostComment[] | null;
  replyTo?: PostCommentReplyTarget | null;
};
export type PostCommentPage = {
  items: PostComment[];
  total: number;
  nextMaxId: string | null;
  hasMore: boolean;
};
export type PostList = { items: Post[]; page: number; size: number; total: number };

class QueryError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function isUnauthorized(error: unknown) {
  return error instanceof QueryError && error.status === 401;
}

export function isConflict(error: unknown) {
  return error instanceof QueryError && error.status === 409;
}

export async function getJson<T>(
  url: string,
  signal: AbortSignal,
  timeoutMs = 15000,
  options?: RequestInit,
): Promise<T> {
  try {
    const response = await fetch(url, {
      ...options,
      signal: AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]),
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = await response.json();
        if (typeof body.msg === 'string' && body.msg) message = body.msg;
      } catch {}
      throw new QueryError(message, response.status);
    }
    return response.status === 204 ? (undefined as T) : await response.json();
  } catch (error) {
    if (error instanceof DOMException && error.name === 'TimeoutError') {
      throw new QueryError('请求超时，请稍后重试', 0);
    }
    throw error;
  }
}

function validMonths(calendar: Calendar | undefined) {
  return (calendar?.months ?? [])
    .map((month) => ({
      ...month,
      days: month.days
        .filter(
          (day) =>
            day.count > 0 &&
            /^\d{4}-\d{2}-\d{2}$/.test(day.date) &&
            !Number.isNaN(Date.parse(day.date)) &&
            new Date(day.date).toISOString().slice(0, 10) === day.date,
        )
        .sort((a, b) => b.date.localeCompare(a.date)),
    }))
    .filter((month) => month.days.length > 0)
    .sort((a, b) => b.month.localeCompare(a.month));
}

export type SearchRequest = { keyword: string; start: string; end: string; attempt: number };

export function usePostSearch(
  uid: number | null,
  request: SearchRequest | null,
  onUnauthorized?: () => void,
) {
  return useQuery({
    queryKey: ['post', 'search', uid, request],
    gcTime: 0,
    enabled: request !== null,
    queryFn: async ({ signal }) => {
      const submitted = request!;
      const params = new URLSearchParams({ keyword: submitted.keyword, page: '1', size: '1000' });
      if (uid !== null) params.set('uids', String(uid));
      const start = toQueryDateTime(submitted.start);
      const end = toQueryEndTime(submitted.end);
      if (start) params.set('start', start);
      if (end) params.set('end', end);
      try {
        return await getJson<PostList>(`/post/list?${params}`, signal, 30000);
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorized?.();
        throw error;
      }
    },
  });
}

export function useDefaultReading(onUnauthorized?: () => void) {
  const readingVersion = useRef(0);
  const onUnauthorizedRef = useRef(onUnauthorized);
  onUnauthorizedRef.current = onUnauthorized;
  const [selection, setSelection] = useState<{ uid: number | null; visit: number }>({
    uid: null,
    visit: 0,
  });
  const [selectedDate, setSelectedDate] = useState<{
    visit: number;
    value: string;
    jump?: { mblogId: string; version: number };
  }>();
  const bloggers = useQuery({
    queryKey: ['post', 'bloggers'],
    queryFn: async ({ signal }) => {
      try {
        return await getJson<Blogger[]>('/post/bloggers', signal);
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorizedRef.current?.();
        throw error;
      }
    },
  });
  const calendar = useQuery({
    queryKey: ['post', 'calendar', selection.uid, selection.visit],
    gcTime: 0,
    enabled: bloggers.isSuccess && bloggers.data.length > 0,
    queryFn: async ({ signal }) => {
      try {
        return await getJson<Calendar>(
          selection.uid === null ? '/post/calendar' : `/post/calendar?uid=${selection.uid}`,
          signal,
        );
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorizedRef.current?.();
        throw error;
      }
    },
  });
  const months = useMemo(() => validMonths(calendar.data), [calendar.data]);
  const orderedDays = useMemo(() => months.flatMap((month) => month.days), [months]);
  const date =
    selectedDate?.visit === selection.visit ? selectedDate.value : months[0]?.days[0]?.date;
  const jump = selectedDate?.visit === selection.visit ? selectedDate.jump : undefined;
  const posts = useInfiniteQuery<
    PostList,
    Error,
    InfiniteData<PostList, string>,
    readonly unknown[],
    string
  >({
    queryKey: ['post', 'list', selection.uid, selection.visit, date, readingVersion.current],
    gcTime: 0,
    enabled: Boolean(date),
    initialPageParam: date ?? '',
    getNextPageParam: (_lastPage, _pages, lastDate) =>
      orderedDays.find((day) => day.date < lastDate)?.date,
    queryFn: async ({ signal, pageParam }) => {
      const params = new URLSearchParams({
        page: '1',
        size: '9999',
        start: `${pageParam} 00:00:00`,
        end: `${pageParam} 23:59:59`,
      });
      if (selection.uid !== null) params.set('uids', String(selection.uid));
      try {
        return await getJson<PostList>(`/post/list?${params}`, signal, 30000);
      } catch (error) {
        if (isUnauthorized(error)) onUnauthorizedRef.current?.();
        throw error;
      }
    },
  });
  const postsFetchingInitialRef = useRef(false);
  postsFetchingInitialRef.current = posts.isFetching && !posts.isFetchingNextPage;
  const visitRef = useRef(selection.visit);
  visitRef.current = selection.visit;

  const selectDate = useCallback((nextDate: string) => {
    if (postsFetchingInitialRef.current) return;
    readingVersion.current++;
    setSelectedDate({ visit: visitRef.current, value: nextDate });
  }, []);
  const jumpToPost = useCallback((post: Post) => {
    readingVersion.current++;
    setSelectedDate((previous) => ({
      visit: visitRef.current,
      value: epochToShanghaiDate(post.createdAt),
      jump: { mblogId: post.mblogId, version: (previous?.jump?.version ?? 0) + 1 },
    }));
  }, []);
  const selectBlogger = useCallback((uid: number | null) => {
    readingVersion.current++;
    setSelection((previous) => ({ uid, visit: previous.visit + 1 }));
  }, []);
  return {
    bloggers,
    calendar,
    months,
    date,
    posts,
    selection,
    selectDate,
    selectBlogger,
    jump,
    jumpToPost,
    readingVersion,
  };
}
