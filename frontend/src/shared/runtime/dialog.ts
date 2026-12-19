import { type MouseEvent, type PointerEvent, type RefObject, useLayoutEffect, useRef } from 'react';

function isOutsideDialogBox(dialog: HTMLDialogElement, clientX: number, clientY: number) {
  const rect = dialog.getBoundingClientRect();
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

export function useDialogBackdropDismiss(onDismiss: () => void) {
  const pressedBackdropRef = useRef(false);

  return {
    onPointerDown(event: PointerEvent<HTMLDialogElement>) {
      pressedBackdropRef.current =
        event.button === 0 &&
        event.target === event.currentTarget &&
        isOutsideDialogBox(event.currentTarget, event.clientX, event.clientY);
    },
    onClick(event: MouseEvent<HTMLDialogElement>) {
      const shouldClose =
        pressedBackdropRef.current &&
        event.target === event.currentTarget &&
        isOutsideDialogBox(event.currentTarget, event.clientX, event.clientY);
      pressedBackdropRef.current = false;
      if (shouldClose) onDismiss();
    },
  };
}

export function useModalDialog(
  dialogRef: RefObject<HTMLDialogElement | null>,
  open: boolean,
  onOpen?: () => void,
) {
  const onOpenRef = useRef(onOpen);
  onOpenRef.current = onOpen;

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      onOpenRef.current?.();
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [dialogRef, open]);
}
