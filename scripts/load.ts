/**
 * Public-intake load profile.
 *
 * Starts the real server on an isolated database with the model, live feeds and
 * weather disabled, then submits a fixed number of reports at a fixed
 * concurrency. It measures the full HTTP pipeline: validation, sanitisation,
 * extraction, verification, priority, playbook and the database writes.
 *
 *   bun run test:load
 *   LOAD_REQUESTS=500 LOAD_CONCURRENCY=40 bun run test:load
 *
 * This is a local single-node profile, not a capacity claim for a deployment.
 */
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

const PORT = 8791;
const BASE = `http://127.0.0.1:${PORT}`;
const DATABASE = join(process.cwd(), 'data', 'load-profile.sqlite');
const TOTAL = Number(process.env.LOAD_REQUESTS ?? 200);
const CONCURRENCY = Number(process.env.LOAD_CONCURRENCY ?? 20);
const P95_BUDGET_MS = Number(process.env.LOAD_P95_BUDGET_MS ?? 2_000);

function percentile(sorted: number[], fraction: number): number {
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(fraction * sorted.length) - 1));
  return sorted[index] ?? 0;
}

async function waitForHealth(timeoutMs: number, exited: Promise<number>): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  const stopped = exited.then(() => 'exited' as const);
  while (Date.now() < deadline) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return true;
    } catch {
      // Not listening yet.
    }
    const state = await Promise.race([Bun.sleep(250).then(() => 'waiting' as const), stopped]);
    if (state === 'exited') return false;
  }
  return false;
}

await rm(DATABASE, { force: true });

const server = Bun.spawn(['bun', 'run', 'src/server/index.ts'], {
  cwd: process.cwd(),
  env: {
    ...process.env,
    APP_ENV: 'test',
    PORT: String(PORT),
    DATABASE_PATH: DATABASE,
    WEATHER_ENABLED: 'false',
    LIVE_SIGNALS_ENABLED: 'false',
    GEMINI_API_KEY: '',
    // The parser caps this at 10,000; the profile runs well below it.
    RATE_LIMIT_INGEST_MAX: '10000',
    LOG_LEVEL: 'error',
  },
  stdout: 'pipe',
  stderr: 'pipe',
});

try {
  if (!(await waitForHealth(30_000, server.exited))) {
    console.error('Load profile: the server did not become healthy.');
    process.exit(1);
  }

  let next = 0;
  let failures = 0;
  const latencies: number[] = [];
  const startedAt = performance.now();

  const worker = async (): Promise<void> => {
    for (;;) {
      const index = next++;
      if (index >= TOTAL) return;
      const started = performance.now();
      const response = await fetch(`${BASE}/api/incidents`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          text: `Flood water rising near Adyar bridge in Chennai. Load report ${index} needs a boat and clean water.`,
          sourceType: 'text',
          language: 'en',
        }),
      });
      latencies.push(performance.now() - started);
      await response.text();
      if (response.status !== 201) failures += 1;
    }
  };

  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()));
  const wallMs = performance.now() - startedAt;
  latencies.sort((a, b) => a - b);

  const p50 = percentile(latencies, 0.5);
  const p95 = percentile(latencies, 0.95);
  const p99 = percentile(latencies, 0.99);
  const throughput = (TOTAL / wallMs) * 1000;

  console.log('Public intake load profile');
  console.log(`  requests      ${TOTAL} at concurrency ${CONCURRENCY}`);
  console.log(`  failures      ${failures}`);
  console.log(`  throughput    ${throughput.toFixed(1)} req/s`);
  console.log(
    `  latency       p50 ${p50.toFixed(0)} ms · p95 ${p95.toFixed(0)} ms · p99 ${p99.toFixed(0)} ms · max ${(latencies.at(-1) ?? 0).toFixed(0)} ms`,
  );

  if (failures > 0) {
    console.error(`Load profile FAILED: ${failures} request(s) were not accepted.`);
    process.exitCode = 1;
  } else if (p95 > P95_BUDGET_MS) {
    console.error(`Load profile FAILED: p95 ${p95.toFixed(0)} ms exceeds the ${P95_BUDGET_MS} ms budget.`);
    process.exitCode = 1;
  } else {
    console.log('LOAD PROFILE PASSED');
  }
} finally {
  if (process.platform === 'win32') {
    Bun.spawnSync(['taskkill', '/PID', String(server.pid), '/T', '/F'], { stdout: 'ignore', stderr: 'ignore' });
  } else {
    server.kill('SIGTERM');
  }
  await Promise.race([server.exited, Bun.sleep(5_000)]);
  await rm(DATABASE, { force: true });
}
