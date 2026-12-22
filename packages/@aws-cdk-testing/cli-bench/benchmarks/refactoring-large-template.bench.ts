import { benchCase, withBenchFixture } from '../lib';

benchCase('synth refactoring-large-template', withBenchFixture('refactoring-large-template', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth']));
}));
