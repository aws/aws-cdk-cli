// We need to mock the chokidar library, used by 'cdk watch'
const mockChokidarWatcherOn = jest.fn();
const fakeChokidarWatcher = {
  on: mockChokidarWatcherOn,
};
const fakeChokidarWatcherOn = {
  get readyCallback(): () => Promise<void> {
    expect(mockChokidarWatcherOn.mock.calls.length).toBeGreaterThanOrEqual(1);
    // The call to the first 'watcher.on()' in the production code is the one we actually want here.
    // This is a pretty fragile, but at least with this helper class,
    // we would have to change it only in one place if it ever breaks
    const firstCall = mockChokidarWatcherOn.mock.calls[0];
    // let's make sure the first argument is the 'ready' event,
    // just to be double safe
    expect(firstCall[0]).toBe('ready');
    // the second argument is the callback
    return firstCall[1];
  },

  get fileEventCallback(): (
  event: 'add' | 'addDir' | 'change' | 'unlink' | 'unlinkDir',
  path: string,
  ) => Promise<void> {
    expect(mockChokidarWatcherOn.mock.calls.length).toBeGreaterThanOrEqual(2);
    const secondCall = mockChokidarWatcherOn.mock.calls[1];
    // let's make sure the first argument is not the 'ready' event,
    // just to be double safe
    expect(secondCall[0]).not.toBe('ready');
    // the second argument is the callback
    return secondCall[1];
  },
};

const mockChokidarWatch = jest.fn();
jest.mock('chokidar', () => ({
  watch: mockChokidarWatch,
}));
const fakeChokidarWatch = {
  get watchPaths(): string[] {
    expect(mockChokidarWatch.mock.calls.length).toBe(1);
    // the watch paths are the first parameter to the 'watch()' call
    return mockChokidarWatch.mock.calls[0][0];
  },

  get ignoredFn(): (path: string, stats?: Stats) => boolean {
    expect(mockChokidarWatch.mock.calls.length).toBe(1);
    // the ignored function is a property of the second parameter to the 'watch()' call
    const chokidarWatchOpts = mockChokidarWatch.mock.calls[0][1];
    return chokidarWatchOpts.ignored;
  },
};

// Chokidar v4 invokes the `ignored` callback with the file system stats of the
// entry being considered, which the matcher uses to distinguish files from
// directories (a directory is traversed even when it doesn't itself match a
// file glob, so nested matching files can be discovered).
const FILE = { isFile: () => true, isDirectory: () => false } as unknown as Stats;
const DIR = { isFile: () => false, isDirectory: () => true } as unknown as Stats;

jest.setTimeout(30_000);

import type { Stats } from 'fs';
import * as os from 'os';
import * as path from 'path';
import * as cdkAssets from '@aws-cdk/cdk-assets-lib';
import * as cxapi from '@aws-cdk/cloud-assembly-api';
import * as cxschema from '@aws-cdk/cloud-assembly-schema';
import { Manifest, RequireApproval } from '@aws-cdk/cloud-assembly-schema';
import type { DeploymentMethod } from '@aws-cdk/toolkit-lib';
import { ExpandStackSelection, StackSelectionStrategy, Toolkit, ToolkitError } from '@aws-cdk/toolkit-lib';
import type { CloudFormationClientResolvedConfig, CreateChangeSetInput, CreateChangeSetOutput, DeleteChangeSetInput, DeleteChangeSetOutput, DescribeChangeSetInput, DescribeChangeSetOutput, ServiceInputTypes, ServiceOutputTypes } from '@aws-sdk/client-cloudformation';
import { CreateChangeSetCommand, DeleteChangeSetCommand, DescribeChangeSetCommand, DescribeStacksCommand, ExecuteChangeSetCommand, GetTemplateCommand, StackStatus } from '@aws-sdk/client-cloudformation';
import { GetParameterCommand } from '@aws-sdk/client-ssm';
import type { AwsStub } from 'aws-sdk-client-mock';
import chalk from 'chalk';
import * as fs from 'fs-extra';
import { type Template, type SdkProvider, ResourceImporter, StackAssembly, WorkGraphBuilder } from '../../lib/api';
import { mustMatch, selectExact, selectOnlySingle, selectWithUpstream } from '../../lib/api';
import { Bootstrapper, type BootstrapSource } from '../../lib/api/bootstrap';
import type {
  DeployStackResult,
  SuccessfulDeployStackResult,
  DeployStackOptions,
  DestroyStackOptions,
  RollbackStackOptions,
  RollbackStackResult,
} from '../../lib/api/deployments';
import {
  Deployments,
} from '../../lib/api/deployments';
import { Mode } from '../../lib/api/plugin';
import type { Tag } from '../../lib/api/tags';
import type { DestroyStackResult } from '../../lib/api-private';
import { asIoHelper } from '../../lib/api-private';
import { CdkToolkit } from '../../lib/cli/cdk-toolkit';
import { CliIoHost } from '../../lib/cli/io-host';
import { Configuration } from '../../lib/cli/user-configuration';
import { StackActivityProgress } from '../../lib/commands/deploy';
import { flatten } from '../../lib/util';
import { instanceMockFrom } from '../_helpers/as-mock';
import type { TestStackArtifact } from '../_helpers/assembly';
import { MockCloudExecutable } from '../_helpers/assembly';
import { expectIoMsg } from '../_helpers/io-host';
import {
  mockCloudFormationClient,
  MockSdk,
  MockSdkProvider,
  mockSSMClient,
  restoreSdkMocksToDefault,
} from '../_helpers/mock-sdk';
import { promiseWithResolvers } from '../_helpers/promises';

const defaultBootstrapSource: BootstrapSource = { source: 'default' };
const bootstrapEnvironmentMock = jest.spyOn(Bootstrapper.prototype, 'bootstrapEnvironment');
let cloudExecutable: MockCloudExecutable;
let ioHost = CliIoHost.instance();
let ioHelper = asIoHelper(ioHost, 'deploy');
let notifySpy = jest.spyOn(ioHost, 'notify');
let requestSpy = jest.spyOn(ioHost, 'requestResponse').mockResolvedValue(true);

beforeEach(async () => {
  jest.resetAllMocks();
  restoreSdkMocksToDefault();

  new ChangeSetState().installUsingAwsMock(mockCloudFormationClient);

  mockChokidarWatch.mockReturnValue(fakeChokidarWatcher);
  // on() in chokidar's Watcher returns 'this'
  mockChokidarWatcherOn.mockReturnValue(fakeChokidarWatcher);

  bootstrapEnvironmentMock.mockResolvedValue({
    noOp: false,
    outputs: {},
    type: 'did-deploy-stack',
    stackArn: 'fake-arn',
    deleteFailures: [],
    stabilizingResources: [],
  });

  cloudExecutable = await MockCloudExecutable.create({
    stacks: [MockStack.MOCK_STACK_A, MockStack.MOCK_STACK_B],
    nestedAssemblies: [
      {
        stacks: [MockStack.MOCK_STACK_C],
      },
    ],
  });

  ioHost = CliIoHost.instance();
  ioHelper = asIoHelper(ioHost, 'deploy');
  ioHost.isCI = false;
  notifySpy = jest.spyOn(ioHost, 'notify');
  // Confirmation prompts are answered "yes" by default; the IoHost returns the
  // answer (it no longer throws on decline), so the action decides. Tests that
  // exercise a decline override this with `false`.
  requestSpy = jest.spyOn(ioHost, 'requestResponse').mockResolvedValue(true);
});

function defaultToolkitSetup(deployments = new FakeCloudFormation({
  'Test-Stack-A': { Foo: 'Bar' },
  'Test-Stack-B': { Baz: 'Zinga!' },
  'Test-Stack-C': { Baz: 'Zinga!' },
})) {
  return new CdkToolkit({
    ioHost,
    cloudExecutable,
    configuration: cloudExecutable.configuration,
    sdkProvider: cloudExecutable.sdkProvider,
    deployments,
  });
}

const mockSdk = new MockSdk();

describe('bootstrap', () => {
  test('accepts qualifier from context', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();
    const configuration = await Configuration.fromArgs(ioHelper);
    configuration.context.set('@aws-cdk/core:bootstrapQualifier', 'abcde');

    // WHEN
    await toolkit.bootstrap(['aws://56789/south-pole'], {
      source: defaultBootstrapSource,
      parameters: {
        qualifier: configuration.context.get('@aws-cdk/core:bootstrapQualifier'),
      },
    });

    // THEN
    expect(bootstrapEnvironmentMock).toHaveBeenCalledWith(expect.anything(), expect.anything(), {
      parameters: {
        qualifier: 'abcde',
      },
      source: defaultBootstrapSource,
    });
  });

  test('warns about resources still stabilizing in Express Mode', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();
    bootstrapEnvironmentMock.mockResolvedValue({
      noOp: false,
      outputs: {},
      type: 'did-deploy-stack',
      stackArn: 'fake-arn',
      deleteFailures: [],
      stabilizingResources: [
        { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
      ],
    });

    // WHEN
    await toolkit.bootstrap(['aws://56789/south-pole'], {
      source: defaultBootstrapSource,
      express: true,
    });

    // THEN
    expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_W9902',
      message: expect.stringContaining('still stabilizing: MyBucket'),
    }));
  });

  test('does not warn about stabilizing resources when not in Express Mode', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();
    bootstrapEnvironmentMock.mockResolvedValue({
      noOp: false,
      outputs: {},
      type: 'did-deploy-stack',
      stackArn: 'fake-arn',
      deleteFailures: [],
      stabilizingResources: [
        { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
      ],
    });

    // WHEN
    await toolkit.bootstrap(['aws://56789/south-pole'], {
      source: defaultBootstrapSource,
    });

    // THEN
    expect(notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_W9902',
    }));
  });
});

describe('list', () => {
  test('smoke test for list', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();

    // WHEN
    const result = await toolkit.list([]);

    // THEN
    expect(result).toEqual(0); // Exit code

    // The `list` toolkit action emits a single CDK_TOOLKIT_I2901 result message
    // carrying the selected stacks; the CLI renders it (see formatStackList).
    const listMsg = notifySpy.mock.calls
      .map(call => call[0])
      .find((m: any) => m.code === 'CDK_TOOLKIT_I2901');
    if (!listMsg) {
      throw new Error('expected a CDK_TOOLKIT_I2901 message to be emitted');
    }
    expect(listMsg.message.split('\n').sort()).toEqual([
      'Test-Stack-A-Display-Name',
      'Test-Stack-A/Test-Stack-C',
      'Test-Stack-B',
    ]);
  });
});

