import { useState, type RefObject } from 'react';
import { useAsyncEffect, useOnceInView } from '../shared/runtime';

const ASCII_DECODER = new TextDecoder();
const LOOP_EXTENSION = new Uint8Array([
  0x21, 0xff, 0x0b, 0x4e, 0x45, 0x54, 0x53, 0x43, 0x41, 0x50, 0x45, 0x32, 0x2e, 0x30, 0x03, 0x01,
  0x00, 0x00, 0x00,
]);

const MAX_GIF_CACHE = 120;
const gifBlobCache = new Map<string, string>();
const gifInflight = new Map<string, Promise<string>>();

function readGifCache(url: string): string | undefined {
  const hit = gifBlobCache.get(url);
  if (!hit) return undefined;
  gifBlobCache.delete(url);
  gifBlobCache.set(url, hit);
  return hit;
}

function writeGifCache(url: string, objectUrl: string) {
  const prev = gifBlobCache.get(url);
  if (prev && prev !== objectUrl) {
    URL.revokeObjectURL(prev);
    gifBlobCache.delete(url);
  }
  if (gifBlobCache.size >= MAX_GIF_CACHE) {
    const oldest = gifBlobCache.entries().next().value;
    if (oldest) {
      URL.revokeObjectURL(oldest[1]);
      gifBlobCache.delete(oldest[0]);
    }
  }
  gifBlobCache.set(url, objectUrl);
}

function loopGif(buffer: ArrayBuffer, contentType: string): Blob {
  const bytes = new Uint8Array(buffer);
  const original = () => new Blob([buffer], { type: contentType });
  const version = ASCII_DECODER.decode(bytes.subarray(0, 6));
  if (bytes.length < 14 || (version !== 'GIF87a' && version !== 'GIF89a')) return original();

  const colorTableSize = (flags: number) => (flags & 0x80 ? 3 << ((flags & 7) + 1) : 0);
  const start = 13 + colorTableSize(bytes[10]);
  let offset = start;
  let frames = 0;
  const loopCounts: number[] = [];

  while (offset < bytes.length) {
    const block = bytes[offset++];
    if (block === 0x3b) {
      if (frames < 2) return original();
      if (loopCounts.length > 0) {
        for (const count of loopCounts) {
          bytes[count] = 0;
          bytes[count + 1] = 0;
        }
        return new Blob([buffer], { type: 'image/gif' });
      }
      bytes[4] = 0x39;
      return new Blob([bytes.subarray(0, start), LOOP_EXTENSION, bytes.subarray(start)], {
        type: 'image/gif',
      });
    }
    if (block === 0x2c && offset + 9 < bytes.length) {
      frames++;
      offset += 10 + colorTableSize(bytes[offset + 8]);
    } else if (block === 0x21 && offset < bytes.length) {
      const label = bytes[offset++];
      if (
        label === 0xff &&
        bytes[offset] === 11 &&
        bytes[offset + 12] === 3 &&
        bytes[offset + 13] === 1
      ) {
        const application = ASCII_DECODER.decode(bytes.subarray(offset + 1, offset + 12));
        if (application === 'NETSCAPE2.0' || application === 'ANIMEXTS1.0')
          loopCounts.push(offset + 14);
      }
    } else {
      break;
    }
    while (offset < bytes.length && bytes[offset] !== 0) offset += bytes[offset] + 1;
    offset++;
  }
  return original();
}

function gifRequestUrl(src: string): string | undefined {
  if (!URL.canParse(src, window.location.origin)) return;
  const url = new URL(src, window.location.origin);
  const proxiedUrl =
    url.origin === window.location.origin && url.pathname === '/chat/image'
      ? url.searchParams.get('url')
      : null;
  const imageUrl = proxiedUrl && URL.canParse(proxiedUrl) ? new URL(proxiedUrl) : url;
  if (!['http:', 'https:'].includes(imageUrl.protocol) || !/\.gif$/i.test(imageUrl.pathname))
    return;
  return proxiedUrl || url.origin === window.location.origin
    ? src
    : `/chat/image?${new URLSearchParams({ url: src })}`;
}

async function fetchLoopingGifUrl(requestUrl: string, bypassCache: boolean): Promise<string> {
  if (!bypassCache) {
    const cached = readGifCache(requestUrl);
    if (cached) return cached;
    const inflight = gifInflight.get(requestUrl);
    if (inflight) return inflight;
  }
  const task = (async () => {
    const response = await fetch(requestUrl);
    if (!response.ok) throw new Error();
    const buffer = await response.arrayBuffer();
    const objectUrl = URL.createObjectURL(
      loopGif(buffer, response.headers.get('Content-Type') ?? 'image/gif'),
    );
    writeGifCache(requestUrl, objectUrl);
    return objectUrl;
  })();
  gifInflight.set(requestUrl, task);
  try {
    return await task;
  } finally {
    if (gifInflight.get(requestUrl) === task) {
      gifInflight.delete(requestUrl);
    }
  }
}

export function useLoopingGif(
  src: string,
  enabled: boolean,
  lazyTarget?: RefObject<HTMLElement | null>,
  retryKey = 0,
): string | undefined {
  const requestUrl = enabled ? gifRequestUrl(src) : undefined;
  const cachedImmediate = requestUrl && retryKey === 0 ? readGifCache(requestUrl) : undefined;
  const [resolved, setResolved] = useState<{ url: string; retryKey: number; src: string }>();
  const dummyRef: RefObject<Element | null> = { current: null };
  const inView = useOnceInView(lazyTarget ?? dummyRef, {
    rootMargin: '200px',
    enabled: Boolean(requestUrl && !cachedImmediate && lazyTarget),
  });
  const readyToLoad = Boolean(requestUrl && !cachedImmediate && (!lazyTarget || inView));

  useAsyncEffect(
    async (signal) => {
      if (!readyToLoad || !requestUrl) return;
      try {
        const objectUrl = await fetchLoopingGifUrl(requestUrl, retryKey > 0);
        if (!signal.aborted) {
          setResolved({ url: requestUrl, retryKey, src: objectUrl });
        }
      } catch {
        if (!signal.aborted) {
          setResolved({ url: requestUrl, retryKey, src });
        }
      }
    },
    [readyToLoad, requestUrl, retryKey, src],
  );

  if (!requestUrl) return src;
  if (cachedImmediate) return cachedImmediate;
  return resolved?.url === requestUrl && resolved.retryKey === retryKey ? resolved.src : undefined;
}
