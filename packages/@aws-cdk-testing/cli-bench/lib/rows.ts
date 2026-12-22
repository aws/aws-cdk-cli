import * as fs from 'fs';
import * as path from 'path';
import * as semver from 'semver';

/** The exclusive rows that add up to wall time, in report order */
export const ROW_NAMES = [
  'cliModuleLoad',
  'cliCommand',
  'appModuleLoad',
  'construction',
  'synthesis',
  'validation',
  'processOverhead',
] as const;

export type RowName = (typeof ROW_NAMES)[number];
export type RowsMs = Record<RowName, number>;

export const MEMORY_NAMES = ['cliPeakRss', 'appPeakRss', 'appPeakHeap'] as const;
export type MemoryMb = Readonly<Record<(typeof MEMORY_NAMES)[number], number>>;

export interface MeasurementInput {
  /** Monotonic ms (`process.hrtime`) just before the CLI was spawned */
  readonly t0Ms: number;
  /** Monotonic ms at the CLI child's `exit` event */
  readonly t1Ms: number;
  readonly cliPid: number;
  /** The iteration dir: `PROBE_DIR`, and where `CDK_PERF_COUNTERS_FILE` points for CLIs < 2.1122.0 */
  readonly probeDir: string;
  readonly cdkOutDir: string;
  /** The `--telemetry-file` of the iteration, source of `stacks`, `loadMs`, `initMs` (may not exist) */
  readonly telemetryFile: string;
  readonly awsCdkLibVersion: string;
}

export interface Measurements {
  readonly wallMs: number;
  readonly rowsMs?: RowsMs;
  readonly memoryMb?: MemoryMb;
  readonly counters?: { [name: string]: number | null };
  /** Why rows are missing */
  readonly error?: string;
}

/** What lib/probe/probe.js writes, one file per process */
interface ProbeRecord {
  readonly pid: number;
  readonly ppid: number;
  readonly startMs: number;
  readonly bootstrapCompleteMs: number;
  readonly exitMs: number;
  readonly spawns: Array<{ t: number; pid?: number; exitT?: number; closeT?: number }>;
  readonly requires: Array<[number, number]>;
  readonly synth: Array<{ start: number; end: number }>;
  readonly maxRssKb: number;
  readonly peakHeapBytes: number;
}

type Interval = readonly [number, number];

/** First aws-cdk-lib release with built-in validation, so with a `validateTemplates` counter */
const BUILTIN_VALIDATION_VERSION = '2.262.0';
const COUNTERS_FILE = 'performance-counters.json';

/** Where `CDK_PERF_COUNTERS_FILE` must point for CLIs < 2.1122.0, which do not point the app at cdk.out */
export function fallbackPerfCountersFile(probeDir: string) {
  return path.join(probeDir, COUNTERS_FILE);
}

class MeasurementError extends Error {
}

/**
 * Each row is a span between probe timestamps (synthesis and validation split by the `validateTemplates` counter),
 * less the `require` time inside it, which goes to the module load rows. So rows are exclusive and add up to wall time.
 * Missing data that makes rows impossible gives `error` and no rows, never a guess.
 */
export function deriveMeasurements(input: MeasurementInput): Measurements {
  const wallMs = round(input.t1Ms - input.t0Ms);
  try {
    return { wallMs, ...measure(input) };
  } catch (e) {
    if (e instanceof MeasurementError) {
      return { wallMs, error: e.message };
    }
    throw e;
  }
}

function measure(input: MeasurementInput) {
  const probes = fs.readdirSync(input.probeDir)
    .filter((f) => /^probe-\d+\.json$/.test(f))
    .map((f): ProbeRecord => JSON.parse(fs.readFileSync(path.join(input.probeDir, f), 'utf-8')));

  const cli = probes.find((p) => p.pid === input.cliPid);
  if (!cli) {
    throw new MeasurementError(`no probe file for the CLI process (pid ${input.cliPid}) in ${input.probeDir}`);
  }
  const { app, spawn } = findApp(cli, probes, input.probeDir);

  const perf = readPerfCounters(input);
  const V = numberOrNull(perf?.validateTemplates) ?? 0;

  const T0 = input.t0Ms;
  const T1 = input.t1Ms;
  const cliBoot = cli.startMs + cli.bootstrapCompleteMs;
  const cliExit = cli.exitMs;
  const appSpawn = spawn.t;
  // the app's exit event comes well before the process ends (validation engine background work)
  const appEnd = spawn.closeT ?? spawn.exitT ?? app.exitMs;
  const appBoot = app.startMs + app.bootstrapCompleteMs;
  // the outermost synth is the longest; later short ones are the cached beforeExit auto-synth
  const synth = app.synth.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
  const synthStart = synth.start;
  const synthEnd = synth.end;

  const cliReq = (a: number, b: number) => clippedSum(cli.requires, a, b);
  const appReq = (a: number, b: number) => clippedSum(app.requires, a, b);

  const cliModuleLoad = cliReq(cliBoot, appSpawn) + cliReq(appEnd, cliExit);
  const wE = appReq(appBoot, synthStart);
  const wS = appReq(synthStart, synthEnd - V);
  const wV = appReq(synthEnd - V, synthEnd);
  const wX = appReq(synthEnd, appEnd);

  const rows: RowsMs = {
    cliModuleLoad,
    cliCommand: (appSpawn - cliBoot) + (cliExit - appEnd) - cliModuleLoad,
    appModuleLoad: wE + wS + wV + wX,
    construction: (synthStart - appBoot) - wE,
    synthesis: (synthEnd - V - synthStart) - wS,
    validation: V - wV + (appEnd - synthEnd) - wX,
    processOverhead: (cliBoot - T0) + (appBoot - appSpawn) + (T1 - cliExit),
  };

  const memoryMb: MemoryMb = {
    cliPeakRss: round(cli.maxRssKb / 1024),
    appPeakRss: round(app.maxRssKb / 1024),
    appPeakHeap: round(app.peakHeapBytes / 2 ** 20),
  };

  const telemetry = readTelemetryCounters(input.telemetryFile);
  const counters = {
    constructs: numberOrNull(perf?.['count:Constructs(cnt)']),
    stackResolve: numberOrNull(perf?.['Stack.resolve(cnt)']),
    validateCalls: numberOrNull(perf?.['CloudFormationValidate.validate(cnt)']),
    ...templateCounters(input.cdkOutDir),
    stacks: numberOrNull(telemetry.SYNTH?.stacks),
    loadMs: numberOrNull(telemetry.INVOKE?.load_ms),
    initMs: numberOrNull(telemetry.INVOKE?.init_ms),
  };

  return {
    rowsMs: Object.fromEntries(ROW_NAMES.map((r) => [r, round(rows[r])])) as RowsMs,
    memoryMb,
    counters,
  };
}

