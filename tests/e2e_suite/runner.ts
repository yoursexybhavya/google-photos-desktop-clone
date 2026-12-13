import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as esbuild from 'esbuild';
import {
  captureSourceBaseline,
  type SourceBaseline,
  verifySourceFoldersUnchanged,
} from './lib/readonly-guard';
import type { RunnerReport, TestCase, TestResult, TestSuite } from './types';

interface CliOptions {
  tiers: Set<number> | null;
  sections: Set<string> | null;
  filter: string | null;
  mode: 'synthetic' | 'live' | 'all';
  appPath: string | undefined;
  list: boolean;
  json: boolean;
  smoke: boolean;
}

function parseArgs(argv: string[]): CliOptions {
  let tiers: Set<number> | null = null;
  let sections: Set<string> | null = null;
  let filter: string | null = null;
  let mode: 'synthetic' | 'live' | 'all' = 'all';
  let appPath: string | undefined = process.env.FOTOSK_APP_PATH;
  let list = false;
  let json = false;
  let smoke = false;

  for (const arg of argv) {
    if (arg === '--list') {
      list = true;
    } else if (arg === '--json') {
      json = true;
    } else if (arg === '--smoke') {
      smoke = true;
    } else if (arg.startsWith('--tier=')) {
      const raw = arg.slice('--tier='.length).trim();
      if (!raw) {
        throw new Error('Invalid --tier=; expected comma-separated integers from 1,2,3,4');
      }
      const parsed = new Set<number>();
      for (const part of raw.split(',').map((s) => s.trim())) {
        if (!/^[1-4]$/.test(part)) {
          throw new Error(`Invalid --tier value "${part}" in "${arg}"; expected 1, 2, 3, or 4`);
        }
        parsed.add(Number(part));
      }
      tiers = parsed;
    } else if (arg.startsWith('--section=')) {
      const vals = arg
        .slice('--section='.length)
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean);
      sections = new Set(vals);
    } else if (arg.startsWith('--filter=')) {
      filter = arg.slice('--filter='.length).trim().toLowerCase() || null;
    } else if (arg.startsWith('--mode=')) {
      const m = arg.slice('--mode='.length).trim().toLowerCase();
      if (m === 'synthetic' || m === 'live' || m === 'all') {
        mode = m;
      } else {
        throw new Error(`Invalid --mode=${m}; expected synthetic|live|all`);
      }
    } else if (arg.startsWith('--app=')) {
      appPath = arg.slice('--app='.length).trim() || undefined;
    }
  }

  return { tiers, sections, filter, mode, appPath, list, json, smoke };
}

function resolveSuiteRoot(): string {
  const fromCwd = path.resolve(process.cwd(), 'tests', 'e2e_suite');
  if (fs.existsSync(path.join(fromCwd, 'types.ts'))) {
    return fromCwd;
  }
  const fromBuildParent = path.resolve(__dirname, '..');
  if (fs.existsSync(path.join(fromBuildParent, 'types.ts'))) {
    return fromBuildParent;
  }
  return fromCwd;
}

function discoverTestFiles(suiteRoot: string, smokeOnly: boolean): string[] {
  const discovered: string[] = [];

  if (smokeOnly) {
    const smokeFile = path.join(suiteRoot, 'smoke-sanity.test.ts');
    if (fs.existsSync(smokeFile)) discovered.push(smokeFile);
    return discovered;
  }

  for (const tierDir of ['tier1', 'tier2', 'tier3', 'tier4']) {
    const dirPath = path.join(suiteRoot, tierDir);
    if (!fs.existsSync(dirPath)) continue;
    const entries = fs
      .readdirSync(dirPath, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.test.ts'))
      .map((e) => e.name)
      .sort((a, b) => a.localeCompare(b));
    for (const name of entries) {
      discovered.push(path.join(dirPath, name));
    }
  }

  return discovered;
}

function compileAndLoadSuite(suiteRoot: string, buildDir: string, testFilePath: string): TestSuite {
  const rel = path.relative(suiteRoot, testFilePath).replace(/\.ts$/, '');
  const slug = rel.replace(/[/\\]+/g, '__');
  const outfile = path.join(buildDir, `${slug}.cjs`);

  esbuild.buildSync({
    entryPoints: [testFilePath],
    bundle: true,
    platform: 'node',
    format: 'cjs',
    outfile,
    external: ['better-sqlite3', 'sqlite-vec', 'electron', 'esbuild'],
    sourcemap: 'inline',
  });

  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mod = require(outfile) as { suite?: TestSuite; default?: TestSuite };
  const suite = mod.suite ?? mod.default;
  if (!suite || !Array.isArray(suite.cases)) {
    throw new Error(`Test module ${testFilePath} must export 'const suite: TestSuite'`);
  }
  return suite;
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`Test "${label}" timed out after ${timeoutMs}ms`));
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function isRunnableInMode(tc: TestCase, mode: CliOptions['mode']): boolean {
  if (mode === 'synthetic' && tc.requiresLiveSnapshot) return false;
  if (mode === 'live' && !tc.requiresLiveSnapshot) return false;
  return true;
}

