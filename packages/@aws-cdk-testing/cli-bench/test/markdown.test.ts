import { benchRecord, generatedRecord, growthResults, resultsFile } from './results-fixture';
import { renderSummary } from '../lib/report/markdown';
import type { BenchRecord, CliRole, ResultsFile } from '../lib/results';

/** cliTime is 700, 710, 720, 730, 740 ms for iterations 1-5 (median 720, spread 4.4%); the candidate is 5% slower everywhere */
function rec(role: CliRole, iteration: number, overrides: Partial<BenchRecord> = {}): BenchRecord {
  const scale = role === 'candidate' ? 1.05 : 1;
  return benchRecord(role, iteration, {
    wallMs: 2000 * scale,
    rowsMs: {
      cliModuleLoad: 600 * scale,
      cliCommand: (100 + 10 * (iteration - 1)) * scale,
      appModuleLoad: 350 * scale,
      construction: 100 * scale,
      synthesis: 130 * scale,
      validation: 600 * scale,
      processOverhead: 100 * scale,
    },
    ...overrides,
  });
}

function results(roles: CliRole[], extra: BenchRecord[] = []) {
  return resultsFile([...roles.flatMap(role => [1, 2, 3, 4, 5].map(i => rec(role, i))), ...extra]);
}

test('the summary leads with CLI time, base vs head', () => {
  const summary = renderSummary(results(['baseline', 'candidate']));

  expect(summary).toContain('| benchmark | command | base | head | delta | n |');
  expect(summary).toContain('| `synth simple app` | `synth` | 720ms ± 4% | 756ms ± 4% | +5.0% | 5 |');
  expect(summary.indexOf('720ms')).toBeLessThan(summary.indexOf('| wall |'));
});

test('wall time and every row follow the headline', () => {
  const summary = renderSummary(results(['baseline', 'candidate']));

  expect(summary).toContain('| wall | 2.0s ± 0% | 2.1s ± 0% | +5.0% | 5 |');
  expect(summary).toContain('| cliModuleLoad | 600ms ± 0% | 630ms ± 0% | +5.0% | 5 |');
  expect(summary).toContain('| processOverhead | 100ms ± 0% | 105ms ± 0% | +5.0% | 5 |');
});

test('memory follows the rows, base vs head', () => {
  const summary = renderSummary(resultsFile([
    ...[1, 2, 3].map(i => rec('baseline', i)),
    ...[1, 2, 3].map(i => rec('candidate', i, { memoryMb: { cliPeakRss: 245, appPeakRss: 538, appPeakHeap: 52 } })),
  ]));

  expect(summary).toContain('| cliPeakRss | 245MB ± 0% | 245MB ± 0% | +0.0% | 3 |');
  expect(summary).toContain('| appPeakRss | 489MB ± 0% | 538MB ± 0% | +10.0% | 3 |');
  expect(summary.indexOf('| processOverhead |')).toBeLessThan(summary.indexOf('| appPeakHeap | 52MB ± 0% | 52MB ± 0% | +0.0% | 3 |'));
});

test('failed iterations are left out of the statistics and listed', () => {
  const failed = rec('candidate', 6, { exitCode: 1, rowsMs: undefined, error: 'synth failed | exit 1\nstack trace' });

  const summary = renderSummary(results(['baseline', 'candidate'], [failed]));

  expect(summary).toContain('| `synth simple app` | `synth` | 720ms ± 4% | 756ms ± 4% | +5.0% | 5 |');
  expect(summary).toContain('### Failed iterations (1)');
  expect(summary).toContain('| `synth simple app` | `synth` | head | 1 | 1 | `synth failed ¦ exit 1 stack trace` |');
});