describe('deploy', () => {
  test('sets requireDeployApproval on CliIoHost', async () => {
    const toolkit = defaultToolkitSetup();
    const requireApproval = RequireApproval.ANYCHANGE;
    await toolkit.deploy({
      selector: selectWithUpstream('**'),
      deploymentMethod: { method: 'change-set' },
      requireApproval,
    });

    expect(ioHost.requireDeployApproval).toEqual(requireApproval);
  });

  test('any-change approval shows stack diff when there are no security changes', async () => {
    const toolkit = defaultToolkitSetup();
    requestSpy = jest.spyOn(ioHost, 'requestResponse').mockResolvedValue(true);
    await toolkit.deploy({
      selector: selectWithUpstream('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.ANYCHANGE,
    });

    // The confirmation prompt should use the non-security motivation and report no permission changes
    expect(requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I5060',
      message: expect.stringContaining('Stack includes updates'),
      data: expect.objectContaining({
        motivation: 'Stack includes updates',
        permissionChangeType: 'none',
      }),
    }));
  });

  describe('two-phase deploy with change-set approval', () => {
    test('calls prepareStack then execute-change-set when approval is required', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
      });
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.ANYCHANGE,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN
      expect(mockCfnDeployments.prepareStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.prepareStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'change-set' }),
        }),
      );
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'execute-change-set' }),
        }),
      );
    });

    test('always creates change set upfront with method=change-set even when requireApproval is never', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
      });
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — prepare + execute
      expect(mockCfnDeployments.prepareStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.prepareStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'change-set' }),
        }),
      );
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'execute-change-set' }),
        }),
      );
    });

    test('does not create change set for approval with method=direct', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.ANYCHANGE,
        deploymentMethod: { method: 'direct' },
      });

      // THEN — only one call with direct method
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: { method: 'direct' },
        }),
      );
    });

    test('passes express flag through to deployStack', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'direct' },
        express: true,
      });

      // THEN
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          express: true,
        }),
      );
    });

    test('warns about resources still stabilizing in Express Mode', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [
          { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
        ],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'direct' },
        express: true,
      });

      // THEN
      expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5902',
        message: expect.stringContaining('still stabilizing: MyBucket'),
      }));
    });

    test('does not warn about stabilizing resources when not in Express Mode', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.deployStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [
          { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
        ],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'direct' },
      });

      // THEN
      expect(notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5902',
      }));
    });

    test('skips deploy when prepare returns noOp', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.deployStack.mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: true,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.ANYCHANGE,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — only the prepare call, no execute
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(1);
    });

    test('noOp deploy still prints outputs, deployment time, and stack ARN', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: true,
        outputs: { BucketName: 'my-bucket' },
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — no execute call since noOp
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(0);

      // AND — outputs, stack ARN, deployment time, and success message are printed
      const messages = notifySpy.mock.calls.map((c: any) => c[0]?.message).filter(Boolean);
      expect(messages.some((m: string) => m.includes('(no changes)'))).toBe(true);
      expect(messages.some((m: string) => m.includes('Deployment time'))).toBe(true);
      expect(messages.some((m: string) => m.includes('BucketName'))).toBe(true);
      expect(messages.some((m: string) => m.includes('arn:aws:cloudformation:region:account:stack/test-stack'))).toBe(true);
      expect(messages.some((m: string) => m.includes('Total time'))).toBe(true);
    });

    test('noOp deploy skips the require-approval prompt', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: true,
        outputs: {},
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      requestSpy = jest.spyOn(ioHost, 'requestResponse').mockResolvedValue(true);

      // WHEN — ANYCHANGE would normally prompt for approval, but a no-op change
      // set means there is nothing for the user to approve.
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.ANYCHANGE,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — no CDK_TOOLKIT_I5060 request was issued
      expect(requestSpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_I5060',
      }));
    });

    test('noOp deploy still writes outputs-file', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: true,
        outputs: { BucketName: 'my-bucket' },
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        deleteFailures: [],
        stabilizingResources: [],
      });

      const outputsFile = path.join(os.tmpdir(), `cdk-outputs-${Date.now()}.json`);
      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      try {
        // WHEN
        await cdkToolkit.deploy({
          selector: selectWithUpstream('Test-Stack-A-Display-Name'),
          requireApproval: RequireApproval.NEVER,
          deploymentMethod: { method: 'change-set' },
          outputsFile,
        });

        // THEN — outputs file was written with the stack outputs
        const contents = JSON.parse(fs.readFileSync(outputsFile, 'utf-8'));
        expect(contents).toEqual({
          'Test-Stack-A': { BucketName: 'my-bucket' },
        });
      } finally {
        fs.removeSync(outputsFile);
      }
    });

    test('cleans up change set when approval is rejected', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'my-change-set', $metadata: {} },
      });

      // Reject approval: the IoHost returns false and the deploy aborts itself.
      requestSpy.mockResolvedValue(false);

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await expect(cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.ANYCHANGE,
        deploymentMethod: { method: 'change-set' },
      })).rejects.toThrow(/Deployment cancelled/);

      // THEN
      expect(mockCfnDeployments.cleanupChangeSet).toHaveBeenCalledWith(
        expect.anything(),
        'my-change-set',
      );
    });

    test('prepare-change-set skips deploy loop and returns prepare result', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'change-set', execute: false },
      });

      // THEN — prepare only, no deployStack call
      expect(mockCfnDeployments.prepareStack).toHaveBeenCalledTimes(1);
      expect(mockCfnDeployments.deployStack).not.toHaveBeenCalled();
    });

    test('falls back to original method on retry after rollback', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.readCurrentTemplate.mockResolvedValue({});
      mockCfnDeployments.prepareStack.mockResolvedValue({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stackArn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
      });
      // First deploy: needs rollback. Second deploy: succeeds.
      mockCfnDeployments.deployStack
        .mockResolvedValueOnce({ type: 'failpaused-need-rollback-first', status: 'UPDATE_ROLLBACK_FAILED', reason: 'not-norollback' })
        .mockResolvedValueOnce({ type: 'did-deploy-stack', noOp: false, outputs: {}, stackArn: 'stackArn', deleteFailures: [], stabilizingResources: [] });
      mockCfnDeployments.rollbackStack.mockResolvedValue({ success: true, stackArn: 'stackArn' });

      // Auto-confirm rollback prompt
      requestSpy.mockResolvedValue(true);

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — first call uses execute-change-set, second uses original change-set method
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledTimes(2);
      expect(mockCfnDeployments.deployStack).toHaveBeenNthCalledWith(1,
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'execute-change-set' }),
        }),
      );
      expect(mockCfnDeployments.deployStack).toHaveBeenNthCalledWith(2,
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'change-set' }),
        }),
      );
    });
  });

  describe('with method=execute-change-set', () => {
    test('delegates to toolkit-lib without synthesizing or calling deployStack', async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy').mockResolvedValue(undefined as any);

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyCS' },
      });

      // THEN - delegates to toolkit-lib and bypasses the legacy deployStack path
      expect(toolkitDeploySpy).toHaveBeenCalledWith(
        cloudExecutable,
        expect.objectContaining({
          deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyCS' },
          parameters: undefined,
        }),
      );
      expect(mockCfnDeployments.deployStack).not.toHaveBeenCalled();
      expect(mockCfnDeployments.prepareStack).not.toHaveBeenCalled();
    });
  });

  test('fails when no valid stack names are given', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();

    // WHEN
    await expect(() =>
      toolkit.deploy({
        selector: mustMatch(selectWithUpstream('Test-Stack-D')),
        deploymentMethod: { method: 'change-set' },
      }),
    ).rejects.toThrow('No stacks match the name(s) Test-Stack-D');
  });

  describe('with hotswap deployment', () => {
    test("passes through the 'hotswap' option to CloudFormationDeployments.deployStack()", async () => {
      // GIVEN
      const mockCfnDeployments = instanceMockFrom(Deployments);
      mockCfnDeployments.deployStack.mockReturnValue(
        Promise.resolve({
          type: 'did-deploy-stack',
          noOp: false,
          outputs: {},
          stackArn: 'stackArn',
          deleteFailures: [],
          stabilizingResources: [],
          stackArtifact: instanceMockFrom(cxapi.CloudFormationStackArtifact),
        }),
      );
      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: mockCfnDeployments,
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        requireApproval: RequireApproval.NEVER,
        deploymentMethod: {
          method: 'hotswap',
          fallback: { method: 'change-set' },
        },
      });

      // THEN
      expect(mockCfnDeployments.deployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: {
            method: 'hotswap',
            fallback: { method: 'change-set' },
          },
        }),
      );
    });
  });

  describe('makes correct CloudFormation calls', () => {
    test('without options', async () => {
      // GIVEN
      const toolkit = defaultToolkitSetup();

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A', 'Test-Stack-B'),
        deploymentMethod: { method: 'change-set' },
      });
    });

    test('with stacks all stacks specified as double wildcard', async () => {
      // GIVEN
      const toolkit = defaultToolkitSetup();

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream('**'),
        deploymentMethod: { method: 'change-set' },
      });
    });

    test('with one stack specified', async () => {
      // GIVEN
      const toolkit = defaultToolkitSetup();

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        deploymentMethod: { method: 'change-set' },
      });
    });

    test('uses display names to reference assets', async () => {
      // GIVEN
      cloudExecutable = await MockCloudExecutable.create({
        stacks: [MockStack.MOCK_STACK_WITH_ASSET],
      });
      const toolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: new FakeCloudFormation({}),
      });

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream(MockStack.MOCK_STACK_WITH_ASSET.stackName),
        deploymentMethod: { method: 'change-set' },
      });

      // THEN
      expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Building Asset Display Name') }));
      expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('Publishing Asset Display Name (desto)') }));
    });

    test('force flag is passed to asset publishing', async () => {
      // GIVEN
      cloudExecutable = await MockCloudExecutable.create({
        stacks: [MockStack.MOCK_STACK_WITH_ASSET],
      });
      const toolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: new FakeCloudFormation({}),
      });

      const publishEntry = jest.spyOn(cdkAssets.AssetPublishing.prototype, 'publishEntry');

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream(MockStack.MOCK_STACK_WITH_ASSET.stackName),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(publishEntry).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        force: true,
      }));

      publishEntry.mockRestore();
    });

    describe('assetBuildConcurrency', () => {
      let buildSpy: jest.SpyInstance;

      afterEach(() => {
        buildSpy?.mockRestore();
      });

      test('is passed when assetParallelism is true', async () => {
        cloudExecutable = await MockCloudExecutable.create({
          stacks: [MockStack.MOCK_STACK_WITH_ASSET],
        });
        const deployments = new FakeCloudFormation({});

        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments,
        });

        await toolkit.deploy({
          selector: selectWithUpstream(MockStack.MOCK_STACK_WITH_ASSET.stackName),
          deploymentMethod: { method: 'change-set' },
          assetParallelism: true,
          assetBuildConcurrency: 4,
        });

        expect(mockWorkGraph.doParallel).toHaveBeenCalledWith(
          expect.objectContaining({
            'asset-build': 4,
          }),
          expect.anything(),
        );
      });

      test('is ignored when assetParallelism is false', async () => {
        cloudExecutable = await MockCloudExecutable.create({
          stacks: [MockStack.MOCK_STACK_WITH_ASSET],
        });
        const deployments = new FakeCloudFormation({});

        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments,
        });

        await toolkit.deploy({
          selector: selectWithUpstream(MockStack.MOCK_STACK_WITH_ASSET.stackName),
          deploymentMethod: { method: 'change-set' },
          assetParallelism: false,
          assetBuildConcurrency: 4,
        });

        expect(mockWorkGraph.doParallel).toHaveBeenCalledWith(
          expect.objectContaining({
            'asset-build': 1,
          }),
          expect.anything(),
        );
      });

      test.each([
        true,
        false,
        undefined,
      ])('defaults to 1 when assetParallelism=%s and assetBuildConcurrency is not specified', async (assetParallelism) => {
        cloudExecutable = await MockCloudExecutable.create({
          stacks: [MockStack.MOCK_STACK_WITH_ASSET],
        });
        const deployments = new FakeCloudFormation({});

        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments,
        });

        await toolkit.deploy({
          selector: selectWithUpstream(MockStack.MOCK_STACK_WITH_ASSET.stackName),
          deploymentMethod: { method: 'change-set' },
          assetParallelism,
        });

        expect(mockWorkGraph.doParallel).toHaveBeenCalledWith(
          expect.objectContaining({
            'asset-build': 1,
          }),
          expect.anything(),
        );
      });
    });

    test('with stacks all stacks specified as wildcard', async () => {
      // GIVEN
      const toolkit = defaultToolkitSetup();

      // WHEN
      await toolkit.deploy({
        selector: selectWithUpstream('*'),
        deploymentMethod: { method: 'change-set' },
      });
    });

    describe('sns notification arns', () => {
      beforeEach(async () => {
        cloudExecutable = await MockCloudExecutable.create({
          stacks: [
            MockStack.MOCK_STACK_A,
            MockStack.MOCK_STACK_B,
            MockStack.MOCK_STACK_WITH_NOTIFICATION_ARNS,
            MockStack.MOCK_STACK_WITH_BAD_NOTIFICATION_ARNS,
          ],
        });
      });

      test('with sns notification arns as options', async () => {
        // GIVEN
        const notificationArns = [
          'arn:aws:sns:us-east-2:444455556666:MyTopic',
          'arn:aws:sns:eu-west-1:111155556666:my-great-topic',
        ];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-A': { Foo: 'Bar' },
            },
            notificationArns,
          ),
        });

        // WHEN
        await toolkit.deploy({
          // Stacks should be selected by their hierarchical ID, which is their displayName, not by the stack ID.
          selector: selectWithUpstream('Test-Stack-A-Display-Name'),
          notificationArns,
          deploymentMethod: { method: 'change-set' },
        });
      });

      test('fail with incorrect sns notification arns as options', async () => {
        // GIVEN
        const notificationArns = ['arn:::cfn-my-cool-topic'];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-A': { Foo: 'Bar' },
            },
            notificationArns,
          ),
        });

        // WHEN
        await expect(() =>
          toolkit.deploy({
            // Stacks should be selected by their hierarchical ID, which is their displayName, not by the stack ID.
            selector: selectWithUpstream('Test-Stack-A-Display-Name'),
            notificationArns,
            deploymentMethod: { method: 'change-set' },
          }),
        ).rejects.toThrow('Notification arn arn:::cfn-my-cool-topic is not a valid arn for an SNS topic');
      });

      test('with sns notification arns in the executable', async () => {
        // GIVEN
        const expectedNotificationArns = ['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic'];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-Notification-Arns': { Foo: 'Bar' },
            },
            expectedNotificationArns,
          ),
        });

        // WHEN
        await toolkit.deploy({
          selector: selectWithUpstream('Test-Stack-Notification-Arns'),
          deploymentMethod: { method: 'change-set' },
        });
      });

      test('fail with incorrect sns notification arns in the executable', async () => {
        // GIVEN
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation({
            'Test-Stack-Bad-Notification-Arns': { Foo: 'Bar' },
          }),
        });

        // WHEN
        await expect(() =>
          toolkit.deploy({
            selector: selectWithUpstream('Test-Stack-Bad-Notification-Arns'),
            deploymentMethod: { method: 'change-set' },
          }),
        ).rejects.toThrow('Notification arn arn:1337:123456789012:sns:bad is not a valid arn for an SNS topic');
      });

      test('with sns notification arns in the executable and as options', async () => {
        // GIVEN
        const notificationArns = [
          'arn:aws:sns:us-east-2:444455556666:MyTopic',
          'arn:aws:sns:eu-west-1:111155556666:my-great-topic',
        ];

        const expectedNotificationArns = notificationArns.concat([
          'arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic',
        ]);
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-Notification-Arns': { Foo: 'Bar' },
            },
            expectedNotificationArns,
          ),
        });

        // WHEN
        await toolkit.deploy({
          selector: selectWithUpstream('Test-Stack-Notification-Arns'),
          notificationArns,
          deploymentMethod: { method: 'change-set' },
        });
      });

      test('fail with incorrect sns notification arns in the executable and incorrect sns notification arns as options', async () => {
        // GIVEN
        const notificationArns = ['arn:::cfn-my-cool-topic'];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-Bad-Notification-Arns': { Foo: 'Bar' },
            },
            notificationArns,
          ),
        });

        // WHEN
        await expect(() =>
          toolkit.deploy({
            selector: selectWithUpstream('Test-Stack-Bad-Notification-Arns'),
            notificationArns,
            deploymentMethod: { method: 'change-set' },
          }),
        ).rejects.toThrow('Notification arn arn:::cfn-my-cool-topic is not a valid arn for an SNS topic');
      });

      test('fail with incorrect sns notification arns in the executable and correct sns notification arns as options', async () => {
        // GIVEN
        const notificationArns = ['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic'];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-Bad-Notification-Arns': { Foo: 'Bar' },
            },
            notificationArns,
          ),
        });

        // WHEN
        await expect(() =>
          toolkit.deploy({
            selector: selectWithUpstream('Test-Stack-Bad-Notification-Arns'),
            notificationArns,
            deploymentMethod: { method: 'change-set' },
          }),
        ).rejects.toThrow('Notification arn arn:1337:123456789012:sns:bad is not a valid arn for an SNS topic');
      });

      test('fail with correct sns notification arns in the executable and incorrect sns notification arns as options', async () => {
        // GIVEN
        const notificationArns = ['arn:::cfn-my-cool-topic'];
        const toolkit = new CdkToolkit({
          ioHost,
          cloudExecutable,
          configuration: cloudExecutable.configuration,
          sdkProvider: cloudExecutable.sdkProvider,
          deployments: new FakeCloudFormation(
            {
              'Test-Stack-Notification-Arns': { Foo: 'Bar' },
            },
            notificationArns,
          ),
        });

        // WHEN
        await expect(() =>
          toolkit.deploy({
            selector: selectWithUpstream('Test-Stack-Notification-Arns'),
            notificationArns,
            deploymentMethod: { method: 'change-set' },
          }),
        ).rejects.toThrow('Notification arn arn:::cfn-my-cool-topic is not a valid arn for an SNS topic');
      });
    });
  });

  test('emits resource counters', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();

    // WHEN
    await toolkit.deploy({
      selector: selectWithUpstream('Test-Stack-B'),
      deploymentMethod: { method: 'change-set' },
    });

    // THEN
    const deploy = notifySpy.mock.calls.map(cs => cs[0]).filter(c => c.code === 'CDK_CLI_I3001');
    expect(deploy).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({
        counters: expect.objectContaining({
          resources: 1,
        }),
      }),
    }));
  });

  test('globless bootstrap uses environment without question', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();

    // WHEN
    await toolkit.bootstrap(['aws://56789/south-pole'], {
      source: defaultBootstrapSource,
    });

    // THEN
    expect(bootstrapEnvironmentMock).toHaveBeenCalledWith(
      {
        account: '56789',
        region: 'south-pole',
        name: 'aws://56789/south-pole',
      },
      expect.anything(),
      expect.anything(),
    );
    expect(bootstrapEnvironmentMock).toHaveBeenCalledTimes(1);
  });

  test('globby bootstrap uses whats in the stacks', async () => {
    // GIVEN
    const toolkit = defaultToolkitSetup();
    cloudExecutable.configuration.settings.set(['app'], 'something');

    // WHEN
    await toolkit.bootstrap(['aws://*/bermuda-triangle-1'], {
      source: defaultBootstrapSource,
    });

    // THEN
    expect(bootstrapEnvironmentMock).toHaveBeenCalledWith(
      {
        account: '123456789012',
        region: 'bermuda-triangle-1',
        name: 'aws://123456789012/bermuda-triangle-1',
      },
      expect.anything(),
      expect.anything(),
    );
    expect(bootstrapEnvironmentMock).toHaveBeenCalledTimes(1);
  });

  test('bootstrap can be invoked without the --app argument', async () => {
    // GIVEN
    cloudExecutable.configuration.settings.clear();
    const mockSynthesize = jest.fn();
    cloudExecutable.synthesize = mockSynthesize;

    const toolkit = defaultToolkitSetup();

    // WHEN
    await toolkit.bootstrap(['aws://123456789012/west-pole'], {
      source: defaultBootstrapSource,
    });

    // THEN
    expect(bootstrapEnvironmentMock).toHaveBeenCalledWith(
      {
        account: '123456789012',
        region: 'west-pole',
        name: 'aws://123456789012/west-pole',
      },
      expect.anything(),
      expect.anything(),
    );
    expect(bootstrapEnvironmentMock).toHaveBeenCalledTimes(1);

    expect(cloudExecutable.hasApp).toEqual(false);
    expect(mockSynthesize).not.toHaveBeenCalled();
  });

  describe('readCurrentTemplate', () => {
    let template: any;
    let mockCloudExecutable: MockCloudExecutable;
    let sdkProvider: SdkProvider;
    let mockForEnvironment: any;
    beforeEach(async () => {
      jest.resetAllMocks();
      template = {
        Resources: {
          Func: {
            Type: 'AWS::Lambda::Function',
            Properties: {
              Key: 'Value',
            },
          },
        },
      };
      mockCloudExecutable = await MockCloudExecutable.create({
        stacks: [
          {
            stackName: 'Test-Stack-C',
            template,
            properties: {
              assumeRoleArn: 'bloop:${AWS::Region}:${AWS::AccountId}',
              lookupRole: {
                arn: 'bloop-lookup:${AWS::Region}:${AWS::AccountId}',
                requiresBootstrapStackVersion: 5,
                bootstrapStackVersionSsmParameter: '/bootstrap/parameter',
              },
            },
          },
          {
            stackName: 'Test-Stack-A',
            template,
            properties: {
              assumeRoleArn: 'bloop:${AWS::Region}:${AWS::AccountId}',
            },
          },
        ],
      });
      sdkProvider = mockCloudExecutable.sdkProvider;
      mockForEnvironment = jest
        .spyOn(sdkProvider, 'forEnvironment')
        .mockResolvedValue({ sdk: mockSdk, didAssumeRole: true });
      mockCloudFormationClient
        .on(GetTemplateCommand)
        .resolves({
          TemplateBody: JSON.stringify(template),
        })
        .on(DescribeStacksCommand)
        .resolves({
          Stacks: [
            {
              StackName: 'Test-Stack-C',
              StackId: 'arn:aws:cloudformation:here:123456789012:stack/Test-Stack-C/some-id',
              StackStatus: StackStatus.CREATE_COMPLETE,
              CreationTime: new Date(),
            },
            {
              StackName: 'Test-Stack-A',
              StackId: 'arn:aws:cloudformation:here:123456789012:stack/Test-Stack-A/some-id',
              StackStatus: StackStatus.CREATE_COMPLETE,
              CreationTime: new Date(),
            },
          ],
        });
    });

    test('lookup role is used', async () => {
      // GIVEN
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '6' } });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-C'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(mockSSMClient).toHaveReceivedCommandWith(GetParameterCommand, {
        Name: '/bootstrap/parameter',
      });
      expect(mockForEnvironment).toHaveBeenCalledTimes(2);
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop-lookup:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
    });

    test('fallback to deploy role if bootstrap stack version is not valid', async () => {
      // GIVEN
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '1' } });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-C'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(flatten(notifySpy.mock.calls)).toEqual(
        expect.arrayContaining([
          expectIoMsg(
            expect.stringContaining("Bootstrap stack version '5' is required, found version '1'. To get rid of this error, please upgrade to bootstrap version >= 5"),
          ),
        ]),
      );
      expect(mockSSMClient).toHaveReceivedCommandWith(GetParameterCommand, {
        Name: '/bootstrap/parameter',
      });
      expect(mockForEnvironment).toHaveBeenCalledTimes(3);
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop-lookup:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        3,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
    });

    test('fallback to deploy role if bootstrap version parameter not found', async () => {
      // GIVEN
      mockSSMClient.on(GetParameterCommand).callsFake(() => {
        const e: any = new Error('not found');
        e.code = e.name = 'ParameterNotFound';
        throw e;
      });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-C'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(flatten(notifySpy.mock.calls)).toEqual(
        expect.arrayContaining([expectIoMsg(expect.stringMatching(/SSM parameter.*not found./))]),
      );
      expect(mockForEnvironment).toHaveBeenCalledTimes(3);
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop-lookup:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        3,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
    });

    test('fallback to deploy role if forEnvironment throws', async () => {
      // GIVEN
      // throw error for the 'prepareSdkWithLookupRoleFor' call (second call, after the prepare phase) and succeed for the rest
      mockForEnvironment = jest.spyOn(sdkProvider, 'forEnvironment')
        .mockResolvedValueOnce({ sdk: mockSdk, didAssumeRole: true })
        .mockImplementationOnce(() => {
          throw new Error('TheErrorThatGetsThrown');
        });

      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-C'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(mockSSMClient).not.toHaveReceivedAnyCommand();
      expect(flatten(notifySpy.mock.calls)).toEqual(
        expect.arrayContaining([expectIoMsg(expect.stringMatching(/TheErrorThatGetsThrown/))]),
      );
      expect(mockForEnvironment).toHaveBeenCalledTimes(3);
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop-lookup:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        3,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        0,
        {
          assumeRoleArn: 'bloop:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
    });

    test('dont lookup bootstrap version parameter if default credentials are used', async () => {
      // GIVEN
      mockForEnvironment = jest.fn().mockImplementation(() => {
        return { sdk: mockSdk, didAssumeRole: false };
      });
      mockCloudExecutable.sdkProvider.forEnvironment = mockForEnvironment;
      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-C'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(flatten(notifySpy.mock.calls)).toEqual(
        expect.arrayContaining([
          expectIoMsg(expect.stringMatching(/Lookup role.*was not assumed. Proceeding with default credentials./)),
        ]),
      );
      expect(mockSSMClient).not.toHaveReceivedAnyCommand();
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        1,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        Mode.ForWriting,
        expect.objectContaining({
          assumeRoleArn: 'bloop:here:123456789012',
        }),
      );
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        Mode.ForReading,
        {
          assumeRoleArn: 'bloop-lookup:here:123456789012',
          assumeRoleExternalId: undefined,
        },
      );
    });

    test('do not print warnings if lookup role not provided in stack artifact', async () => {
      // GIVEN
      const cdkToolkit = new CdkToolkit({
        ioHost,
        cloudExecutable: mockCloudExecutable,
        configuration: mockCloudExecutable.configuration,
        sdkProvider: mockCloudExecutable.sdkProvider,
        deployments: new Deployments({
          sdkProvider: mockCloudExecutable.sdkProvider,
          ioHelper,
        }),
      });

      // WHEN
      await cdkToolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A'),
        deploymentMethod: { method: 'change-set' },
        force: true,
      });

      // THEN
      expect(flatten(notifySpy.mock.calls)).not.toEqual(
        expect.arrayContaining([
          expect.stringMatching(/Could not assume/),
          expect.stringMatching(/please upgrade to bootstrap version/),
        ]),
      );
      expect(mockSSMClient).not.toHaveReceivedAnyCommand();
      expect(mockForEnvironment).toHaveBeenCalledTimes(2);
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        1,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        Mode.ForWriting,
        expect.objectContaining({
          assumeRoleArn: 'bloop:here:123456789012',
        }),
      );
      expect(mockForEnvironment).toHaveBeenNthCalledWith(
        2,
        {
          account: '123456789012',
          name: 'aws://123456789012/here',
          region: 'here',
        },
        Mode.ForReading,
        {
          assumeRoleArn: undefined,
          assumeRoleExternalId: undefined,
        },
      );
    });
  });

  test('can set progress via options', async () => {
    // Ensure environment allows StackActivityProgress.BAR
    ioHost.stackProgress = StackActivityProgress.BAR;
    ioHost.isTTY = true;
    ioHost.isCI = false;
    expect(ioHost.stackProgress).toBe('bar');

    const toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments: new FakeCloudFormation({}),
    });

    // check this hasn't changed yet
    expect(ioHost.stackProgress).toBe('bar');

    await toolkit.deploy({
      progress: StackActivityProgress.EVENTS,
      selector: selectWithUpstream('**'),
      deploymentMethod: {
        method: 'hotswap',
        fallback: { method: 'change-set' },
      },
    });

    // now expect it to be updated
    expect(ioHost.stackProgress).toBe('events');
  });
});

