/* eslint-disable jest/no-disabled-tests */
import child_process from 'child_process';
import builtinFs from 'fs';
import { AVAILABILITY_ZONE_FALLBACK_CONTEXT_KEY } from '@aws-cdk/cloud-assembly-api';
import { Manifest } from '@aws-cdk/cloud-assembly-schema';
import fs from 'fs-extra';
import * as logger from '../../lib/logger';
import { CdkTestApp, IntegTestRunner, IntegTest } from '../../lib/runner';
import { WrongRegionError } from '../../lib/workers/common';
import { MockCdkProvider } from '../helpers';

let cdkMock: MockCdkProvider;
let spawnSyncMock: jest.SpyInstance;
let removeSyncMock: jest.SpyInstance;
beforeEach(() => {
  cdkMock = new MockCdkProvider({ directory: 'test/test-data' });
  cdkMock.mockList(jest.fn().mockImplementation(() => ['stackabc']));
  jest.spyOn(Manifest, 'saveIntegManifest').mockImplementation();

  spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValue({
    status: 0,
    stderr: Buffer.from('stderr'),
    stdout: Buffer.from('stdout'),
    pid: 123,
    output: ['stdout', 'stderr'],
    signal: null,
  });
  jest.spyOn(fs, 'moveSync').mockImplementation(() => {
    return true;
  });
  removeSyncMock = jest.spyOn(fs, 'removeSync').mockImplementation(() => {
    return true;
  });

  // fs-extra delegates to the built-in one, this also catches calls done directly
  jest.spyOn(builtinFs, 'writeFileSync').mockImplementation(() => {
    return true;
  });
});

afterEach(() => {
  jest.clearAllMocks();
  jest.resetAllMocks();
  jest.restoreAllMocks();
});