/**
 * The app is the process that ran Stage.synth and descends from the CLI.
 * Shells between processes write no probe file, so a parent is matched by pid, ppid or spawn pid.
 */
function findApp(cli: ProbeRecord, probes: ProbeRecord[], probeDir: string) {
  const spawnOf = (q: ProbeRecord, p: ProbeRecord) => q.spawns.find((s) => s.pid === p.pid || s.pid === p.ppid);
  const parentOf = (p: ProbeRecord) => probes.find((q) => q.pid === p.ppid || spawnOf(q, p));

  for (const app of probes.filter((p) => p !== cli && p.synth.length > 0)) {
    let child = app;
    // bounded, so a pid cycle cannot hang the run
    for (let i = 0; i < probes.length; i++) {
      const parent = parentOf(child);
      if (!parent) {
        break;
      }
      if (parent === cli) {
        const spawn = spawnOf(cli, child);
        if (spawn) {
          return { app, spawn };
        }
        break;
      }
      child = parent;
    }
  }
  throw new MeasurementError(`no probe file for an app process (one with a Stage.synth entry, started by the CLI) in ${probeDir}`);
}

/**
 * aws-cdk-lib's counters. A file we can't read counts as missing: it also holds the validation time,
 * so with aws-cdk-lib >= 2.262.0 the iteration is a failed measurement and the benchmark goes on.
 */
function readPerfCounters(input: MeasurementInput): Record<string, unknown> | undefined {
  // CLIs >= 2.1122.0 point the app at cdk.out, older ones pass our CDK_PERF_COUNTERS_FILE through
  const file = [path.join(input.cdkOutDir, COUNTERS_FILE), fallbackPerfCountersFile(input.probeDir)].find((f) => fs.existsSync(f));
  const counters = file ? parseCounters(file) : undefined;
  if (counters) {
    return counters;
  }
  if (semver.gte(semver.coerce(input.awsCdkLibVersion)!, BUILTIN_VALIDATION_VERSION)) {
    throw new MeasurementError(`no readable ${COUNTERS_FILE} from aws-cdk-lib ${input.awsCdkLibVersion}, so the validation time is unknown`
      + ' (is -c @aws-cdk/core.slowSynthThreshold=0 passed and performance reporting on?)');
  }
  // older aws-cdk-lib has no built-in validation, so V = 0
  return undefined;
}

function parseCounters(file: string): Record<string, unknown> | undefined {
  try {
    const { counters } = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return typeof counters === 'object' && counters !== null ? counters : undefined;
  } catch {
    return undefined;
  }
}

/** The CLI under test writes this file: a shape we don't know only makes its counters null */
function readTelemetryCounters(file: string): Partial<Record<string, Record<string, unknown>>> {
  if (!fs.existsSync(file)) {
    return {};
  }
  try {
    const events: Array<{ event: { eventType: string }; counters?: Record<string, unknown> }> = JSON.parse(fs.readFileSync(file, 'utf-8'));
    return Object.fromEntries(events.map((e) => [e.event.eventType, e.counters ?? {}]));
  } catch {
    return {};
  }
}

/** A counter that isn't a number would make results.json invalid */
function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

/** Sums of template sizes, DependsOn entries and resources, nested assemblies included */
function templateCounters(cdkOutDir: string) {
  if (!fs.existsSync(cdkOutDir)) {
    throw new MeasurementError(`no cloud assembly at ${cdkOutDir}`);
  }
  let templateBytes = 0;
  let dependsOn = 0;
  let resources = 0;
  for (const file of fs.readdirSync(cdkOutDir, { recursive: true, encoding: 'utf-8' })) {
    if (!file.endsWith('.template.json')) {
      continue;
    }
    const text = fs.readFileSync(path.join(cdkOutDir, file), 'utf-8');
    templateBytes += Buffer.byteLength(text);
    for (const resource of Object.values<{ DependsOn?: string | string[] }>(JSON.parse(text).Resources ?? {})) {
      const deps = resource.DependsOn;
      dependsOn += deps === undefined ? 0 : Array.isArray(deps) ? deps.length : 1;
      resources++;
    }
  }
  return { templateBytes, dependsOn, resources };
}

/** Total length of the intervals clipped to [a, b] */
function clippedSum(intervals: readonly Interval[], a: number, b: number) {
  let sum = 0;
  for (const [start, end] of intervals) {
    sum += Math.max(0, Math.min(end, b) - Math.max(start, a));
  }
  return sum;
}

/** Every number in the results file is rounded to 0.1 */
export function round(ms: number) {
  return Math.round(ms * 10) / 10;
}
