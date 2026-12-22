import type { BenchCaseOptions, CdkOptions } from '../lib';
import { benchCase, GENERATED_APP, generatedContext, withBenchFixture } from '../lib';

const NIGHTLY = { nightlyOnly: true };
const NIGHTLY_LARGE = { nightlyOnly: true, timeoutMs: 3 * 60 * 60 * 1000 };

function synthGenerated(name: string, options: CdkOptions, caseOptions: BenchCaseOptions = {}) {
  benchCase(`synth ${GENERATED_APP} ${name}`, withBenchFixture(GENERATED_APP, async (f, bench) => {
    await bench.measure('synth', () => f.cdk(['synth'], options));
  }), caseOptions);
}

synthGenerated('10 stacks', { context: generatedContext(10) });
synthGenerated('50 stacks', { context: generatedContext(50) });
synthGenerated('1000 stacks', { context: generatedContext(1000) }, NIGHTLY_LARGE);
synthGenerated('1000 stacks (notices)', { context: generatedContext(1000), notices: true }, NIGHTLY_LARGE);
synthGenerated('50 stacks (regions)', { context: generatedContext(50, 'regions') }, NIGHTLY);
synthGenerated('50 stacks (cfn-include)', { context: generatedContext(50, 'cfn-include') }, NIGHTLY);
synthGenerated('50 stacks (aspects)', { context: generatedContext(50, 'aspects') }, NIGHTLY);
