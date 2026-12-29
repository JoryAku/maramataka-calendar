const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, readdirSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

async function startServer(t) {
  const dir = mkdtempSync(join(tmpdir(), 'birthday-startup-'));
  const child = fork('dist/api/main.js', [], {
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    env: {
      NODE_ENV: 'production',
      MARAMATAKA_PROFILE: 'birthday',
      MARAMATAKA_ASTRONOMY_CACHE_PATH: join(dir, 'cache.json'),
      BIRTHDAY_HOST: '127.0.0.1',
      PORT: '0',
    },
  });
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) {
      const stopped = once(child, 'exit');
      child.kill();
      await stopped;
    }
    rmdirSync(dir);
  });
  const port = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Startup timeout')), 15000);
    child.once('exit', () => {
      clearTimeout(timer);
      reject(new Error('Server exited before startup'));
    });
    child.stdout.on('data', (chunk) => {
      const match = /API listening on port (\d+)/.exec(chunk.toString());
      if (match) {
        clearTimeout(timer);
        resolve(match[1]);
      }
    });
  });
  return { dir, child, origin: 'http://127.0.0.1:' + port };
}

test('built birthday server starts with isolated routes and 8× memory caches', async (t) => {
  const { dir, child, origin } = await startServer(t);
  const request = (path, options) =>
    fetch(origin + path, {
      signal: AbortSignal.timeout(10000),
      ...options,
    });
  const page = await request('/');
  assert.equal(new URL(page.url).pathname, '/birthday/');
  const html = await page.text();
  assert.ok(html.includes('<title>Maramataka Birthday Calculator</title>'));
  assert.ok(
    html.includes('<h1><span>Maramataka Birthday</span> Calculator</h1>'),
  );
  for (const path of [
    '/birthday/birthday.js',
    '/birthday/birthday.css',
    '/api/locations',
    '/api/health/ready',
  ]) {
    assert.equal((await request(path)).status, 200, path);
  }
  for (const path of ['/api/maramataka/year', '/api/openapi.json']) {
    assert.equal((await request(path)).status, 404, path);
  }
  const response = await request('/api/maramataka/birthday', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ date: '1990-03-15', location: 'wellington' }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const result = await response.json();
  assert.ok(result.nextBirthday && result.birthdaySky);
  const reply = once(child, 'message', { signal: AbortSignal.timeout(5000) });
  child.send('birthday-cache-stats');
  const [stats] = await reply;
  assert.equal(stats.moonRise.limit, 32768);
  assert.equal(stats.month.limit, 384);
  assert.ok(stats.moonRise.misses && stats.month.misses);
  assert.deepEqual(readdirSync(dir), []);
});

async function download(page, name, filename) {
  const pending = page.waitForEvent('download');
  await page.getByText(name, { exact: true }).click();
  const file = await pending;
  assert.equal(file.suggestedFilename(), filename);
  return require('node:fs/promises').readFile(await file.path());
}

