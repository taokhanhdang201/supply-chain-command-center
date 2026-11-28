// D1 security containment in real Chromium against the built app: on a production-mode server the Data Import page
// shows only the notice (no file input, sample file, Undo or Restore) and writes from the page are refused (403); the
// page also fails closed when the health check cannot be read, even on a server that accepts writes.
// OPT-IN (`*.browser.test.ts`). Run: npm run build && npm run test:browser
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import { createAppServer } from '../../src/server/app';
import { createApiHandler } from '../../src/server/api';
import { createDataStore } from '../../src/server/store';
import { createStaticHandler } from '../../src/server/staticFiles';
import type { AppConfig } from '../../src/server/config';
import { createSampleDataset } from '../../src/shared/sample/generateSampleData';
import { MUTATIONS_DISABLED_MESSAGE } from '../../src/shared/demoPolicy';

const PW_DIR = process.env.SCC_PW_DIR ? path.resolve(process.env.SCC_PW_DIR) : process.cwd();
const CHROME = process.env.SCC_CHROME || undefined;
const TODAY = '2026-06-15';

async function serve(mode: AppConfig['mode']) {
  const config: AppConfig = { port: 0, host: '127.0.0.1', seed: 42, todayOverride: TODAY, maxUploadBytes: 2_097_152, mode };
  const make = () => createSampleDataset(42, TODAY, `${TODAY}T00:00:00.000Z`);
  const api = createApiHandler({ config, store: createDataStore(make()), getToday: () => TODAY, createSampleDataset: make });
  const staticHandler = createStaticHandler(path.resolve('dist/client'));
  const server = createAppServer({ config, api, fallback: (req, res, p) => staticHandler(req, res, p) });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return {
    base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: () => new Promise<void>((r) => { server.closeAllConnections(); server.close(() => r()); })
  };
}

describe('D1 containment (real Chromium, built app)', () => {
  let browser: any;
  let prod: Awaited<ReturnType<typeof serve>>;
  let dev: Awaited<ReturnType<typeof serve>>;

  beforeAll(async () => {
    expect(fs.existsSync(path.resolve('dist/client/index.html')), 'run `npm run build` first').toBe(true);
    prod = await serve('production');
    dev = await serve('test');
    const { chromium } = createRequire(path.join(PW_DIR, 'noop.js'))('playwright');
    browser = await chromium.launch(CHROME ? { executablePath: CHROME } : {});
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
    await prod?.close();
    await dev?.close();
  });

  const openImport = async (base: string, blockHealth = false) => {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 900 }, reducedMotion: 'reduce' });
    const page = await ctx.newPage();
    if (blockHealth) await page.route('**/api/health', (route: any) => route.abort());
    await page.goto(`${base}/#/import`);
    await page.waitForSelector('h1');
    await page.waitForTimeout(600);
    return { ctx, page };
  };

  const expectLocked = async (page: any) => {
    await page.getByText(MUTATIONS_DISABLED_MESSAGE).waitFor({ timeout: 5000 });
    expect(await page.locator('input[type="file"]').count()).toBe(0);
    expect(await page.getByText('No file? Try one.').count()).toBe(0);
    expect(await page.getByRole('button', { name: /Undo/ }).count()).toBe(0);
    expect(await page.getByText('Restore sample data').count()).toBe(0);
  };

  it('production server: Data Import shows only the notice; writes from the page get 403 MUTATIONS_DISABLED', async () => {
    const { ctx, page } = await openImport(prod.base);
    await expectLocked(page);
    const results = await page.evaluate(async () => {
      const out: Array<[number, string]> = [];
      for (const p of ['/api/import/shipments', '/api/reset', '/api/undo']) {
        const res = await fetch(p, { method: 'POST', headers: { 'X-SCC-Request': '1', 'Content-Type': 'text/csv' }, body: 'a,b\n1,2\n' });
        out.push([res.status, (await res.json()).error.code]);
      }
      return out;
    });
    expect(results).toEqual([[403, 'MUTATIONS_DISABLED'], [403, 'MUTATIONS_DISABLED'], [403, 'MUTATIONS_DISABLED']]);
    await page.goto(`${prod.base}/#/`);
    await page.waitForSelector('h1');
    expect(await page.locator('h1').count()).toBeGreaterThan(0); // the other pages are unaffected
    await ctx.close();
  }, 60_000);

  it('fail-closed: the health check cannot be read -> notice only, even on a server that accepts writes', async () => {
    const { ctx, page } = await openImport(dev.base, true);
    await expectLocked(page);
    await ctx.close();
  }, 60_000);

  it('control: a test-mode server with a readable health check shows the import tools', async () => {
    const { ctx, page } = await openImport(dev.base);
    await page.locator('input[type="file"]').first().waitFor({ state: 'attached', timeout: 5000 });
    expect(await page.getByText(MUTATIONS_DISABLED_MESSAGE).count()).toBe(0);
    await ctx.close();
  }, 60_000);
});
