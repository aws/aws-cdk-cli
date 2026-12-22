import * as path from 'path';
import { shell } from '@aws-cdk-testing/cli-integ/lib/shell';
import { fallbackPerfCountersFile } from './rows';

const BENCH_PATH = [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter);

export interface EnvironmentOptions {
  readonly probePath: string;
  /** The iteration dir the probe writes into */
  readonly probeDir: string;
  /** HOME and CDK_HOME, fresh per run */
  readonly homeDir: string;
  /** Set for the profiled iteration only */
  readonly cpuProfileDir?: string;
}

/**
 * The environment of every measured command, built from scratch.
 *
 * Never based on `process.env`: jest sets NODE_ENV=test, and TESTING_CDK or CI change how the CLI and aws-cdk-lib behave.
 */
export function benchEnvironment(options: EnvironmentOptions): Record<string, string> {
  const nodeOptions = [`--require="${options.probePath}"`];
  if (options.cpuProfileDir) {
    nodeOptions.push('--cpu-prof', `--cpu-prof-dir="${options.cpuProfileDir}"`);
  }

  return {
    PATH: BENCH_PATH,
    HOME: options.homeDir,
    // The CLI finds its home with os.userInfo(), not $HOME
    CDK_HOME: options.homeDir,
    AWS_CONFIG_FILE: path.join(options.homeDir, 'no-aws-config'),
    AWS_SHARED_CREDENTIALS_FILE: path.join(options.homeDir, 'no-aws-credentials'),
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_REGION: 'us-east-1',
    CDK_DEFAULT_REGION: 'us-east-1',
    CDK_DEFAULT_ACCOUNT: '123456789012',
    CDK_DISABLE_VERSION_CHECK: '1',
    CDK_DISABLE_CLI_TELEMETRY: '1',
    STACK_NAME_PREFIX: 'bench',
    // npx (the TypeScript app's command) would otherwise ask the npm registry for a newer npm
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NODE_OPTIONS: nodeOptions.join(' '),
    PROBE_DIR: options.probeDir,
    CDK_PERF_COUNTERS_FILE: fallbackPerfCountersFile(options.probeDir),
  };
}

/** The version of the npm the measured commands run, e.g. npx in an app's command */
export function npmVersion(): Promise<string> {
  return shell(['npm', '--version'], { env: { PATH: BENCH_PATH }, show: 'error', captureStderr: false });
}