for (const [engine, width] of [
  ['chromium', 375],
  ['webkit', 1280],
]) {
  test(
    engine + ': locations, birthday PNG and single calendar occurrence',
    async (t) => {
      const { origin } = await startServer(t);
      const browser = await require('@playwright/test')[engine].launch();
      t.after(() => browser.close());
      const page = await browser.newPage({
        timezoneId: 'America/Los_Angeles',
        viewport: { width, height: 844 },
      });
      page.setDefaultTimeout(10000);
      await page.addInitScript(() => {
        Object.defineProperties(navigator, {
          share: {
            value: async ({ files }) => {
              window.shared = files[0].type;
            },
          },
          canShare: {
            value: () => {
              if (!document.querySelector('#time').value)
                throw new Error('File share blocked');
              return true;
            },
          },
        });
      });
      await page.goto(origin + '/birthday/');
      await page.selectOption('#place', 'wellington');
      assert.equal(
        await page.locator('#place option:not([value=""])').count(),
        21,
      );
      await page.fill('#date', '1990-03-15');
      for (const estimated of [true, false]) {
        if (!estimated) {
          await page.click('form summary');
          await page.fill('#time', '08:30');
          assert.equal(await page.locator('.share-card canvas').count(), 0);
        }
        const pending = page.waitForResponse(
          origin + '/api/maramataka/birthday',
        );
        await page.click('form button');
        const { nextBirthday } = await (await pending).json();
        const open = page.getByRole('button', { name: 'Share birthday card' });
        await open.click();
        const dialog = page.getByRole('dialog', { name: 'Birthday card' });
        await dialog.waitFor();
        assert.equal(await page.evaluate(() => window.shared), undefined);
        const label = await page
          .locator('.share-card canvas')
          .getAttribute('aria-label');
        assert.equal(label.includes('Estimated'), estimated);
        assert.doesNotMatch(label, /1990/);
        assert.match(label, /^My Maramataka Birthday/);
        const name = dialog.getByLabel('Name on card');
        await name.fill('Maia');
        await name.fill('Māia');
        assert.match(
          await dialog.locator('canvas').getAttribute('aria-label'),
          /^Māia’s Maramataka Birthday/,
        );
        const png = await download(
          page,
          'Download birthday card',
          'maramataka-birthday.png',
        );
        assert.equal(png.toString('ascii', 1, 4), 'PNG');
        assert.equal(png.readUInt32BE(16), 1080);
        assert.equal(png.readUInt32BE(20), 1350);
        const share = dialog.getByRole('button', {
          name: 'Share',
          exact: true,
        });
        if (estimated) assert.equal(await share.count(), 0);
        else {
          await share.click();
          assert.equal(await page.evaluate(() => window.shared), 'image/png');
        }
        await dialog.getByRole('button', { name: 'Close preview' }).click();
        await dialog.waitFor({ state: 'hidden' });
        await open.click();
        assert.equal(await dialog.locator('canvas').count(), 1);
        await name.fill('');
        assert.match(
          await dialog.locator('canvas').getAttribute('aria-label'),
          /^My Maramataka Birthday/,
        );
        await page.keyboard.press('Escape');
        await dialog.waitFor({ state: 'hidden' });
        const event = await download(
          page,
          'Download calendar event (.ics)',
          'maramataka-birthday.ics',
        );
        const lines = event.toString().split('\r\n');
        assert.ok(lines.every((line) => Buffer.byteLength(line) <= 75));
        const ics = event.toString().replaceAll('\r\n ', '');
        const utc = (iso) => iso.slice(0, 19).replace(/[-:]/g, '') + 'Z';
        assert.ok(ics.includes('DTSTART:' + utc(nextBirthday.startsAt)));
        assert.ok(ics.includes('DTEND:' + utc(nextBirthday.endsAt)));
        assert.match(ics, /Poutūterangi/);
        assert.doesNotMatch(ics, /RRULE|1990-03-15|19900315/);
        assert.equal(ics.includes('Estimated'), estimated);
        assert.ok(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        );
      }
      await page.route('**/api/maramataka/birthday', (route) =>
        route.fulfill({
          json: {
            timezone: 'Pacific/Auckland',
            marama: 'Ruhanui',
            mata: 'Ōmutu',
            ruhanuiAbsentThisYear: true,
            nextRuhanuiStartsAt: '2026-06-14T19:52:00Z',
            nextBirthday: {
              startsAt: '2026-07-13T19:38:00Z',
              endsAt: '2026-07-14T20:00:00Z',
              observedOnWhiro: true,
            },
          },
        }),
      );
      await page.click('form button');
      await page.getByText(/no Ruhanui this year/).waitFor();
      const leapEvent = await download(
        page,
        'Download calendar event (.ics)',
        'maramataka-birthday.ics',
      );
      const leapText = leapEvent.toString().replaceAll('\r\n ', '');
      assert.doesNotMatch(leapText, /this year/i);
      assert.match(leapText, /15 June 2026/);
      assert.match(leapText, /falls on Whiro/);
    },
  );
}