describe('import', () => {
  const mapping = { MyQueue: { QueueName: 'TheQueueName' } };
  let discoverSpy: jest.SpyInstance;
  let loadSpy: jest.SpyInstance;
  let importFromMapSpy: jest.SpyInstance;

  beforeEach(() => {
    const additions = [{ logicalId: 'MyQueue' }] as any;
    discoverSpy = jest.spyOn(ResourceImporter.prototype, 'discoverImportableResources').mockResolvedValue({
      additions,
      hasNonAdditions: false,
      nonAdditionNames: [],
      diffFormatter: {} as any,
    });
    loadSpy = jest.spyOn(ResourceImporter.prototype, 'loadResourceIdentifiers').mockResolvedValue({
      importResources: additions,
      resourceMap: mapping,
    });
    importFromMapSpy = jest.spyOn(ResourceImporter.prototype, 'importResourcesFromMap').mockResolvedValue(undefined);
  });

  afterEach(() => {
    discoverSpy.mockRestore();
    loadSpy.mockRestore();
    importFromMapSpy.mockRestore();
  });

  describe('sns notification arns', () => {
    test('with sns notification arns as options', async () => {
      // GIVEN
      const notificationArns = [
        'arn:aws:sns:us-east-2:444455556666:MyTopic',
        'arn:aws:sns:eu-west-1:111155556666:my-great-topic',
      ];
      const toolkit = defaultToolkitSetup();

      // WHEN
      await toolkit.import({
        selector: selectExact('Test-Stack-A-Display-Name'),
        deploymentMethod: { method: 'change-set' },
        resourceMappingInline: JSON.stringify(mapping),
        notificationArns,
      });

      // THEN
      expect(importFromMapSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ notificationArns }),
      );
    });

    test('fail with incorrect sns notification arns as options', async () => {
      // GIVEN
      const notificationArns = ['arn:::cfn-my-cool-topic'];
      const toolkit = defaultToolkitSetup();

      // WHEN
      await expect(() =>
        toolkit.import({
          selector: selectExact('Test-Stack-A-Display-Name'),
          deploymentMethod: { method: 'change-set' },
          resourceMappingInline: JSON.stringify(mapping),
          notificationArns,
        }),
      ).rejects.toThrow('Notification arn arn:::cfn-my-cool-topic is not a valid arn for an SNS topic');

      // THEN
      expect(importFromMapSpy).not.toHaveBeenCalled();
    });

    test('with sns notification arns in the executable and as options', async () => {
      // GIVEN
      const notificationArns = [
        'arn:aws:sns:us-east-2:444455556666:MyTopic',
        'arn:aws:sns:eu-west-1:111155556666:my-great-topic',
      ];
      cloudExecutable = await MockCloudExecutable.create({
        stacks: [MockStack.MOCK_STACK_WITH_NOTIFICATION_ARNS],
      });
      const toolkit = new CdkToolkit({
        ioHost,
        cloudExecutable,
        configuration: cloudExecutable.configuration,
        sdkProvider: cloudExecutable.sdkProvider,
        deployments: new FakeCloudFormation(),
      });

      // WHEN
      await toolkit.import({
        selector: selectExact('Test-Stack-Notification-Arns'),
        deploymentMethod: { method: 'change-set' },
        resourceMappingInline: JSON.stringify(mapping),
        notificationArns,
      });

      // THEN
      expect(importFromMapSpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          notificationArns: notificationArns.concat(['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic']),
        }),
      );
    });
  });
});

