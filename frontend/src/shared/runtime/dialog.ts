import { type RefObject, useLayoutEffect, useRef } from 'react';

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
