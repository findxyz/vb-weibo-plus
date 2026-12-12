import DOMPurify from 'dompurify';
import { URL_TEXT_RE, stripUrlTrailing } from '../shared/linkify';

export function sanitizedContent(content: string) {
  const doc = new DOMParser().parseFromString(
    DOMPurify.sanitize(content, { USE_PROFILES: { html: true } }),
    'text/html',
  );
  replaceText(
    doc.body,
    URL_TEXT_RE,
    (match) => stripUrlTrailing(match[0]),
    (text) => text,
  );
  replaceText(
    doc.body,
    /@[A-Za-z0-9_\-\u4e00-\u9fff]+(?=:)/g,
    (match) => match[0],
    (text) => `https://weibo.com/n/${text.slice(1)}`,
  );
  for (const anchor of doc.querySelectorAll('a')) {
    const href = anchor.getAttribute('href') || '';
    if (href.startsWith('//')) anchor.setAttribute('href', `https:${href}`);
    else if (href.startsWith('/')) anchor.setAttribute('href', `https://weibo.com${href}`);
    const imageHref = anchor.getAttribute('href') || '';
    if (/^https?:\/\//i.test(imageHref) && URL.canParse(imageHref)) {
      const imageUrl = new URL(imageHref);
      const imageLink =
        anchor.hasAttribute('data-pid') ||
        (anchor.textContent?.trim() === '查看图片' &&
          /\.(?:jpe?g|png|gif|webp|avif|bmp|hei[cf])$/i.test(imageUrl.pathname));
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
  for (const image of doc.querySelectorAll('img')) {
    const src = image.getAttribute('src') || '';
    if (src.startsWith('//')) image.setAttribute('src', `https:${src}`);
    image.setAttribute('referrerpolicy', 'no-referrer');
    image.setAttribute('loading', 'lazy');
  }
  return DOMPurify.sanitize(doc.body.innerHTML, {
    USE_PROFILES: { html: true },
    ADD_ATTR: ['target', 'referrerpolicy', 'loading'],
  });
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
    const fragment = doc.createDocumentFragment();
    let end = 0;
    pattern.lastIndex = 0;
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
      const label = textFor(match);
      if (!label) continue;
      fragment.append(doc.createTextNode(text.slice(end, match.index)));
      const anchor = doc.createElement('a');
      anchor.textContent = label;
      anchor.setAttribute('href', hrefFor(label));
      fragment.append(anchor);
      end = match.index + label.length;
    }
    if (end === 0) continue;
    fragment.append(doc.createTextNode(text.slice(end)));
    node.replaceWith(fragment);
  }
}
