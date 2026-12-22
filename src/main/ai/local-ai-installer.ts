import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import type {
  OfflineAiInstallProgress,
  OfflineAiModelPreset,
  OfflineAiStatus,
} from '../../shared/platform-bridge';

const execFileAsync = promisify(execFile);

const SAFE_MODEL_RE = /^[a-zA-Z0-9._:-]+$/;
const OLLAMA_DARWIN_ZIP_URL = 'https://ollama.com/download/Ollama-darwin.zip';

export const OFFLINE_AI_CATALOG: Array<Omit<OfflineAiModelPreset, 'installed' | 'recommended'>> = [
  {
    id: 'qwen2.5:1.5b',
    label: 'Fast & Compact',
    summary: 'Quick, private photo Q&A on 8 GB Macs with minimal storage.',
    downloadLabel: '~1.0 GB',
    minRamGb: 8,
  },
  {
    id: 'qwen2.5:3b',
    label: 'Everyday Balanced',
    summary: 'Best accuracy-to-speed balance for everyday photo & document questions.',
    downloadLabel: '~1.9 GB',
    minRamGb: 12,
  },
  {
    id: 'qwen2.5vl:3b',
    label: 'Smart Vision + Text',
    summary: 'Understands scene details as well as captions, places, and receipts.',
    downloadLabel: '~3.2 GB',
    minRamGb: 16,
  },
];

export function resolveOllamaBinary(appSupportDir?: string): string | null {
  const candidates = [
    ...(appSupportDir
      ? [
          path.join(appSupportDir, 'runtime', 'ollama', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
          path.join(appSupportDir, 'runtime', 'ollama', 'ollama'),
        ]
      : []),
    '/Applications/Ollama.app/Contents/Resources/ollama',
    path.join(os.homedir(), 'Applications', 'Ollama.app', 'Contents', 'Resources', 'ollama'),
    '/opt/homebrew/bin/ollama',
    '/usr/local/bin/ollama',
    path.join(os.homedir(), '.local', 'bin', 'ollama'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p) && fs.statSync(p).isFile()) return p;
    } catch {
      // ignore stat failures
    }
  }
  return null;
}

function getHardwareProfile(appSupportDir: string): {
  totalRamGb: number;
  isAppleSilicon: boolean;
  freeDiskGb: number;
  cpuLabel: string;
} {
  const totalRamGb = Math.max(1, Math.round(os.totalmem() / 1024 ** 3));
  const isAppleSilicon = process.arch === 'arm64';
  const cpuLabel = (os.cpus()[0]?.model ?? process.arch).replace(/\s+/g, ' ').trim();
  let freeDiskGb = 0;
  try {
    const statDir = fs.existsSync(appSupportDir) ? appSupportDir : os.homedir();
    const st = fs.statfsSync(statDir);
    freeDiskGb = Number(((Number(st.bavail) * Number(st.bsize)) / 1024 ** 3).toFixed(1));
  } catch {
    freeDiskGb = 0;
  }
  return { totalRamGb, isAppleSilicon, freeDiskGb, cpuLabel };
}

export function pickRecommendedOfflineModelId(totalRamGb: number, freeDiskGb: number): string {
  if (totalRamGb >= 12 && (freeDiskGb === 0 || freeDiskGb >= 4)) {
    return 'qwen2.5:3b';
  }
  return 'qwen2.5:1.5b';
}

