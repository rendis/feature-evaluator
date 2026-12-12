import { act, renderHook } from '@testing-library/react';

import { useDeadline } from './use-deadline';

afterEach(() => vi.useRealTimers());

it('tracks a moving boundary and cleans up even when the delay exceeds 24 days', () => {
  vi.useFakeTimers();
  const month = 31 * 86400000;
  const start = Date.now();
  const { result, rerender, unmount } = renderHook((value?: string) => useDeadline(value), {
    initialProps: new Date(start + month).toISOString(),
  });
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(month - 1));
  expect(result.current).toBe(false);
  act(() => vi.advanceTimersByTime(1));
  expect(result.current).toBe(true);
  rerender(new Date(start + month + 1000).toISOString());
  expect(result.current).toBe(false);
  unmount();
  expect(vi.getTimerCount()).toBe(0);
});

it('handles missing, invalid and already elapsed boundaries without timers', () => {
  vi.useFakeTimers();
  const { result } = renderHook(() => [
    useDeadline(),
    useDeadline('bad value'),
    useDeadline(new Date().toISOString()),
  ]);
  expect(result.current).toEqual([false, false, true]);
  expect(vi.getTimerCount()).toBe(0);
});