test('failed iterations show one row per benchmark, command and CLI, with the end of the first error', () => {
  const error = (i: number) => `exit code 1: ${'x'.repeat(1000)} error ${i}`;
  const failed = [1, 2, 3].map(i => rec('candidate', i, { exitCode: i === 3 ? 137 : 1, rowsMs: undefined, error: error(i) }));

  const summary = renderSummary(results(['baseline'], failed));

  expect(summary).toContain('### Failed iterations (3)');
  expect(summary).toContain(`| \`synth simple app\` | \`synth\` | head | 3 | 1, 137 | \`…${error(1).slice(-300)}\` |`);
  expect(summary).not.toContain('error 2');
});

test('a PR suite where every iteration fails is shown in full, one row per benchmark and CLI', () => {
  const failed = ['baseline', 'candidate'].flatMap(role => [1, 2, 3, 4, 5, 6, 7].flatMap(b => Array.from({ length: 20 }, (_, i) =>
    rec(role as CliRole, i + 1, { benchmark: `synth benchmark ${b}`, exitCode: 1, rowsMs: undefined, error: `exit code 1: ${'x'.repeat(1000)}` }))));

  const summary = renderSummary(resultsFile(failed));

  expect(summary).not.toContain('_Cut at');
  expect(summary).toContain('| `synth benchmark 7` | `synth` | base | 20 | 1 |');
});

test('a summary too long for a PR comment is cut at a line and says so', () => {
  const failed = Array.from({ length: 1000 }, (_, i) =>
    rec('candidate', 1, { benchmark: `synth benchmark ${i}`, exitCode: 1, rowsMs: undefined, error: 'x'.repeat(300) }));

  const summary = renderSummary(resultsFile(failed));

  expect(summary.length).toBeLessThanOrEqual(60_000);
  expect(summary).toMatch(/\|\n\n_Cut at 60,000 characters to fit a PR comment; results\.json has every record\._\n$/);
});

test('a side with no successful iteration shows no value and no delta', () => {
  const run = results(['baseline', 'candidate']);
  const failed = rec('candidate', 1, { exitCode: 1, rowsMs: undefined });

  const summary = renderSummary({ ...run, records: [...run.records.filter(r => r.cli.role === 'baseline'), failed] });

  expect(summary).toContain('| `synth simple app` | `synth` | 720ms ± 4% | - | - | 5 / 0 |');
});

test('a median of 0 has no spread, and a base median of 0 no delta', () => {
  const run = results(['baseline', 'candidate']);
  const records = run.records.map(r => ({ ...r, rowsMs: { ...r.rowsMs!, appModuleLoad: r.cli.role === 'baseline' ? 0 : 5 } }));

  const summary = renderSummary({ ...run, records });

  expect(summary).toContain('| appModuleLoad | 0ms ± - | 5ms ± 0% | - | 5 |');
  expect(summary).not.toMatch(/NaN|Infinity/);
});

test('with one CLI there is a single value column', () => {
  const summary = renderSummary(results(['candidate']));

  expect(summary).toContain('| benchmark | command | time | n |');
  expect(summary).toContain('| `synth simple app` | `synth` | 756ms ± 4% | 5 |');
  expect(summary).not.toContain('delta');
});

test('nightly: growth in ms per 1,000 resources across the generated default-pattern sizes', () => {
  const summary = renderSummary(growthResults([
    // other patterns, configurations and apps are not sizes of the default generated app
    generatedRecord('candidate', 1000, 10, { benchmark: 'synth generated 1000 stacks (regions)', configuration: { flags: [], context: { stacks: '1000', pattern: 'regions' } } }),
    generatedRecord('candidate', 1000, 10, { benchmark: 'synth generated 1000 stacks (flag)', configuration: { flags: ['--strict'], context: { stacks: '1000' } } }),
    generatedRecord('baseline', 40, 10, { benchmark: 'synth other', app: 'other-app' }),
  ]));

  expect(summary).toContain('### Growth: `synth`');
  expect(summary).toContain('| wall | 500ms | 600ms | +100ms |');
  expect(summary).toContain('| synthesis | 500ms | 600ms | +100ms |');
  expect(summary).toContain('| cliTime | 0ms | 0ms | +0ms |');
});