describe('watch', () => {
  test('deploys only the latest assembly when files change during synthesis', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const deployments = new FakeCloudFormation();
    const toolkit = defaultToolkitSetup(deployments);
    const assemble = toolkit.assembly.bind(toolkit);
    const deployStack = jest.spyOn(deployments, 'deployStack');
    const assembly = jest.spyOn(toolkit, 'assembly').mockImplementationOnce(async (cache) => {
      await fakeChokidarWatcherOn.fileEventCallback('change', 'src/app.ts');
      await fakeChokidarWatcherOn.fileEventCallback('change', 'src/another.ts');
      return assemble(cache);
    });

    await toolkit.watch({ selector: selectWithUpstream('Test-Stack-A-Display-Name'), deploymentMethod: { method: 'direct' } });
    await fakeChokidarWatcherOn.readyCallback();

    expect(assembly).toHaveBeenCalledTimes(2);
    expect(deployStack).toHaveBeenCalledTimes(1);
    expect(deployStack.mock.invocationCallOrder[0]).toBeGreaterThan(assembly.mock.invocationCallOrder[1]);
    expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'watch',
      code: 'CDK_TOOLKIT_I5316',
      level: 'info',
    }));
  });

  test('warns once per streak of repeated stale assemblies', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const deployments = new FakeCloudFormation();
    const toolkit = defaultToolkitSetup(deployments);
    const assemble = toolkit.assembly.bind(toolkit);
    const deployStack = jest.spyOn(deployments, 'deployStack');
    const assembly = jest.spyOn(toolkit, 'assembly');

    const queueChangesDuringSynthesis = (count: number) => {
      for (let i = 0; i < count; i++) {
        assembly.mockImplementationOnce(async (cache) => {
          await fakeChokidarWatcherOn.fileEventCallback('change', 'generated.js');
          return assemble(cache);
        });
      }
    };

    queueChangesDuringSynthesis(4);
    await toolkit.watch({ selector: selectWithUpstream('Test-Stack-A-Display-Name'), deploymentMethod: { method: 'direct' } });
    await fakeChokidarWatcherOn.readyCallback();

    const warnings = () => notifySpy.mock.calls.filter(([message]) => message.code === 'CDK_TOOLKIT_W5317');
    expect(warnings()).toHaveLength(1);
    expect(warnings()[0][0]).toEqual(expect.objectContaining({
      action: 'watch',
      level: 'warn',
      message: expect.stringMatching(/watch\.exclude.*watch\.include/),
    }));
    expect(deployStack).toHaveBeenCalledTimes(1);

    queueChangesDuringSynthesis(2);
    await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
    expect(warnings()).toHaveLength(1);
    expect(deployStack).toHaveBeenCalledTimes(2);
  });

  test('queues a new deployment when a file changes after deployment starts', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const deployments = new FakeCloudFormation();
    const toolkit = defaultToolkitSetup(deployments);
    const deploy = deployments.deployStack.bind(deployments);
    const deployStack = jest.spyOn(deployments, 'deployStack').mockImplementationOnce(async (options) => {
      await fakeChokidarWatcherOn.fileEventCallback('change', 'src/app.ts');
      return deploy(options);
    });

    await toolkit.watch({ selector: selectWithUpstream('Test-Stack-A-Display-Name'), deploymentMethod: { method: 'direct' } });
    await fakeChokidarWatcherOn.readyCallback();

    expect(deployStack).toHaveBeenCalledTimes(2);
  });

  test('waits for another edit when synthesis of the latest change fails', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const deployments = new FakeCloudFormation();
    const toolkit = defaultToolkitSetup(deployments);
    const assemble = toolkit.assembly.bind(toolkit);
    const deployStack = jest.spyOn(deployments, 'deployStack');
    const assembly = jest.spyOn(toolkit, 'assembly')
      .mockImplementationOnce(async (cache) => {
        await fakeChokidarWatcherOn.fileEventCallback('change', 'src/app.ts');
        return assemble(cache);
      })
      .mockRejectedValueOnce(new Error('latest synthesis failed'));

    await toolkit.watch({ selector: selectWithUpstream('Test-Stack-A-Display-Name'), deploymentMethod: { method: 'direct' } });
    await fakeChokidarWatcherOn.readyCallback();

    expect(assembly).toHaveBeenCalledTimes(2);
    expect(deployStack).not.toHaveBeenCalled();
    expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      level: 'error',
      message: expect.stringContaining('latest synthesis failed'),
    }));

    await fakeChokidarWatcherOn.fileEventCallback('change', 'src/app.ts');

    expect(assembly).toHaveBeenCalledTimes(3);
    expect(deployStack).toHaveBeenCalledTimes(1);
  });

  test('reports a missing required parameter during hotswap deployment', async () => {
    const template = {
      Parameters: { Foo: { Type: 'String' } },
      Resources: {
        Fn: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            Code: { ZipFile: 'exports.handler = async () => "hello";' },
            Handler: 'index.handler',
            Runtime: 'nodejs22.x',
            Role: 'arn:aws:iam::123456789012:role/lambda-role',
          },
        },
      },
    };
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [{ stackName: 'Test-Stack', template }],
    });
    cloudExecutable.configuration.settings.set(['watch'], {});
    mockCloudFormationClient.on(DescribeStacksCommand).resolves({
      Stacks: [{
        StackName: 'Test-Stack',
        StackId: 'arn:aws:cloudformation:here:123456789012:stack/Test-Stack/some-id',
        StackStatus: StackStatus.CREATE_COMPLETE,
        CreationTime: new Date(),
      }],
    });
    mockCloudFormationClient.on(GetTemplateCommand).resolves({ TemplateBody: JSON.stringify(template) });
    const toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments: new Deployments({ sdkProvider: cloudExecutable.sdkProvider, ioHelper }),
    });

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });
    await fakeChokidarWatcherOn.readyCallback();

    expect(notifySpy.mock.calls.map(([message]) => message).filter(message => message.level === 'error')).toEqual([
      expect.objectContaining({
        message: expect.stringContaining('The following CloudFormation Parameters are missing a value: Foo'),
      }),
    ]);
  });

  test.each(['initial deployment', 'file change'])('reports errors from %s and deploys again on the next change', async (failureOn) => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const deploySpy = jest.spyOn(toolkit, 'deploy').mockResolvedValue();
    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    if (failureOn === 'file change') {
      await fakeChokidarWatcherOn.readyCallback();
    }
    deploySpy.mockRejectedValueOnce(new Error('deployment failed'));

    if (failureOn === 'initial deployment') {
      await fakeChokidarWatcherOn.readyCallback();
    } else {
      await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
    }

    expect(notifySpy.mock.calls.map(([message]) => message).filter(message => message.level === 'error')).toEqual([
      expect.objectContaining({ message: expect.stringContaining('deployment failed') }),
    ]);

    const deploymentsAfterFailure = deploySpy.mock.calls.length;
    await fakeChokidarWatcherOn.fileEventCallback('change', 'app.ts');
    expect(deploySpy).toHaveBeenCalledTimes(deploymentsAfterFailure + 1);
    expect(notifySpy.mock.calls.filter(([message]) => message.level === 'error')).toHaveLength(1);
  });

  test.each(['outputs.json', 'nested/outputs[dev].json', path.resolve('absolute-outputs.json')])('passes %s to initial and subsequent deployments without watching it', async (outputsFile) => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const deployMock = jest.fn();
    toolkit.deploy = deployMock;

    await toolkit.watch({
      selector: selectOnlySingle(),
      outputsFile,
      deploymentMethod: { method: 'hotswap' },
    });
    await fakeChokidarWatcherOn.readyCallback();
    await fakeChokidarWatcherOn.fileEventCallback('change', 'src/app.ts');

    expect(deployMock).toHaveBeenCalledTimes(2);
    for (const [options] of deployMock.mock.calls) {
      expect(options.outputsFile).toBe(outputsFile);
    }
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn(outputsFile, FILE)).toBe(true);
    expect(ignoredFn(path.resolve(outputsFile), FILE)).toBe(true);
    expect(ignoredFn(outputsFile)).toBe(true);
    expect(ignoredFn('src/app.ts', FILE)).toBe(false);
    expect(ignoredFn('nested', DIR)).toBe(false);
    expect(ignoredFn('nested/outputsd.json', FILE)).toBe(false);
  });

  test("fails when no 'watch' settings are found", async () => {
    const toolkit = defaultToolkitSetup();

    await expect(() => {
      return toolkit.watch({
        selector: selectOnlySingle(),
        deploymentMethod: { method: 'hotswap' },
      });
    }).rejects.toThrow(
      "Cannot use the 'watch' command without specifying at least one directory to monitor. " +
      'Make sure to add a "watch" key to your cdk.json',
    );
  });

  test('observes only the root directory by default', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // With chokidar v4, we watch the root directory and use ignored function for filtering
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
  });

  test("allows providing a single string in 'watch.include'", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      include: 'my-dir',
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // Verify we watch root directory and filter via ignored function
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn('my-dir', DIR)).toBe(false); // included - not ignored
    expect(ignoredFn('my-dir/file.ts', FILE)).toBe(false); // included - not ignored
    expect(ignoredFn('other-dir/file.ts', FILE)).toBe(true); // not included - ignored
  });

  test("allows providing an array of strings in 'watch.include'", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      include: ['my-dir1', '**/my-dir2/*'],
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // Verify we watch root directory and filter via ignored function
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn('my-dir1', DIR)).toBe(false); // matches first pattern - not ignored
    expect(ignoredFn('nested/my-dir2/file.ts', FILE)).toBe(false); // matches second pattern - not ignored
    expect(ignoredFn('other-dir/file.ts', FILE)).toBe(true); // matches neither - ignored
  });

  test("watches files outside of the root directory if 'watch.include' refers to them", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      include: ['src/**', '../shared/**'],
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    expect(fakeChokidarWatch.watchPaths).toEqual(['.', '..']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn(path.resolve('..', 'shared'), DIR)).toBe(false);
    expect(ignoredFn(path.resolve('..', 'shared', 'index.ts'), FILE)).toBe(false);
    expect(ignoredFn(path.resolve('..', 'shared', 'node_modules', 'package', 'index.js'), FILE)).toBe(true);
    expect(ignoredFn(path.resolve('..', 'other'), DIR)).toBe(true);
    expect(ignoredFn(path.resolve('src', 'index.ts'), FILE)).toBe(false);
  });

  test('ignores the output dir, dot files, dot directories, and node_modules by default', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    cloudExecutable.configuration.settings.set(['output'], 'cdk.out');
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // Verify we watch root directory and filter via ignored function
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn('cdk.out/stack.template.json', FILE)).toBe(true); // output dir - ignored
    expect(ignoredFn('.hidden', FILE)).toBe(true); // dot file - ignored
    expect(ignoredFn('.git/config', FILE)).toBe(true); // dot directory - ignored
    expect(ignoredFn('node_modules/package/index.js', FILE)).toBe(true); // node_modules - ignored
    expect(ignoredFn('src/app.ts', FILE)).toBe(false); // regular file - not ignored
  });

  test("allows providing a single string in 'watch.exclude'", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      exclude: 'my-dir',
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // Verify we watch root directory and filter via ignored function
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn('my-dir', DIR)).toBe(true); // excluded - ignored
    expect(ignoredFn('my-dir/file.ts', FILE)).toBe(true); // excluded - ignored
    expect(ignoredFn('other-dir/file.ts', FILE)).toBe(false); // not excluded - not ignored
  });

  test("allows providing an array of strings in 'watch.exclude'", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      exclude: ['my-dir1', '**/my-dir2'],
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });

    // Verify we watch root directory and filter via ignored function
    expect(fakeChokidarWatch.watchPaths).toEqual(['.']);
    const ignoredFn = fakeChokidarWatch.ignoredFn;
    expect(ignoredFn('my-dir1', DIR)).toBe(true); // matches first exclude - ignored
    expect(ignoredFn('my-dir1/file.ts', FILE)).toBe(true); // matches first exclude - ignored
    expect(ignoredFn('nested/my-dir2', DIR)).toBe(true); // matches second exclude - ignored
    expect(ignoredFn('other-dir/file.ts', FILE)).toBe(false); // matches neither exclude - not ignored
  });

  test('allows watching with deploy concurrency', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const cdkDeployMock = jest.fn();
    toolkit.deploy = cdkDeployMock;

    await toolkit.watch({
      selector: selectOnlySingle(),
      concurrency: 3,
      deploymentMethod: { method: 'hotswap' },
    });
    await fakeChokidarWatcherOn.readyCallback();

    expect(cdkDeployMock).toHaveBeenCalledWith(expect.objectContaining({ concurrency: 3 }));
  });

  describe.each<[string, DeploymentMethod]>([
    ['hotswap-only', { method: 'hotswap' }],
    ['fallback', { method: 'hotswap', fallback: { method: 'change-set' } }],
  ])('%s mode', (_desc, deploymentMethod) => {
    test('passes through the correct hotswap mode to deployStack()', async () => {
      cloudExecutable.configuration.settings.set(['watch'], {});
      const toolkit = defaultToolkitSetup();
      const cdkDeployMock = jest.fn();
      toolkit.deploy = cdkDeployMock;

      await toolkit.watch({
        selector: selectOnlySingle(),
        deploymentMethod,
      });
      await fakeChokidarWatcherOn.readyCallback();

      expect(cdkDeployMock).toHaveBeenCalledWith(expect.objectContaining({ deploymentMethod }));
    });
  });

  test('respects hotswap only', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const cdkDeployMock = jest.fn();
    toolkit.deploy = cdkDeployMock;

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'hotswap' },
    });
    await fakeChokidarWatcherOn.readyCallback();

    expect(cdkDeployMock).toHaveBeenCalledWith(expect.objectContaining({ deploymentMethod: { method: 'hotswap' } }));
  });

  test('respects hotswap with fallback', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const cdkDeployMock = jest.fn();
    toolkit.deploy = cdkDeployMock;

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: {
        method: 'hotswap',
        fallback: { method: 'change-set' },
      },
    });
    await fakeChokidarWatcherOn.readyCallback();

    expect(cdkDeployMock).toHaveBeenCalledWith(expect.objectContaining({
      deploymentMethod: {
        method: 'hotswap',
        fallback: { method: 'change-set' },
      },
    }));
  });

  test('respects full deployment (no hotswap)', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();
    const cdkDeployMock = jest.fn();
    toolkit.deploy = cdkDeployMock;

    await toolkit.watch({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'change-set' },
    });
    await fakeChokidarWatcherOn.readyCallback();

    expect(cdkDeployMock).toHaveBeenCalledWith(expect.objectContaining({ deploymentMethod: { method: 'change-set' } }));
    expect(cdkDeployMock).not.toHaveBeenCalledWith(expect.objectContaining({ hotswap: expect.anything() }));
  });

  describe('with file change events', () => {
    let toolkit: CdkToolkit;
    let cdkDeployMock: jest.Mock;

    beforeEach(async () => {
      cloudExecutable.configuration.settings.set(['watch'], {});
      toolkit = defaultToolkitSetup();
      cdkDeployMock = jest.fn();
      toolkit.deploy = cdkDeployMock;
      await toolkit.watch({
        selector: selectOnlySingle(),
        deploymentMethod: { method: 'hotswap' },
      });
    });

    test("does not trigger a 'deploy' before the 'ready' event has fired", async () => {
      await fakeChokidarWatcherOn.fileEventCallback('add', 'my-file');

      expect(cdkDeployMock).not.toHaveBeenCalled();
    });

    describe("when the 'ready' event has already fired", () => {
      beforeEach(async () => {
        // The ready callback triggers a deployment so each test
        // that uses this function will see 'cdkDeployMock' called
        // an additional time.
        await fakeChokidarWatcherOn.readyCallback();
      });

      test("an initial 'deploy' is triggered, without any file changes", async () => {
        expect(cdkDeployMock).toHaveBeenCalledTimes(1); // from ready event
      });

      test("does trigger a 'deploy' for a file change", async () => {
        await fakeChokidarWatcherOn.fileEventCallback('add', 'my-file');

        expect(cdkDeployMock).toHaveBeenCalledTimes(
          1 // from ready event
          + 1, // from file event
        );
      });

      test("triggers a 'deploy' twice for two file changes", async () => {
        // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
        await Promise.all([
          fakeChokidarWatcherOn.fileEventCallback('add', 'my-file1'),
          fakeChokidarWatcherOn.fileEventCallback('change', 'my-file2'),
        ]);

        expect(cdkDeployMock).toHaveBeenCalledTimes(
          1 // from ready event
          + 2, // from file events
        );
      });

      test("batches file changes that happen during 'deploy'", async () => {
        // The next time a deployment is triggered, we want to simulate the deployment
        // taking some time, so we can queue up additional file changes.
        const deployment = promiseWithResolvers<void>();
        cdkDeployMock.mockImplementationOnce(() => {
          return deployment.promise;
        });

        // Send the initial file event, this will start the deployment.
        // We don't await this here, since we will finish the deployment after
        // other events have been queued up.
        const firstEvent = fakeChokidarWatcherOn.fileEventCallback('add', 'my-file1');

        // We need to wait a few event loop cycles here, before additional events
        // are send. If we don't, the callback for these events will be executed
        // before we even have started the deployment. And that means the latch is still
        // open. In reality, file events will come with a delay anyway.
        await new Promise(r => setTimeout(r, 10));

        // Next we simulate more file events.
        // Because the deployment is still ongoing they will be queued.
        const otherEvents = [
          fakeChokidarWatcherOn.fileEventCallback('change', 'my-file2'),
          fakeChokidarWatcherOn.fileEventCallback('unlink', 'my-file3'),
          fakeChokidarWatcherOn.fileEventCallback('add', 'my-file4'),
        ];

        // Now complete the initial deployment.
        // Because we are in the queued state, this will kick-off an other deployment.
        deployment.resolve();

        // Then wait for all events to complete so we can assert how often deploy was called
        // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
        await Promise.all([firstEvent, ...otherEvents]);

        expect(cdkDeployMock).toHaveBeenCalledTimes(
          1 // from ready event
          + 1 // from first add event
          + 1, // from the queued events
        );
      });
    });
  });
});

