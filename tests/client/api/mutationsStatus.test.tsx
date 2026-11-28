// @vitest-environment jsdom
// D1 fail-closed client: the Import page offers no upload, sample file, Undo or Restore unless GET /api/health says
// `mutations: 'enabled'`. Loading, a network error, a non-200, bad JSON or a missing/unknown field all mean disabled.
import { describe, it, expect, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { ImportPage } from '../../../src/client/pages/ImportPage';
import { fetchMutationsStatus } from '../../../src/client/api/mutationsStatus';
import { MUTATIONS_DISABLED_MESSAGE } from '../../../src/shared/demoPolicy';
import { renderWithData } from '../../helpers/renderWithData';
import { makeSnapshot, TODAY } from '../../helpers/fixtures';

vi.unmock('../../../src/client/api/mutationsStatus'); // tests/setup.ts reports 'enabled' for the dev-mode page tests

const json = (body: unknown, status = 200) => () => Promise.resolve(new Response(JSON.stringify(body), { status }));
const CASES: Array<[string, () => Promise<Response>]> = [
  ['production server (mutations: disabled)', json({ status: 'ok', mutations: 'disabled' })],
  ['old server without the field', json({ status: 'ok' })],
  ['unknown value', json({ status: 'ok', mutations: true })],
  ['server error 500', json({ status: 'ok', mutations: 'enabled' }, 500)],
  ['invalid JSON', () => Promise.resolve(new Response('<html>', { status: 200 }))],
  ['network error', () => Promise.reject(new TypeError('Failed to fetch'))]
];

async function expectLockedPage(): Promise<void> {
  expect(await screen.findByText(MUTATIONS_DISABLED_MESSAGE)).toBeInTheDocument();
  expect(document.querySelector('input[type="file"]')).toBeNull();
  expect(screen.queryByText(/No file\? Try one/)).toBeNull();
  expect(screen.queryByRole('button', { name: /Undo/ })).toBeNull();
  expect(screen.queryByText(/Restore sample data/)).toBeNull();
  expect(screen.queryByText(/run (it )?locally/i)).toBeNull();
}

describe('fetchMutationsStatus (fail-closed)', () => {
  it('is enabled only for an explicit mutations: "enabled" on a 200', async () => {
    vi.stubGlobal('fetch', vi.fn(json({ status: 'ok', mutations: 'enabled' })));
    expect(await fetchMutationsStatus()).toBe('enabled');
  });
  for (const [name, respond] of CASES) {
    it(`${name} -> disabled`, async () => {
      vi.stubGlobal('fetch', vi.fn(respond));
      expect(await fetchMutationsStatus()).toBe('disabled');
    });
  }
});

describe('ImportPage when writes are not enabled', () => {
  it('while the health check is still loading: only the notice', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})));
    await renderWithData(<ImportPage />, { snapshot: makeSnapshot([], [], { today: TODAY }) });
    await expectLockedPage();
  });
  for (const [name, respond] of CASES) {
    it(`${name}: only the notice, no drop zone, file input, sample file, Undo or Restore`, async () => {
      const fetchMock = vi.fn(respond);
      vi.stubGlobal('fetch', fetchMock);
      await renderWithData(<ImportPage />, { snapshot: makeSnapshot([], [], { today: TODAY }) });
      await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/health', expect.anything()));
      await expectLockedPage();
    });
  }
  it('control: with mutations enabled the import tools render', async () => {
    vi.stubGlobal('fetch', vi.fn(json({ status: 'ok', mutations: 'enabled' })));
    await renderWithData(<ImportPage />, { snapshot: makeSnapshot([], [], { today: TODAY }) });
    await waitFor(() => expect(document.querySelector('input[type="file"]')).not.toBeNull());
    expect(screen.queryByText(MUTATIONS_DISABLED_MESSAGE)).toBeNull();
  });
});