export async function getOfflineAiStatus(appSupportDir: string): Promise<OfflineAiStatus> {
  const hw = getHardwareProfile(appSupportDir);
  const recommendedModelId = pickRecommendedOfflineModelId(hw.totalRamGb, hw.freeDiskGb);
  const binaryPath = resolveOllamaBinary(appSupportDir);
  let daemonRunning = false;
  let installedModels: string[] = [];

  try {
    const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(500) });
    if (resp.ok) {
      daemonRunning = true;
      const data = (await resp.json()) as { models?: Array<{ name: string }> };
      installedModels = (data.models ?? []).map((m) => m.name);
    }
  } catch {
    // Daemon offline — check CLI if binary is present
    if (binaryPath) {
      try {
        const { stdout } = await execFileAsync(binaryPath, ['list'], { timeout: 900 });
        installedModels = stdout
          .split('\n')
          .slice(1)
          .map((l) => l.split(/\s+/)[0])
          .filter(Boolean);
      } catch {
        // Ignore CLI probe error when offline
      }
    }
  }

  const models: OfflineAiModelPreset[] = OFFLINE_AI_CATALOG.map((m) => ({
    ...m,
    recommended: m.id === recommendedModelId,
    installed: installedModels.some((inst) => inst === m.id || inst.startsWith(`${m.id}:`)),
  }));

  return {
    platform: process.platform,
    totalRamGb: hw.totalRamGb,
    isAppleSilicon: hw.isAppleSilicon,
    freeDiskGb: hw.freeDiskGb,
    cpuLabel: hw.cpuLabel,
    engineInstalled: Boolean(binaryPath) || daemonRunning,
    daemonRunning,
    binaryPath,
    recommendedModelId,
    installedModels,
    models,
  };
}

let activeInstallPromise: Promise<{ ok: boolean; model: string; error?: string }> | null = null;

async function ensureOllamaDaemonRunning(
  appSupportDir: string,
  binaryPath: string
): Promise<boolean> {
  try {
    const check = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(400) });
    if (check.ok) return true;
  } catch {
    // Needs start
  }

  const runtimeDir = path.join(appSupportDir, 'runtime');
  fs.mkdirSync(runtimeDir, { recursive: true });
  const logFd = fs.openSync(path.join(runtimeDir, 'ollama-serve.log'), 'a');
  const child = spawn(binaryPath, ['serve'], {
    detached: true,
    stdio: ['ignore', logFd, logFd],
    env: {
      ...process.env,
      OLLAMA_HOST: '127.0.0.1:11434',
      PATH: `${path.dirname(binaryPath)}:/opt/homebrew/bin:/usr/local/bin:${process.env.PATH ?? ''}`,
    },
  });
  child.unref();
  fs.closeSync(logFd);

  const deadline = Date.now() + 18_000;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 400));
    try {
      const resp = await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(500) });
      if (resp.ok) return true;
    } catch {
      // Wait for socket bind
    }
  }
  return false;
}

