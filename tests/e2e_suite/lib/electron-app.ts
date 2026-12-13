import { ChildProcess, execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { CdpClient } from './cdp-client';
import { MockUpdateServerHandle, startMockUpdateServer } from './mock-updater';

export interface LaunchOptions {
  dataDir: string;
  userDataDir?: string;
  appPath?: string;
  updateUrl?: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
  viewport?: { width: number; height: number; deviceScaleFactor?: number };
}

export interface FotoskAppHandle {
  readonly pid: number;
  readonly cdp: CdpClient;
  readonly dataDir: string;
  readonly userDataDir: string;
  readonly appPath: string;
  readonly updateUrl: string;
  readonly consoleErrors: string[];
  readonly pageErrors: string[];
  readonly mainStderr: string[];
  assertNoUncaughtErrors: (allowPatterns?: RegExp[]) => void;
  setWindowBounds: (bounds: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
  }) => Promise<void>;
  resetWindowBounds: () => Promise<void>;
  close: () => Promise<void>;
}

interface CdpTargetInfo {
  id: string;
  type: string;
  title: string;
  url: string;
  webSocketDebuggerUrl?: string;
}

const LEGACY_TEST_ENV_VARS = [
  'ELECTRON_RUN_AS_NODE',
  'VITE_DEV_SERVER_URL',
  'GPHOTOS_SMOKE_TEST',
  'GPHOTOS_BENCH_50K',
  'GPHOTOS_E2E_PHASE3',
  'GPHOTOS_E2E_PHASE4',
  'GPHOTOS_E2E_PHASE5',
  'GPHOTOS_UPDATE_MANIFEST_URL',
  'FOTOSK_GITHUB_REPO',
  'FOTOSK_E2E_SAVE_PATH',
  'FOTOSK_E2E_EXPORT_DIR',
  'FOTOSK_OFFLINE_ONLY',
];

function resolveAppExecutable(
  rawAppPath: string | undefined,
  userDataDir: string
): { executable: string; args: string[]; resolvedAppLabel: string } {
  const target = rawAppPath?.trim();

  if (!target || target === 'dev' || target === '.') {
    const electronBin = path.resolve(process.cwd(), 'node_modules/.bin/electron');
    if (!fs.existsSync(electronBin)) {
      throw new Error(`Dev Electron binary not found at ${electronBin}`);
    }
    return {
      executable: electronBin,
      args: ['.', '--remote-debugging-port=0', `--user-data-dir=${userDataDir}`],
      resolvedAppLabel: 'dev',
    };
  }

  const resolved = path.resolve(target);
  if (resolved.endsWith('.app') || fs.existsSync(path.join(resolved, 'Contents/MacOS'))) {
    const macOsDir = path.join(resolved, 'Contents', 'MacOS');
    const electronExec = path.join(macOsDir, 'Electron');
    if (fs.existsSync(electronExec)) {
      return {
        executable: electronExec,
        args: ['--remote-debugging-port=0', `--user-data-dir=${userDataDir}`],
        resolvedAppLabel: resolved,
      };
    }

    const plistPath = path.join(resolved, 'Contents', 'Info.plist');
    if (fs.existsSync(plistPath)) {
      try {
        const cfExec = execFileSync(
          '/usr/libexec/PlistBuddy',
          ['-c', 'Print :CFBundleExecutable', plistPath],
          { encoding: 'utf8' }
        ).trim();
        const candidate = path.join(macOsDir, cfExec);
        if (cfExec && fs.existsSync(candidate)) {
          return {
            executable: candidate,
            args: ['--remote-debugging-port=0', `--user-data-dir=${userDataDir}`],
            resolvedAppLabel: resolved,
          };
        }
      } catch {
        // fall through
      }
    }

    const fotoskExec = path.join(macOsDir, 'FOTOSK');
    if (fs.existsSync(fotoskExec)) {
      return {
        executable: fotoskExec,
        args: ['--remote-debugging-port=0', `--user-data-dir=${userDataDir}`],
        resolvedAppLabel: resolved,
      };
    }

    throw new Error(`Could not locate macOS executable inside app bundle: ${resolved}`);
  }

  if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) {
    return {
      executable: resolved,
      args: ['--remote-debugging-port=0', `--user-data-dir=${userDataDir}`],
      resolvedAppLabel: resolved,
    };
  }

  throw new Error(`App path does not exist: ${target}`);
}

