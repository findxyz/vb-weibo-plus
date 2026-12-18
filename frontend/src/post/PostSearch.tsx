import { useQueryClient } from '@tanstack/react-query';
import { Button } from '@ui-sdk/react/button';
import {
  Dialog,
  DialogBackdrop,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogTitle,
  DialogTrigger,
} from '@ui-sdk/react/dialog';
import { Field, FieldLabel } from '@ui-sdk/react/field';
import { Input } from '@ui-sdk/react/input';
import { SearchIcon, XIcon } from 'lucide-react';
import { type FormEvent, memo, type RefObject, useCallback, useRef, useState } from 'react';
import { formatDate, isDateRangeValid, shanghaiToday } from '../shared/date';
import { type Post, type SearchRequest, usePostSearch } from './queries';

const HTML_TAG_RE = /<[^>]*>/g;
const ENTITY_RE = /&(?:#(\d+)|#x([0-9a-fA-F]+)|amp|lt|gt|quot|apos|nbsp);/g;
const NAMED_ENTITIES: Record<string, string> = {
  '&amp;': '&',
  '&lt;': '<',
  '&gt;': '>',
  '&quot;': '"',
  '&apos;': "'",
  '&nbsp;': ' ',
};
const plainTextCache = new WeakMap<Post, string>();

function extractPlainText(post: Post): string {
  const cached = plainTextCache.get(post);
  if (cached !== undefined) return cached;
  let text = post.contentRaw || '';
  if (!text && post.content) {
    const stripped = post.content.replace(HTML_TAG_RE, '');
    text = stripped.includes('&')
      ? stripped.replace(ENTITY_RE, (full, dec, hex) => {
          if (dec) return String.fromCodePoint(Number(dec));
          if (hex) return String.fromCodePoint(Number.parseInt(hex, 16));
          return NAMED_ENTITIES[full] ?? full;
        })
      : stripped;
  }
  const trimmed = text.trim();
  plainTextCache.set(post, trimmed);
  return trimmed;
}

const SearchSnippet = memo(function SearchSnippet({
  post,
  keyword,
  lowerKeyword,
}: {
  post: Post;
  keyword: string;
  lowerKeyword: string;
}) {
  const text = extractPlainText(post);
  const index = lowerKeyword ? text.toLowerCase().indexOf(lowerKeyword) : -1;
  if (index < 0) return <>{text.slice(0, 80)}</>;
  const start = Math.max(0, index - 30);
  const end = Math.min(text.length, index + keyword.length + 30);
  return (
    <>
      {start > 0 && '…'}
      {text.slice(start, index)}
      <mark>{text.slice(index, index + keyword.length)}</mark>
      {text.slice(index + keyword.length, end)}
      {end < text.length && '…'}
    </>
  );
});

const VIRTUALIZE_THRESHOLD = 60;
const ESTIMATED_RESULT_HEIGHT = 70;
const RESULT_OVERSCAN = 10;

const SearchResultsList = memo(function SearchResultsList({
  items,
  keyword,
  scrollTop,
  viewportHeight,
  onPick,
}: {
  items: Post[];
  keyword: string;
  scrollTop: number;
  viewportHeight: number;
  onPick: (post: Post) => void;
}) {
  const lowerKeyword = keyword.toLowerCase();
  if (items.length === 0) {
    return <p className="search-empty">未找到匹配微博</p>;
  }
  const virtualized = items.length > VIRTUALIZE_THRESHOLD;
  const startIndex = virtualized
    ? Math.max(0, Math.floor(scrollTop / ESTIMATED_RESULT_HEIGHT) - RESULT_OVERSCAN)
    : 0;
  const visibleCount = virtualized
    ? Math.ceil(Math.max(viewportHeight, 480) / ESTIMATED_RESULT_HEIGHT) + RESULT_OVERSCAN * 2
    : items.length;
  const endIndex = virtualized ? Math.min(items.length, startIndex + visibleCount) : items.length;
  const slice = virtualized ? items.slice(startIndex, endIndex) : items;
  const topHeight = virtualized ? startIndex * ESTIMATED_RESULT_HEIGHT : 0;
  const bottomHeight = virtualized ? (items.length - endIndex) * ESTIMATED_RESULT_HEIGHT : 0;
  return (
    <>
      {topHeight > 0 && <div style={{ height: topHeight, flexShrink: 0 }} aria-hidden="true" />}
      {slice.map((post) => (
        <button
          type="button"
          className="search-result"
          key={post.mblogId}
          onClick={() => onPick(post)}
        >
          <div className="search-result-meta">
            {formatDate(post.createdAt)} · {post.blogger?.screenName || '未知博主'}
          </div>
          <div className="search-result-snippet">
            <SearchSnippet post={post} keyword={keyword} lowerKeyword={lowerKeyword} />
          </div>
        </button>
      ))}
      {bottomHeight > 0 && (
        <div style={{ height: bottomHeight, flexShrink: 0 }} aria-hidden="true" />
      )}
    </>
  );
});

function SearchBody({
  uid,
  scopeLabel,
  keywordRef,
  onClose,
  onSelectPost,
  onUnauthorized,
}: {
  uid: number | null;
  scopeLabel: string;
  keywordRef: RefObject<HTMLInputElement | null>;
  onClose: () => void;
  onSelectPost: (post: Post) => void;
  onUnauthorized: () => void;
}) {
  const [keyword, setKeyword] = useState('');
  const [start, setStart] = useState('2010-01-01');
  const [end, setEnd] = useState(shanghaiToday);
  const [validation, setValidation] = useState('');
  const [request, setRequest] = useState<SearchRequest | null>(null);
  const [scrollState, setScrollState] = useState({ top: 0, height: 600 });
  const handleUnauthorized = useCallback(() => {
    onUnauthorized();
    onClose();
  }, [onUnauthorized, onClose]);
  const search = usePostSearch(uid, request, handleUnauthorized);

  const handlePick = useCallback(
    (post: Post) => {
      onClose();
      onSelectPost(post);
    },
    [onClose, onSelectPost],
  );

  function submit(event: FormEvent) {
    event.preventDefault();
    if (search.isFetching) return;
    const trimmed = keyword.trim();
    if (!trimmed) {
      setValidation('请输入关键词。');
      return;
    }
    if (!isDateRangeValid(start, end)) {
      setValidation('开始日期不能晚于结束日期。');
      return;
    }
    setValidation('');
    setScrollState((current) => (current.top === 0 ? current : { ...current, top: 0 }));
    setRequest((previous) => ({
      keyword: trimmed,
      start,
      end,
      attempt: (previous?.attempt ?? 0) + 1,
    }));
  }

  const status =
    validation ||
    (search.isFetching
      ? '搜索中…'
      : search.isError
        ? `搜索失败：${search.error.message}`
        : search.isSuccess && search.data.items.length > 0
          ? search.data.total > 1000
            ? `已达上限（${search.data.total} 条），请缩小范围`
            : `找到 ${search.data.total} 条结果`
          : '');

  return (
    <div className="search-overlay-window">
      <header className="search-overlay-titlebar">
        <DialogTitle>高级搜索</DialogTitle>
        <DialogClose aria-label="关闭高级搜索">
          <XIcon aria-hidden="true" />
        </DialogClose>
      </header>
      <form
        className="search-overlay-body"
        autoComplete="off"
        onSubmit={submit}
        onScroll={(event) => {
          const target = event.currentTarget;
          const bucket = Math.floor(target.scrollTop / (ESTIMATED_RESULT_HEIGHT * 2));
          setScrollState((current) => {
            const currentBucket = Math.floor(current.top / (ESTIMATED_RESULT_HEIGHT * 2));
            if (currentBucket === bucket && current.height === target.clientHeight) return current;
            return { top: target.scrollTop, height: target.clientHeight };
          });
        }}
      >
        <DialogDescription className="search-overlay-tip">
          在「{scopeLabel}」范围内搜索。
        </DialogDescription>
        <Field className="search-field">
          <FieldLabel>关键词</FieldLabel>
          <Input
            ref={keywordRef}
            type="search"
            placeholder="输入关键词"
            autoComplete="off"
            value={keyword}
            onValueChange={setKeyword}
            onKeyDown={(event) => {
              if (event.key === 'Escape' && keyword !== '') {
                event.preventDefault();
                setKeyword('');
              }
            }}
          />
        </Field>
        <div className="search-date-row">
          <Field className="search-field">
            <FieldLabel>起止日期</FieldLabel>
            <Input type="date" autoComplete="off" value={start} onValueChange={setStart} />
          </Field>
          <Field className="search-field">
            <FieldLabel>至</FieldLabel>
            <Input type="date" autoComplete="off" value={end} onValueChange={setEnd} />
          </Field>
        </div>
        <p className="search-status" role={validation || search.isError ? 'alert' : 'status'}>
          {status}
        </p>
        <div className="search-actions">
          <Button
            type="submit"
            className="search-submit"
            aria-label="搜索"
            disabled={search.isFetching}
          >
            <SearchIcon aria-hidden="true" />
            搜索
          </Button>
        </div>
        <div className="search-results" aria-live="polite">
          {search.isSuccess && request && (
            <SearchResultsList
              items={search.data.items}
              keyword={request.keyword}
              scrollTop={scrollState.top}
              viewportHeight={scrollState.height}
              onPick={handlePick}
            />
          )}
        </div>
      </form>
    </div>
  );
}

function PostSearch({
  open,
  onOpenChange,
  uid,
  scopeLabel,
  onSelectPost,
  onUnauthorized,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  uid: number | null;
  scopeLabel: string;
  onSelectPost: (post: Post) => void;
  onUnauthorized: () => void;
}) {
  const queryClient = useQueryClient();
  const keywordRef = useRef<HTMLInputElement>(null);
  const [session, setSession] = useState(0);

  const closeDialog = useCallback(() => {
    void queryClient.cancelQueries({ queryKey: ['post', 'search'] });
    onOpenChange(false);
  }, [queryClient, onOpenChange]);

  return (
    <Dialog
      open={open}
      container={document.body}
      closeOnOutsidePress={false}
      onOpenChange={(next) => {
        if (!next) {
          closeDialog();
          return;
        }
        setSession((count) => count + 1);
        onOpenChange(true);
      }}
    >
      <DialogTrigger className="search-open" aria-label="高级搜索">
        <SearchIcon aria-hidden="true" />
        高级搜索
      </DialogTrigger>
      <DialogBackdrop className="search-overlay-backdrop" />
      <DialogContent className="search-overlay" initialFocus={() => keywordRef.current}>
        {open && (
          <SearchBody
            key={session}
            uid={uid}
            scopeLabel={scopeLabel}
            keywordRef={keywordRef}
            onClose={closeDialog}
            onSelectPost={onSelectPost}
            onUnauthorized={onUnauthorized}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

export default memo(PostSearch);
