import { memo, useState, type ReactNode } from 'react';
import { URL_TEXT_RE, stripUrlTrailing } from '../shared/linkify';
import { emojiSource } from './emoji';

const EMOJI_PHRASE_RE = /\[[^[\]]+\]/g;

function EmojiIcon({ phrase, src }: { phrase: string; src: string }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (failedSrc === src) return <>{phrase}</>;
  return (
    <img
      className="emoji"
      src={src}
      alt={phrase}
      loading="lazy"
      decoding="async"
      onError={() => setFailedSrc(src)}
    />
  );
}

function pushText(nodes: ReactNode[], text: string, keys: { value: number }) {
  if (!text) return;
  if (!text.includes('[')) {
    nodes.push(text);
    return;
  }
  let offset = 0;
  for (const match of text.matchAll(EMOJI_PHRASE_RE)) {
    const source = emojiSource(match[0]);
    if (!source) continue;
    if (match.index > offset) nodes.push(text.slice(offset, match.index));
    nodes.push(<EmojiIcon key={`emoji-${keys.value++}`} phrase={match[0]} src={source} />);
    offset = match.index + match[0].length;
  }
  if (offset < text.length) nodes.push(text.slice(offset));
}

function MessageText({ text }: { text: string }) {
  if (!text.includes('http://') && !text.includes('https://') && !text.includes('[')) {
    return <>{text}</>;
  }
  const nodes: ReactNode[] = [];
  const keys = { value: 0 };
  let offset = 0;
  if (text.includes('http://') || text.includes('https://')) {
    URL_TEXT_RE.lastIndex = 0;
    for (const match of text.matchAll(URL_TEXT_RE)) {
      const url = stripUrlTrailing(match[0]);
      if (!url) continue;
      pushText(nodes, text.slice(offset, match.index), keys);
      nodes.push(
        <a key={`link-${keys.value++}`} href={url} target="_blank" rel="noopener noreferrer">
          {url}
        </a>,
      );
      offset = match.index + url.length;
    }
  }
  pushText(nodes, text.slice(offset), keys);
  return <>{nodes}</>;
}

export default memo(MessageText);
