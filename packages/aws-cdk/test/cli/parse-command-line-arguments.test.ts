import { parseCommandLineArguments } from '../../lib/cli/parse-command-line-arguments';
import { withEnv } from '../_helpers/with-env';

test('cdk deploy -R sets rollback to false', async () => {
  const argv = await parseCommandLineArguments(['deploy', '-R']);
  expect(argv.rollback).toBe(false);
});

test('cdk deploy --debug implies both --debug-app and --debug-cli', async () => {
  const argv = await parseCommandLineArguments(['deploy', '--debug']);
  expect(argv.debug).toBe(true);
  expect(argv.debugApp).toBe(true);
  expect(argv.debugCli).toBe(true);
});

test('cdk deploy --debug-app sets only the app debug flag', async () => {
  const argv = await parseCommandLineArguments(['deploy', '--debug-app']);
  expect(argv.debugApp).toBe(true);
  expect(argv.debug).toBe(false);
  expect(argv.debugCli).toBe(false);
});

test('cdk deploy --debug-cli sets only the cli debug flag', async () => {
  const argv = await parseCommandLineArguments(['deploy', '--debug-cli']);
  expect(argv.debugCli).toBe(true);
  expect(argv.debug).toBe(false);
  expect(argv.debugApp).toBe(false);
});

test('cdk deploy --debug does not consume the following stack argument', async () => {
  const argv = await parseCommandLineArguments(['deploy', '--debug', 'MyStack']);
  expect(argv.debug).toBe(true);
  expect(argv.STACKS).toEqual(['MyStack']);
});

test('cdk deploy without debug flags leaves them false', async () => {
  const argv = await parseCommandLineArguments(['deploy']);
  expect(argv.debug).toBe(false);
  expect(argv.debugApp).toBe(false);
  expect(argv.debugCli).toBe(false);
});

describe('cdk docs', () => {
  const originalPlatform = process.platform;
  // Helper to mock process.platform
  const mockPlatform = (platform: string) => {
    Object.defineProperty(process, 'platform', {
      value: platform,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  };

  // Restore original platform after each test
  afterEach(() => {
    Object.defineProperty(process, 'platform', {
      value: originalPlatform,
      writable: false,
      enumerable: true,
      configurable: true,
    });
  });

  test.each([
    ['darwin', 'open %u'],
    ['win32', 'start %u'],
    ['linux', 'xdg-open %u'],
    ['freebsd', 'xdg-open %u'],
  ])('for %s should return "%s"', async (platform, browser) => {
    mockPlatform(platform);
    const argv = await parseCommandLineArguments(['docs']);
    expect(argv.browser).toBe(browser);
  });
});

test('cdk orphan accepts positional construct paths', async () => {
  const argv = await parseCommandLineArguments(['orphan', 'MyStack/MyTable', 'MyStack/MyBucket']);
  expect(argv.PATHS).toEqual(['MyStack/MyTable', 'MyStack/MyBucket']);
});

test('cdk orphan accepts positional construct paths with --unstable=orphan', async () => {
  const argv = await parseCommandLineArguments(['orphan', '--unstable=orphan', 'MyStack/MyTable', 'MyStack/MyBucket']);
  expect(argv.PATHS).toEqual(['MyStack/MyTable', 'MyStack/MyBucket']);
  expect(argv.unstable).toEqual(['orphan']);
});

describe('cdk validate --online-warnings', () => {
  test('defaults to true', async () => {
    const argv = await parseCommandLineArguments(['validate']);
    expect(argv['online-warnings']).toBe(true);
    expect(argv.onlineWarnings).toBe(true);
  });

  test('is set by the flag', async () => {
    const argv = await parseCommandLineArguments(['validate', '--online-warnings']);
    expect(argv['online-warnings']).toBe(true);
    expect(argv.onlineWarnings).toBe(true);
  });

  test('can be negated', async () => {
    const argv = await parseCommandLineArguments(['validate', '--no-online-warnings']);
    expect(argv['online-warnings']).toBe(false);
  });

  test('does not consume the following stack argument', async () => {
    const argv = await parseCommandLineArguments(['validate', '--online-warnings', 'MyStack']);
    expect(argv['online-warnings']).toBe(true);
    expect(argv.STACKS).toEqual(['MyStack']);
  });
});

describe('repeated single value options', () => {
  function parseInFreshYargs(args: string[]) {
    let parse!: typeof parseCommandLineArguments;
    jest.isolateModules(() => {
      parse = jest.requireActual<{ parseCommandLineArguments: typeof parseCommandLineArguments }>(
        '../../lib/cli/parse-command-line-arguments',
      ).parseCommandLineArguments;
    });
    return parse(args);
  }

  test.each([
    [['deploy', '--concurrency', '1', '--concurrency', '10', '--all'], '--concurrency can only be specified once, but got: 1, 10'],
    [['flags', '-n', '1', '--concurrency', '2'], '--concurrency can only be specified once, but got: 1, 2'],
    [['deploy', '--method', 'direct', '--method', 'change-set'], '--method can only be specified once, but got: direct, change-set'],
    [['synth', '-a', 'a', '--app', 'b'], '--app can only be specified once, but got: a, b'],
  ])('cdk %j is rejected', async (args, message) => {
    await expect(async () => parseInFreshYargs(args)).rejects.toThrow(message);
  });

  test('repeatable options, positionals, counts and flags still parse', async () => {
    const argv = await parseCommandLineArguments([
      'deploy', 'StackA', 'StackB', '-c', 'a=1', '-c', 'b=2', '--parameters', 'P1=x', '--parameters', 'P2=y', '-v', '-v', '--force', '--force',
    ]);
    expect(argv.STACKS).toEqual(['StackA', 'StackB']);
    expect(argv.context).toEqual(['a=1', 'b=2']);
    expect(argv.parameters).toEqual(['P1=x', 'P2=y']);
    expect(argv.verbose).toBe(2);
    expect(argv.force).toBe(true);
  });
});

describe('--ci', () => {
  // Our tests can run in these environments, so always set or clear both
  const onCodeBuild = { CODEBUILD_BUILD_ID: 'build-1', GITHUB_ACTION: undefined };
  const noCiSystem = { CODEBUILD_BUILD_ID: undefined, GITHUB_ACTION: undefined };

  test.each([
    ['defaults to true on a CI system', { CI: undefined, ...onCodeBuild }, [], true],
    ['defaults to false on a CI system with CI=false', { CI: 'false', ...onCodeBuild }, [], false],
    ['defaults to true with CI=true and no CI system', { CI: 'true', ...noCiSystem }, [], true],
    ['defaults to false outside of CI', { CI: undefined, ...noCiSystem }, [], false],
    ['--ci wins over CI=false', { CI: 'false', ...onCodeBuild }, ['--ci'], true],
    ['--ci wins outside of CI', { CI: undefined, ...noCiSystem }, ['--ci'], true],
    ['--no-ci wins on a CI system', { CI: 'true', ...onCodeBuild }, ['--no-ci'], false],
  ])('%s', async (_description, env, flags, expected) => {
    await withEnv(async () => {
      const argv = await parseCommandLineArguments(['deploy', ...flags]);
      expect(argv.ci).toBe(expected);
    }, env);
  });
});