describe('validate', () => {
  let validateSpy: jest.SpyInstance;

  beforeEach(() => {
    validateSpy = jest.spyOn(Toolkit.prototype, 'validate').mockResolvedValue({
      conclusion: 'success',
      pluginReports: [],
    } as any);
  });

  test("forwards 'onlineWarnings' to toolkit-lib", async () => {
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
      onlineWarnings: true,
    });

    expect(validateSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ onlineWarnings: true }),
    );
  });

  test("does not invent a value for 'onlineWarnings' when the flag is absent", async () => {
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
    });

    expect(validateSpy.mock.calls[0][1].onlineWarnings).toBeUndefined();
  });
});

describe('validate --watch', () => {
  let watchValidateSpy: jest.SpyInstance;
  const fakeWatcher = {
    dispose: jest.fn().mockResolvedValue(undefined),
    waitForEnd: jest.fn().mockResolvedValue(undefined),
    [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    watchValidateSpy = jest.spyOn(Toolkit.prototype, 'watchValidate').mockResolvedValue(fakeWatcher);
  });

  test("fails when no 'watch' settings are found", async () => {
    const toolkit = defaultToolkitSetup();

    await expect(() => {
      return toolkit.validate({
        stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
        watch: true,
      });
    }).rejects.toThrow(
      "Cannot use '--watch' without specifying at least one directory to monitor. " +
      'Make sure to add a "watch" key to your cdk.json',
    );

    expect(watchValidateSpy).not.toHaveBeenCalled();
  });

  test("forwards 'onlineWarnings' to watchValidate", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
      onlineWarnings: true,
      watch: true,
    });

    expect(watchValidateSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ onlineWarnings: true }),
    );
    // 'watch' is CLI-only and must not cross into toolkit-lib.
    expect(watchValidateSpy.mock.calls[0][1]).not.toHaveProperty('watch');
  });

  test('delegates to toolkit-lib watchValidate with the validate options', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: ['Test-Stack-A-Display-Name'], strategy: StackSelectionStrategy.PATTERN_MATCH },
      online: false,
      watch: true,
    });

    expect(watchValidateSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        stacks: { patterns: ['Test-Stack-A-Display-Name'], strategy: StackSelectionStrategy.PATTERN_MATCH },
        online: false,
        include: ['**'],
        exclude: [],
      }),
    );
    expect(fakeWatcher.waitForEnd).toHaveBeenCalled();
  });

  test("passes the 'watch' include and exclude settings from cdk.json", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      include: ['lib/**'],
      exclude: ['lib/generated/**'],
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
      watch: true,
    });

    expect(watchValidateSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        include: ['lib/**'],
        exclude: ['lib/generated/**'],
      }),
    );
  });

  test('passes an uncached assembly source so every iteration re-synthesizes', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.validate({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
      watch: true,
    });

    // The source handed to watchValidate must re-synthesize on every produce().
    const source = watchValidateSpy.mock.calls[0][0];
    const synthesizeSpy = jest.spyOn(cloudExecutable, 'synthesize');
    await source.produce();
    await source.produce();
    expect(synthesizeSpy).toHaveBeenCalledTimes(2);
    expect(synthesizeSpy).toHaveBeenCalledWith(false);
  });
});