describe('merge-base update workflow', () => {
  let stderrWrite: jest.SpyInstance;

  beforeEach(() => {
    // Keep orchestration tests independent of deployment context initialization.
    jest.spyOn(CdkTestApp.prototype, 'deploy').mockImplementation(async function (this: CdkTestApp, args) {
      return cdkMock.cdk.deploy({ ...args, app: this.appCommand, output: this.outputDirectory });
    });
    const synth = jest.spyOn(CdkTestApp.prototype, 'synthForDeployment');
    const synthForDeployment = synth.getMockImplementation()!;
    synth.mockImplementation(async function (this: CdkTestApp) {
      const suite = await synthForDeployment.call(this);
      for (const [name, testCase] of Object.entries(suite.testSuite)) {
        suite.testSuite[name] = { ...testCase, stackUpdateWorkflow: true };
      }
      return suite;
    });
    stderrWrite = jest.spyOn(process.stderr, 'write').mockImplementation(() => true);
    jest.spyOn(logger, 'warning').mockImplementation();
  });

  async function run(updateWorkflow: boolean = true) {
    const runner = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await runner.runIntegTestCase({ updateWorkflow });
  }

  test.each([
    ['skips the update for a new snapshot absent from upstream', 'absent'],
    ['deploys an existing snapshot before updating it', 'present'],
    ['warns and uses the local snapshot if remote discovery fails', 'remote'],
    ['warns and uses the local snapshot if merge-base fails', 'merge-base'],
    ['warns if a missing merge-base snapshot exists on the default branch', 'base-present'],
    ['warns and uses the local snapshot if the tree query fails', 'ls-tree'],
    ['warns and uses the local snapshot if checkout fails', 'checkout'],
  ] as const)(
    '%s', async (_description, scenario) => {
      spawnSyncMock.mockImplementation((_command, args: string[]) => {
        const operation = args[2];
        const stdout = operation === 'remote' ? 'HEAD branch: main'
          : operation === 'merge-base' ? 'abc'
            : operation === 'ls-tree' && scenario === 'base-present' ? 'xxxxx.test-with-snapshot.js.snapshot' : '';
        const missingPath = operation === 'checkout' && ['absent', 'base-present', 'ls-tree'].includes(scenario);
        const fails = operation === scenario || missingPath;
        const pathspecError = "error: pathspec 'snapshot' did not match any file(s) known to git";
        const stderr = missingPath
          ? (scenario === 'absent' ? `trace: built-in: git checkout\n${pathspecError}\ntrace: exit` : pathspecError)
          : fails ? `Git ${operation} failed` : '';
        return {
          status: fails ? 1 : 0,
          stdout: Buffer.from(stdout),
          stderr: Buffer.from(stderr),
        };
      });

      await run();

      const expectedOperations = {
        'absent': ['remote', 'merge-base', 'checkout', 'ls-tree'],
        'present': ['remote', 'merge-base', 'checkout'],
        'remote': ['remote'],
        'merge-base': ['remote', 'merge-base'],
        'base-present': ['remote', 'merge-base', 'checkout', 'ls-tree'],
        'ls-tree': ['remote', 'merge-base', 'checkout', 'ls-tree'],
        'checkout': ['remote', 'merge-base', 'checkout'],
      };
      expect(spawnSyncMock.mock.calls.map(([, args]) => args[2])).toEqual(expectedOperations[scenario]);
      if (['absent', 'base-present', 'ls-tree'].includes(scenario)) {
        expect(spawnSyncMock).toHaveBeenLastCalledWith(
          'git', ['-C', expect.any(String), 'ls-tree', '--name-only', 'main', '--', 'xxxxx.test-with-snapshot.js.snapshot'],
          expect.anything(),
        );
      }

      if (scenario === 'absent') {
        // A snapshot committed only on the feature branch cannot test an update from upstream.
        expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(2);
        expect(logger.warning).not.toHaveBeenCalled();
        expect(stderrWrite).not.toHaveBeenCalled();
      } else {
        // Existing snapshots and genuine Git failures retain the best-effort update workflow.
        expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(3);
        expect(cdkMock.mocks.deploy).toHaveBeenNthCalledWith(1, expect.objectContaining({
          output: 'test/test-data/xxxxx.test-with-snapshot.js.snapshot',
          stacks: ['test-stack'],
        }));
        if (scenario === 'present') {
          expect(logger.warning).not.toHaveBeenCalled();
        } else if (scenario === 'merge-base') {
          expect(logger.warning).toHaveBeenCalledWith('%s\n%s', expect.any(String), expect.stringContaining('merge-base HEAD main'), '');
          expect(logger.warning).toHaveBeenCalledWith('error: %s', expect.stringContaining('Git merge-base failed'));
        } else if (scenario === 'checkout') {
          expect(logger.warning).toHaveBeenCalledWith('error: %s', expect.stringContaining('Git checkout failed'));
        } else if (scenario === 'base-present' || scenario === 'ls-tree') {
          expect(logger.warning).toHaveBeenCalledWith('error: %s', expect.stringContaining('error: pathspec '));
        } else {
          expect(logger.warning).toHaveBeenCalled();
        }
      }
      expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
        output: 'test/test-data/cdk-integ.out.xxxxx.test-with-snapshot.js.snapshot',
        stacks: ['test-stack', 'new-test-stack'],
      }));
      expect(cdkMock.mocks.destroy).toHaveBeenCalled();
    },
  );

  test('disabled update workflow does not consult Git', async () => {
    await run(false);

    expect(spawnSyncMock).not.toHaveBeenCalled();
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(2);
  });
});

