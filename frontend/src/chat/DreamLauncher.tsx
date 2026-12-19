import { memo, useCallback, useRef, useState } from 'react';
import {
  useAbortController,
  useAfterLayout,
  useDialogBackdropDismiss,
  useDocumentEvent,
  useLifecycleCleanup,
} from '../shared/runtime';

const HOVER_OPEN_MS = 3000;

type Entry = { url: string; anchor: HTMLElement };

function hoverableAvatar(target: EventTarget | null): HTMLElement | null {
  const element =
    target instanceof Element ? target.closest<HTMLElement>('[data-sender-id]') : null;
  if (!element || element.closest('dialog[open]')) return null;
  const uid = Number(element.dataset.senderId);
  return Number.isSafeInteger(uid) && uid > 0 ? element : null;
}

function DreamLauncherInner() {
  const popoverRef = useRef<HTMLDivElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [entry, setEntry] = useState<Entry | null>(null);
  const [hoverActive, setHoverActive] = useState(false);
  const [position, setPosition] = useState({ left: 8, top: 8 });
  const openRef = useRef(false);
  const confirmedRef = useRef(new Set<string>());
  const timerRef = useRef(0);
  const anchorRef = useRef<HTMLElement | null>(null);
  const probe = useAbortController();

  const cancelProbe = useCallback(() => {
    if (timerRef.current) {
      window.clearTimeout(timerRef.current);
      timerRef.current = 0;
    }
    anchorRef.current = null;
    probe.abort();
    setHoverActive(false);
  }, [probe]);

  const hidePopover = useCallback(() => {
    cancelProbe();
    openRef.current = false;
    setEntry(null);
  }, [cancelProbe]);

  useLifecycleCleanup(cancelProbe);

  useAfterLayout(entry, () => {
    if (!entry || !popoverRef.current) return;
    const avatar = entry.anchor.getBoundingClientRect();
    const popover = popoverRef.current.getBoundingClientRect();
    setPosition({
      left: Math.max(
        8,
        Math.min(
          avatar.left + avatar.width / 2 - popover.width / 2,
          window.innerWidth - popover.width - 8,
        ),
      ),
      top: Math.max(8, avatar.top - popover.height - 8),
    });
  });

  useDocumentEvent('pointerover', (event) => {
    if (popoverRef.current?.contains(event.target as Node)) return;
    const avatar = hoverableAvatar(event.target);
    if (!avatar || avatar === anchorRef.current) return;
    cancelProbe();
    anchorRef.current = avatar;
    setHoverActive(true);
    timerRef.current = window.setTimeout(async () => {
      timerRef.current = 0;
      const uid = avatar.dataset.senderId ?? '';
      const url = `/chat/dream/${uid}.html`;
      if (!confirmedRef.current.has(uid)) {
        const controller = probe.start();
        const page = await fetch(url, { method: 'HEAD', signal: controller.signal }).catch(
          () => null,
        );
        if (controller.signal.aborted || anchorRef.current !== avatar || !avatar.isConnected) {
          return;
        }
        if (!page?.ok) {
          openRef.current = false;
          setHoverActive(false);
          setEntry(null);
          return;
        }
        confirmedRef.current.add(uid);
      }
      anchorRef.current = avatar;
      openRef.current = true;
      setEntry({ url, anchor: avatar });
    }, HOVER_OPEN_MS);
  });

  useDocumentEvent('pointerout', (event) => {
    if (openRef.current) return;
    const avatar = hoverableAvatar(event.target);
    if (!avatar) return;
    const to = event.relatedTarget instanceof Node ? event.relatedTarget : null;
    if (to && avatar.contains(to)) return;
    hidePopover();
  });

  useDocumentEvent('scroll', hidePopover, hoverActive || Boolean(entry), true, true);

  useDocumentEvent(
    'pointerdown',
    (event) => {
      if (event.button !== 0) return;
      if (popoverRef.current?.contains(event.target as Node)) return;
      hidePopover();
    },
    Boolean(entry),
  );

  useDocumentEvent(
    'keydown',
    (event) => {
      if (event.key === 'Escape') hidePopover();
    },
    Boolean(entry),
  );

  const backdropDismiss = useDialogBackdropDismiss(() => dialogRef.current?.close());

  function openGame() {
    if (!entry) return;
    const url = entry.url;
    hidePopover();
    if (frameRef.current) frameRef.current.src = `${url}?v=${Date.now()}`;
    if (dialogRef.current && !dialogRef.current.open) dialogRef.current.showModal();
  }

  return (
    <>
      {entry && (
        <div
          ref={popoverRef}
          className="dream-popover"
          role="dialog"
          aria-label="盗梦空间入口"
          style={{ left: position.left, top: position.top }}
        >
          <header className="dream-popover-titlebar">
            <span className="dream-popover-icon" aria-hidden="true">
              🌀
            </span>
            <h2>盗梦空间</h2>
            <button type="button" aria-label="关闭盗梦空间入口" onClick={hidePopover} />
          </header>
          <div className="dream-popover-body">
            <span>是否进入盗梦空间？</span>
            <button type="button" onClick={openGame}>
              🌀 进入盗梦空间
            </button>
          </div>
        </div>
      )}
      <dialog
        ref={dialogRef}
        className="dream-dialog"
        aria-labelledby="dream-title"
        {...backdropDismiss}
        onClose={() => {
          if (frameRef.current) frameRef.current.src = 'about:blank';
        }}
      >
        <div className="dream-window">
          <header className="dream-titlebar">
            <span className="dream-title-icon" aria-hidden="true">
              🌀
            </span>
            <h2 id="dream-title">盗梦空间 · 迷你米奇</h2>
            <button
              type="button"
              aria-label="关闭盗梦空间"
              onClick={() => dialogRef.current?.close()}
            />
          </header>
          <div className="dream-stage">
            <iframe
              ref={frameRef}
              title="迷你米奇游戏"
              allow="autoplay"
              onLoad={() => {
                if (dialogRef.current?.open) frameRef.current?.focus();
              }}
            />
          </div>
        </div>
      </dialog>
    </>
  );
}

function DreamLauncher({ gid }: { gid: number | null }) {
  return <DreamLauncherInner key={gid ?? 'none'} />;
}

export default memo(DreamLauncher);