describe('synth --watch', () => {
  let watchSynthSpy: jest.SpyInstance;
  const fakeWatcher = {
    dispose: jest.fn().mockResolvedValue(undefined),
    waitForEnd: jest.fn().mockResolvedValue(undefined),
    [Symbol.asyncDispose]: jest.fn().mockResolvedValue(undefined),
  };

  beforeEach(() => {
    watchSynthSpy = jest.spyOn(Toolkit.prototype, 'watchSynth').mockResolvedValue(fakeWatcher);
  });

  test("fails when no 'watch' settings are found", async () => {
    const toolkit = defaultToolkitSetup();

    await expect(() => {
      return toolkit.synthWatch({
        stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
      });
    }).rejects.toThrow(
      "Cannot use '--watch' without specifying at least one directory to monitor. " +
      'Make sure to add a "watch" key to your cdk.json',
    );

    expect(watchSynthSpy).not.toHaveBeenCalled();
  });

  test('delegates to toolkit-lib watchSynth with the synth options', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.synthWatch({
      stacks: { patterns: ['Test-Stack-A-Display-Name'], strategy: StackSelectionStrategy.PATTERN_MATCH },
      validateStacks: true,
    });

    expect(watchSynthSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        stacks: { patterns: ['Test-Stack-A-Display-Name'], strategy: StackSelectionStrategy.PATTERN_MATCH },
        validateStacks: true,
        include: ['**'],
        exclude: [],
      }),
    );
    expect(fakeWatcher.waitForEnd).toHaveBeenCalled();
  });

  test("passes the 'watch' include and exclude settings from cdk.json", async () => {
    cloudExecutable.configuration.settings.set(['watch'], {
      include: ['lib/**'],
      exclude: ['lib/generated/**'],
    });
    const toolkit = defaultToolkitSetup();

    await toolkit.synthWatch({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
    });

    expect(watchSynthSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        include: ['lib/**'],
        exclude: ['lib/generated/**'],
      }),
    );
  });

  test('passes an uncached assembly source so every iteration re-synthesizes', async () => {
    cloudExecutable.configuration.settings.set(['watch'], {});
    const toolkit = defaultToolkitSetup();

    await toolkit.synthWatch({
      stacks: { patterns: [], strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // The source handed to watchSynth must re-synthesize on every produce().
    const source = watchSynthSpy.mock.calls[0][0];
    const synthesizeSpy = jest.spyOn(cloudExecutable, 'synthesize');
    await source.produce();
    await source.produce();
    expect(synthesizeSpy).toHaveBeenCalledTimes(2);
    expect(synthesizeSpy).toHaveBeenCalledWith(false);
  });
});

describe('synth', () => {
  test('successful synth outputs hierarchical stack ids', async () => {
    const toolkit = defaultToolkitSetup();
    await toolkit.synth({ stackNames: [] });

    // Separate tests as colorizing hampers detection
    expect(notifySpy.mock.calls[1][0].message).toMatch('Test-Stack-A-Display-Name');
    expect(notifySpy.mock.calls[1][0].message).toMatch('Test-Stack-B');
  });

  test('no-argument synth selects the main assembly without dependency expansion', async () => {
    // The historic default selection (no patterns) returns the top-level
    // stacks exactly and never expands to dependencies, regardless of
    // `exclusively`. This pins the selector so the expansion the pattern case
    // uses does not leak into the default case (the selection helper is
    // shared with `diff`).
    const toolkit = defaultToolkitSetup();
    // `jest.resetAllMocks()` in beforeEach would leave this prototype spy as
    // an undefined-returning mock for every later test, so restore it here.
    const selectSpy = jest.spyOn(StackAssembly.prototype, 'selectStacks');
    try {
      await toolkit.synth({ stackNames: [], quiet: true });

      expect(selectSpy).toHaveBeenCalledWith({
        strategy: StackSelectionStrategy.MAIN_ASSEMBLY,
        expand: ExpandStackSelection.NONE,
      });
    } finally {
      selectSpy.mockRestore();
    }
  });

  test('with no stdout option', async () => {
    // GIVE
    const toolkit = defaultToolkitSetup();

    // THEN
    await toolkit.synth({ stackNames: ['Test-Stack-A-Display-Name'], quiet: true });
    expect(notifySpy.mock.calls.length).toEqual(0);
  });

  test('single stack synth in CI mode does not pollute stdout with flags message', async () => {
    // GIVEN
    ioHost.isCI = true;
    const toolkit = defaultToolkitSetup();

    // WHEN - single stack, quiet=false (template printed to stdout)
    await toolkit.synth({ stackNames: ['Test-Stack-A-Display-Name'] });

    // THEN - only the template result should be emitted, no warn-level flags message
    const warnMessages = notifySpy.mock.calls.filter(([msg]) => msg.level === 'warn');
    expect(warnMessages).toEqual([]);
  });

  test('single stack synth in CI mode with quiet shows flags message', async () => {
    // GIVEN
    ioHost.isCI = true;
    const toolkit = defaultToolkitSetup();

    // WHEN - single stack, quiet=true (no template printed)
    await toolkit.synth({ stackNames: ['Test-Stack-A-Display-Name'], quiet: true });

    // THEN - flags message is allowed since stdout is not occupied by the template
    // (it may or may not appear depending on flag state, but it's not suppressed)
    // We just verify the synth completes without error
  });

  describe('stack with error and flagged for validation', () => {
    beforeEach(async () => {
      cloudExecutable = await MockCloudExecutable.create({
        stacks: [MockStack.MOCK_STACK_A, MockStack.MOCK_STACK_B],
        nestedAssemblies: [
          {
            stacks: [
              {
                properties: { validateOnSynth: true },
                ...MockStack.MOCK_STACK_WITH_ERROR,
              },
            ],
          },
        ],
      });
    });

    test('causes synth to fail if autoValidate=true', async () => {
      const toolkit = defaultToolkitSetup();
      const autoValidate = true;
      await expect(toolkit.synth({ stackNames: [], quiet: true, autoValidate })).rejects.toBeDefined();
    });

    test('causes synth to succeed if autoValidate=false', async () => {
      const toolkit = defaultToolkitSetup();
      const autoValidate = false;
      await toolkit.synth({ stackNames: [], quiet: true, autoValidate });
      expect(notifySpy.mock.calls.filter(([msg]) => msg.level === 'result').length).toBe(0);
    });
  });

  test('stack has error and was explicitly selected', async () => {
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [MockStack.MOCK_STACK_A, MockStack.MOCK_STACK_B],
      nestedAssemblies: [
        {
          stacks: [
            {
              properties: { validateOnSynth: false },
              ...MockStack.MOCK_STACK_WITH_ERROR,
            },
          ],
        },
      ],
    });

    const toolkit = defaultToolkitSetup();

    await expect(toolkit.synth({ stackNames: ['Test-Stack-A/witherrors'], quiet: true })).rejects.toBeDefined();
  });

  test('stack has error, is not flagged for validation and was not explicitly selected', async () => {
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [MockStack.MOCK_STACK_A, MockStack.MOCK_STACK_B],
      nestedAssemblies: [
        {
          stacks: [
            {
              properties: { validateOnSynth: false },
              ...MockStack.MOCK_STACK_WITH_ERROR,
            },
          ],
        },
      ],
    });

    const toolkit = defaultToolkitSetup();

    await toolkit.synth({ stackNames: [], quiet: true });
  });

  test('stack has dependency and was explicitly selected', async () => {
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [MockStack.MOCK_STACK_C, MockStack.MOCK_STACK_D],
    });

    const toolkit = defaultToolkitSetup();

    await toolkit.synth({ stackNames: [MockStack.MOCK_STACK_D.stackName], exclusively: true });

    expect(notifySpy.mock.calls.length).toEqual(1);
    expect(notifySpy.mock.calls[0][0]).toBeDefined();
  });
});

