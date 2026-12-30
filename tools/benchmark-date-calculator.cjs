const fs = require('node:fs'),
  path = require('node:path'),
  { fork } = require('node:child_process'),
  assert = require('node:assert/strict');
const { once } = require('node:events');
const { isDeepStrictEqual } = require('node:util');
const { tmpdir } = require('node:os');
const referenceTime = '2026-12-29T00:00:00.000Z';
const memoryLimitMiB = 512;

if (process.argv[2] === 'worker') {
  // Freeze calendar time only in this child. CPU and elapsed timers remain real.
  require('node:test').mock.timers.enable({
    apis: ['Date'],
    now: Date.parse(referenceTime),
  });
  process.on('disconnect', () => process.exit());
  process.on('message', (collect) => {
    if (typeof collect !== 'boolean') return;
    if (collect) global.gc();
    const { rss, heapUsed } = process.memoryUsage();
    const { user, system } = process.cpuUsage();
    process.send({
      rssMiB: Math.round(rss / 1048576),
      peakMiB: process.resourceUsage().maxRSS / 1024,
      heapMiB: +(heapUsed / 1048576).toFixed(1),
      cpuSeconds: +((user + system) / 1e6).toFixed(2),
    });
  });
  require(path.resolve('dist/api/main.js'));
} else {
  const total = Number(process.argv[2] ?? 1000);
  assert(Number.isSafeInteger(total) && total >= 1000);
  const baseline = new Map(
    process.env.BIRTHDAY_BASELINE
      ? JSON.parse(fs.readFileSync(process.env.BIRTHDAY_BASELINE, 'utf8')).map(
          (x) => [JSON.stringify(x.data), x.j],
        )
      : [],
  );
  const dir = fs.mkdtempSync(path.join(tmpdir(), 'date-calculator-bench-'));
  const port = Number(process.env.BIRTHDAY_BENCH_PORT ?? 3184),
    url = 'http://127.0.0.1:' + port + '/api/';
  const child = fork(__filename, ['worker'], {
    execArgv: ['--expose-gc'],
    stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    env: {
      ...process.env,
      PORT: String(port),
      BIRTHDAY_HOST: '127.0.0.1',
      MARAMATAKA_PROFILE: 'birthday',
      NODE_ENV: 'production',
      BIRTHDAY_RATE_LIMIT: String(total + 100),
      BIRTHDAY_GLOBAL_RATE_LIMIT: String(total + 100),
      MARAMATAKA_ASTRONOMY_MODE: 'engine',
      MARAMATAKA_ASTRONOMY_CACHE_PATH: path.join(dir, 'cache.json'),
    },
  });
  const ready = new Promise((resolve, reject) => {
    const timeout = setTimeout(
      () => reject(new Error('Calculator server not ready on port ' + port)),
      15000,
    );
    child.stdout.on('data', (chunk) => {
      if (chunk.toString().includes('API listening on port')) {
        clearTimeout(timeout);
        resolve();
      }
    });
    child.once('exit', () => {
      clearTimeout(timeout);
      reject(new Error('Server exited during startup'));
    });
  });
  async function stats(collect = false) {
    const reply = once(child, 'message', {
      signal: AbortSignal.timeout(15000),
    });
    child.send(collect);
    return (await reply)[0];
  }
  function summary(times) {
    const sorted = times.slice().sort((a, b) => a - b);
    return {
      p50: sorted[Math.ceil(times.length * 0.5) - 1],
      p95: sorted[Math.ceil(times.length * 0.95) - 1],
      max: sorted.at(-1),
    };
  }
  const all = [];
  let errors = 0,
    mismatches = 0,
    compared = 0;
  let seed = 12345;
  function rand(n) {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return Math.floor((seed / 4294967296) * n);
  }
  async function run() {
    await ready;
    const locations = await (await fetch(url + 'locations')).json();
    assert.equal(locations.length, 21);
    const cases = Array.from({ length: total }, (_, i) => ({
      date: new Date(Date.UTC(1926 + rand(100), rand(12), 1 + rand(28)))
        .toISOString()
        .slice(0, 10),
      location: locations[rand(21)].id,
      ...(i % 2
        ? {
            time:
              String(rand(24)).padStart(2, '0') +
              ':' +
              String(rand(60)).padStart(2, '0'),
          }
        : {}),
    }));
    const start = performance.now();
    const initial = await stats();
    console.log('initial', { referenceTime, memoryLimitMiB, ...initial });
    async function batch(label, inputs) {
      const times = await Promise.all(
        inputs.map(async (data) => {
          const a = performance.now();
          const r = await fetch(url + 'maramataka/date', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(data),
          });
          const j = await r.json(),
            ms = Math.round(performance.now() - a);

          if (!r.ok || !j.nextBirthday) errors++;
          if (baseline.size && label !== 'warm' && all.length < 1000) {
            compared++;
            if (!isDeepStrictEqual(baseline.get(JSON.stringify(data)), j))
              mismatches++;
          }
          return ms;
        }),
      );
      if (all.length < 86) console.log(label, summary(times));
      if (label !== 'warm') all.push(...times);
      const before = await stats();
      assert(
        before.peakMiB < memoryLimitMiB,
        'Server reached 512 MiB peak RSS',
      );
      if (all.length % 1000 === 0 || all.length === total) {
        const elapsedSeconds = +((performance.now() - start) / 1000).toFixed(2);
        const after = await stats(true);
        assert(
          after.peakMiB < memoryLimitMiB,
          'Server reached 512 MiB peak RSS',
        );
        const caches = await stats('birthday-cache-stats');
        console.log(
          JSON.stringify({
            requests: all.length,
            referenceTime,
            memoryLimitMiB,
            elapsedSeconds,
            errors,
            compared,
            mismatches,
            ...summary(all.slice(Math.floor((all.length - 1) / 1000) * 1000)),
            ...before,
            cpuSeconds: +(before.cpuSeconds - initial.cpuSeconds).toFixed(2),
            retainedMiB: after.heapMiB,
            caches,
            files: fs.readdirSync(dir).length,
          }),
        );
      }
    }
    await batch('cold', cases.slice(0, 1));
    await batch('warm', Array(10).fill(cases[0]));
    for (const n of [10, 25, 50])
      await batch('c' + n, cases.slice(all.length, all.length + n));

    while (all.length < total) {
      // End a batch exactly on each GC checkpoint, even after uneven bursts.
      const remaining = 1000 - (all.length % 1000);
      await batch(
        'c10',
        cases.slice(all.length, all.length + Math.min(10, remaining)),
      );
    }
    assert.equal(errors, 0);
    assert.equal(mismatches, 0);
    assert.deepEqual(fs.readdirSync(dir), []);
  }
  run()
    .catch((e) => {
      console.error(e);
      process.exitCode = 1;
    })
    .finally(() => {
      child.kill();
      if (!fs.readdirSync(dir).length) fs.rmdirSync(dir);
    });
}