describe('IntegTest runIntegTests', () => {
  test('with defaults', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      requireApproval: 'never',
      output: 'test/test-data/cdk-integ.out.xxxxx.test-with-snapshot.js.snapshot',
      profile: undefined,
      context: expect.not.objectContaining({
        'vpc-provider:account=12345678:filter.isDefault=true:region=test-region:returnAsymmetricSubnets=true': expect.objectContaining({
          vpcId: 'vpc-60900905',
        }),
      }),
      versionReporting: false,
      stacks: ['test-stack', 'new-test-stack'],
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      versionReporting: false,
      profile: undefined,
      force: true,
      output: 'test/test-data/cdk-integ.out.xxxxx.test-with-snapshot.js.snapshot',
    }));
  });

  test('no snapshot', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.integ-test1.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.destroy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.integ-test1.js',
      requireApproval: 'never',
      pathMetadata: false,
      assetMetadata: false,
      versionReporting: false,
      profile: undefined,
      context: expect.not.objectContaining({
        [AVAILABILITY_ZONE_FALLBACK_CONTEXT_KEY]: ['test-region-1a', 'test-region-1b', 'test-region-1c'],
      }),
      stacks: ['stack1'],
      output: 'test/test-data/cdk-integ.out.xxxxx.integ-test1.js.snapshot',
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.integ-test1.js',
      pathMetadata: false,
      assetMetadata: false,
      versionReporting: false,
      context: expect.any(Object),
      force: true,
      output: 'test/test-data/cdk-integ.out.xxxxx.integ-test1.js.snapshot',
    }));
  });

  test('with an assertion stack', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js',
      context: expect.any(Object),
      stacks: ['test-stack', 'new-test-stack'],
    }));
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.not.objectContaining({
      rollback: false,
    }));

    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js',
      stacks: ['Bundling/DefaultTest/DeployAssert'],
      rollback: false,
    }));

    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js',
      pathMetadata: false,
      assetMetadata: false,
      context: expect.not.objectContaining({
        'vpc-provider:account=12345678:filter.isDefault=true:region=test-region:returnAsymmetricSubnets=true': expect.objectContaining({
          vpcId: 'vpc-60900905',
        }),
      }),
      versionReporting: false,
      force: true,
      output: 'test/test-data/cdk-integ.out.xxxxx.test-with-snapshot.js.snapshot',
    }));
  });

  test('no clean', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.integ-test1.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      clean: false,
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.destroy).toHaveBeenCalledTimes(0);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
  });

  test('dryrun', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.integ-test1.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      dryRun: true,
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(0);
    expect(cdkMock.mocks.destroy).toHaveBeenCalledTimes(0);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
  });

  test('generate snapshot', async () => {
    // WHEN
    const runner = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.integ-test1.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await runner.runIntegTestCase({});

    // THEN
    expect(cdkMock.mocks.synth).toHaveBeenCalledWith(expect.objectContaining({
      output: 'test/test-data/cdk-integ.out.xxxxx.integ-test1.js.snapshot',
      env: expect.not.objectContaining({
        CDK_INTEG_ACCOUNT: '12345678',
      }),
    }));
    expect(cdkMock.mocks.synth).toHaveBeenCalledWith(expect.objectContaining({
      output: 'test/test-data/xxxxx.integ-test1.js.snapshot',
      // The golden snapshot must always contain bundled assets
      bundling: true,
      env: expect.objectContaining({
        CDK_INTEG_ACCOUNT: '12345678',
      }),
    }));
  });

  test('with profile', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.integ-test1.js',
        discoveryRoot: 'test/test-data',
      }),
      profile: 'test-profile',
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.destroy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.integ-test1.js',
      requireApproval: 'never',
      pathMetadata: false,
      assetMetadata: false,
      versionReporting: false,
      context: expect.not.objectContaining({
        'vpc-provider:account=12345678:filter.isDefault=true:region=test-region:returnAsymmetricSubnets=true': expect.objectContaining({
          vpcId: 'vpc-60900905',
        }),
      }),
      profile: 'test-profile',
      stacks: ['stack1'],
      output: 'test/test-data/cdk-integ.out.xxxxx.integ-test1.js.snapshot',
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.integ-test1.js',
      pathMetadata: false,
      assetMetadata: false,
      versionReporting: false,
      context: expect.not.objectContaining({
        'vpc-provider:account=12345678:filter.isDefault=true:region=test-region:returnAsymmetricSubnets=true': expect.objectContaining({
          vpcId: 'vpc-60900905',
        }),
      }),
      profile: 'test-profile',
      force: true,
      output: 'test/test-data/cdk-integ.out.xxxxx.integ-test1.js.snapshot',
    }));
  });

  test('with hooks', async () => {
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot-assets.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(spawnSyncMock.mock.calls).toEqual(expect.arrayContaining([
      expect.arrayContaining([
        'echo', ['"preDeploy hook"'],
      ]),
      expect.arrayContaining([
        'echo', ['"postDeploy hook"'],
      ]),
      expect.arrayContaining([
        'echo', ['"preDestroy hook"'],
      ]),
      expect.arrayContaining([
        'echo', ['"postDestroy hook"'],
      ]),
      expect.arrayContaining([
        'ls', [],
      ]),
      expect.arrayContaining([
        'echo', ['-n', '"No new line"'],
      ]),
    ]));
  });

  test.skip('git is used to checkout latest snapshot', async () => {
    // GIVEN
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValueOnce({
      status: 0,
      stderr: Buffer.from('HEAD branch: main'),
      stdout: Buffer.from('HEAD branch: main'),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    }).mockReturnValueOnce({
      status: 0,
      stderr: Buffer.from('abc'),
      stdout: Buffer.from('abc'),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(spawnSyncMock.mock.calls).toEqual(expect.arrayContaining([
      expect.arrayContaining([
        'git', ['-C', expect.any(String), 'remote', 'show', 'origin'],
      ]),
      expect.arrayContaining([
        'git', ['-C', expect.any(String), 'merge-base', 'HEAD', 'main'],
      ]),
      expect.arrayContaining([
        'git', ['-C', expect.any(String), 'checkout', 'abc', '--', 'xxxxx.test-with-snapshot.js.snapshot'],
      ]),
    ]));
  });

  test.skip('git is used and cannot determine origin', async () => {
    // GIVEN
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValueOnce({
      status: 1,
      stderr: Buffer.from('HEAD branch: main'),
      stdout: Buffer.from('HEAD branch: main'),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });
    const stderrMock = jest.spyOn(process.stderr, 'write').mockImplementation(() => {
      return true;
    });

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(stderrMock.mock.calls).toEqual(expect.arrayContaining([
      expect.arrayContaining([
        expect.stringMatching(/Could not determine git origin branch/),
      ]),
    ]));
  });

  test.skip('git is used and cannot checkout snapshot', async () => {
    // GIVEN
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValueOnce({
      status: 0,
      stderr: Buffer.from('HEAD branch: main'),
      stdout: Buffer.from('HEAD branch: main'),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    }).mockReturnValueOnce({
      status: 1,
      stderr: Buffer.from('HEAD branch: main'),
      stdout: Buffer.from('HEAD branch: main'),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });
    const stderrMock = jest.spyOn(process.stderr, 'write').mockImplementation(() => {
      return true;
    });

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(stderrMock.mock.calls).toEqual(expect.arrayContaining([
      expect.arrayContaining([
        expect.stringMatching(/Could not checkout snapshot directory/),
      ]),
    ]));
  });

  test.skip('with assembly manifest, assets are removed if stackUpdateWorkflow is disabled', async () => {
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot-assets-diff.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // The cdk-integ.out.* directory removal only happens if the directory exists on disk.
    // Since git doesn't track empty directories, we only assert on the calls that always happen.
    expect(removeSyncMock.mock.calls).toEqual(
      expect.arrayContaining([
        [
          'test/test-data/xxxxx.test-with-snapshot-assets-diff.js.snapshot/asset.fec1c56a3f23d9d27f58815e0c34c810cc02f431ac63a078f9b5d2aa44cc3509',
        ],
      ]),
    );
  });

  test.each`
    verbosity | verbose      | debug
    ${0}      | ${undefined} | ${undefined}
    ${1}      | ${undefined} | ${undefined}
    ${2}      | ${undefined} | ${undefined}
    ${3}      | ${true}      | ${undefined}
    ${4}      | ${true}      | ${true}
`('with verbosity set to $verbosity', async ({ verbosity, verbose, debug }) => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      verbosity: verbosity,
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      verbose,
      debug,
    }));
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      verbose,
      debug,
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      verbose,
      debug,
    }));
  });

  test('with custom app run command', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
        appCommandTemplate: 'node --no-warnings {filePath}',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.destroy).toHaveBeenCalledTimes(1);
    expect(cdkMock.mocks.synth).toHaveBeenCalledTimes(2);
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node --no-warnings test/test-data/xxxxx.test-with-snapshot.js',
    }));
    expect(cdkMock.mocks.synth).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node --no-warnings test/test-data/xxxxx.test-with-snapshot.js',
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node --no-warnings test/test-data/xxxxx.test-with-snapshot.js',
    }));
  });

  test('with failed assertions', async () => {
    // GIVEN
    const outputsFile = 'cdk-integ.out.xxxxx.test-with-snapshot.js.snapshot/assertion-results.json';
    const fullOutputsPath = `test/test-data/${outputsFile}`;
    jest.spyOn(fs, 'existsSync').mockReturnValue(true);
    jest.spyOn(fs, 'readJSONSync').mockReturnValue({
      BundlingDefaultTestDeployAssertAACA0CAF: {
        AssertionResultsTest123: '{"status":"fail","message":"Expected 2 but received 1"}',
      },
    });
    jest.spyOn(fs, 'unlinkSync').mockImplementation();

    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // WHEN
    const results = await integTest.runIntegTestCase({
    });

    // THEN
    expect(results).toBeDefined();
    expect(results?.AssertionResultsTest123).toEqual({
      status: 'fail',
      message: 'Expected 2 but received 1',
    });
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      outputsFile: fullOutputsPath,
    }));
    expect(fs.readJSONSync).toHaveBeenCalledWith(fullOutputsPath);
  });

  test('fails when deploy returns deleteFailures', async () => {
    // GIVEN
    cdkMock.mockDeploy(jest.fn().mockResolvedValue({
      deleteFailures: [
        {
          logicalResourceId: 'MyBucket',
          physicalResourceId: 'my-bucket-12345',
          resourceType: 'AWS::S3::Bucket',
          reason: 'The bucket is not empty',
        },
      ],
    }));

    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // THEN
    await expect(integTest.runIntegTestCase({})).rejects.toThrow(/1 resource\(s\) failed to delete during stack update/);
  });

  test('does not fail when deploy returns deleteFailures with allowDeleteFailures', async () => {
    // GIVEN
    cdkMock.mockDeploy(jest.fn().mockResolvedValue({
      deleteFailures: [
        {
          logicalResourceId: 'MyBucket',
          physicalResourceId: 'my-bucket-12345',
          resourceType: 'AWS::S3::Bucket',
          reason: 'The bucket is not empty',
        },
      ],
    }));

    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    const warning = jest.spyOn(logger, 'warning').mockImplementation();

    // WHEN
    await integTest.runIntegTestCase({
      allowDeleteFailures: true,
    });

    // THEN - warns instead of throwing
    expect(warning).toHaveBeenCalledWith(expect.stringContaining('1 resource(s) failed to delete during stack update'));
  });

  test('throws WrongRegionError (and does not deploy) when the synthesized app does not support the assigned region', async () => {
    // GIVEN - the test is assigned eu-west-1, but its (freshly synthesized)
    // manifest only allows us-east-2. The region was picked speculatively from
    // the snapshot, so the runner must catch the mismatch after synth and
    // before deploying.
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.region-restricted.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // WHEN / THEN
    await expect(integTest.runIntegTestCase({})).rejects.toThrow(WrongRegionError);
    expect(cdkMock.mocks.deploy).not.toHaveBeenCalled();
  });

  test('does not throw when the synthesized app supports the assigned region', async () => {
    // GIVEN - same test, but now assigned a region its manifest allows.
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'us-east-2',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.region-restricted.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // WHEN / THEN - region is allowed, so it proceeds to deploy
    await integTest.runIntegTestCase({});
    expect(cdkMock.mocks.deploy).toHaveBeenCalled();
  });
});

