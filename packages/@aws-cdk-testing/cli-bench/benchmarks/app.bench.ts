import { benchCase, withBenchFixture } from '../lib';

benchCase('synth app', withBenchFixture('app', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth']));
}));

benchCase('synth app (notices)', withBenchFixture('app', async (f, bench) => {
  await bench.measure('synth', () => f.cdk(['synth'], { notices: true }));
}));
