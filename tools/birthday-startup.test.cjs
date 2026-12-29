const assert = require('node:assert/strict');
const { fork } = require('node:child_process');
const { once } = require('node:events');
const { mkdtempSync, readdirSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { test } = require('node:test');

async function startServer(t, profile = 'birthday', env = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'birthday-startup-'));
  const child = fork('dist/api/main.js', [], {
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      NODE_ENV: 'production',
      ...env,
      MARAMATAKA_PROFILE: profile,
      MARAMATAKA_ASTRONOMY_CACHE_PATH: join(dir, 'cache.json'),
      BIRTHDAY_HOST: '127.0.0.1',
      PORT: '0',
    },
  });
  let output = '';
  for (const stream of [child.stdout, child.stderr]) {
    stream.on('data', (chunk) => {
      output += chunk;
    });
  }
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
  return { dir, child, origin: 'http://127.0.0.1:' + port, logs: () => output };
}

test('development birthday server does not set HSTS', async (t) => {
  const { origin } = await startServer(t, 'birthday', {
    NODE_ENV: 'development',
  });
  const page = await fetch(origin + '/birthday/');
  assert.equal(page.status, 200);
  assert.equal(page.headers.has('strict-transport-security'), false);
});

for (const proxy of ['direct', 'loopback']) {
  test(`birthday rate limit uses the configured client boundary: ${proxy}`, async (t) => {
    const { origin, logs } = await startServer(t, 'birthday', {
      BIRTHDAY_RATE_LIMIT: '2',
      TRUST_PROXY: proxy === 'direct' ? '' : proxy,
    });
    // Exercise the HTTP middleware without spending CPU on astronomy.
    const submit = async (forwarded) => {
      const response = await fetch(origin + '/api/maramataka/birthday', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Forwarded-For': forwarded,
        },
        body: '{}',
      });
      await response.text();
      return response;
    };
    assert.equal((await submit('192.0.2.1')).status, 400);
    assert.equal((await submit('192.0.2.1')).status, 400);
    const limited = await submit('192.0.2.3, 192.0.2.1');
    assert.equal(limited.status, 429);
    assert.equal(
      limited.headers.get('strict-transport-security'),
      'max-age=31536000',
    );
    const retry = Number(limited.headers.get('retry-after'));
    assert.ok(retry >= 1 && retry <= 60);
    assert.equal(limited.headers.get('cache-control'), 'no-store');
    assert.equal(
      (await submit('192.0.2.2')).status,
      proxy === 'direct' ? 429 : 400,
    );
    assert.equal((await fetch(origin + '/api/locations')).status, 200);
    assert.doesNotMatch(logs(), /192\.0\.2\./);
  });
}

test('full calendar API keeps birthday lookups off disk', async (t) => {
  const { dir, origin, logs } = await startServer(t, '');
  const response = await fetch(origin + '/api/maramataka/birthday', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'private-agent',
    },
    body: JSON.stringify({
      date: '1990-03-15',
      time: '08:30',
      location: 'wellington',
    }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.headers.has('strict-transport-security'), false);
  assert.ok((await response.json()).nextBirthday);
  assert.deepEqual(readdirSync(dir), []);
  assert.doesNotMatch(logs(), /private-agent|1990-03-15/);
});

