import * as path from 'path';
import { benchEnvironment, npmVersion } from '../lib/environment';

const OPTIONS = { probePath: '/bench/probe.js', probeDir: '/out/raw/iterations/1', homeDir: '/out/raw/home' };

test('nothing leaks in from the environment of the runner', () => {
  const originalEnv = process.env;
  process.env = { ...originalEnv, NODE_ENV: 'test', TESTING_CDK: '1', CI: 'true', GITHUB_RUN_ID: '1', AWS_PROFILE: 'prod', LEAKED: 'x' };
  try {
    const env = benchEnvironment(OPTIONS);

    for (const name of ['NODE_ENV', 'TESTING_CDK', 'CI', 'GITHUB_RUN_ID', 'CODEBUILD_BUILD_ID', 'AWS_PROFILE', 'LEAKED']) {
      expect(env).not.toHaveProperty(name);
    }
  } finally {
    process.env = originalEnv;
  }
});

test('turns off credentials, network features and caches, and preloads the probe', () => {
  const env = benchEnvironment(OPTIONS);

  expect(env).toEqual({
    PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
    HOME: '/out/raw/home',
    CDK_HOME: '/out/raw/home',
    AWS_CONFIG_FILE: expect.stringMatching(/^\/out\/raw\/home\//),
    AWS_SHARED_CREDENTIALS_FILE: expect.stringMatching(/^\/out\/raw\/home\//),
    AWS_EC2_METADATA_DISABLED: 'true',
    AWS_REGION: 'us-east-1',
    CDK_DEFAULT_REGION: 'us-east-1',
    CDK_DEFAULT_ACCOUNT: '123456789012',
    CDK_DISABLE_VERSION_CHECK: '1',
    CDK_DISABLE_CLI_TELEMETRY: '1',
    STACK_NAME_PREFIX: 'bench',
    NPM_CONFIG_UPDATE_NOTIFIER: 'false',
    NODE_OPTIONS: '--require="/bench/probe.js"',
    PROBE_DIR: '/out/raw/iterations/1',
    CDK_PERF_COUNTERS_FILE: '/out/raw/iterations/1/performance-counters.json',
  });
});

test('a profiled iteration writes CPU profiles into the given directory', () => {
  const env = benchEnvironment({ ...OPTIONS, cpuProfileDir: '/out/profiles/synth/candidate' });

  expect(env.NODE_OPTIONS).toEqual('--require="/bench/probe.js" --cpu-prof --cpu-prof-dir="/out/profiles/synth/candidate"');
});

test('reads the version of the npm the measured commands run', async () => {
  expect(await npmVersion()).toMatch(/^\d+\.\d+\.\d+$/);
});