async function discoverCdpPort(
  child: ChildProcess,
  userDataDir: string,
  stderrLines: string[],
  timeoutMs: number
): Promise<number> {
  const activePortFile = path.join(userDataDir, 'DevToolsActivePort');
  const deadline = Date.now() + timeoutMs;

  let stderrPort: number | null = null;
  let exitedEarly: { code: number | null; signal: NodeJS.Signals | null } | null = null;

  const onStderr = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) stderrLines.push(line);
    }
    const match = text.match(/DevTools listening on ws:\/\/127\.0\.0\.1:(\d+)\//);
    if (match) {
      stderrPort = Number(match[1]);
    }
  };

  const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
    exitedEarly = { code, signal };
  };

  child.stderr?.on('data', onStderr);
  child.once('exit', onExit);

  try {
    while (Date.now() <= deadline) {
      if (stderrPort && stderrPort > 0) {
        return stderrPort;
      }
      if (fs.existsSync(activePortFile)) {
        const raw = fs.readFileSync(activePortFile, 'utf8').trim();
        const firstLine = raw.split(/\r?\n/)[0]?.trim();
        const parsed = Number(firstLine);
        if (Number.isInteger(parsed) && parsed > 0) {
          return parsed;
        }
      }
      const early = exitedEarly as { code: number | null; signal: NodeJS.Signals | null } | null;
      if (early) {
        throw new Error(
          `Electron exited before CDP became ready (code=${early.code}, signal=${early.signal}):\n${stderrLines.slice(-20).join('\n')}`
        );
      }
      await new Promise((r) => setTimeout(r, 50));
    }
    throw new Error(
      `Timed out after ${timeoutMs}ms waiting for Electron CDP port.\nStderr:\n${stderrLines.slice(-20).join('\n')}`
    );
  } finally {
    child.stderr?.off('data', onStderr);
    child.off('exit', onExit);
  }
}

async function discoverPageWsUrl(port: number, timeoutMs: number): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  const listUrl = `http://127.0.0.1:${port}/json/list`;

  while (Date.now() <= deadline) {
    try {
      const resp = await fetch(listUrl);
      if (resp.ok) {
        const targets = (await resp.json()) as CdpTargetInfo[];
        const pageTargets = targets.filter(
          (t) =>
            t.type === 'page' &&
            Boolean(t.webSocketDebuggerUrl) &&
            !t.url.startsWith('devtools://')
        );
        const preferred =
          pageTargets.find((t) => t.url.includes('index.html')) ??
          pageTargets.find((t) => t.url.startsWith('file://') || t.url.startsWith('http://')) ??
          pageTargets[0];
        if (preferred?.webSocketDebuggerUrl) {
          return preferred.webSocketDebuggerUrl;
        }
      }
    } catch {
      // retry until timeout
    }
    await new Promise((r) => setTimeout(r, 50));
  }

  throw new Error(`Timed out after ${timeoutMs}ms discovering page target at ${listUrl}`);
}