describe('migrate', () => {
  const testResourcePath = [__dirname, '..', 'commands', 'test-resources'];
  const templatePath = [...testResourcePath, 'templates'];
  const sqsTemplatePath = path.join(...templatePath, 'sqs-template.json');
  const autoscalingTemplatePath = path.join(...templatePath, 'autoscaling-template.yml');
  const s3TemplatePath = path.join(...templatePath, 's3-template.json');

  test.each([
    ['--from-stack', { fromStack: true }],
    ['--from-path', { fromPath: './here/template.yml' }],
  ] as const)('migrate rejects --filter with %s before reading the template', async (sourceOption, sourceOptions) => {
    const toolkit = defaultToolkitSetup();
    const message = `--filter cannot be used with ${sourceOption}; remove --filter to migrate this source`;

    const migration = toolkit.migrate({
      stackName: 'filtered-source',
      ...sourceOptions,
      filter: ['resource-type-prefix=AWS::Lambda::'],
    });
    await expect(migration).rejects.toBeInstanceOf(ToolkitError);
    await expect(migration).rejects.toMatchObject({ name: 'MigrateFilterRequiresScan', message });

    expect(mockCloudFormationClient.calls()).toHaveLength(0);
    expect(notifySpy.mock.calls[1][0].message).toContain(message);
  });

  test('migrate fails when both --from-path and --from-stack are provided', async () => {
    const toolkit = defaultToolkitSetup();
    await expect(() =>
      toolkit.migrate({
        stackName: 'no-source',
        fromPath: './here/template.yml',
        fromStack: true,
      }),
    ).rejects.toThrow('Only one of `--from-path` or `--from-stack` may be provided.');
    expect(notifySpy.mock.calls[1][0].message).toContain(
      ' ❌  Migrate failed for `no-source`: Only one of `--from-path` or `--from-stack` may be provided.',
    );
  });

  test.each([undefined, []])('migrate validates --from-path with absent or empty filters (%p)', async (filter) => {
    const toolkit = defaultToolkitSetup();
    await expect(() =>
      toolkit.migrate({
        stackName: 'bad-local-source',
        fromPath: './here/template.yml',
        filter,
      }),
    ).rejects.toThrow("'./here/template.yml' is not a valid path.");
    expect(notifySpy.mock.calls[1][0].message).toContain(
      " ❌  Migrate failed for `bad-local-source`: './here/template.yml' is not a valid path.",
    );
  });

  test.each([undefined, []])('migrate reads --from-stack with absent or empty filters (%p)', async (filter) => {
    const mockSdkProvider = new MockSdkProvider();
    mockCloudFormationClient.on(DescribeStacksCommand).rejects(new Error('Stack does not exist in this environment'));

    const mockCloudExecutable = await MockCloudExecutable.create({
      stacks: [],
    });

    const cdkToolkit = new CdkToolkit({
      ioHost,
      cloudExecutable: mockCloudExecutable,
      deployments: new Deployments({
        sdkProvider: mockSdkProvider,
        ioHelper: asIoHelper(CliIoHost.instance(), 'deploy'),
      }),
      sdkProvider: mockSdkProvider,
      configuration: mockCloudExecutable.configuration,
    });

    await expect(() =>
      cdkToolkit.migrate({
        stackName: 'bad-cloudformation-source',
        fromStack: true,
        filter,
      }),
    ).rejects.toThrow('Stack does not exist in this environment');
    expect(notifySpy.mock.calls[1][0].message).toContain(
      ' ❌  Migrate failed for `bad-cloudformation-source`: Stack does not exist in this environment',
    );
  });

  test('migrate fails when stack cannot be generated', async () => {
    const toolkit = defaultToolkitSetup();
    await expect(() =>
      toolkit.migrate({
        stackName: 'cannot-generate-template',
        fromPath: sqsTemplatePath,
        language: 'rust',
      }),
    ).rejects.toThrow(
      'CannotGenerateTemplateStack could not be generated because rust is not a supported language',
    );
    expect(notifySpy.mock.calls[1][0].message).toContain(
      ' ❌  Migrate failed for `cannot-generate-template`: CannotGenerateTemplateStack could not be generated because rust is not a supported language',
    );
  });

  cliTest('migrate succeeds for valid template from local path when no language is provided', async (workDir) => {
    const toolkit = defaultToolkitSetup();
    await toolkit.migrate({
      stackName: 'SQSTypeScript',
      fromPath: sqsTemplatePath,
      outputPath: workDir,
    });

    // Packages created for typescript
    expect(fs.pathExistsSync(path.join(workDir, 'SQSTypeScript', 'package.json'))).toBeTruthy();
    expect(fs.pathExistsSync(path.join(workDir, 'SQSTypeScript', 'bin', 'sqs_type_script.ts'))).toBeTruthy();
    expect(fs.pathExistsSync(path.join(workDir, 'SQSTypeScript', 'lib', 'sqs_type_script-stack.ts'))).toBeTruthy();
    expect(notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      message: expect.stringContaining(`Review ${path.join(workDir, 'SQSTypeScript', 'lib', 'sqs_type_script-stack.ts')} before running ${chalk.blueBright('cdk synth')} or ${chalk.blueBright('cdk deploy')}`),
    }));
  });

  cliTest('migrate succeeds for valid template from local path when language is provided', async (workDir) => {
    const toolkit = defaultToolkitSetup();
    await toolkit.migrate({
      stackName: 'S3Python',
      fromPath: s3TemplatePath,
      outputPath: workDir,
      language: 'python',
    });

    // Packages created for typescript
    expect(fs.pathExistsSync(path.join(workDir, 'S3Python', 'requirements.txt'))).toBeTruthy();
    expect(fs.pathExistsSync(path.join(workDir, 'S3Python', 'app.py'))).toBeTruthy();
    expect(fs.pathExistsSync(path.join(workDir, 'S3Python', 's3_python', 's3_python_stack.py'))).toBeTruthy();
  });

  cliTest('migrate call is idempotent', async (workDir) => {
    const toolkit = defaultToolkitSetup();
    await toolkit.migrate({
      stackName: 'AutoscalingCSharp',
      fromPath: autoscalingTemplatePath,
      outputPath: workDir,
      language: 'csharp',
    });

    // Packages created for typescript
    expect(fs.pathExistsSync(path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp.sln'))).toBeTruthy();
    expect(
      fs.pathExistsSync(path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp', 'Program.cs')),
    ).toBeTruthy();
    expect(
      fs.pathExistsSync(
        path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp', 'AutoscalingCSharpStack.cs'),
      ),
    ).toBeTruthy();

    // One more time
    await toolkit.migrate({
      stackName: 'AutoscalingCSharp',
      fromPath: autoscalingTemplatePath,
      outputPath: workDir,
      language: 'csharp',
    });

    // Packages created for typescript
    expect(fs.pathExistsSync(path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp.sln'))).toBeTruthy();
    expect(
      fs.pathExistsSync(path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp', 'Program.cs')),
    ).toBeTruthy();
    expect(
      fs.pathExistsSync(
        path.join(workDir, 'AutoscalingCSharp', 'src', 'AutoscalingCSharp', 'AutoscalingCSharpStack.cs'),
      ),
    ).toBeTruthy();
  });
});

describe('rollback', () => {
  test('rollback uses deployment role', async () => {
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [MockStack.MOCK_STACK_C],
    });

    const mockedRollback = jest.spyOn(Deployments.prototype, 'rollbackStack').mockResolvedValue({
      success: true,
      stackArn: 'arn',
    });

    const toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments: new Deployments({
        sdkProvider: new MockSdkProvider(),
        ioHelper,
      }),
    });

    await toolkit.rollback({
      selector: selectOnlySingle(ExpandStackSelection.NONE),
    });

    expect(mockedRollback).toHaveBeenCalled();
  });

  // testing rollback inside deploy
  test.each([
    [{ type: 'failpaused-need-rollback-first', reason: 'replacement', status: 'OOPS' }, false],
    [{ type: 'failpaused-need-rollback-first', reason: 'replacement', status: 'OOPS' }, true],
    [{ type: 'failpaused-need-rollback-first', reason: 'not-norollback', status: 'OOPS' }, false],
    [{ type: 'replacement-requires-rollback' }, false],
    [{ type: 'replacement-requires-rollback' }, true],
  ] satisfies Array<[DeployStackResult, boolean]>)('no-rollback deployment that cant proceed will be called with rollback on retry: %p (using force: %p)', async (firstResult, useForce) => {
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [
        MockStack.MOCK_STACK_C,
      ],
    });

    const deployments = new Deployments({
      sdkProvider: new MockSdkProvider(),
      ioHelper,
    });

    // Rollback might be called -- just don't do anything.
    const mockRollbackStack = jest.spyOn(deployments, 'rollbackStack').mockResolvedValue({ success: true, stackArn: 'arn' });

    const mockedDeployStack = jest
      .spyOn(deployments, 'deployStack')
      // First call: prepare phase (execute: false)
      .mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stack:arn',
        deleteFailures: [],
        stabilizingResources: [],
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
      })
      // Second call: execute-change-set returns the test's expected result
      .mockResolvedValueOnce(firstResult)
      // Third call: retry after rollback
      .mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: false,
        outputs: {},
        stackArn: 'stack:arn',
        deleteFailures: [],
        stabilizingResources: [],
      });

    // respond with yes
    requestSpy.mockImplementationOnce(async () => true);

    const toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments,
    });

    await toolkit.deploy({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'change-set' },
      rollback: false,
      requireApproval: RequireApproval.NEVER,
      force: useForce,
    });

    if (firstResult.type === 'failpaused-need-rollback-first') {
      expect(mockRollbackStack).toHaveBeenCalled();
    }

    if (!useForce) {
      // Questions will have been asked only if --force is not specified
      if (firstResult.type === 'failpaused-need-rollback-first') {
        expect(requestSpy).toHaveBeenCalledWith(expectIoMsg(expect.stringContaining('Roll back first and then proceed with deployment')));
      } else {
        expect(requestSpy).toHaveBeenCalledWith(expectIoMsg(expect.stringContaining('Perform a deployment with rollback enabled')));
      }
    }

    expect(mockedDeployStack).toHaveBeenNthCalledWith(1, expect.objectContaining({ deploymentMethod: expect.objectContaining({ execute: false }) }));
    expect(mockedDeployStack).toHaveBeenNthCalledWith(2, expect.objectContaining({ rollback: false, deploymentMethod: expect.objectContaining({ method: 'execute-change-set' }) }));
    expect(mockedDeployStack).toHaveBeenNthCalledWith(3, expect.objectContaining({ rollback: true }));
  });

  test('a stack stuck after an express deployment is refused with --force, without a prompt, rollback or execution', async () => {
    // GIVEN
    cloudExecutable = await MockCloudExecutable.create({
      stacks: [
        MockStack.MOCK_STACK_C,
      ],
    });
    mockCloudFormationClient
      .on(DescribeStacksCommand)
      .resolves({
        Stacks: [{
          StackName: 'Test-Stack-C',
          StackId: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-C/some-id',
          StackStatus: StackStatus.UPDATE_FAILED,
          CreationTime: new Date(),
          DeploymentConfig: { Mode: 'EXPRESS', DisableRollback: true },
        }],
      })
      .on(GetTemplateCommand)
      .resolves({ TemplateBody: JSON.stringify({}) });

    const deployments = new Deployments({
      sdkProvider: cloudExecutable.sdkProvider,
      ioHelper,
    });
    const rollbackStack = jest.spyOn(deployments, 'rollbackStack');

    const toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments,
    });

    // WHEN
    const deployment = toolkit.deploy({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'change-set' },
      express: true,
      rollback: true,
      requireApproval: RequireApproval.NEVER,
      force: true,
    });

    // THEN
    await expect(deployment).rejects.toMatchObject({
      name: 'ExpressStackFailPaused',
      cause: expect.objectContaining({
        message: expect.stringContaining('cdk deploy --express --no-rollback'),
      }),
    });
    expect(requestSpy).not.toHaveBeenCalledWith(expect.objectContaining({ code: 'CDK_TOOLKIT_I5050' }));
    expect(rollbackStack).not.toHaveBeenCalled();
    expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  });
});