describe('IntegTest watchIntegTest', () => {
  test('default watch', async () => {
    // GIVEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
        appCommandTemplate: 'node --no-warnings {filePath}',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // WHEN
    await integTest.watchIntegTest({
    });

    // THEN
    expect(cdkMock.mocks.watch).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node --no-warnings test/test-data/xxxxx.test-with-snapshot.js',
      deploymentMethod: {
        method: 'hotswap',
        fallback: {
          method: 'change-set',
        },
      },
      traceLogs: false,
      verbose: undefined,
    }), expect.anything());
  });

  test('verbose watch', async () => {
    // GIVEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
        appCommandTemplate: 'node --no-warnings {filePath}',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // WHEN
    await integTest.watchIntegTest({
      verbosity: 2,
    });

    // THEN
    expect(cdkMock.mocks.watch).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node --no-warnings test/test-data/xxxxx.test-with-snapshot.js',
      deploymentMethod: {
        method: 'hotswap',
        fallback: {
          method: 'change-set',
        },
      },
      traceLogs: true,
      verbose: undefined,
    }), expect.anything());
  });

  test.skip('with error', async () => {
    await expect(async () => {
      // GIVEN
      const runner = new IntegTestRunner({
        cdk: cdkMock.cdk,
        region: 'eu-west-1',
        test: new IntegTest({
          fileName: 'test/test-data/xxxxx.test-with-error.js',
          discoveryRoot: 'test/test-data',
        }),
        TESTING_usingMocks: true,
        TESTING_useComparisonOutputDirectory: true,
      });
      // WHEN
      await runner.runIntegTestCase({});

    // THEN
    }).rejects.toThrow('xxxxx.test-with-error is a new test. Please use the IntegTest construct to configure the test\nhttps://github.com/aws/aws-cdk/tree/main/packages/%40aws-cdk/integ-tests-alpha');
  });
});