export async function launchFotoskApp(options: LaunchOptions): Promise<FotoskAppHandle> {
  const timeoutMs = options.timeoutMs ?? 20_000;
  const dataDir = path.resolve(options.dataDir);
  fs.mkdirSync(dataDir, { recursive: true });

  const ownsUserDataDir = !options.userDataDir;
  const userDataDir = options.userDataDir
    ? path.resolve(options.userDataDir)
    : fs.mkdtempSync(path.join(os.tmpdir(), 'fotosk-e2e-userdata-'));
  fs.mkdirSync(userDataDir, { recursive: true });

  let internalMockUpdater: MockUpdateServerHandle | null = null;
  let updateUrl = options.updateUrl;
  if (!updateUrl) {
    internalMockUpdater = await startMockUpdateServer({ mode: 'up_to_date' });
    updateUrl = internalMockUpdater.url;
  }

  const { executable, args, resolvedAppLabel } = resolveAppExecutable(
    options.appPath ?? process.env.FOTOSK_APP_PATH,
    userDataDir
  );

  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of LEGACY_TEST_ENV_VARS) {
    delete env[key];
  }
  env.GPHOTOS_DATA_DIR = dataDir;
  env.FOTOSK_UPDATE_URL = updateUrl;

  if (options.env) {
    for (const [key, val] of Object.entries(options.env)) {
      if (val === undefined) {
        delete env[key];
      } else {
        env[key] = val;
      }
    }
  }

  const mainStderr: string[] = [];
  const child = spawn(executable, args, {
    cwd: process.cwd(),
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const stderrDrain = (chunk: Buffer) => {
    const text = chunk.toString('utf8');
    for (const line of text.split(/\r?\n/)) {
      if (line.trim()) mainStderr.push(line);
    }
  };
  const stdoutDrain = () => {
    // drain stdout so pipe buffer never blocks child
  };
  child.stdout?.on('data', stdoutDrain);

  let cdp: CdpClient | null = null;
  let closed = false;

  const cleanupProcess = async () => {
    if (closed) return;
    closed = true;

    child.stdout?.off('data', stdoutDrain);
    child.stderr?.off('data', stderrDrain);

    if (cdp) {
      await cdp.close();
      cdp = null;
    }

    if (child.exitCode === null && child.signalCode === null) {
      try {
        child.kill('SIGTERM');
      } catch {
        // ignore
      }

      await new Promise<void>((resolve) => {
        if (child.exitCode !== null || child.signalCode !== null) {
          resolve();
          return;
        }
        const killTimer = setTimeout(() => {
          try {
            child.kill('SIGKILL');
          } catch {
            // ignore
          }
        }, 3_000);
        child.once('exit', () => {
          clearTimeout(killTimer);
          resolve();
        });
      });
    }

    if (internalMockUpdater) {
      await internalMockUpdater.close();
      internalMockUpdater = null;
    }

    if (ownsUserDataDir) {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    }
  };

  try {
    const port = await discoverCdpPort(child, userDataDir, mainStderr, timeoutMs);
    child.stderr?.on('data', stderrDrain);

    const wsUrl = await discoverPageWsUrl(port, timeoutMs);
    cdp = await CdpClient.connect(wsUrl, timeoutMs);

    await cdp.waitForCondition(
      `document.readyState === 'complete' && Boolean(window.gphotos) && Boolean(document.querySelector('#root > *'))`,
      timeoutMs,
      'FOTOSK renderer mount (#root > * and window.gphotos)'
    );

    if (options.viewport) {
      await cdp.setViewport(
        options.viewport.width,
        options.viewport.height,
        options.viewport.deviceScaleFactor ?? 1
      );
    }

    const attachedCdp = cdp;
    return {
      pid: child.pid ?? -1,
      cdp: attachedCdp,
      dataDir,
      userDataDir,
      appPath: resolvedAppLabel,
      updateUrl,
      consoleErrors: attachedCdp.consoleErrors,
      pageErrors: attachedCdp.pageErrors,
      mainStderr,
      assertNoUncaughtErrors(allowPatterns: RegExp[] = []) {
        const isAllowed = (msg: string) => allowPatterns.some((re) => re.test(msg));
        const unexpectedConsole = attachedCdp.consoleErrors.filter((m) => !isAllowed(m));
        const unexpectedPage = attachedCdp.pageErrors.filter((m) => !isAllowed(m));
        if (unexpectedConsole.length > 0 || unexpectedPage.length > 0) {
          throw new Error(
            [
              'Unexpected renderer/console errors detected:',
              ...unexpectedConsole.map((e) => `  [console.error] ${e}`),
              ...unexpectedPage.map((e) => `  [pageerror] ${e}`),
            ].join('\n')
          );
        }
      },
      setWindowBounds: async (bounds) => {
        await attachedCdp.setViewport(
          bounds.width,
          bounds.height,
          bounds.deviceScaleFactor ?? 1
        );
      },
      resetWindowBounds: async () => {
        await attachedCdp.clearViewport();
      },
      close: cleanupProcess,
    };
  } catch (err) {
    await cleanupProcess();
    throw err;
  }
}
