import * as path from 'path';
import * as fs from 'fs-extra';
import { Validator } from 'jsonschema';
import type { Measurements, RowsMs } from './rows';
import { ROW_NAMES, round } from './rows';

export const SCHEMA_VERSION = 1;

/** In report order */
export const CLI_ROLES = ['baseline', 'candidate'] as const;
export type CliRole = (typeof CLI_ROLES)[number];
export type CliSource = 'npm' | 'tarball' | 'repo';

export interface CliInfo {
  readonly role: CliRole;
  readonly version: string;
  readonly source: CliSource;
  readonly location?: string;
  readonly commit?: string;
}

// schema/results.schema.json is generated from this type (yarn projen update-schema)
/** The results.json of a run-bench run */
export interface ResultsFile {
  readonly schemaVersion: typeof SCHEMA_VERSION;
  readonly run: RunInfo;
  readonly records: BenchRecord[];
  /** Paths relative to the output dir */
  readonly profiles: Array<{ benchmark: string; role: CliRole; files: string[] }>;
}

export interface RunInfo {
  /** ISO timestamps */
  readonly startedAt: string;
  readonly finishedAt: string;
  /** The version of the cli-bench package that ran */
  readonly benchVersion: string;
  /** process.version without 'v' */
  readonly nodeVersion: string;
  /** The npm on the PATH of the measured commands */
  readonly npmVersion: string;
  readonly platform: {
    os: string;
    /** os.release() */
    kernel: string;
    arch: string;
    /** @TJS-type integer */
    cpus: number;
    cpuModel: string;
    totalMemoryMb: number;
    /** CODEBUILD_BUILD_IMAGE, when the run is on CodeBuild */
    codebuildImage?: string;
  };
  /** Resolved, never 'latest' */
  readonly awsCdkLibVersion: string;
  /** Why awsCdkLibVersion is older than the requested version */
  readonly awsCdkLibNote?: string;
  /**
   * The candidate always, the baseline when given
   * @minItems 1
   */
  readonly clis: CliInfo[];
  /**
   * @TJS-type integer
   * @minimum 1
   */
  readonly iterations: number;
  /**
   * @TJS-type integer
   * @minimum 0
   */
  readonly warmupIterations: number;
  readonly profiledIteration: boolean;
  readonly nightly: boolean;
}

export interface BenchRecord extends Measurements {
  readonly benchmark: string;
  readonly app: string;
  readonly command: string;
  /**
   * 1-based, measured iterations only
   * @TJS-type integer
   * @minimum 1
   */
  readonly iteration: number;
  readonly cli: Pick<CliInfo, 'role' | 'version' | 'source'>;
  readonly awsCdkLibVersion: string;
  readonly nodeVersion: string;
  // context is an index signature, not a Record, so the generated schema types its values
  /** Benchmark-specific extras only */
  readonly configuration: { flags: string[]; context: { [name: string]: string } };
  /** @TJS-type integer */
  readonly exitCode: number;
}

/** The durations reporters show: wall time, CLI time, then each row */
export const DURATION_NAMES = ['wall', 'cliTime', ...ROW_NAMES] as const;
export type DurationName = typeof DURATION_NAMES[number];

export type MeasuredRecord = BenchRecord & { readonly rowsMs: RowsMs };

/** Reporters use only measured records */
export function isMeasured(record: BenchRecord): record is MeasuredRecord {
  return record.exitCode === 0 && record.rowsMs !== undefined;
}

export function durationsMs(record: MeasuredRecord): Record<DurationName, number> {
  const rows = record.rowsMs;
  return { wall: record.wallMs, cliTime: round(rows.cliModuleLoad + rows.cliCommand), ...rows };
}

/** Groups in the order they first appear */
export function groupByCommand(records: BenchRecord[]): Array<{ benchmark: string; command: string; records: BenchRecord[] }> {
  const groups = new Map<string, { benchmark: string; command: string; records: BenchRecord[] }>();
  for (const record of records) {
    const key = JSON.stringify([record.benchmark, record.command]);
    if (!groups.has(key)) {
      groups.set(key, { benchmark: record.benchmark, command: record.command, records: [] });
    }
    groups.get(key)!.records.push(record);
  }
  return [...groups.values()];
}

const SCHEMA = fs.readJsonSync(path.join(__dirname, '..', 'schema', 'results.schema.json'));

export function validateResults(value: unknown): string[] {
  return new Validator().validate(value, SCHEMA).errors.map(e => e.stack);
}

export function writeResults(file: string, results: ResultsFile) {
  assertValid(file, results);
  fs.writeJsonSync(file, results, { spaces: 2 });
}

/** A results file, checked against the schema */
export function readResults(file: string): ResultsFile {
  const value: unknown = fs.readJsonSync(file);
  assertValid(file, value);
  return value;
}

function assertValid(file: string, value: unknown): asserts value is ResultsFile {
  const errors = validateResults(value);
  if (errors.length > 0) {
    throw new Error(`${file} is not a valid results file:\n${errors.join('\n')}`);
  }
}
