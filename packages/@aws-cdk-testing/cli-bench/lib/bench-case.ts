import * as os from 'os';
import * as path from 'path';
import { cloneDirectory } from '@aws-cdk-testing/cli-integ/lib/files';
import { Process } from '@aws-cdk-testing/cli-integ/lib/process';
import { rimraf } from '@aws-cdk-testing/cli-integ/lib/shell';
import type { XpMutex } from '@aws-cdk-testing/cli-integ/lib/xpmutex';
import { XpMutexPool } from '@aws-cdk-testing/cli-integ/lib/xpmutex';
import * as fs from 'fs-extra';
import type { PreparedCli, RunConfig } from './config';
import { appendRecord, nodeVersion, outputPaths, PROBE_PATH, profileDir, readRunConfig, RESOURCES_DIR, slug } from './config';
import { benchEnvironment } from './environment';
import type { BenchRecord } from './results';
import type { Measurements } from './rows';
import { deriveMeasurements, round } from './rows';

export interface BenchCaseOptions {
  /** Only runs with --nightly */
  readonly nightlyOnly?: boolean;
  readonly timeoutMs?: number;
}

/** Register a benchmark; its name is the `benchmark` of its records */
export function benchCase(name: string, block: () => Promise<void>, options: BenchCaseOptions = {}) {
  const skip = options.nightlyOnly && !readRunConfig().nightly;
  (skip ? test.skip : test)(name, block, options.timeoutMs);
}

export interface CdkResult {
  /** 128 + the signal number when a signal ended the CLI (137 for the OOM killer's SIGKILL) */
  readonly exitCode: number;
  readonly signal?: NodeJS.Signals;
  readonly pid: number;
  /** stdout and stderr */
  readonly output: string;
  /** What makes this benchmark differ from others on the same app */
  readonly configuration: BenchRecord['configuration'];
}

export interface CdkOptions {
  /** Extra CLI flags, recorded in the configuration */
  readonly flags?: string[];
  /** Passed as `-c key=value`, recorded in the configuration */
  readonly context?: Record<string, string>;
  /** Show notices, read from the cache prepareHome pre-filled so the CLI never fetches them */
  readonly notices?: boolean;
}

export interface Bench {
  /** Run the command for every iteration and CLI, recording the measured iterations */
  measure(command: string, run: () => Promise<CdkResult>): Promise<void>;
}

export function withBenchFixture(app: string, block: (f: BenchFixture, bench: Bench) => Promise<void>): () => Promise<void> {
  return async () => {
    const config = readRunConfig();
    const benchmark = expect.getState().currentTestName;
    if (!benchmark) {
      throw new Error('withBenchFixture must run inside a benchCase');
    }
    await withFixture(app, benchmark, config, f => block(f, createBench(f)));
  };
}

export async function withFixture<A>(app: string, benchmark: string, config: RunConfig, block: (f: BenchFixture) => Promise<A>): Promise<A> {
  const dir = await copyApp(app, config.awsCdkLibDir);
  try {
    return await block(new BenchFixture({ dir, app, benchmark, config }));
  } finally {
    rimraf(dir);
  }
}

async function copyApp(app: string, awsCdkLibDir: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), `cdk-bench-${app}-`));
  try {
    await cloneDirectory(path.join(RESOURCES_DIR, 'apps', app), dir);
    await fs.symlink(path.join(awsCdkLibDir, 'node_modules'), path.join(dir, 'node_modules'), 'dir');
  } catch (e) {
    rimraf(dir);
    throw e;
  }
  return dir;
}

/** Pre-fill the CLI's notices cache (toolkit-lib `CachedDataSource`) with an expiration it never reaches */
export async function prepareHome(homeDir: string) {
  const { notices } = await fs.readJson(path.join(RESOURCES_DIR, 'notices', 'notices.json'));
  await fs.outputJson(path.join(homeDir, 'cache', 'notices.json'), { expiration: Number.MAX_SAFE_INTEGER, notices });
}

interface Iteration {
  /** Probe files, telemetry file and the perf counters fallback */
  readonly dir: string;
  readonly cpuProfileDir?: string;
}

export interface BenchFixtureProps {
  readonly dir: string;
  readonly app: string;
  readonly benchmark: string;
  readonly config: RunConfig;
}

export class BenchFixture {
  /** The copied app */
  public readonly dir: string;
  public readonly app: string;
  public readonly benchmark: string;
  public readonly config: RunConfig;
  /** The CLI that cdk() runs; measure() switches it */
  public activeCli: PreparedCli;
  /** measure() gives every run a fresh one */
  public iteration: Iteration;

  constructor(props: BenchFixtureProps) {
    this.dir = props.dir;
    this.app = props.app;
    this.benchmark = props.benchmark;
    this.config = props.config;
    this.activeCli = props.config.clis[props.config.clis.length - 1];
    this.iteration = { dir: path.join(outputPaths(props.config.outputDir).iterations, slug(props.benchmark), 'setup') };
  }

