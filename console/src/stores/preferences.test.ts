import { readLocale, saveLocale } from '@/lib/locale';
import { readPreference, writePreference } from '@/lib/preferences';

afterEach(() => {
  vi.restoreAllMocks();
  localStorage.removeItem('fe-locale');
  localStorage.removeItem('fe-workspace');
});

it('reads the previous locale format and falls back for corrupt preferences', () => {
  localStorage.setItem('fe-locale', '{"state":{"locale":"en-US"},"version":0}');
  expect(readLocale()).toBe('en');
  for (const invalid of ['not-json', 'null', '{"state":{"locale":true}}']) {
    localStorage.setItem('fe-locale', invalid);
    expect(readLocale()).toBe('es');
  }
});

it('keeps workspace and sidebar controls usable when preferences are blocked', async () => {
  vi.resetModules();
  const descriptor = Object.getOwnPropertyDescriptor(window, 'localStorage');
  try {
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      get() {
        throw new DOMException('Storage blocked', 'SecurityError');
      },
    });
    const { useWorkspaceStore, getWorkspaceKey } = await import('./workspace-store');
    const { useSidebarStore } = await import('./sidebar-store');
    expect(getWorkspaceKey()).toBe('');
    useWorkspaceStore.getState().setWorkspace('review');
    expect(getWorkspaceKey()).toBe('review');
    useSidebarStore.getState().toggleCollapsed();
    expect(useSidebarStore.getState().collapsed).toBe(true);
    expect(readPreference('fe-locale')).toBeNull();
    expect(() => saveLocale('en')).not.toThrow();
    expect(() => writePreference('fe-locale', null)).not.toThrow();
  } finally {
    if (descriptor) Object.defineProperty(window, 'localStorage', descriptor);
    else Reflect.deleteProperty(window, 'localStorage');
  }
});

it('ignores a saved workspace that the browser cannot send as a header', async () => {
  vi.resetModules();
  localStorage.setItem('fe-workspace', 'old\nname');
  expect((await import('./workspace-store')).getWorkspaceKey()).toBe('');
});