test('growth leaves failed iterations out, and so the sizes a CLI failed to measure', () => {
  const summary = renderSummary(resultsFile([
    ...[10, 50].flatMap(stacks => [generatedRecord('baseline', stacks, 0.5), generatedRecord('candidate', stacks, 0.5)]),
    generatedRecord('candidate', 50, 10, { iteration: 2, exitCode: 1, rowsMs: undefined }),
    // superlinear cost at 1000 stacks, which the candidate failed to measure
    generatedRecord('baseline', 1000, 0.6),
    generatedRecord('candidate', 1000, 0.6, { exitCode: 1, rowsMs: undefined }),
  ], { nightly: true }));

  expect(summary).toContain('across `synth generated 10 stacks`, `synth generated 50 stacks`.');
  expect(summary).toContain('| wall | 500ms | 500ms | +0ms |');
});

test('the header names each CLI with its source and build commit', () => {
  const summary = renderSummary(resultsFile([rec('baseline', 1), rec('candidate', 1)], {
    clis: [
      { role: 'baseline', version: '0.0.0', source: 'tarball', commit: 'abc1234' },
      { role: 'candidate', version: '0.0.0', source: 'tarball', commit: 'def5678' },
    ],
  }));

  expect(summary).toContain('base CLI `0.0.0` (tarball, build `abc1234`), head CLI `0.0.0` (tarball, build `def5678`);');
});

test('the header says why the run used an older aws-cdk-lib than requested', () => {
  const note = 'aws-cdk-lib 2.273.0 instead of 2.278.0: the candidate CLI 2.1141.0 supports cloud assembly schema up to 54, aws-cdk-lib 2.278.0 writes 55';
  const summary = renderSummary(resultsFile([rec('candidate', 1)], { awsCdkLibVersion: '2.273.0', awsCdkLibNote: note }));

  expect(summary).toContain(`aws-cdk-lib \`2.273.0\`, Node \`24.19.0\`, cli-bench \`0.0.0\`, \`linux\` \`x64\` 8 CPUs. \`${note}\`.`);
});

test('text from results.json cannot add markdown to the summary', () => {
  const payload = 'x\n# h <img src=x> [l](https://e.x) @someone #1 ` a\\| b\u202E\u200B';
  const failed = generatedRecord('candidate', 10, 0.6, { iteration: 2, exitCode: 1, rowsMs: undefined, error: 'synth failed' });
  const run = growthResults([failed]);
  const withText = (text: (s: string) => string): ResultsFile => ({
    ...run,
    run: {
      ...run.run,
      benchVersion: text(run.run.benchVersion),
      nodeVersion: text(run.run.nodeVersion),
      platform: { ...run.run.platform, os: text(run.run.platform.os), arch: text(run.run.platform.arch) },
      awsCdkLibVersion: text(run.run.awsCdkLibVersion),
      awsCdkLibNote: text('note'),
      clis: run.run.clis.map(c => ({ ...c, version: text(c.version), commit: text('abc1234') })),
    },
    records: run.records.map(r => ({ ...r, benchmark: text(r.benchmark), command: text(r.command), error: r.error && text(r.error) })),
  });
  const shape = (summary: string) => summary.split('\n').map(line => line.split('|').length);

  const benign = renderSummary(withText(s => s));
  const hostile = renderSummary(withText(s => s + payload));

  expect(hostile).toContain('Growth');
  expect(hostile).toContain('Failed iterations');
  expect(shape(hostile)).toEqual(shape(benign));
  const outsideCode = hostile.replace(/`[^`]*`/g, '');
  for (const text of ['<img', '](', 'https://', '@someone', '#1']) {
    expect(outsideCode).not.toContain(text);
  }
  expect(hostile).not.toMatch(/[\u202E\u200B]/);
  expect(hostile).not.toMatch(/^# h/m);
});
