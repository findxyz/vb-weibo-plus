import DOMPurify from 'dompurify';
import { URL_TEXT_RE, stripUrlTrailing } from '../shared/linkify';

const MENTION_RE = /@[A-Za-z0-9_\-\u4e00-\u9fff]+(?=:)/g;
const IMAGE_EXT_RE = /\.(?:jpe?g|png|gif|webp|avif|bmp|hei[cf])$/i;
const MAX_CACHE_ENTRIES = 512;

const sanitizedCache = new Map<string, string>();

function readCache(key: string): string | undefined {
  const hit = sanitizedCache.get(key);
  if (hit === undefined) return undefined;
  sanitizedCache.delete(key);
  sanitizedCache.set(key, hit);
  return hit;
}

function writeCache(key: string, value: string) {
  if (sanitizedCache.size >= MAX_CACHE_ENTRIES) {
    const oldest = sanitizedCache.keys().next().value;
    if (oldest !== undefined) sanitizedCache.delete(oldest);
  }
  sanitizedCache.set(key, value);
}

export function sanitizedContent(content: string) {
  const cached = readCache(content);
  if (cached !== undefined) return cached;

  const fragment = DOMPurify.sanitize(content, {
    USE_PROFILES: { html: true },
    RETURN_DOM_FRAGMENT: true,
  });
  const container = document.createElement('div');
  container.appendChild(fragment);

  if (content.includes('http://') || content.includes('https://')) {
    replaceText(
      container,
      URL_TEXT_RE,
      (match) => stripUrlTrailing(match[0]),
      (text) => text,
    );
  }
  if (content.includes('@') && content.includes(':')) {
    replaceText(
      container,
      MENTION_RE,
      (match) => match[0],
      (text) => `https://weibo.com/n/${text.slice(1)}`,
    );
  }

  for (const anchor of container.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('//')) anchor.setAttribute('href', `https:${href}`);
    else if (href.startsWith('/')) anchor.setAttribute('href', `https://weibo.com${href}`);
    const imageHref = anchor.getAttribute('href') || '';
    if (/^https?:\/\//i.test(imageHref) && URL.canParse(imageHref)) {
      const imageUrl = new URL(imageHref);
      const imageLink =
        anchor.hasAttribute('data-pid') ||
        (anchor.textContent?.trim() === '查看图片' && IMAGE_EXT_RE.test(imageUrl.pathname));
      if (
        imageLink &&
        imageUrl.hostname.endsWith('.sinaimg.cn') &&
        !imageUrl.username &&
        !imageUrl.password
      ) {
        anchor.setAttribute('href', `/chat/image?${new URLSearchParams({ url: imageHref })}`);
        anchor.setAttribute('aria-haspopup', 'dialog');
        anchor.removeAttribute('target');
        continue;
      }
    }
    anchor.setAttribute('target', '_blank');
    anchor.setAttribute('rel', 'noopener');
  }

  for (const image of container.querySelectorAll('img')) {
    const src = image.getAttribute('src') || '';
    if (src.startsWith('//')) image.setAttribute('src', `https:${src}`);
    image.setAttribute('referrerpolicy', 'no-referrer');
    image.setAttribute('loading', 'lazy');
  }

  const html = container.innerHTML;
  writeCache(content, html);
  return html;
}

function replaceText(
  root: HTMLElement,
  pattern: RegExp,
  textFor: (match: RegExpExecArray) => string,
  hrefFor: (text: string) => string,
) {
  const doc = root.ownerDocument;
  const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes: Text[] = [];
  while (walker.nextNode()) {
    if (!walker.currentNode.parentElement?.closest('a')) nodes.push(walker.currentNode as Text);
  }
  for (const node of nodes) {
    const text = node.data;
    pattern.lastIndex = 0;
    let match = pattern.exec(text);
    if (!match) continue;
    const fragment = doc.createDocumentFragment();
    let end = 0;
    while (match) {
      const label = textFor(match);
      if (label) {
        if (match.index > end) fragment.append(doc.createTextNode(text.slice(end, match.index)));
        const anchor = doc.createElement('a');
        anchor.textContent = label;
        anchor.setAttribute('href', hrefFor(label));
        fragment.append(anchor);
        end = match.index + label.length;
      }
      match = pattern.exec(text);
    }
    if (end === 0) continue;
    if (end < text.length) fragment.append(doc.createTextNode(text.slice(end)));
    node.replaceWith(fragment);
  }
}