test('built birthday server starts with isolated routes and 8× memory caches', async (t) => {
  const { dir, child, origin, logs } = await startServer(t);
  const request = (path, options) =>
    fetch(origin + path, {
      signal: AbortSignal.timeout(10000),
      ...options,
    });
  for (const [body, status] of [
    ['{"private-date":', 400],
    ['private-date'.repeat(200), 413],
  ]) {
    const rejected = await request('/api/maramataka/birthday', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    assert.equal(rejected.status, status);
    assert.equal(
      rejected.headers.get('strict-transport-security'),
      'max-age=31536000',
    );
    assert.equal(rejected.headers.get('cache-control'), 'no-store');
    assert.equal(rejected.headers.get('x-content-type-options'), 'nosniff');
    assert.match(
      rejected.headers.get('content-security-policy'),
      /default-src 'none'/,
    );
    assert.doesNotMatch(await rejected.text(), /private-date/);
  }
  const page = await request('/');
  assert.match(
    page.headers.get('content-security-policy'),
    /default-src 'none'/,
  );
  assert.match(
    page.headers.get('content-security-policy'),
    /connect-src 'self'/,
  );
  assert.equal(page.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(
    page.headers.get('strict-transport-security'),
    'max-age=31536000',
  );
  const invalid = await request('/api/maramataka/birthday?private-marker', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'User-Agent': 'private-agent',
      'X-Request-Id': 'private-id',
    },
    body: JSON.stringify({ date: 'private-date', location: 'wellington' }),
  });
  assert.equal(invalid.status, 400);
  assert.equal(invalid.headers.get('cache-control'), 'no-store');
  assert.notEqual(invalid.headers.get('x-request-id'), 'private-id');
  assert.doesNotMatch(await invalid.text(), /private-marker/);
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
  assert.match(logs(), /HttpRequest/);
  assert.doesNotMatch(
    logs(),
    /private-marker|private-agent|private-id|private-date|remoteAddress|userAgent|1990-03-15/,
  );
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
    engine + ': locations, private text sharing and single calendar occurrence',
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
        Object.defineProperty(navigator, 'share', {
          value: async ({ text }) => {
            window.shared = text;
          },
        });
      });
      await page.clock.install();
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
          assert.equal(await page.locator('article').count(), 0);
        }
        const pending = page.waitForResponse(
          origin + '/api/maramataka/birthday',
        );
        await page.click('form button');
        const { nextBirthday } = await (await pending).json();
        await page.locator('figure canvas').waitFor();
        assert.equal(await page.locator('dialog').count(), 0);
        assert.equal(await page.getByText(/birthday card/i).count(), 0);
        const include = page.getByLabel('Include birthplace');
        assert.equal(await include.isChecked(), false);
        if (estimated) await include.check();
        await page.getByText('Share as text').click();
        const shared = await page.evaluate(() => window.shared);
        assert.match(shared, /Poutūterangi/);
        assert.doesNotMatch(shared, /1990|Wellington|08:30/);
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
        if (estimated) assert.match(ics, /LOCATION:Wellington/);
        else assert.doesNotMatch(ics, /LOCATION:|Wellington|Pacific\/Auckland/);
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
      const clear = page.getByText('Clear my details');
      await clear.click();
      for (const id of ['#place', '#date', '#time']) {
        assert.equal(await page.inputValue(id), '');
      }
      assert.equal(await page.locator('article').count(), 0);
      await page.unroute('**/api/maramataka/birthday');
      await page.selectOption('#place', 'wellington');
      await page.fill('#date', '1990-03-15');
      const intercepted = new Promise((resolve) => {
        page.route('**/api/maramataka/birthday', (route) => resolve(route));
      });
      await page.click('form button');
      const route = await intercepted;
      const failed = page.waitForEvent(
        'requestfailed',
        (req) => req === route.request(),
      );
      await clear.click();
      await route.abort();
      await failed;
      assert.equal(await page.locator('article').count(), 0);
      assert.equal(await page.textContent('#status'), '');
      assert.equal(await page.isEnabled('form button'), true);
      await page.clock.fastForward('14:00');
      await page.selectOption('#place', 'wellington');
      await page.fill('#date', '1990-03-15');
      await page.clock.fastForward('14:00');
      assert.equal(await page.inputValue('#date'), '1990-03-15');
      await page.clock.fastForward('01:01');
      assert.equal(await page.inputValue('#date'), '');
      assert.equal(await page.inputValue('#place'), '');
      assert.match(await page.textContent('#status'), /15 minutes/);
    },
  );
}
