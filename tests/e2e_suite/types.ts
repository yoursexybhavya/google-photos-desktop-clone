export type SectionId =
  | 'photos'
  | 'explore'
  | 'places'
  | 'people'
  | 'albums'
  | 'utilities'
  | 'drives'
  | 'search'
  | 'lightbox'
  | 'diagnostics'
  | 'auto-updater';

export interface TestContext {
  readonly workDir: string;
  readonly sampleMediaDir: string;
  readonly log: (msg: string) => void;
  readonly appPath?: string;
}

export interface TestCase {
  id: string;
  tier: 1 | 2 | 3 | 4;
  section: SectionId | 'cross-feature' | 'real-world';
  name: string;
  requiresLiveSnapshot?: boolean;
  timeoutMs?: number;
  run: (ctx: TestContext) => Promise<void>;
}

export interface TestSuite {
  id: string;
  tier: 1 | 2 | 3 | 4;
  cases: TestCase[];
}

export type TestStatus = 'passed' | 'failed' | 'skipped';

export interface TestResult {
  id: string;
  tier: 1 | 2 | 3 | 4;
  section: SectionId | 'cross-feature' | 'real-world';
  name: string;
  status: TestStatus;
  durationMs: number;
  error?: string;
  skipReason?: string;
  logs?: string[];
}

export interface RunnerReport {
  startedAt: string;
  finishedAt: string;
  durationMs: number;
  mode: 'synthetic' | 'live' | 'all';
  appPath: string;
  total: number;
  passed: number;
  failed: number;
  skipped: number;
  readonlyGuardPassed: boolean;
  readonlyGuardError?: string;
  results: TestResult[];
}
