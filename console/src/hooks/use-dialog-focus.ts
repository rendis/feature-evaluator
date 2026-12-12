import { useRef } from 'react';

interface FocusHandlers {
  onOpenAutoFocus?: (event: Event) => void;
  onCloseAutoFocus?: (event: Event) => void;
}

// Controlled dialogs often open from a table row or action without a Radix Trigger.
// Let explicit handlers and focus already moved to a different dialog take priority.
export function useDialogFocus({ onOpenAutoFocus, onCloseAutoFocus }: FocusHandlers) {
  const previous = useRef<HTMLElement | null>(null);
  return {
    onOpenAutoFocus(event: Event) {
      const active = document.activeElement;
      previous.current = active instanceof HTMLElement && active !== document.body ? active : null;
      onOpenAutoFocus?.(event);
    },
    onCloseAutoFocus(event: Event) {
      onCloseAutoFocus?.(event);
      const target = previous.current;
      previous.current = null;
      if (
        event.defaultPrevented ||
        !target?.isConnected ||
        document.activeElement !== document.body
      )
        return;
      target.focus();
      if (document.activeElement === target) event.preventDefault();
    },
  };
}