export async function installOfflineAiModel(
  appSupportDir: string,
  modelId: string,
  onProgress: (p: OfflineAiInstallProgress) => void
): Promise<{ ok: boolean; model: string; error?: string }> {
  const chosenModel = modelId.trim() || 'qwen2.5:1.5b';
  if (!SAFE_MODEL_RE.test(chosenModel)) {
    return { ok: false, model: chosenModel, error: 'Invalid model identifier.' };
  }
  if (activeInstallPromise) {
    return activeInstallPromise;
  }

  activeInstallPromise = (async () => {
    try {
      onProgress({
        stage: 'checking',
        percent: 4,
        model: chosenModel,
        message: 'Checking Private AI runtime on this Mac…',
      });

      let binaryPath = resolveOllamaBinary(appSupportDir);

      // Install official Ollama macOS runtime cleanly into appSupportDir/runtime/ollama if missing
      if (!binaryPath) {
        if (process.platform !== 'darwin') {
          const msg = 'Automatic runtime download is currently supported on macOS only.';
          onProgress({ stage: 'error', percent: 0, model: chosenModel, message: msg });
          return { ok: false, model: chosenModel, error: msg };
        }
        const runtimeRoot = path.join(appSupportDir, 'runtime');
        const extractDir = path.join(runtimeRoot, 'ollama');
        const zipPath = path.join(runtimeRoot, 'Ollama-darwin.zip.part');
        fs.mkdirSync(extractDir, { recursive: true });

        onProgress({
          stage: 'downloading-engine',
          percent: 8,
          model: chosenModel,
          message: 'Downloading Ollama local AI engine for macOS…',
        });

        const resp = await fetch(OLLAMA_DARWIN_ZIP_URL, { signal: AbortSignal.timeout(300_000) });
        if (!resp.ok || !resp.body) {
          throw new Error(`Could not download Ollama runtime (HTTP ${resp.status}).`);
        }

        const totalBytes = Number(resp.headers.get('content-length') ?? 0);
        let received = 0;
        const out = fs.createWriteStream(zipPath);
        const reader = resp.body.getReader();
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            out.write(Buffer.from(value));
            received += value.byteLength;
            const dlPct = totalBytes > 0 ? Math.min(24, 8 + Math.round((received / totalBytes) * 16)) : 16;
            const mb = (received / 1_048_576).toFixed(0);
            const totalMb = totalBytes > 0 ? ` / ${(totalBytes / 1_048_576).toFixed(0)} MB` : ' MB';
            onProgress({
              stage: 'downloading-engine',
              percent: dlPct,
              model: chosenModel,
              message: `Downloading local AI engine (${mb}${totalMb})…`,
            });
          }
        }
        await new Promise<void>((resolve, reject) => {
          out.on('finish', () => resolve());
          out.on('error', reject);
          out.end();
        });

        onProgress({
          stage: 'starting-engine',
          percent: 26,
          model: chosenModel,
          message: 'Unpacking local AI engine…',
        });

        await execFileAsync('ditto', ['-x', '-k', zipPath, extractDir], { timeout: 120_000 });
        try {
          fs.unlinkSync(zipPath);
        } catch {
          // Ignore cleanup failure
        }

        binaryPath = resolveOllamaBinary(appSupportDir);
        if (!binaryPath) {
          throw new Error('Local AI engine unpacked, but Ollama binary was not found.');
        }
        try {
          fs.chmodSync(binaryPath, 0o755);
        } catch {
          // Already executable
        }
      }

      onProgress({
        stage: 'starting-engine',
        percent: 28,
        model: chosenModel,
        message: 'Starting Private AI engine…',
      });

      const running = await ensureOllamaDaemonRunning(appSupportDir, binaryPath);
      if (!running) {
        throw new Error('Could not start local Ollama daemon on port 11434.');
      }

      onProgress({
        stage: 'pulling-model',
        percent: 32,
        model: chosenModel,
        message: `Downloading offline model ${chosenModel}…`,
      });

      const pullResp = await fetch('http://127.0.0.1:11434/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: chosenModel, stream: true }),
      });
      if (!pullResp.ok || !pullResp.body) {
        throw new Error(`Model download failed (HTTP ${pullResp.status}).`);
      }

      const decoder = new TextDecoder();
      let buffer = '';
      const reader = pullResp.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const raw of lines) {
          const trimmed = raw.trim();
          if (!trimmed) continue;
          try {
            const ev = JSON.parse(trimmed) as {
              status?: string;
              completed?: number;
              total?: number;
              error?: string;
            };
            if (ev.error) {
              throw new Error(ev.error);
            }
            let pct = 35;
            let detail = ev.status ?? `Downloading ${chosenModel}`;
            if (typeof ev.completed === 'number' && typeof ev.total === 'number' && ev.total > 0) {
              const frac = Math.min(1, ev.completed / ev.total);
              pct = Math.min(98, 32 + Math.round(frac * 66));
              const doneGb = (ev.completed / 1024 ** 3).toFixed(2);
              const totGb = (ev.total / 1024 ** 3).toFixed(2);
              detail = `Downloading ${chosenModel} (${doneGb} / ${totGb} GB)`;
            }
            onProgress({
              stage: 'pulling-model',
              percent: pct,
              model: chosenModel,
              message: detail,
            });
          } catch (parseErr) {
            if (parseErr instanceof Error && !/JSON/.test(parseErr.message)) {
              throw parseErr;
            }
          }
        }
      }

      onProgress({
        stage: 'ready',
        percent: 100,
        model: chosenModel,
        message: `${chosenModel} is ready for private offline photo questions.`,
      });
      return { ok: true, model: chosenModel };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      onProgress({
        stage: 'error',
        percent: 0,
        model: chosenModel,
        message: msg,
      });
      return { ok: false, model: chosenModel, error: msg };
    } finally {
      activeInstallPromise = null;
    }
  })();

  return activeInstallPromise;
}
