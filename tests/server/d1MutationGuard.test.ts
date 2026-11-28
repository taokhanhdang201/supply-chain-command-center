// D1 security containment, server side: outside the `development`/`test` allowlist, every non-read method on /api/* is
// refused with 403 MUTATIONS_DISABLED before the body is read, and nothing changes (store, version, undo, sample day).
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { PassThrough } from 'node:stream';
import fs from 'node:fs';
import path from 'node:path';
import { createAppServer } from '../../src/server/app';
import { createApiHandler, mutationsEnabled } from '../../src/server/api';
import { createDataStore, type DataStore } from '../../src/server/store';
import { loadConfig, type AppConfig } from '../../src/server/config';
import type { Dataset } from '../../src/shared/types';
import { createSampleDataset } from '../../src/shared/sample/generateSampleData';
import { MUTATIONS_DISABLED_MESSAGE } from '../../src/shared/demoPolicy';

const TODAY = '2026-06-15';
const NOW = new Date('2026-06-15T12:00:00.000Z');
const makeSample = (): Dataset => createSampleDataset(42, TODAY, '2026-06-15T00:00:00.000Z');
const config = (mode: unknown): AppConfig =>
  ({ port: 0, host: '127.0.0.1', seed: 42, todayOverride: TODAY, maxUploadBytes: 2_097_152, mode }) as AppConfig;
const inventoryCsv = fs.readFileSync(path.resolve('public/templates/inventory-template.csv'), 'utf-8');

interface TestServer { url: string; store: DataStore; close: () => Promise<void> }

async function start(cfg: AppConfig, getToday: () => string = () => TODAY): Promise<TestServer> {
  const store = createDataStore(makeSample());
  const api = createApiHandler({ config: cfg, store, getToday, createSampleDataset: makeSample, now: () => NOW });
  const server = createAppServer({ config: cfg, api });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    store,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); })
  };
}

const PATHS = ['/api/import/inventory', '/api/import/shipments', '/api/reset', '/api/undo', '/api/does-not-exist'];
const METHODS = ['POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS', 'PURGE'];

/** A write as the real client sends it: the CSRF marker, no Origin, a valid CSV body. */
const write = (s: TestServer, p: string, method: string) =>
  fetch(`${s.url}${p}`, {
    method,
    headers: { 'X-SCC-Request': '1', 'Content-Type': 'text/csv', 'X-SCC-Undo-Version': '1', 'X-SCC-Filename': 'x.csv' },
    body: inventoryCsv
  });

const snapshotText = async (s: TestServer) => (await fetch(`${s.url}/api/snapshot`)).text();

async function expectBlocked(res: Response): Promise<void> {
  expect(res.status).toBe(403);
  expect(res.headers.get('connection')).toBe('close');
  expect(await res.json()).toEqual({ ok: false, error: { code: 'MUTATIONS_DISABLED', message: MUTATIONS_DISABLED_MESSAGE } });
}

