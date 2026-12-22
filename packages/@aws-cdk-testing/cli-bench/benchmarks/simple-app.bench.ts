import { benchCase, withBenchFixture } from '../lib';

benchCase('synth simple-app', withBenchFixture('simple-app', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth']));
}));
