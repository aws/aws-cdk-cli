import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import { deriveMeasurements, fallbackPerfCountersFile, ROW_NAMES } from '../lib/rows';

// Fixtures are real iterations of simple-app (aws-cdk-lib 2.277.0), recorded with lib/probe/probe.js:
// probe files, telemetry.json and run.json (T0, T1, CLI pid) in the iteration dir, plus cdk.out.
// `simple-app-npx` runs the app through `npx -c 'node app.js'`: CLI -> npx -> app, like a TypeScript app.
const FIXTURES = path.join(__dirname, 'fixtures', 'rows');
const LIB_VERSION = '2.277.0';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'rows-test-'));
});
afterEach(async () => {
  await fs.remove(tmp);
});

async function iteration(fixture: string) {
  const dir = path.join(tmp, fixture);
  await fs.copy(path.join(FIXTURES, fixture), dir);
  const run = await fs.readJson(path.join(dir, 'run.json'));
  return {
    dir,
    input: {
      t0Ms: run.t0Ms,
      t1Ms: run.t1Ms,
      cliPid: run.cliPid,
      probeDir: dir,
      cdkOutDir: path.join(dir, 'cdk.out'),
      telemetryFile: path.join(dir, 'telemetry.json'),
      awsCdkLibVersion: LIB_VERSION,
    },
  };
}

function rowSum(rows: Record<string, number>) {
  return ROW_NAMES.reduce((sum, row) => sum + rows[row], 0);
}

