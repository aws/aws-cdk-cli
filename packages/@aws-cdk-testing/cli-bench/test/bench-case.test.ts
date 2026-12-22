import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import type { CdkResult } from '../lib/bench-case';
import { BenchFixture, createBench, prepareHome } from '../lib/bench-case';
import type { RunConfig } from '../lib/config';
import { outputPaths, readRecords as readRunRecords } from '../lib/config';
import type { CliRole } from '../lib/results';

let tmp: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'bench-case-test-'));
  await fs.mkdir(path.join(tmp, 'app'));
});
afterEach(async () => {
  await fs.remove(tmp);
});

const fakeCdk = () => path.join(tmp, 'fake-cdk.js');
const candidateOnly = () => [{ role: 'candidate' as const, version: '0.0.0', source: 'tarball' as const, cdkBin: fakeCdk() }];

function fixture(overrides: Partial<RunConfig> = {}) {
  const config: RunConfig = {
    clis: [
      { role: 'baseline', version: '2.1148.1', source: 'npm', cdkBin: fakeCdk() },
      ...candidateOnly(),
    ],
    awsCdkLibVersion: '2.277.0',
    awsCdkLibDir: tmp,
    iterations: 2,
    warmupIterations: 1,
    profiledIteration: false,
    nightly: false,
    outputDir: path.join(tmp, 'out'),
    ...overrides,
  };
  return new BenchFixture({ dir: path.join(tmp, 'app'), app: 'simple-app', benchmark: 'synth simple-app', config });
}

const readRecords = (f: BenchFixture) => readRunRecords(f.config.outputDir);

const SUCCESS: CdkResult = { exitCode: 0, pid: -1, output: '', configuration: { flags: [], context: {} } };
const FAILURE = (output: string): CdkResult => ({ exitCode: 1, pid: -1, output, configuration: { flags: [], context: {} } });

/** A CLI that writes how it was called into the app dir */
async function recordingCdk() {
  await fs.writeFile(fakeCdk(), `
    const fs = require('fs');
    const path = require('path');
    const cache = path.join(process.env.CDK_HOME, 'cache', 'notices.json');
    fs.writeFileSync('invocation.json', JSON.stringify({
      argv: process.argv.slice(2),
      env: process.env,
      noticesCache: fs.existsSync(cache) ? JSON.parse(fs.readFileSync(cache, 'utf-8')) : undefined,
    }));`);
}

test('measure interleaves baseline and candidate, alternating which runs first, and records only the measured iterations', async () => {
  const f = fixture({ profiledIteration: true });
  const runs = new Array<CliRole>();

  await createBench(f).measure('synth', async () => {
    runs.push(f.activeCli.role);
    return SUCCESS;
  });

  // 1 warmup, 2 measured, 1 profiled: the order alternates over the measured iterations,
  // so each CLI runs first in half of them whatever the warmup count
  expect(runs).toEqual([
    'baseline', 'candidate',
    'baseline', 'candidate',
    'candidate', 'baseline',
    'baseline', 'candidate',
  ]);
  expect(readRecords(f).map(r => [r.cli.role, r.iteration, r.command])).toEqual([
    ['baseline', 1, 'synth'],
    ['candidate', 1, 'synth'],
    ['candidate', 2, 'synth'],
    ['baseline', 2, 'synth'],
  ]);
});

test('without a baseline, only the candidate runs', async () => {
  const f = fixture({ clis: candidateOnly() });
  const runs = new Array<CliRole>();

  await createBench(f).measure('synth', async () => {
    runs.push(f.activeCli.role);
    return SUCCESS;
  });

  expect(runs).toEqual(['candidate', 'candidate', 'candidate']);
});

test('a failed command is a record with its exit code, not a failed benchmark', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0 });

  await createBench(f).measure('synth', async () => FAILURE('Error: boom'));

  expect(readRecords(f)).toEqual([
    expect.objectContaining({ exitCode: 1, error: expect.stringContaining('Error: boom') }),
    expect.objectContaining({ exitCode: 1 }),
  ]);
  expect(readRecords(f)[0].rowsMs).toBeUndefined();
});

test('a CLI killed by a signal is a record with the shell exit code and the signal', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0, iterations: 1 });
  await fs.writeFile(fakeCdk(), 'process.kill(process.pid, \'SIGKILL\');');

  await createBench(f).measure('synth', () => f.cdk(['synth']));

  const [record] = readRecords(f);
  expect(record).toMatchObject({ exitCode: 137, error: 'killed by SIGKILL' });
});