describe('IntegTest roleArn', () => {
  test('roleArn is passed to deploy and destroy', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      roleArn: 'arn:aws:iam::123456789012:role/MyRole',
    });

    // THEN
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      roleArn: 'arn:aws:iam::123456789012:role/MyRole',
    }));
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      roleArn: 'arn:aws:iam::123456789012:role/MyRole',
    }));
  });

  test('roleArn is passed to watch', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.watchIntegTest({
      roleArn: 'arn:aws:iam::123456789012:role/MyRole',
    });

    // THEN
    expect(cdkMock.mocks.watch).toHaveBeenCalledWith(expect.objectContaining({
      roleArn: 'arn:aws:iam::123456789012:role/MyRole',
    }), expect.anything());
  });

  test('roleArn overrides manifest destroy args', async () => {
    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      roleArn: 'arn:aws:iam::123456789012:role/CliRole',
    });

    // THEN - CLI roleArn takes precedence
    expect(cdkMock.mocks.destroy).toHaveBeenCalledWith(expect.objectContaining({
      roleArn: 'arn:aws:iam::123456789012:role/CliRole',
    }));
  });

  // eslint-disable-next-line jest/no-disabled-tests
  test.skip('updateFromTags deploys each tag snapshot in sequence then current code', async () => {
    // GIVEN - mock git checkout to succeed for both tags
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValue({
      status: 0,
      stderr: Buffer.from(''),
      stdout: Buffer.from(''),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      updateFromTags: ['v2.150.0', 'v2.151.0'],
    });

    // THEN - deploys: tag1 snapshot + tag2 snapshot + current code + assertion = 4
    expect(cdkMock.mocks.deploy).toHaveBeenCalledTimes(4);

    // First two deploys use the snapshot directory (from tags)
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js.snapshot',
      stacks: ['test-stack'],
    }));
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js.snapshot',
      stacks: ['test-stack'],
    }));

    // Third deploy is the current code
    expect(cdkMock.mocks.deploy).toHaveBeenCalledWith(expect.objectContaining({
      app: 'node test/test-data/xxxxx.test-with-snapshot.js',
      stacks: ['test-stack', 'new-test-stack'],
    }));

    // Git checkout was called for each tag
    expect(spawnSyncMock).toHaveBeenCalledWith(
      'git', ['-C', expect.any(String), 'checkout', 'v2.150.0', '--', 'xxxxx.test-with-snapshot.js.snapshot'],
      expect.anything(),
    );
    expect(spawnSyncMock).toHaveBeenCalledWith(
      'git', ['-C', expect.any(String), 'checkout', 'v2.151.0', '--', 'xxxxx.test-with-snapshot.js.snapshot'],
      expect.anything(),
    );
  });

  test('updateFromTags fails fast if snapshot does not exist at tag', async () => {
    // GIVEN - git checkout fails (snapshot doesn't exist at tag)
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValue({
      status: 1,
      stderr: Buffer.from('error: pathspec did not match'),
      stdout: Buffer.from(''),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });
    jest.spyOn(process.stderr, 'write').mockImplementation(() => true);

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });

    // THEN
    await expect(integTest.runIntegTestCase({
      updateFromTags: ['v2.999.0'],
    })).rejects.toThrow(/Snapshot does not exist at tag 'v2.999.0'/);

    // No deploys should have been attempted
    expect(cdkMock.mocks.deploy).not.toHaveBeenCalled();
  });

  test('updateFromTags skips normal merge-base workflow', async () => {
    // GIVEN - mock git checkout to succeed
    spawnSyncMock = jest.spyOn(child_process, 'spawnSync').mockReturnValue({
      status: 0,
      stderr: Buffer.from(''),
      stdout: Buffer.from(''),
      pid: 123,
      output: ['stdout', 'stderr'],
      signal: null,
    });

    // WHEN
    const integTest = new IntegTestRunner({
      cdk: cdkMock.cdk,
      region: 'eu-west-1',
      test: new IntegTest({
        fileName: 'test/test-data/xxxxx.test-with-snapshot.js',
        discoveryRoot: 'test/test-data',
      }),
      TESTING_usingMocks: true,
      TESTING_useComparisonOutputDirectory: true,
    });
    await integTest.runIntegTestCase({
      updateFromTags: ['v2.150.0'],
    });

    // THEN - no merge-base git commands (no 'remote show origin', no 'merge-base')
    expect(spawnSyncMock).not.toHaveBeenCalledWith(
      'git', expect.arrayContaining(['remote', 'show', 'origin']),
      expect.anything(),
    );
    expect(spawnSyncMock).not.toHaveBeenCalledWith(
      'git', expect.arrayContaining(['merge-base']),
      expect.anything(),
    );
  });
});
