import * as path from 'path';
import * as fs from 'fs-extra';
import type { BenchRecord, CliInfo, CliRole } from './results';

/** The jest config, the apps and the notices snapshot */
export const RESOURCES_DIR = path.join(__dirname, '..', 'resources');

/** Preloaded into every measured Node process */
export const PROBE_PATH = path.join(__dirname, 'probe', 'probe.js');

/** How run-bench tells the jest workers where the run config is */
export const RUN_CONFIG_ENV = 'BENCH_RUN_CONFIG';

export interface PreparedCli extends CliInfo {
  /** Absolute path to the cdk entry point; called by path, never via PATH */
  readonly cdkBin: string;
}

/** Everything run-bench prepared once, for the jest workers */
export interface RunConfig {
  /** The baseline (when given) first, then the candidate */
  readonly clis: PreparedCli[];
  readonly awsCdkLibVersion: string;
  /** InstalledAwsCdkLib.dir */
  readonly awsCdkLibDir: string;
  readonly iterations: number;
  readonly warmupIterations: number;
  readonly profiledIteration: boolean;
  readonly nightly: boolean;
  readonly outputDir: string;
}

export function outputPaths(outputDir: string) {
  const raw = path.join(outputDir, 'raw');
  return {
    results: path.join(outputDir, 'results.json'),
    summary: path.join(outputDir, 'summary.md'),
    emf: path.join(outputDir, 'emf.log'),
    profiles: path.join(outputDir, 'profiles'),
    raw,
    runConfig: path.join(raw, 'run-config.json'),
    records: path.join(raw, 'records'),
    iterations: path.join(raw, 'iterations'),
    /** HOME and CDK_HOME of every measured command, fresh per run */
    home: path.join(raw, 'home'),
  };
}

export function profileDir(outputDir: string, benchmark: string, role: CliRole) {
  return path.join(outputPaths(outputDir).profiles, slug(benchmark), role);
}

/** Each jest worker appends to its own file */
export async function appendRecord(outputDir: string, record: BenchRecord) {
  const dir = outputPaths(outputDir).records;
  await fs.mkdirp(dir);
  await fs.appendFile(path.join(dir, `${process.pid}.jsonl`), JSON.stringify(record) + '\n');
}

export function readRecords(outputDir: string): BenchRecord[] {
  const dir = outputPaths(outputDir).records;
  if (!fs.existsSync(dir)) {
    return [];
  }
  return fs.readdirSync(dir).sort().flatMap(file => fs.readFileSync(path.join(dir, file), 'utf-8')
    .split('\n')
    .filter(line => line.trim() !== '')
    .map(line => JSON.parse(line)));
}

/** jest matches the pattern against the absolute path of the compiled file */
export function benchmarkFilePattern(file: string): string {
  const js = `${file.replace(/\.(ts|js)$/, '')}.js`;
  if (js.includes('/') || js.includes(path.sep)) {
    return `^${escapeRegex(path.resolve(js))}$`;
  }
  return `(^|[\\\\/])${escapeRegex(js)}$`;
}

export function escapeRegex(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** This package's version */
export function benchVersion(): string {
  return fs.readJsonSync(path.join(__dirname, '..', 'package.json')).version;
}

/** The Node version without the 'v', as results record it */
export function nodeVersion() {
  return process.version.slice(1);
}

/** A file and directory name for a benchmark or command name */
export function slug(name: string) {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
}

export function writeRunConfig(config: RunConfig): string {
  const file = outputPaths(config.outputDir).runConfig;
  fs.outputJsonSync(file, config, { spaces: 2 });
  return file;
}

let cached: RunConfig | undefined;

export function readRunConfig(): RunConfig {
  const file = process.env[RUN_CONFIG_ENV];
  if (!file) {
    throw new Error(`$${RUN_CONFIG_ENV} is not set: run benchmarks with run-bench`);
  }
  cached ??= fs.readJsonSync(file) as RunConfig;
  return cached;
}
