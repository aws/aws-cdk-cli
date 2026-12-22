import * as os from 'os';
import * as path from 'path';
import { shell } from '@aws-cdk-testing/cli-integ/lib/shell';

const RUN_BENCH = path.join(__dirname, '..', 'bin', 'run-bench');

function runBench(args: string[]) {
  return shell([process.execPath, RUN_BENCH, ...args], { allowErrExit: true, show: 'never' });
}

test('the CLI under test is required', async () => {
  await expect(runBench([])).resolves.toContain('Pass one of --cli-version or --cli-source');
});

test.each([
  [['--cli-version', 'latest', '--cli-source', 'cli.tgz'], 'cli-version and cli-source are mutually exclusive'],
  [['--cli-version', 'latest', '--baseline-cli-version', 'latest', '--baseline-cli-source', 'cli.tgz'], 'baseline-cli-version and baseline-cli-source are mutually exclusive'],
])('a CLI is given as a version or a source, not both: %j', async (args, error) => {
  await expect(runBench(args)).resolves.toContain(error);
});

test.each([
  [['--iterations', '0'], '--iterations must be a whole number of at least 1'],
  [['--iterations', '1.5'], '--iterations must be a whole number of at least 1'],
  [['--iterations', '3', '--baseline-cli-version', 'latest'], '--iterations must be even with a baseline'],
  [['--warmup-iterations', '-1'], '--warmup-iterations must be a whole number of at least 0'],
  [['--warmup-iterations', '0.5'], '--warmup-iterations must be a whole number of at least 0'],
])('iteration counts are checked before anything is installed: %j', async (args, error) => {
  // A CLI that fails fast offline, and a throwaway output dir: a check that does not fire installs nothing
  const outputDir = path.join(os.tmpdir(), 'run-bench-test');
  await expect(runBench(['--cli-source', '/nonexistent', '--output-dir', outputDir, ...args])).resolves.toContain(error);
});
