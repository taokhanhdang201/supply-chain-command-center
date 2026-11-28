import '@testing-library/jest-dom/vitest';
import { afterEach, vi } from 'vitest';
import { cleanup } from '@testing-library/react';

// D1: the jsdom page tests drive the Import page against a fake API that stands for a development/test server, so the
// health check reports writes enabled. The real hook and the fail-closed page are tested with this mock removed in
// tests/client/api/mutationsStatus.test.tsx, and against a real production server in tests/tester/d1Containment.browser.test.ts.
vi.mock('../src/client/api/mutationsStatus', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/client/api/mutationsStatus')>()),
  useMutationsStatus: () => 'enabled'
}));

afterEach(() => {
  cleanup();
});
