import * as os from 'os';
import * as path from 'path';
import * as fs from 'fs-extra';
import { benchRecord, resultsFile } from './results-fixture';
import { durationsMs, readResults, validateResults, writeResults } from '../lib/results';
import { ROW_NAMES } from '../lib/rows';

const record = benchRecord('candidate', 1, { counters: { constructs: 1003, stackResolve: null } });

const results = resultsFile(
  [record, benchRecord('candidate', 2, { exitCode: 1, rowsMs: undefined, memoryMb: undefined, error: 'no probe file' })],
  { clis: [{ ...record.cli, location: '/tmp/aws-cdk-0.0.0.tgz' }] },
);

test('a written results file is read back as written, and an invalid one is rejected', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'results-test-'));
  const file = path.join(dir, 'results.json');

  writeResults(file, results);

  expect(readResults(file)).toEqual(JSON.parse(JSON.stringify(results)));
  fs.writeJsonSync(file, { ...results, schemaVersion: 2 });
  expect(() => readResults(file)).toThrow(`${file} is not a valid results file`);
  await fs.remove(dir);
});

test('missing fields and other schema versions are reported', () => {
  const { wallMs, ...noWall } = record;
  const invalid = { ...results, schemaVersion: 2, records: [noWall] };

  const errors = validateResults(invalid).join('\n');

  expect(errors).toContain('wallMs');
  expect(errors).toContain('schemaVersion');
});

test.each(ROW_NAMES)('a record without the %s row is invalid', (row) => {
  const { [row]: _, ...rowsMs } = record.rowsMs!;

  expect(validateResults({ ...results, records: [{ ...record, rowsMs }] }).join('\n')).toContain(row);
});

test('a fractional iteration and a string counter are invalid', () => {
  const invalid = { ...results, records: [{ ...record, iteration: 1.5, counters: { constructs: 'many' } }] };

  const errors = validateResults(invalid).join('\n');

  expect(errors).toContain('iteration');
  expect(errors).toContain('constructs');
});

test('fields the schema does not know are allowed, so later versions can extend the file', () => {
  const extended = { ...results, extra: 1, run: { ...results.run, extra: 1 }, records: [{ ...record, extra: { a: 1 } }] };

  expect(validateResults(extended)).toEqual([]);
});

test('an invalid file is not written', async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'results-test-'));
  const file = path.join(dir, 'results.json');

  expect(() => writeResults(file, { ...results, records: [{ ...record, wallMs: 'slow' as any }] })).toThrow(/wallMs/);
  expect(fs.existsSync(file)).toBe(false);
  await fs.remove(dir);
});

test('CLI time is rounded to 0.1 ms like the rows it adds up', () => {
  const measured = { ...record, rowsMs: { ...record.rowsMs!, cliModuleLoad: 623.1, cliCommand: 67.2 } };

  expect(durationsMs(measured).cliTime).toBe(690.3);
});
