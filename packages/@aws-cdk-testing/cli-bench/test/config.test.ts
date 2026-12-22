import * as path from 'path';
import { benchmarkFilePattern, benchVersion } from '../lib/config';

const BENCH = path.resolve('benchmarks', 'synth.bench.js');

test.each(['./benchmarks/synth.bench.ts', 'benchmarks/synth.bench.ts', BENCH])('a path selects that file: %s', (file) => {
  const pattern = new RegExp(benchmarkFilePattern(file));
  expect(pattern.test(BENCH)).toBe(true);
  expect(pattern.test(path.resolve('other', 'benchmarks', 'synth.bench.js'))).toBe(false);
});

test('a file name selects the file of that name in any directory, and no other', () => {
  const pattern = new RegExp(benchmarkFilePattern('synth.bench.ts'));
  expect(pattern.test('/x/benchmarks/synth.bench.js')).toBe(true);
  expect(pattern.test('/x/benchmarks/foo-synth.bench.js')).toBe(false);
});

test('reads the version of this package', () => {
  expect(benchVersion()).toMatch(/^\d+\.\d+\.\d+/);
});
