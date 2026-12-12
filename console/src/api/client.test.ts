import { api, setTokenProvider } from './client';

describe('API transport', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setTokenProvider(null);
  });

  it('avoids sending reads canceled during subscription', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    const controller = new AbortController();
    const obsolete = api.get('/admin/features', controller.signal);
    controller.abort();
    const current = api.get('/admin/features', new AbortController().signal);
    await expect(obsolete).rejects.toMatchObject({ name: 'AbortError' });
    await expect(current).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it.each(['<html>Unavailable</html>', 'null', '{}', '{"error":"upstream"}'])(
    'retains the status and request ID for a non-API response (%s)',
    async (body) => {
      vi.stubGlobal(
        'fetch',
        async () =>
          new Response(body, {
            status: 502,
            headers: { 'X-Request-ID': 'request' },
          }),
      );
      await expect(api.get('/admin/features')).rejects.toMatchObject({
        status: 502,
        code: 'UNKNOWN',
        requestId: 'request',
        message: 'HTTP 502',
      });
    },
  );

  it('identifies an oversized request even when rejected by the reverse proxy', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>413</html>', { status: 413 }));
    await expect(api.post('/admin/segments')).rejects.toMatchObject({
      status: 413,
      messageKey: 'error.bodyTooLarge',
    });
  });

  it('only rejects the same token that failed admin authentication', async () => {
    let token = 'test-before';
    const onRejected = vi.fn();
    setTokenProvider(() => token, onRejected);
    vi.stubGlobal(
      'fetch',
      async () =>
        new Response(
          JSON.stringify({
            error: { code: 'UNAUTHORIZED', message: 'expired', messageKey: 'error.invalidToken' },
          }),
          { status: 401 },
        ),
    );
    const first = api.get('/admin/features');
    token = 'test-after';
    await expect(first).rejects.toMatchObject({ code: 'UNAUTHORIZED' });
    await expect(api.post('/eval')).rejects.toMatchObject({ status: 401 });
    expect(onRejected).not.toHaveBeenCalled();
    await expect(api.get('/admin/workspaces')).rejects.toMatchObject({ status: 401 });
    expect(onRejected).toHaveBeenCalledTimes(1);
  });

  it('sends false as a JSON value and handles empty acknowledgements', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 204 }));
    vi.stubGlobal('fetch', fetch);
    await expect(api.patch('/admin/features', false)).resolves.toBeUndefined();
    expect(fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ body: 'false' }),
    );
  });
});