describe('diagnose', () => {
  cliTest('exit code is 0 if there are no diagnosis problems', async () => {
    const toolkit = defaultToolkitSetup();
    jest.spyOn(Toolkit.prototype, 'diagnose').mockResolvedValue({
      stacks: [
        {
          hierarchicalId: 'a',
          stackName: 'a',
          result: { type: 'no-problem' },
        },
      ],
    });

    const exitCode = await toolkit.diagnose({});
    expect(exitCode).toEqual(0);
  });

  cliTest('exit code is non-zero if there are diagnosis problems', async () => {
    const toolkit = defaultToolkitSetup();
    jest.spyOn(Toolkit.prototype, 'diagnose').mockResolvedValue({
      stacks: [
        {
          hierarchicalId: 'a',
          stackName: 'a',
          result: {
            type: 'problem',
            detectedBy: { type: 'deployment', stackStatus: 'FAILED', statusReason: 'Thundering typhoons' },
            problems: [],
          },
        },
      ],
    });

    const exitCode = await toolkit.diagnose({});
    expect(exitCode).not.toEqual(0);
  });
});

class MockStack {
  public static readonly MOCK_STACK_A: TestStackArtifact = {
    stackName: 'Test-Stack-A',
    template: { Resources: { TemplateName: 'Test-Stack-A' } },
    env: 'aws://123456789012/bermuda-triangle-1',
    properties: {
      tags: { Foo: 'Bar' },
    },
    displayName: 'Test-Stack-A-Display-Name',
  };
  public static readonly MOCK_STACK_B: TestStackArtifact = {
    stackName: 'Test-Stack-B',
    template: { Resources: { TemplateName: 'Test-Stack-B' } },
    env: 'aws://123456789012/bermuda-triangle-1',
    properties: {
      tags: { Baz: 'Zinga!' },
    },
  };
  public static readonly MOCK_STACK_C: TestStackArtifact = {
    stackName: 'Test-Stack-C',
    template: { Resources: { TemplateName: 'Test-Stack-C' } },
    env: 'aws://123456789012/bermuda-triangle-1',
    properties: {
      tags: { Baz: 'Zinga!' },
    },
    displayName: 'Test-Stack-A/Test-Stack-C',
  };
  public static readonly MOCK_STACK_D: TestStackArtifact = {
    stackName: 'Test-Stack-D',
    template: { Resources: { TemplateName: 'Test-Stack-D' } },
    env: 'aws://123456789012/bermuda-triangle-1',
    properties: {
      tags: { Baz: 'Zinga!' },
    },
    depends: [MockStack.MOCK_STACK_C.stackName],
  };
  public static readonly MOCK_STACK_WITH_ERROR: TestStackArtifact = {
    stackName: 'witherrors',
    env: 'aws://123456789012/bermuda-triangle-1',
    template: { resource: 'errorresource' },
    metadata: {
      '/resource': [
        {
          type: cxschema.ArtifactMetadataEntryType.ERROR,
          data: 'this is an error',
        },
      ],
    },
    displayName: 'Test-Stack-A/witherrors',
  };
  public static readonly MOCK_STACK_WITH_ASSET: TestStackArtifact = {
    stackName: 'Test-Stack-Asset',
    template: { Resources: { TemplateName: 'Test-Stack-Asset' } },
    env: 'aws://123456789012/bermuda-triangle-1',
    assetManifest: {
      version: Manifest.version(),
      files: {
        xyz: {
          displayName: 'Asset Display Name',
          source: {
            path: path.resolve(__dirname, '..', '..', 'LICENSE'),
          },
          destinations: {
            desto: {
              bucketName: 'some-bucket',
              objectKey: 'some-key',
            },
          },
        },
      },
    },
  };
  public static readonly MOCK_STACK_WITH_NOTIFICATION_ARNS: TestStackArtifact = {
    stackName: 'Test-Stack-Notification-Arns',
    notificationArns: ['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic'],
    template: { Resources: { TemplateName: 'Test-Stack-Notification-Arns' } },
    env: 'aws://123456789012/bermuda-triangle-1337',
    properties: {
      tags: { Foo: 'Bar' },
    },
  };

  public static readonly MOCK_STACK_WITH_BAD_NOTIFICATION_ARNS: TestStackArtifact = {
    stackName: 'Test-Stack-Bad-Notification-Arns',
    notificationArns: ['arn:1337:123456789012:sns:bad'],
    template: { Resources: { TemplateName: 'Test-Stack-Bad-Notification-Arns' } },
    env: 'aws://123456789012/bermuda-triangle-1337',
    properties: {
      tags: { Foo: 'Bar' },
    },
  };
}

class FakeCloudFormation extends Deployments {
  private readonly expectedTags: { [stackName: string]: Tag[] } = {};
  private readonly expectedNotificationArns?: string[];

  constructor(
    expectedTags: { [stackName: string]: { [key: string]: string } } = {},
    expectedNotificationArns?: string[],
  ) {
    super({
      sdkProvider: new MockSdkProvider(),
      ioHelper,
    });

    for (const [stackName, tags] of Object.entries(expectedTags)) {
      this.expectedTags[stackName] = Object.entries(tags)
        .map(([Key, Value]) => ({ Key, Value }))
        .sort((l, r) => l.Key.localeCompare(r.Key));
    }
    this.expectedNotificationArns = expectedNotificationArns;
  }

  public deployStack(options: DeployStackOptions): Promise<SuccessfulDeployStackResult> {
    expect([
      MockStack.MOCK_STACK_A.stackName,
      MockStack.MOCK_STACK_B.stackName,
      MockStack.MOCK_STACK_C.stackName,
      // MockStack.MOCK_STACK_D deliberately omitted.
      MockStack.MOCK_STACK_WITH_ASSET.stackName,
      MockStack.MOCK_STACK_WITH_ERROR.stackName,
      MockStack.MOCK_STACK_WITH_NOTIFICATION_ARNS.stackName,
      MockStack.MOCK_STACK_WITH_BAD_NOTIFICATION_ARNS.stackName,
    ]).toContain(options.stack.stackName);

    if (this.expectedTags[options.stack.stackName]) {
      expect(options.tags).toEqual(this.expectedTags[options.stack.stackName]);
    }

    // In these tests, we don't make a distinction here between `undefined` and `[]`.
    //
    // In tests `deployStack` itself we do treat `undefined` and `[]` differently,
    // and in `aws-cdk-lib` we emit them under different conditions. But this test
    // without normalization depends on a version of `aws-cdk-lib` that hasn't been
    // released yet.
    expect(options.notificationArns ?? []).toEqual(this.expectedNotificationArns ?? []);
    return Promise.resolve({
      type: 'did-deploy-stack',
      stackArn: `arn:aws:cloudformation:::stack/${options.stack.stackName}/MockedOut`,
      noOp: false,
      outputs: { StackName: options.stack.stackName },
      stackArtifact: options.stack,
      deleteFailures: [],
      stabilizingResources: [],
    });
  }

  public rollbackStack(_options: RollbackStackOptions): Promise<RollbackStackResult> {
    return Promise.resolve({
      success: true,
      stackArn: 'arn',
    } satisfies RollbackStackResult);
  }

  public destroyStack(options: DestroyStackOptions): Promise<DestroyStackResult> {
    expect(options.stack).toBeDefined();
    return Promise.resolve({ stackArn: 'arn', stabilizingResources: [] });
  }

  public readCurrentTemplate(stack: cxapi.CloudFormationStackArtifact): Promise<Template> {
    switch (stack.stackName) {
      case MockStack.MOCK_STACK_A.stackName:
        return Promise.resolve({});
      case MockStack.MOCK_STACK_B.stackName:
        return Promise.resolve({});
      case MockStack.MOCK_STACK_C.stackName:
        return Promise.resolve({});
      case MockStack.MOCK_STACK_WITH_ASSET.stackName:
        return Promise.resolve({});
      case MockStack.MOCK_STACK_WITH_NOTIFICATION_ARNS.stackName:
        return Promise.resolve({});
      case MockStack.MOCK_STACK_WITH_BAD_NOTIFICATION_ARNS.stackName:
        return Promise.resolve({});
      default:
        throw new Error(`not an expected mock stack: ${stack.stackName}`);
    }
  }
}

function cliTest(name: string, handler: (dir: string) => void | Promise<any>): void {
  test(name, () => withTempDir(handler), 120000);
}

async function withTempDir(cb: (dir: string) => void | Promise<any>) {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'aws-cdk-test'));
  try {
    await cb(tmpDir);
  } finally {
    await fs.remove(tmpDir);
  }
}

/**
 * Manage the state of a single change set on a single stack, on the CloudFormation mocks
 */
class ChangeSetState {
  private changeSet?: DescribeChangeSetOutput;

  /**
   * Installs this fake implementation using 'aws-sdk-client-mock'
   */
  public installUsingAwsMock(mock: AwsStub<ServiceInputTypes, ServiceOutputTypes, CloudFormationClientResolvedConfig>) {
    mock.on(CreateChangeSetCommand).callsFake(this.createChangeSet.bind(this));
    mock.on(DeleteChangeSetCommand).callsFake(this.deleteChangeSet.bind(this));
    mock.on(DescribeChangeSetCommand).callsFake(this.describeChangeSet.bind(this));
  }

  public createChangeSet(input: CreateChangeSetInput): CreateChangeSetOutput {
    this.changeSet = input;
    return {
      Id: `arn:aws:cloudformation:us-east-1:123456789012:changeSet/${input.ChangeSetName}/fake-id`,
      StackId: `arn:aws:cloudformation:us-east-1:123456789012:stack/${input.StackName}/fake-id`,
    };
  }

  public deleteChangeSet(_input: DeleteChangeSetInput): DeleteChangeSetOutput {
    this.changeSet = undefined;
    return { };
  }

  public describeChangeSet(input: DescribeChangeSetInput): DescribeChangeSetOutput {
    const stackArn = `arn:aws:cloudformation:us-east-1:123456789012:stack/${this.changeSet?.StackName}/fake-id`;
    const changeSetArn = `arn:aws:cloudformation:us-east-1:123456789012:changeSet/${this.changeSet?.ChangeSetName}/fake-id`;

    const stackMatches = input.StackName === this.changeSet?.StackName || input.StackName === stackArn;
    const csMatches = input.ChangeSetName === this.changeSet?.ChangeSetName || input.ChangeSetName === changeSetArn;
    if (stackMatches && csMatches) {
      return {
        ...this.changeSet,
        StackId: stackArn,
        ChangeSetId: changeSetArn,
        ChangeSetName: this.changeSet?.ChangeSetName,
        Status: 'CREATE_COMPLETE',
        Changes: [{ Type: 'Resource' }],
      };
    }

    throw Object.assign(new Error(`No such changeset: ${JSON.stringify(input)}`), { name: 'ChangeSetNotFoundException' });
  }
}
