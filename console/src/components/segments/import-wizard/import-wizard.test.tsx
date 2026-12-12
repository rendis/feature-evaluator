import { act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

import { ImportWizard } from './import-wizard';
import { prepareSegmentImport, tooLarge, type ImportSource } from './parse-source';

import { ApiClientError } from '@/api/client';
import { segmentsApi } from '@/api/segments';
import { fireEvent, render, screen } from '@/test/test-utils';

const can = vi.hoisted(() => vi.fn(() => true));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ can }) }));

function setup() {
  const submit = vi.spyOn(segmentsApi.data, 'import').mockResolvedValue({ inserted: 2 });
  const { unmount } = render(
    <ImportWizard
      segmentKey="customers"
      expectedUpdatedAt="2026-01-01T01:02:03.123456Z"
      onClose={vi.fn()}
    />,
  );
  return { submit, user: userEvent.setup(), unmount };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  can.mockReturnValue(true);
});

it('measures the exact UTF-8 payload including schema and key', () => {
  const payload = {
    mode: 'replace' as const,
    recordKeyPath: 'id',
    records: [{ id: '01' }],
    sourceType: 'json' as const,
    schema: { title: '' },
  };
  const remaining = (1 << 20) - JSON.stringify(payload).length;
  payload.schema.title = 'ñ'.repeat(Math.floor(remaining / 2)) + 'x'.repeat(remaining % 2);
  expect(tooLarge(payload)).toBe(false);
  expect(tooLarge({ ...payload, recordKeyPath: 'uid' })).toBe(true);
});

describe('large imports', () => {
  const rawData =
    'id\n' + Array.from({ length: 10_000 }, (_, i) => String(i).padStart(6, '0')).join('\n');

  class PendingWorker {
    postMessage = vi.fn<(source: ImportSource) => void>();
    terminate = vi.fn();
    onmessage!: (event: MessageEvent<string>) => void;
    onerror!: (event: Event) => void;

    finish() {
      const result = prepareSegmentImport(this.postMessage.mock.calls[0][0]);
      this.onmessage(new MessageEvent('message', { data: JSON.stringify(result) }));
    }
  }

  async function pendingImport() {
    const worker = new PendingWorker();
    vi.stubGlobal('Worker', function () {
      return worker;
    });
    const view = setup();
    fireEvent.change(screen.getByLabelText('import.paste'), { target: { value: rawData } });
    await view.user.click(screen.getByRole('button', { name: 'import.next' }));
    expect(worker.postMessage).toHaveBeenCalledWith({
      rawData,
      sourceType: 'csv',
      csvDelimiter: 'auto',
    });
    return { ...view, worker };
  }

  it('uses the worker analysis and releases it before review', async () => {
    const { worker } = await pendingImport();
    act(() => worker.finish());
    expect(screen.getByRole('heading', { name: 'import.keyTitle' })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: '000000' })).toBeInTheDocument();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('cancels without losing the upload and ignores late replies', async () => {
    const { user, worker } = await pendingImport();
    await user.click(screen.getByRole('button', { name: 'actions.cancel' }));
    act(() => worker.finish());
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(screen.getByLabelText('import.paste')).toHaveValue(rawData);
    expect(screen.getByRole('button', { name: 'import.next' })).toBeEnabled();
  });

  it('stops work on exit', async () => {
    const { unmount, worker } = await pendingImport();
    unmount();
    expect(worker.terminate).toHaveBeenCalledOnce();
  });

  it('reports failures and allows retry', async () => {
    const { worker } = await pendingImport();
    act(() => worker.onerror(new Event('error')));
    expect(worker.terminate).toHaveBeenCalledOnce();
    expect(screen.getByRole('alert')).toHaveTextContent('import.errors.processing');
    expect(screen.getByRole('button', { name: 'import.next' })).toBeEnabled();
  });
});

async function review(csv: string) {
  const result = setup();
  fireEvent.change(screen.getByLabelText('import.paste'), { target: { value: csv } });
  for (const title of ['import.keyTitle', 'import.schemaTitle', 'import.confirmTitle']) {
    await result.user.click(screen.getByRole('button', { name: 'import.next' }));
    await screen.findByRole('heading', { name: title });
  }
  return result;
}

it('warns before replacement and sends the selected keys once, without losing zeroes', async () => {
  const { user, submit } = await review('id,score\n0001,2\n1,3');
  expect(screen.getByText('import.replaceWarning')).toBeInTheDocument();
  await user.dblClick(screen.getByRole('button', { name: 'import.startImport' }));
  await screen.findByText('import.resultsTitle');
  expect(submit).toHaveBeenCalledTimes(1);
  expect(submit).toHaveBeenCalledWith(
    'customers',
    expect.objectContaining({
      mode: 'replace',
      expectedUpdatedAt: '2026-01-01T01:02:03.123456Z',
      recordKeyPath: 'id',
      sourceType: 'csv',
      records: [
        { id: '0001', score: 2 },
        { id: 1, score: 3 },
      ],
    }),
  );
});

it('reports server failures without losing the review step', async () => {
  const { user, submit } = await review('id\n0001\n0002');
  submit.mockRejectedValueOnce(
    new ApiClientError(400, {
      code: 'BAD_REQUEST',
      messageKey: 'error.invalid',
      requestId: '1',
      message: 'Invalid schema',
    }),
  );
  await user.click(screen.getByRole('button', { name: 'import.startImport' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Invalid schema');
  await user.click(screen.getByRole('button', { name: 'import.startImport' }));
  await screen.findByText('import.resultsTitle');
});

it('blocks duplicate-only data and allows correcting the input', async () => {
  const { user, submit } = setup();
  const input = screen.getByLabelText('import.paste');
  await user.type(input, 'id{enter}001{enter}001');
  await user.click(screen.getByRole('button', { name: 'import.next' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('import.errors.noUniqueKeyCandidates');
  expect(screen.getByRole('button', { name: 'import.next' })).toBeDisabled();
  await user.click(screen.getByRole('button', { name: 'import.back' }));
  expect(screen.getByLabelText('import.paste')).toHaveValue('id\n001\n001');
  expect(submit).not.toHaveBeenCalled();
});

it('checks the encoded body size, including repeated CSV fields, before import', async () => {
  const { user, submit } = setup();
  const rows = Array.from({ length: 2000 }, (_, index) => index + ',value');
  const value = ['id,' + 'x'.repeat(550), ...rows].join('\n');
  fireEvent.change(screen.getByLabelText('import.paste'), { target: { value } });
  await user.click(screen.getByRole('button', { name: 'import.next' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('import.errors.tooLarge');
  expect(submit).not.toHaveBeenCalled();
});

it('requires segments.write at confirmation', async () => {
  can.mockReturnValue(false);
  const { submit } = await review('id\n0001\n0002');
  expect(screen.getByRole('button', { name: 'import.startImport' })).toBeDisabled();
  expect(submit).not.toHaveBeenCalled();
});

it('reads a CSV file and lets users select the same file again after editing', async () => {
  const { user } = setup();
  const file = new File(['id\n0001'], 'ids.csv', { type: 'text/csv' });
  const input = screen.getByLabelText('import.chooseFile');
  await user.upload(input, file);
  const textarea = screen.getByLabelText('import.paste');
  await screen.findByDisplayValue('id\n0001', { normalizer: (text) => text });
  await user.clear(textarea);
  await user.upload(input, file);
  await screen.findByDisplayValue('id\n0001', { normalizer: (text) => text });
});
