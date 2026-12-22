import { GENERATED_APP, generatedContext } from '../lib/generated';
import type { BenchRecord, CliRole, ResultsFile, RunInfo } from '../lib/results';
import { SCHEMA_VERSION } from '../lib/results';
import type { RowsMs } from '../lib/rows';

/** Adds up to the default wallMs */
export const ROWS_MS: RowsMs = {
  cliModuleLoad: 600,
  cliCommand: 100,
  appModuleLoad: 350,
  construction: 100,
  synthesis: 130,
  validation: 600,
  processOverhead: 120,
};

/** A successful record of the 'synth simple app' benchmark; the candidate is a tarball, the baseline from npm */
export function benchRecord(role: CliRole, iteration: number, overrides: Partial<BenchRecord> = {}): BenchRecord {
  return {
    benchmark: 'synth simple app',
    app: 'simple-app',
    command: 'synth',
    iteration,
    cli: role === 'candidate'
      ? { role, version: '0.0.0', source: 'tarball' }
      : { role, version: '2.1148.1', source: 'npm' },
    awsCdkLibVersion: '2.277.0',
    nodeVersion: '24.19.0',
    configuration: { flags: [], context: {} },
    exitCode: 0,
    wallMs: 2000,
    rowsMs: ROWS_MS,
    memoryMb: { cliPeakRss: 245, appPeakRss: 489, appPeakHeap: 52 },
    ...overrides,
  };
}

/** A results file holding the records, with one CLI per role that appears in them */
export function resultsFile(records: BenchRecord[], runOverrides: Partial<RunInfo> = {}): ResultsFile {
  const roles = [...new Set(records.map(r => r.cli.role))];
  return {
    schemaVersion: SCHEMA_VERSION,
    run: {
      startedAt: '2026-11-24T10:00:00.000Z',
      finishedAt: '2026-11-24T10:05:00.000Z',
      benchVersion: '0.0.0',
      nodeVersion: '24.19.0',
      npmVersion: '11.6.2',
      platform: { os: 'linux', kernel: '6.1.0', arch: 'x64', cpus: 8, cpuModel: 'Xeon', totalMemoryMb: 32000 },
      awsCdkLibVersion: '2.277.0',
      clis: roles.map(role => benchRecord(role, 1).cli),
      iterations: 5,
      warmupIterations: 1,
      profiledIteration: false,
      nightly: false,
      ...runOverrides,
    },
    records,
    profiles: [],
  };
}

/**
 * A record of 'synth generated <stacks> stacks' (25 resources per stack) whose wall time and synthesis
 * grow by `msPerResource`; the other rows stay the same
 */
export function generatedRecord(role: CliRole, stacks: number, msPerResource: number, overrides: Partial<BenchRecord> = {}): BenchRecord {
  const resources = 25 * stacks;
  return benchRecord(role, 1, {
    benchmark: `synth generated ${stacks} stacks`,
    app: GENERATED_APP,
    configuration: { flags: [], context: generatedContext(stacks) },
    wallMs: 1000 + msPerResource * resources,
    rowsMs: { ...ROWS_MS, synthesis: 100 + msPerResource * resources },
    counters: { resources },
    ...overrides,
  });
}

/** Nightly results of 10, 50 and 1000 generated stacks: 500 ms per 1,000 resources on the baseline, 600 on the candidate */
export function growthResults(extra: BenchRecord[] = []): ResultsFile {
  const records = [10, 50, 1000].flatMap(stacks => [generatedRecord('baseline', stacks, 0.5), generatedRecord('candidate', stacks, 0.6)]);
  return resultsFile([...records, ...extra], { nightly: true });
}
