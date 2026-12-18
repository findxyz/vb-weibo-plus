import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useImageZoom } from '../shared/useImageZoom';
import { useLoopingGif } from './useLoopingGif';

export type GalleryImage = { url: string; previewUrl?: string; loopGif?: boolean };
export type ImageSelection = { images: GalleryImage[]; index: number };

function ViewerImage({ url, previewUrl, loopGif = false }: GalleryImage) {
  const [state, setState] = useState<'loading' | 'loaded' | 'failed'>('loading');
  const [showLoading, setShowLoading] = useState(false);
  const imageSource = useLoopingGif(url, loopGif);
  const zoom = useImageZoom();
  useEffect(() => {
    if (state !== 'loading') return;
    const timer = window.setTimeout(() => setShowLoading(true), 100);
    return () => window.clearTimeout(timer);
  }, [state]);
  return (
    <>
      {state === 'loading' && showLoading && previewUrl && previewUrl !== url && (
        <img
          src={previewUrl}
          alt="消息预览"
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      )}
      <img
        {...zoom}
        src={imageSource}
        alt="消息原图"
        decoding="async"
        fetchPriority="high"
        hidden={state !== 'loaded'}
        onLoad={async (event) => {
          try {
            await event.currentTarget.decode();
            setState('loaded');
          } catch {
            setState('failed');
          }
        }}
        onError={() => setState('failed')}
      />
      <p className="image-viewer-state" role="status">
        {state === 'failed' ? '原图加载失败，请关闭后重试。' : ''}
      </p>
    </>
  );
}

function ImageViewer({
  selection,
  onChange,
  onClose,
}: {
  selection: ImageSelection | null;
  onChange: (selection: ImageSelection) => void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const image = selection?.images[selection.index];

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (selection && !dialog.open) dialog.showModal();
    if (!selection && dialog.open) dialog.close();
  }, [selection]);

  function requestClose() {
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      onClose();
    }
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const handleClose = () => onClose();
    dialog.addEventListener('close', handleClose);
    return () => dialog.removeEventListener('close', handleClose);
  }, [onClose]);

  function move(offset: number) {
    if (!selection) return;
    onChange({
      ...selection,
      index: (selection.index + offset + selection.images.length) % selection.images.length,
    });
  }

  return (
    <dialog
      ref={dialogRef}
      className="image-viewer"
      aria-label="查看原图"
      onKeyDown={(event) => {
        if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
          event.preventDefault();
          move(event.key === 'ArrowLeft' ? -1 : 1);
        }
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      {image && <ViewerImage key={image.url} {...image} />}
      <button type="button" className="viewer-close" aria-label="关闭原图" onClick={requestClose}>
        <svg
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M18 6 6 18" />
          <path d="m6 6 12 12" />
        </svg>
      </button>
      {selection && selection.images.length > 1 && (
        <>
          <button
            type="button"
            className="viewer-prev"
            aria-label="上一张"
            onClick={() => move(-1)}
          >
            ‹
          </button>
          <button type="button" className="viewer-next" aria-label="下一张" onClick={() => move(1)}>
            ›
          </button>
          <span className="viewer-counter">{`${selection.index + 1} / ${selection.images.length}`}</span>
        </>
      )}
    </dialog>
  );
}

export default memo(ImageViewer);
