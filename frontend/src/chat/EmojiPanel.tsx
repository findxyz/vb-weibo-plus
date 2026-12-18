import { memo, useCallback, useRef, useState, type RefObject } from 'react';
import { useDocumentEvent } from '../shared/runtime';
import { emojiEntries } from './emoji';

type Props = {
  open: boolean;
  triggerRef: RefObject<HTMLButtonElement | null>;
  onClose: () => void;
  onInsert: (phrase: string) => void;
};

function EmojiCellIcon({ phrase, url }: { phrase: string; url: string }) {
  const [failedSrc, setFailedSrc] = useState<string>();
  if (failedSrc === url) {
    return <span className="emoji-cell-fallback">{phrase.replace(/^\[|\]$/g, '')}</span>;
  }
  return (
    <img src={url} alt={phrase} loading="lazy" decoding="async" onError={() => setFailedSrc(url)} />
  );
}

function EmojiPanelBody({ triggerRef, onClose, onInsert }: Omit<Props, 'open'>) {
  const panelRef = useRef<HTMLDivElement>(null);
  const entries = emojiEntries();

  const focusPanel = useCallback((node: HTMLDivElement | null) => {
    panelRef.current = node;
    node?.querySelector('button')?.focus();
  }, []);

  useDocumentEvent('pointerdown', (event) => {
    const target = event.target as Node;
    if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
    onClose();
  });

  useDocumentEvent('keydown', (event) => {
    if (event.key !== 'Escape') return;
    const focusInside = panelRef.current?.contains(document.activeElement);
    onClose();
    if (focusInside) triggerRef.current?.focus();
  });

  return (
    <div ref={focusPanel} className="emoji-panel" role="dialog" aria-label="表情选择">
      <div className="emoji-panel-grid">
        {entries.map(([phrase, url]) => (
          <button
            key={phrase}
            type="button"
            className="emoji-cell"
            title={phrase}
            onClick={() => onInsert(phrase)}
          >
            <EmojiCellIcon phrase={phrase} url={url} />
          </button>
        ))}
      </div>
    </div>
  );
}

function EmojiPanel({ open, triggerRef, onClose, onInsert }: Props) {
  if (!open) return null;
  return <EmojiPanelBody triggerRef={triggerRef} onClose={onClose} onInsert={onInsert} />;
}

export default memo(EmojiPanel);