function matchesFilter(tc: TestCase, suite: TestSuite, opts: CliOptions): boolean {
  if (opts.tiers && !opts.tiers.has(tc.tier)) return false;
  if (opts.sections && !opts.sections.has(tc.section.toLowerCase())) return false;
  if (opts.filter) {
    const hay = `${suite.id} ${tc.id} ${tc.section} ${tc.name}`.toLowerCase();
    if (!hay.includes(opts.filter)) return false;
  }
  return true;
}

async function main(): Promise<void> {
  const opts = parseArgs(process.argv.slice(2));
  if (opts.appPath) {
    process.env.FOTOSK_APP_PATH = opts.appPath;
  }

  const suiteRoot = resolveSuiteRoot();
  const buildDir = path.join(suiteRoot, '.build');
  fs.mkdirSync(buildDir, { recursive: true });

  const smokeOnly = opts.smoke && !opts.tiers && !opts.sections && !opts.filter;
  const files = discoverTestFiles(suiteRoot, smokeOnly);
  if (opts.smoke && !smokeOnly) {
    const smokeFile = path.join(suiteRoot, 'smoke-sanity.test.ts');
    if (fs.existsSync(smokeFile) && !files.includes(smokeFile)) {
      files.unshift(smokeFile);
    }
  }

  const loadedSuites = files.map((f) => ({
    file: path.relative(suiteRoot, f),
    suite: compileAndLoadSuite(suiteRoot, buildDir, f),
  }));

  const selected: Array<{ file: string; suite: TestSuite; testCase: TestCase }> = [];
  for (const entry of loadedSuites) {
    for (const tc of entry.suite.cases) {
      if (!matchesFilter(tc, entry.suite, opts)) continue;
      if (opts.list) {
        if (opts.mode === 'synthetic' && tc.requiresLiveSnapshot) continue;
        if (opts.mode === 'live' && !tc.requiresLiveSnapshot) continue;
      }
      selected.push({ file: entry.file, suite: entry.suite, testCase: tc });
    }
  }

  if (opts.list) {
    const byTier: Record<number, number> = { 1: 0, 2: 0, 3: 0, 4: 0 };
    const bySection: Record<string, number> = {};
    for (const item of selected) {
      byTier[item.testCase.tier] = (byTier[item.testCase.tier] ?? 0) + 1;
      bySection[item.testCase.section] = (bySection[item.testCase.section] ?? 0) + 1;
    }

    if (opts.json) {
      console.log(
        JSON.stringify(
          {
            total: selected.length,
            byTier,
            bySection,
            tests: selected.map((s) => ({
              id: s.testCase.id,
              tier: s.testCase.tier,
              section: s.testCase.section,
              name: s.testCase.name,
              requiresLiveSnapshot: Boolean(s.testCase.requiresLiveSnapshot),
              file: s.file,
            })),
          },
          null,
          2
        )
      );
    } else {
      console.log(`Discovered ${selected.length} E2E test(s) across ${loadedSuites.length} suite file(s):`);
      console.log(`  Tiers: T1=${byTier[1]} T2=${byTier[2]} T3=${byTier[3]} T4=${byTier[4]}`);
      for (const s of selected) {
        const liveTag = s.testCase.requiresLiveSnapshot ? ' [live]' : '';
        console.log(`  [T${s.testCase.tier}] ${s.testCase.id} (${s.testCase.section})${liveTag} — ${s.testCase.name}`);
      }
    }
    return;
  }

  const startedAt = new Date();
  const logOut = opts.json ? (...args: unknown[]) => console.error(...args) : (...args: unknown[]) => console.log(...args);

  const runnableCount = selected.filter((s) => isRunnableInMode(s.testCase, opts.mode)).length;
  let baseline: SourceBaseline | null = null;
  if (runnableCount > 0) {
    logOut(`Capturing read-only source folder baseline before E2E run...`);
    baseline = captureSourceBaseline();
  } else {
    logOut(`No runnable tests matched; skipping read-only source folder baseline.`);
  }

  const results: TestResult[] = [];
  let readonlyGuardPassed = true;
  let readonlyGuardError: string | undefined;

  try {
    for (const { testCase } of selected) {
      if (opts.mode === 'synthetic' && testCase.requiresLiveSnapshot) {
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          section: testCase.section,
          name: testCase.name,
          status: 'skipped',
          durationMs: 0,
          skipReason: 'requiresLiveSnapshot skipped in synthetic mode',
        });
        logOut(`SKIP  ${testCase.id} (${testCase.section}) — ${testCase.name}`);
        continue;
      }
      if (opts.mode === 'live' && !testCase.requiresLiveSnapshot) {
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          section: testCase.section,
          name: testCase.name,
          status: 'skipped',
          durationMs: 0,
          skipReason: 'non-live test skipped in live mode',
        });
        logOut(`SKIP  ${testCase.id} (${testCase.section}) — ${testCase.name}`);
        continue;
      }

      const workDir = fs.mkdtempSync(path.join(os.tmpdir(), `fotosk-run-${testCase.id}-`));
      const sampleMediaDir = path.join(workDir, 'sampleMedia');
      fs.mkdirSync(sampleMediaDir, { recursive: true });
      const logs: string[] = [];
      const t0 = Date.now();
      const timeoutMs = testCase.timeoutMs ?? (testCase.tier === 4 ? 120_000 : 45_000);

      try {
        await runWithTimeout(
          testCase.run({
            workDir,
            sampleMediaDir,
            appPath: opts.appPath,
            log: (msg: string) => {
              logs.push(msg);
              logOut(`  [${testCase.id}] ${msg}`);
            },
          }),
          timeoutMs,
          testCase.id
        );
        const durationMs = Date.now() - t0;
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          section: testCase.section,
          name: testCase.name,
          status: 'passed',
          durationMs,
          logs,
        });
        logOut(`PASS  ${testCase.id} (${durationMs}ms) — ${testCase.name}`);
      } catch (err) {
        const durationMs = Date.now() - t0;
        const msg = err instanceof Error ? err.stack ?? err.message : String(err);
        results.push({
          id: testCase.id,
          tier: testCase.tier,
          section: testCase.section,
          name: testCase.name,
          status: 'failed',
          durationMs,
          error: msg,
          logs,
        });
        logOut(`FAIL  ${testCase.id} (${durationMs}ms) — ${testCase.name}\n${msg}`);
      } finally {
        fs.rmSync(workDir, { recursive: true, force: true });
      }
    }
  } finally {
    if (baseline !== null) {
      try {
        verifySourceFoldersUnchanged(baseline);
        logOut(`Read-only source folder guard: PASS`);
      } catch (err) {
        readonlyGuardPassed = false;
        readonlyGuardError = err instanceof Error ? err.message : String(err);
        logOut(`Read-only source folder guard: FAIL\n${readonlyGuardError}`);
      }
    }
  }

  const finishedAt = new Date();
  const passed = results.filter((r) => r.status === 'passed').length;
  const failed = results.filter((r) => r.status === 'failed').length;
  const skipped = results.filter((r) => r.status === 'skipped').length;

  const report: RunnerReport = {
    startedAt: startedAt.toISOString(),
    finishedAt: finishedAt.toISOString(),
    durationMs: finishedAt.getTime() - startedAt.getTime(),
    mode: opts.mode,
    appPath: opts.appPath ?? 'dev',
    total: results.length,
    passed,
    failed,
    skipped,
    readonlyGuardPassed,
    readonlyGuardError,
    results,
  };

  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(
      `\nSummary: ${passed} passed, ${failed} failed, ${skipped} skipped (${report.durationMs}ms), readonlyGuard=${readonlyGuardPassed ? 'PASS' : 'FAIL'}`
    );
  }

  if (failed > 0 || !readonlyGuardPassed) {
    process.exitCode = 1;
  }
}

void main().catch((err) => {
  console.error(err);
  process.exit(1);
});
