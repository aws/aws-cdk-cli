import { benchCase, withBenchFixture } from '../lib';

benchCase('synth typescript-app', withBenchFixture('typescript-app', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth']));
}));