describe('D1 mutation guard: production server', () => {
  let s: TestServer;
  beforeAll(async () => { s = await start(config('production')); });
  afterAll(async () => { await s.close(); });

  for (const p of PATHS) {
    for (const method of METHODS) {
      it(`${method} ${p} -> 403 MUTATIONS_DISABLED, snapshot byte-identical, version and sources unchanged`, async () => {
        const before = await snapshotText(s);
        const version = s.store.getVersion();
        await expectBlocked(await write(s, p, method));
        expect(await snapshotText(s)).toBe(before);
        expect(s.store.getVersion()).toBe(version);
        const { sources } = s.store.getDataset();
        expect([sources.inventory.kind, sources.shipments.kind]).toEqual(['sample', 'sample']);
      });
    }
  }

  it('undo after a blocked import is still 403 and changes nothing', async () => {
    const before = await snapshotText(s);
    const version = s.store.getVersion();
    await expectBlocked(await write(s, '/api/import/inventory', 'POST'));
    await expectBlocked(await write(s, '/api/undo', 'POST'));
    expect(await snapshotText(s)).toBe(before);
    expect(s.store.getVersion()).toBe(version);
  });

  it('reads still work: GET /api/health (mutations: disabled) and GET /api/snapshot are 200', async () => {
    const health = await fetch(`${s.url}/api/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ status: 'ok', mutations: 'disabled' });
    expect((await fetch(`${s.url}/api/snapshot`)).status).toBe(200);
  });
});

describe('D1 mutation guard: a blocked write does not run the daily sample refresh', () => {
  it('first request of a new day is a blocked POST: 403, version and dataset unchanged, sampleDay still the old day', async () => {
    let today = TODAY;
    const s = await start(config('production'), () => today);
    try {
      await snapshotText(s); // a read on the sample's own day: nothing to refresh
      const version = s.store.getVersion();
      const dataset = s.store.getDataset();
      today = '2026-06-16'; // the calendar moves on
      await expectBlocked(await write(s, '/api/reset', 'POST'));
      expect(s.store.getVersion()).toBe(version);
      expect(s.store.getDataset()).toBe(dataset); // the sample was not rebuilt
      const { sources } = s.store.getDataset();
      expect([sources.inventory.kind, sources.shipments.kind]).toEqual(['sample', 'sample']);
      // sampleDay was not advanced: the first read of the new day still runs the pending refresh (exactly once)
      expect((await fetch(`${s.url}/api/snapshot`)).status).toBe(200);
      expect(s.store.getVersion()).toBe(version + 1);
    } finally {
      await s.close();
    }
  });
});

describe('D1 mutation guard: the body is never read', () => {
  function call(mode: unknown, method: string, p: string) {
    const store = createDataStore(makeSample());
    const handler = createApiHandler({ config: config(mode), store, getToday: () => TODAY, createSampleDataset: makeSample, now: () => NOW });
    const req = Object.assign(new PassThrough(), {
      method,
      headers: { 'x-scc-request': '1', 'content-type': 'text/csv', host: '127.0.0.1' }
    }) as unknown as PassThrough & IncomingMessage;
    req.end(Buffer.from(inventoryCsv, 'utf-8'));
    const listen = vi.spyOn(req, 'on');
    const headers: Record<string, string> = {};
    let body = '';
    const res = {
      statusCode: 0,
      headersSent: false,
      setHeader: (k: string, v: string) => { headers[k.toLowerCase()] = v; },
      end: (b: string) => { body = b; }
    } as unknown as ServerResponse;
    return { store, req, listen, headers, res, run: () => handler(req, res, new URL(`http://127.0.0.1${p}`)), body: () => body };
  }

  it('production: 403 with the whole CSV still unread in the request stream', async () => {
    const c = call('production', 'POST', '/api/import/inventory');
    const buffered = c.req.readableLength;
    expect(buffered).toBeGreaterThan(0);
    await c.run();
    expect(c.res.statusCode).toBe(403);
    expect(JSON.parse(c.body()).error.code).toBe('MUTATIONS_DISABLED');
    expect(c.listen).not.toHaveBeenCalledWith('data', expect.anything());
    expect(c.listen).not.toHaveBeenCalledWith('readable', expect.anything());
    expect(c.req.readableFlowing).toBeNull();
    expect(c.req.readableLength).toBe(buffered);
  });

  it('control: in test mode the same request is read (so the check above can tell)', async () => {
    const c = call('test', 'POST', '/api/import/inventory');
    await c.run();
    expect(c.res.statusCode).toBe(200);
    expect(c.req.readableLength).toBe(0);
  });
});

describe('D1 mutation guard: only the allowlist accepts writes', () => {
  it('env vars cannot turn writes on: NODE_ENV=development, SCC_ALLOW_IMPORT=1, no --dev -> production, blocked', async () => {
    const cfg = loadConfig({ NODE_ENV: 'development', SCC_ALLOW_IMPORT: '1', SCC_TODAY: TODAY }, []);
    expect(cfg.mode).toBe('production');
    expect(mutationsEnabled(cfg)).toBe(false);
    const s = await start({ ...cfg, port: 0, host: '127.0.0.1' });
    try {
      await expectBlocked(await write(s, '/api/reset', 'POST'));
    } finally {
      await s.close();
    }
  });

  for (const mode of ['staging', 'Development', 'TEST', '', undefined, null]) {
    it(`an unexpected mode (${JSON.stringify(mode)}) is blocked and health reports disabled`, async () => {
      expect(mutationsEnabled({ mode } as unknown as AppConfig)).toBe(false);
      const s = await start(config(mode));
      try {
        await expectBlocked(await write(s, '/api/reset', 'POST'));
        expect(await (await fetch(`${s.url}/api/health`)).json()).toEqual({ status: 'ok', mutations: 'disabled' });
      } finally {
        await s.close();
      }
    });
  }

  it('development (npm run dev, --dev) and test accept writes; health reports enabled', async () => {
    expect(loadConfig({}, ['--dev']).mode).toBe('development');
    for (const mode of ['development', 'test']) {
      expect(mutationsEnabled({ mode } as AppConfig)).toBe(true);
      const s = await start(config(mode));
      try {
        expect(await (await fetch(`${s.url}/api/health`)).json()).toEqual({ status: 'ok', mutations: 'enabled' });
        const res = await write(s, '/api/reset', 'POST');
        expect(res.status).toBe(200);
      } finally {
        await s.close();
      }
    }
  });
});