test('cdk runs the active CLI by path with the fixed flags, in the clean environment of the iteration', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0, iterations: 1 });
  await recordingCdk();

  await createBench(f).measure('synth', () => f.cdk(['synth'], { flags: ['--no-validation'] }));

  const invocation = await fs.readJson(path.join(f.dir, 'invocation.json'));
  expect(invocation.argv).toEqual([
    'synth', '--no-validation',
    '--no-notices', '--no-lookups', '-c', '@aws-cdk/core.slowSynthThreshold=0',
    '--unstable=telemetry', '--telemetry-file', path.join(invocation.env.PROBE_DIR, 'telemetry.json'),
  ]);
  expect(invocation.env).not.toHaveProperty('NODE_ENV');
  expect(invocation.env.CDK_HOME).toEqual(outputPaths(f.config.outputDir).home);

  const [record] = readRecords(f);
  expect(record).toMatchObject({ exitCode: 0, configuration: { flags: ['--no-validation'], context: {} } });
  // The probe found the CLI process; this fake CLI starts no app
  expect(record.error).toMatch(/no probe file for an app process/);
});

test('the probe follows the CLI into the app it spawns and times its module load and synth', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0, iterations: 1 });
  await fs.writeFile(fakeCdk(), `
    const { spawn } = require('child_process');
    spawn(process.execPath, ['app.js'], { stdio: 'inherit' }).on('close', code => { process.exitCode = code; });`);
  await fs.writeFile(path.join(f.dir, 'app.js'), `
    const { Stage } = require('./stage');
    new Stage().synth();`);
  // The probe hooks synth() of the first module that exports a Stage class, as aws-cdk-lib does
  await fs.writeFile(path.join(f.dir, 'stage.js'), `
    const fs = require('fs');
    const spin = ms => { const end = process.hrtime.bigint() + BigInt(ms * 1e6); while (process.hrtime.bigint() < end); };
    spin(10);
    class Stage {
      synth() {
        spin(20);
        fs.mkdirSync('cdk.out');
        fs.writeFileSync('cdk.out/Stack.template.json', JSON.stringify({ Resources: { Topic: {} } }));
        // the last 5 ms of the synth were validation
        fs.writeFileSync('cdk.out/performance-counters.json', JSON.stringify({ counters: { validateTemplates: 5 } }));
      }
    }
    module.exports = { Stage };`);

  await createBench(f).measure('synth', () => f.cdk(['synth']));

  const [record] = readRecords(f);
  expect(record).toMatchObject({ exitCode: 0, counters: { resources: 1 } });
  expect(record.error).toBeUndefined();
  const rows = record.rowsMs!;
  expect(Math.abs(Object.values(rows).reduce((a, b) => a + b, 0) - record.wallMs)).toBeLessThanOrEqual(0.35);
  expect(rows.appModuleLoad).toBeGreaterThanOrEqual(10);
  expect(rows.synthesis).toBeGreaterThanOrEqual(15);
  expect(rows.validation).toBeGreaterThanOrEqual(5);
});

test('context goes to the CLI as -c and is recorded with the flags as the configuration', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0, iterations: 1 });
  await recordingCdk();

  await createBench(f).measure('synth', () => f.cdk(['synth'], { flags: ['--no-validation'], context: { stacks: '10', pattern: 'regions' } }));

  const invocation = await fs.readJson(path.join(f.dir, 'invocation.json'));
  expect(invocation.argv.slice(0, 6)).toEqual(['synth', '--no-validation', '-c', 'stacks=10', '-c', 'pattern=regions']);
  const [record] = readRecords(f);
  expect(record.configuration).toEqual({ flags: ['--no-validation'], context: { stacks: '10', pattern: 'regions' } });
});

test('with notices on, the CLI reads notices from the cache prepareHome pre-filled, which does not expire', async () => {
  const f = fixture({ clis: candidateOnly(), warmupIterations: 0, iterations: 1 });
  await recordingCdk();
  await prepareHome(outputPaths(f.config.outputDir).home);

  await createBench(f).measure('synth', () => f.cdk(['synth'], { notices: true }));

  const invocation = await fs.readJson(path.join(f.dir, 'invocation.json'));
  expect(invocation.argv).toContain('--notices');
  expect(invocation.argv).not.toContain('--no-notices');
  const snapshot = await fs.readJson(path.join(__dirname, '..', 'resources', 'notices', 'notices.json'));
  expect(invocation.noticesCache.notices).toEqual(snapshot.notices);
  expect(invocation.noticesCache.expiration).toBeGreaterThan(Date.now() + 365 * 24 * 60 * 60 * 1000);
  const [record] = readRecords(f);
  expect(record.configuration).toEqual({ flags: ['--notices'], context: {} });
});
