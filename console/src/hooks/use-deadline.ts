import { useCallback, useSyncExternalStore } from 'react';

// Browsers clamp longer delays to a signed 32-bit integer.
const MAX_TIMEOUT = 2_147_483_647;

/** Re-render once when the boundary is crossed, without a polling interval. */
export function useDeadline(value?: string | null, advanceMs = 0) {
  const deadline = value ? Date.parse(value) - advanceMs : Number.NaN;
  const subscribe = useCallback(
    (notify: () => void) => {
      if (!Number.isFinite(deadline) || deadline <= Date.now()) return () => undefined;
      let timer: ReturnType<typeof setTimeout>;
      function schedule() {
        const remaining = deadline - Date.now();
        if (remaining <= 0) notify();
        else timer = setTimeout(schedule, Math.min(remaining, MAX_TIMEOUT));
      }
      schedule();
      return () => clearTimeout(timer);
    },
    [deadline],
  );
  return useSyncExternalStore(subscribe, () => deadline <= Date.now());
}