  public async cdk(args: string[], options: CdkOptions = {}): Promise<CdkResult> {
    const flags = [...options.flags ?? [], ...options.notices ? ['--notices'] : []];
    const context = options.context ?? {};
    const { dir, cpuProfileDir } = this.iteration;
    const homeDir = outputPaths(this.config.outputDir).home;
    await fs.mkdirp(dir);

    const child = Process.spawn(process.execPath, [
      this.activeCli.cdkBin,
      ...args,
      ...flags,
      ...Object.entries(context).flatMap(([key, value]) => ['-c', `${key}=${value}`]),
      ...options.notices ? [] : ['--no-notices'],
      '--no-lookups',
      // aws-cdk-lib only writes its phase counters for slow synths otherwise
      '-c', '@aws-cdk/core.slowSynthThreshold=0',
      // 2.1022.0 to 2.1034.0 reject --telemetry-file without it; later CLIs and earlier ones ignore it
      '--unstable=telemetry', '--telemetry-file', telemetryFile(dir),
    ], {
      cwd: this.dir,
      env: benchEnvironment({ probePath: PROBE_PATH, probeDir: dir, homeDir, cpuProfileDir }),
    });

    const output = new Array<Buffer>();
    child.onStdout(chunk => output.push(chunk));
    child.onStderr(chunk => output.push(chunk));
    const { code, signal } = await new Promise<{ code: number | null; signal?: NodeJS.Signals | null }>((resolve, reject) => {
      child.onError(reject);
      child.onExit((exitCode, sig) => resolve({ code: exitCode, signal: sig }));
    });
    return {
      exitCode: code ?? 128 + os.constants.signals[signal!],
      ...(signal ? { signal } : {}),
      pid: child.pid!,
      output: Buffer.concat(output).toString('utf-8'),
      configuration: { flags, context },
    };
  }
}

export function createBench(f: BenchFixture): Bench {
  return { measure: (command, run) => measure(f, command, run) };
}

async function measure(f: BenchFixture, command: string, run: () => Promise<CdkResult>) {
  const { config } = f;
  const paths = outputPaths(config.outputDir);
  const phases = [
    ...range(config.warmupIterations).map(i => ({ name: `warmup-${i}`, iteration: undefined, profiled: false })),
    ...range(config.iterations).map(i => ({ name: `iteration-${i}`, iteration: i, profiled: false })),
    ...(config.profiledIteration ? [{ name: 'profiled', iteration: undefined, profiled: true }] : []),
  ];

  for (const phase of phases) {
    // The CLI that runs second in an iteration is a few ms slower. Alternating over the measured
    // iterations gives each CLI the first slot in half of them (with an even count), whatever the warmups
    const clis = (phase.iteration ?? 1) % 2 === 1 ? config.clis : [...config.clis].reverse();
    for (const cli of clis) {
      const dir = path.join(paths.iterations, slug(f.benchmark), slug(command), phase.name, cli.role);
      f.activeCli = cli;
      f.iteration = { dir, cpuProfileDir: phase.profiled ? profileDir(config.outputDir, f.benchmark, cli.role) : undefined };

      const { t0Ms, t1Ms, result } = await oneAtATime(async () => {
        rimraf(path.join(f.dir, 'cdk.out'));
        await fs.emptyDir(dir);
        const t0 = nowMs();
        const res = await run();
        return { t0Ms: t0, t1Ms: nowMs(), result: res };
      });

      if (phase.iteration === undefined) {
        continue;
      }

      const measurements: Measurements = result.exitCode === 0
        ? deriveMeasurements({
          t0Ms,
          t1Ms,
          cliPid: result.pid,
          probeDir: dir,
          cdkOutDir: path.join(f.dir, 'cdk.out'),
          telemetryFile: telemetryFile(dir),
          awsCdkLibVersion: config.awsCdkLibVersion,
        })
        : { wallMs: round(t1Ms - t0Ms), error: failure(result) };

      const record: BenchRecord = {
        benchmark: f.benchmark,
        app: f.app,
        command,
        iteration: phase.iteration,
        cli: { role: cli.role, version: cli.version, source: cli.source },
        awsCdkLibVersion: config.awsCdkLibVersion,
        nodeVersion: nodeVersion(),
        configuration: result.configuration,
        exitCode: result.exitCode,
        ...measurements,
      };
      await appendRecord(config.outputDir, record);
    }
  }
}

let measureMutex: XpMutex | undefined;

/** One measured command per machine; the pool starts a file watcher, so it is created on first use */
async function oneAtATime<A>(block: () => Promise<A>): Promise<A> {
  measureMutex ??= XpMutexPool.fromName('cli-bench').mutex('measure');
  const lock = await measureMutex.acquire();
  try {
    return await block();
  } finally {
    await lock.release();
  }
}

function failure(result: CdkResult): string {
  return result.signal ? `killed by ${result.signal}` : `exit code ${result.exitCode}: ${result.output.trim().slice(-1000)}`;
}

function telemetryFile(iterationDir: string) {
  return path.join(iterationDir, 'telemetry.json');
}

function nowMs() {
  return Number(process.hrtime.bigint()) / 1e6;
}

/** 1, 2, ..., n */
function range(n: number) {
  return Array.from({ length: n }, (_, i) => i + 1);
}