describe('deriveMeasurements', () => {
  test('rows add up to wall time', async () => {
    const { input } = await iteration('simple-app');

    const m = deriveMeasurements(input);

    expect(m.error).toBeUndefined();
    expect(m.wallMs).toEqual(1819.2);
    // each of the 7 rows is rounded to 0.1
    expect(Math.abs(rowSum(m.rowsMs!) - m.wallMs)).toBeLessThanOrEqual(0.35);
    for (const row of ROW_NAMES) {
      expect(m.rowsMs![row]).toBeGreaterThanOrEqual(0);
    }
    // validateTemplates is 419 ms in this run
    expect(m.rowsMs!.validation).toBeGreaterThanOrEqual(419);
    // the split itself, so a change that moves time between rows fails
    expect(m.rowsMs).toEqual({
      cliModuleLoad: 886.5,
      cliCommand: 37.7,
      appModuleLoad: 180.6,
      construction: 12.3,
      synthesis: 16.8,
      validation: 590.4,
      processOverhead: 95,
    });
  });

  test('memory and work counters', async () => {
    const { input } = await iteration('simple-app');

    const m = deriveMeasurements(input);

    expect(m.memoryMb).toEqual({ cliPeakRss: 267.6, appPeakRss: 331.3, appPeakHeap: 19.7 });
    expect(m.counters).toEqual({
      constructs: 11,
      stackResolve: 66,
      validateCalls: 1,
      templateBytes: 2394,
      dependsOn: 0,
      resources: 3,
      stacks: 1,
      loadMs: 903,
      initMs: 18,
    });
  });

  test('template counters include nested assemblies', async () => {
    const { input } = await iteration('simple-app');
    const nested = JSON.stringify({ Resources: { A: { DependsOn: 'B' }, B: {}, C: { DependsOn: ['A', 'B'] } } });
    await fs.outputFile(path.join(input.cdkOutDir, 'assembly-Stage', 'Stage-Stack.template.json'), nested);

    const m = deriveMeasurements(input);

    expect(m.counters).toMatchObject({ templateBytes: 2394 + Buffer.byteLength(nested), dependsOn: 3, resources: 6 });
  });

  test('picks the app process at the end of an npx chain', async () => {
    const { input } = await iteration('simple-app-npx');

    const m = deriveMeasurements(input);

    expect(m.error).toBeUndefined();
    // probe-12416 is the app; probe-12400 (npx, 90.1 MB) must not be taken for it
    expect(m.memoryMb).toEqual({ cliPeakRss: 266.5, appPeakRss: 334.9, appPeakHeap: 19.4 });
    expect(Math.abs(rowSum(m.rowsMs!) - m.wallMs)).toBeLessThanOrEqual(0.35);
  });

  test('follows a chain through shells that did not exec', async () => {
    const { dir, input } = await iteration('simple-app-npx');
    // pretend `sh` (pid 99999, no probe file) sat between npx and the app
    const npx = await fs.readJson(path.join(dir, 'probe-12400.json'));
    npx.spawns[0].pid = 99999;
    await fs.writeJson(path.join(dir, 'probe-12400.json'), npx);
    const app = await fs.readJson(path.join(dir, 'probe-12416.json'));
    app.ppid = 99999;
    await fs.writeJson(path.join(dir, 'probe-12416.json'), app);

    const m = deriveMeasurements(input);

    expect(m.memoryMb?.appPeakRss).toEqual(334.9);
  });

  test('fails when the app probe is missing', async () => {
    const { dir, input } = await iteration('simple-app');
    await fs.remove(path.join(dir, 'probe-12021.json'));

    const m = deriveMeasurements(input);

    expect(m.wallMs).toEqual(1819.2);
    expect(m.rowsMs).toBeUndefined();
    expect(m.error).toMatch(/app/);
  });

  test('fails when the CLI probe is missing', async () => {
    const { dir, input } = await iteration('simple-app');
    await fs.remove(path.join(dir, 'probe-11944.json'));

    const m = deriveMeasurements(input);

    expect(m.rowsMs).toBeUndefined();
    expect(m.error).toMatch(/CLI/);
  });

  describe('missing perf counters', () => {
    test('reads the fallback file in the iteration dir (CLI < 2.1122.0)', async () => {
      const { dir, input } = await iteration('simple-app');
      await fs.move(path.join(input.cdkOutDir, 'performance-counters.json'), fallbackPerfCountersFile(dir));

      const m = deriveMeasurements(input);

      expect(m.counters).toMatchObject({ constructs: 11, stackResolve: 66 });
    });

    test('aws-cdk-lib < 2.262.0 has no built-in validation: rows still add up, lib counters are null', async () => {
      const { input } = await iteration('simple-app');
      const withCounters = deriveMeasurements(input);
      await fs.remove(path.join(input.cdkOutDir, 'performance-counters.json'));

      const m = deriveMeasurements({ ...input, awsCdkLibVersion: '2.261.0' });

      expect(m.error).toBeUndefined();
      expect(Math.abs(rowSum(m.rowsMs!) - m.wallMs)).toBeLessThanOrEqual(0.35);
      // with V = 0, validateTemplates (419 ms, less the module load inside it) moves from validation to synthesis
      expect(withCounters.rowsMs!.validation - m.rowsMs!.validation).toBeGreaterThan(300);
      expect(m.counters).toMatchObject({ constructs: null, stackResolve: null, validateCalls: null, templateBytes: 2394 });
    });

    test('aws-cdk-lib >= 2.262.0 without counters is a failed measurement', async () => {
      const { input } = await iteration('simple-app');
      await fs.remove(path.join(input.cdkOutDir, 'performance-counters.json'));

      const m = deriveMeasurements(input);

      expect(m.rowsMs).toBeUndefined();
      expect(m.error).toMatch(/performance-counters\.json/);
    });
  });

  test('without a telemetry file the CLI counters are null and rows unaffected', async () => {
    const { input } = await iteration('simple-app');
    await fs.remove(input.telemetryFile);

    const m = deriveMeasurements(input);

    expect(m.rowsMs).toBeDefined();
    expect(m.counters).toMatchObject({ stacks: null, loadMs: null, initMs: null });
  });

  test('counter files in a shape we do not know make those counters null and keep the rows', async () => {
    const { input } = await iteration('simple-app');
    // events without the `event` wrapper, and a counter that is not a number
    await fs.writeJson(input.telemetryFile, [{ eventType: 'SYNTH', counters: { stacks: 1 } }]);
    const perfFile = path.join(input.cdkOutDir, 'performance-counters.json');
    const perf = await fs.readJson(perfFile);
    perf.counters['count:Constructs(cnt)'] = '11';
    await fs.writeJson(perfFile, perf);

    const m = deriveMeasurements(input);

    expect(m.error).toBeUndefined();
    expect(Math.abs(rowSum(m.rowsMs!) - m.wallMs)).toBeLessThanOrEqual(0.35);
    expect(m.counters).toMatchObject({ constructs: null, stackResolve: 66, stacks: null, loadMs: null, initMs: null });
  });
});
