import type { CloudFormationStackArtifact } from '@aws-cdk/cloud-assembly-api';
import type { DescribeChangeSetOutput } from '@aws-cdk/cloudformation-diff';
import type {
  CreateChangeSetCommandInput,
  CreateStackCommandInput,
  DeploymentConfig,
  ExecuteChangeSetCommandInput,
  Stack,
  Change,
  UpdateStackCommandInput,
} from '@aws-sdk/client-cloudformation';
import {
  ChangeSetStatus,
  ChangeSetType,
  CreateChangeSetCommand,
  CreateStackCommand,
  DeleteChangeSetCommand,
  DeleteStackCommand,
  DescribeChangeSetCommand,
  DescribeEventsCommand,
  DescribeStacksCommand,
  ExecuteChangeSetCommand,
  GetTemplateCommand,
  StackStatus,
  UpdateStackCommand,
  UpdateTerminationProtectionCommand,
} from '@aws-sdk/client-cloudformation';
import { assertIsSuccessfulDeployStackResult } from '../../../lib/api/deployments';
import type { DeployStackOptions as DeployStackApiOptions } from '../../../lib/api/deployments/deploy-stack';
import { deployStack } from '../../../lib/api/deployments/deploy-stack';
import { CloudFormationStackDiagnoser } from '../../../lib/api/diagnosing/stack-diagnoser';
import { NoBootstrapStackEnvironmentResources } from '../../../lib/api/environment';
import { tryHotswapDeployment } from '../../../lib/api/hotswap/hotswap-deployments';
import {
  invalidateHotswapTemplateCache,
  readHotswapTemplateCache,
  writeHotswapTemplateCache,
} from '../../../lib/api/hotswap/hotswap-template-cache';
import { StackArtifactSourceTracer } from '../../../lib/api/source-tracing/private/stack-source-tracing';
import { testStack } from '../../_helpers/assembly';
import { FakeCloudFormation } from '../../_helpers/fake-aws/fake-cloudformation';
import { advanceTime } from '../../_helpers/fake-time';
import {
  mockCloudFormationClient,
  mockResolvedEnvironment,
  MockSdk,
  MockSdkProvider,
  restoreSdkMocksToDefault,
} from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

let ioHost = new TestIoHost();
let ioHelper = ioHost.asHelper('deploy');

function testDeployStack(options: DeployStackApiOptions) {
  return advanceTime(deployStack(options, ioHelper));
}

jest.mock('../../../lib/api/hotswap/hotswap-deployments');
jest.mock('../../../lib/api/hotswap/hotswap-template-cache');
jest.mock('../../../lib/api/deployments/checks', () => ({
  determineAllowCrossAccountAssetPublishing: jest.fn().mockResolvedValue(true),
}));

const FAKE_STACK = testStack({
  stackName: 'withouterrors',
  template: defaultTargetTemplate(),
});

const FAKE_STACK_WITH_NESTED_STACK = testStack({
  stackName: 'withnestedstack',
  template: {
    Resources: {
      NestedStack: {
        Type: 'AWS::CloudFormation::Stack',
        Properties: {
          TemplateURL: 'https://example.com/template.json',
        },
      },
    },
  },
});

const FAKE_STACK_WITH_PARAMETERS = testStack({
  stackName: 'withparameters',
  template: {
    Parameters: {
      HasValue: { Type: 'String' },
      HasDefault: { Type: 'String', Default: 'TheDefault' },
      OtherParameter: { Type: 'String' },
    },
  },
});

const FAKE_STACK_TERMINATION_PROTECTION = testStack({
  stackName: 'termination-protection',
  template: defaultStartTemplate(),
  terminationProtection: true,
});

const baseResponse = {
  StackName: 'mock-stack-name',
  StackId: 'mock-stack-id',
  CreationTime: new Date(),
  StackStatus: StackStatus.CREATE_COMPLETE,
  EnableTerminationProtection: false,
};

let sdk: MockSdk;
let sdkProvider: MockSdkProvider;
const fakeCfn = new FakeCloudFormation();

beforeEach(() => {
  fakeCfn.reset();

  sdkProvider = new MockSdkProvider();
  sdk = new MockSdk();
  sdk.getUrlSuffix = () => Promise.resolve('amazonaws.com');
  jest.resetAllMocks();

  restoreSdkMocksToDefault();
  fakeCfn.installUsingAwsMock(mockCloudFormationClient);

  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

function standardDeployStackArguments(stack: CloudFormationStackArtifact = FAKE_STACK): DeployStackApiOptions {
  const resolvedEnvironment = mockResolvedEnvironment();
  return {
    stack,
    sdk,
    sdkProvider,
    resolvedEnvironment,
    envResources: new NoBootstrapStackEnvironmentResources(resolvedEnvironment, sdk, ioHelper),
    diagnoser: new CloudFormationStackDiagnoser({
      sdk,
      sourceTracer: new StackArtifactSourceTracer(stack),
      ioHelper,
      topLevelStackHierarchicalId: stack.hierarchicalId,
    }),
  };
}

test('calls tryHotswapDeployment() if deploymentMethod is hotswap with fallback', async () => {
  // WHEN
  const spyOnSdk = jest.spyOn(sdk, 'appendCustomUserAgent');
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
  });

  // THEN
  expect(tryHotswapDeployment).toHaveBeenCalled();
  // check that the fallback has been called if hotswapping failed
  expect(spyOnSdk).toHaveBeenCalledWith('cdk-hotswap/fallback');
});

test('calls tryHotswapDeployment() if deploymentMethod is hotswap-only', async () => {
  // we need the first call to return something in the Stacks prop,
  // otherwise the access to `stackId` will fail
  givenStackExists();
  const spyOnSdk = jest.spyOn(sdk, 'appendCustomUserAgent');
  // WHEN
  const deployStackResult = await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap' },
    forceDeployment: true, // otherwise, deployment would be skipped
  });

  // THEN
  expect(deployStackResult.type === 'did-deploy-stack' && deployStackResult.noOp).toEqual(true);
  expect(tryHotswapDeployment).toHaveBeenCalled();
  // check that the fallback has not been called if hotswapping failed
  expect(spyOnSdk).not.toHaveBeenCalledWith('cdk-hotswap/fallback');
});

test('sends userAgentMetadata as User-Agent tokens', async () => {
  // WHEN
  const spyOnSdk = jest.spyOn(sdk, 'appendCustomUserAgent');
  await testDeployStack({
    ...standardDeployStackArguments(),
    userAgentMetadata: [{ key: 'agent', value: 'kiro' }, { key: 'ci', value: 'github' }],
  });

  // THEN
  expect(spyOnSdk).toHaveBeenCalledWith({ key: 'agent', value: 'kiro' });
  expect(spyOnSdk).toHaveBeenCalledWith({ key: 'ci', value: 'github' });
});

test('correctly passes CFN parameters when hotswapping', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    parameters: {
      A: 'A-value',
      B: 'B=value',
      C: undefined,
      D: '',
    },
  });

  // THEN
  expect(tryHotswapDeployment).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    { A: 'A-value', B: 'B=value' },
    expect.anything(),
    expect.anything(),
    'fall-back',
    expect.anything(),
  );
});

test('correctly passes SSM parameters when hotswapping', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'stack',
    Parameters: [{ ParameterKey: 'SomeParameter', ParameterValue: 'ParameterName', ResolvedValue: 'SomeValue' }],
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(
      testStack({
        stackName: 'stack',
        template: {
          Parameters: {
            SomeParameter: {
              Type: 'AWS::SSM::Parameter::Value<String>',
              Default: 'ParameterName',
            },
          },
        },
      }),
    ),
    deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    usePreviousParameters: true,
  });

  // THEN
  expect(tryHotswapDeployment).toHaveBeenCalledWith(
    expect.anything(),
    expect.anything(),
    { SomeParameter: 'SomeValue' },
    expect.anything(),
    expect.anything(),
    'fall-back',
    expect.anything(),
  );
});

test('prints revert-drift recommendation on successful hotswap deployment', async () => {
  givenStackExists();
  (tryHotswapDeployment as jest.Mock).mockResolvedValue({
    type: 'did-deploy-stack',
    noOp: false,
    stackArn: 'arn:stack',
    outputs: {},
    deleteFailures: [],
    stabilizingResources: [],
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap' },
  });

  // THEN
  expect(ioHost.notifySpy).toHaveBeenCalledWith(
    expect.objectContaining({
      message: expect.stringMatching(
        /should include '--revert-drift' to resolve the drift that was introduced while hotswapping/,
      ),
    }),
  );
});

describe('hotswap template cache', () => {
  test('writeHotswapTemplateCache is called on a successful hotswap deployment', async () => {
    // GIVEN
    (tryHotswapDeployment as jest.Mock).mockImplementation(async () => {
      await writeHotswapTemplateCache('assembly-dir', 'withouterrors', {}, {}, '123456789012/us-east-1');
      return { type: 'did-deploy-stack', noOp: false, stackArn: 'arn:stack', outputs: {}, deleteFailures: [], stabilizingResources: [] };
    });

    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    });

    // THEN
    expect(writeHotswapTemplateCache).toHaveBeenCalled();
    expect(invalidateHotswapTemplateCache).not.toHaveBeenCalled();
  });

  test('invalidateHotswapTemplateCache is called on a non-hotswap deployment', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'change-set' },
    });

    // THEN
    expect(invalidateHotswapTemplateCache).toHaveBeenCalled();
  });

  test('invalidateHotswapTemplateCache is called on a hotswap fallback deployment', async () => {
    // GIVEN - hotswap fails (returns undefined), falls back to full CFN
    (tryHotswapDeployment as jest.Mock).mockResolvedValue(undefined);

    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    });

    // THEN
    expect(tryHotswapDeployment).toHaveBeenCalled();
    expect(invalidateHotswapTemplateCache).toHaveBeenCalled();
  });
});

test('call CreateStack when method=direct and the stack doesnt exist yet', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'direct' },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateStackCommand);
});

test('execute-change-set describes and executes an existing change set', async () => {
  // GIVEN - stack and change set exist
  givenStackExists();
  givenChangeSetExists({ ChangeSetName: 'MyChangeSet', Status: ChangeSetStatus.CREATE_COMPLETE });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
  });

  // THEN - should execute the change set without creating a new one
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('execute-change-set throws if change set is not ready', async () => {
  // GIVEN
  givenStackExists();
  mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
    Status: 'CREATE_IN_PROGRESS',
    StatusReason: 'doing stuff',
  });

  // WHEN/THEN
  await expect(
    testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
    }),
  ).rejects.toThrow('still being created');
});

test('execute-change-set throws if change set failed', async () => {
  // GIVEN
  givenStackExists();
  mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
    Status: 'FAILED',
    StatusReason: 'some reason',
  });

  // WHEN/THEN
  await expect(
    testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
    }),
  ).rejects.toThrow('Failed to create change set');
});

test('call UpdateStack when method=direct and the stack exists already', async () => {
  // WHEN
  givenStackExists();

  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'direct' },
    forceDeployment: true,
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(UpdateStackCommand);
});

test('method=direct and no updates to be performed', async () => {
  // WHEN
  givenNoUpdatesAreToBePerformed();

  const ret = await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'direct' },
    forceDeployment: true,
  });

  // THEN
  expect(ret).toEqual(expect.objectContaining({ noOp: true }));
});

test('does not call tryHotswapDeployment() if deploymentMethod is not hotswap', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(tryHotswapDeployment).not.toHaveBeenCalled();
});

test("rollback still defaults to enabled even if 'hotswap' is enabled", async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    rollback: undefined,
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommandWith(
    ExecuteChangeSetCommand,
    expect.objectContaining({
      DisableRollback: true,
    }),
  );
});

test('rollback defaults to enabled if deploymentMethod is not hotswap', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    rollback: undefined,
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandTimes(ExecuteChangeSetCommand, 1);
  expect(mockCloudFormationClient).not.toHaveReceivedCommandWith(
    ExecuteChangeSetCommand,
    expect.objectContaining({
      DisableRollback: true,
    }),
  );
});

test('do deploy executable change set with 0 changes', async () => {
  // WHEN
  const ret = await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(ret.type === 'did-deploy-stack' && ret.noOp).toBeFalsy();
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('correctly passes CFN parameters, ignoring ones with empty values', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    parameters: {
      A: 'A-value',
      B: 'B=value',
      C: undefined,
      D: '',
    },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    Parameters: [
      { ParameterKey: 'A', ParameterValue: 'A-value' },
      { ParameterKey: 'B', ParameterValue: 'B=value' },
    ],
    TemplateBody: expect.any(String),
  } as CreateChangeSetCommandInput);
});

test('reuse previous parameters if requested', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'withparameters',
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'TheValue' },
      { ParameterKey: 'HasDefault', ParameterValue: 'TheOldValue' },
    ],
  });
  givenTemplateIs(FAKE_STACK_WITH_PARAMETERS.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_PARAMETERS),
    parameters: {
      OtherParameter: 'SomeValue',
    },
    usePreviousParameters: true,
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    Parameters: [
      { ParameterKey: 'HasValue', UsePreviousValue: true },
      { ParameterKey: 'HasDefault', UsePreviousValue: true },
      { ParameterKey: 'OtherParameter', ParameterValue: 'SomeValue' },
    ],
  } as CreateChangeSetCommandInput);
});

test('do not reuse previous parameters if not requested', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'withparameters',
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'TheValue' },
      { ParameterKey: 'HasDefault', ParameterValue: 'TheOldValue' },
    ],
  });
  givenTemplateIs(FAKE_STACK_WITH_PARAMETERS.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_PARAMETERS),
    parameters: {
      HasValue: 'SomeValue',
      OtherParameter: 'SomeValue',
    },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.UPDATE,
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'SomeValue' },
      { ParameterKey: 'OtherParameter', ParameterValue: 'SomeValue' },
    ],
  } as CreateChangeSetCommandInput);
});

test('throw exception if not enough parameters supplied', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'withparameters',
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'TheValue' },
      { ParameterKey: 'HasDefault', ParameterValue: 'TheOldValue' },
    ],
  });
  givenTemplateIs(FAKE_STACK_WITH_PARAMETERS.template);

  // WHEN
  await expect(
    testDeployStack({
      ...standardDeployStackArguments(FAKE_STACK_WITH_PARAMETERS),
      parameters: {
        OtherParameter: 'SomeValue',
      },
    }),
  ).rejects.toThrow(/CloudFormation Parameters are missing a value/);
});

test('deploy is skipped if template did not change', async () => {
  // GIVEN
  givenNoUpdatesAreToBePerformed();

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is skipped if parameters are the same', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'withparameters',
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'TheValue' },
      { ParameterKey: 'HasDefault', ParameterValue: 'TheOldValue' },
      { ParameterKey: 'OtherParameter', ParameterValue: 'OtherParameter' },
    ],
  });
  givenTemplateIs(FAKE_STACK_WITH_PARAMETERS.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_PARAMETERS),
    parameters: {},
    usePreviousParameters: true,
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is not skipped if parameters are different', async () => {
  // GIVEN
  givenStackExists({
    StackName: 'withparameters',
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'TheValue' },
      { ParameterKey: 'HasDefault', ParameterValue: 'TheOldValue' },
      { ParameterKey: 'OtherParameter', ParameterValue: 'OtherParameter' },
    ],
  });
  givenTemplateIs(FAKE_STACK_WITH_PARAMETERS.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_PARAMETERS),
    parameters: {
      HasValue: 'NewValue',
    },
    usePreviousParameters: true,
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.UPDATE,
    Parameters: [
      { ParameterKey: 'HasValue', ParameterValue: 'NewValue' },
      { ParameterKey: 'HasDefault', UsePreviousValue: true },
      { ParameterKey: 'OtherParameter', UsePreviousValue: true },
    ],
  } as CreateChangeSetCommandInput);
});

test('deploy is skipped if notificationArns are the same', async () => {
  // GIVEN
  givenStackExists({
    NotificationARNs: ['arn:aws:sns:bermuda-triangle-1337:123456789012:TestTopic'],
  });
  givenTemplateIs(FAKE_STACK.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    notificationArns: ['arn:aws:sns:bermuda-triangle-1337:123456789012:TestTopic'],
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is not skipped if notificationArns are different', async () => {
  // GIVEN
  givenStackExists({
    NotificationARNs: ['arn:aws:sns:bermuda-triangle-1337:123456789012:TestTopic'],
  });
  givenTemplateIs(FAKE_STACK.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    notificationArns: ['arn:aws:sns:bermuda-triangle-1337:123456789012:MagicTopic'],
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
});

test('rollback configuration is passed through to CloudFormation', async () => {
  // GIVEN
  givenStackExists();
  givenTemplateIs(FAKE_STACK.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    rollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 10,
    },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    RollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 10,
    },
  } as CreateChangeSetCommandInput);
});

test('deploy is skipped if rollback configuration is the same', async () => {
  // GIVEN
  givenStackExists({
    RollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 10,
    },
  });
  givenTemplateIs(FAKE_STACK.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    rollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 10,
    },
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is not skipped if rollback configuration is different', async () => {
  // GIVEN
  givenStackExists({
    RollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 10,
    },
  });
  givenTemplateIs(FAKE_STACK.template);

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    rollbackConfiguration: {
      RollbackTriggers: [
        { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1337:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
      ],
      MonitoringTimeInMinutes: 30,
    },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is not skipped if we are deploying and there is a change from the last hotswap deployment', async () => {
  // GIVEN
  // The synthesized template matches what CloudFormation currently has stored, so every normal
  // canSkipDeploy check would say "skip". But a previous hotswap mutated the live resources without
  // updating the CFN template, and the hotswap cache recorded that different template. The live
  // resources therefore no longer match what we are about to deploy, so we must not skip.
  givenStackExists();
  givenTemplateIs(defaultTargetTemplate());
  (readHotswapTemplateCache as jest.Mock).mockResolvedValue({
    deployedRootTemplate: { Resources: { Different: { Type: 'Test::Resource::Type' } } },
    nestedStacks: {},
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  // canSkipDeploy consulted the hotswap cache and returned false, so we proceeded to attempt to deploy
  expect(readHotswapTemplateCache).toHaveBeenCalled();
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is skipped if no changes detected between current and previous hotswap templates', async () => {
  // GIVEN
  givenStackExists();
  givenTemplateIs(defaultTargetTemplate());
  (readHotswapTemplateCache as jest.Mock).mockResolvedValue({
    deployedRootTemplate: defaultTargetTemplate(),
    nestedStacks: {},
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'hotswap' },
  });

  // THEN
  // canSkipDeploy consulted the hotswap cache and returned true, we don't attempt to hotswap
  expect(readHotswapTemplateCache).toHaveBeenCalled();
  expect(tryHotswapDeployment).toHaveBeenCalledTimes(0);
});

test('if existing stack failed to create, it is deleted and recreated', async () => {
  // GIVEN
  givenStackExists({
    StackStatus: StackStatus.ROLLBACK_COMPLETE,
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(DeleteStackCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.CREATE,
  } as CreateChangeSetCommandInput);
});

test('if existing stack failed to create, it is deleted and recreated even if the template did not change', async () => {
  // GIVEN
  mockCloudFormationClient
    .on(DescribeStacksCommand)
    .resolvesOnce({
      Stacks: [
        {
          ...baseResponse,
          StackStatus: StackStatus.ROLLBACK_COMPLETE,
        },
      ],
    })
    .resolvesOnce({
      Stacks: [
        {
          ...baseResponse,
          StackStatus: StackStatus.DELETE_COMPLETE,
        },
      ],
    })
    .resolves({
      Stacks: [
        {
          ...baseResponse,
          StackStatus: StackStatus.CREATE_COMPLETE,
        },
      ],
    });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(DeleteStackCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.CREATE,
  } as CreateChangeSetCommandInput);
});

test('deploy is skipped if template did not change and the caller will execute the change set afterwards', async () => {
  // GIVEN
  givenNoUpdatesAreToBePerformed();

  // WHEN — the internal first phase of an executing change-set deployment
  const result = await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
    willExecuteChangeSet: true,
  });

  // THEN
  assertIsSuccessfulDeployStackResult(result);
  expect(result.noOp).toBe(true);
  expect(result.changeSet).toBeUndefined();
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy is not skipped if template did not change and --no-execute is given', async () => {
  // GIVEN
  givenNoUpdatesAreToBePerformed();

  // WHEN — the change set is the user's final artifact
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
});

test('deploy not skipped if template did not change and --force is applied', async () => {
  // GIVEN
  givenStackExists();
  givenTemplateIs({ DifferentThan: 'TheDefault' });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    forceDeployment: true,
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandTimes(ExecuteChangeSetCommand, 1);
});

test('deploy is skipped if template and tags did not change', async () => {
  // GIVEN
  givenStackExists({
    Tags: [
      { Key: 'Key1', Value: 'Value1' },
      { Key: 'Key2', Value: 'Value2' },
    ],
  });
  givenTemplateIs(defaultTargetTemplate());

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    tags: [
      { Key: 'Key1', Value: 'Value1' },
      { Key: 'Key2', Value: 'Value2' },
    ],
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DescribeStacksCommand, {
    StackName: 'withouterrors',
  });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(GetTemplateCommand, {
    StackName: 'withouterrors',
    TemplateStage: 'Original',
  });
});

test('deploy not skipped if template did not change but tags changed', async () => {
  // GIVEN
  givenStackExists({
    Tags: [{ Key: 'Key', Value: 'Value' }],
  });

  // WHEN
  const resolvedEnvironment = mockResolvedEnvironment();
  await testDeployStack({
    stack: FAKE_STACK,
    sdk,
    sdkProvider,
    resolvedEnvironment,
    tags: [
      {
        Key: 'Key',
        Value: 'NewValue',
      },
    ],
    envResources: new NoBootstrapStackEnvironmentResources(resolvedEnvironment, sdk, ioHelper),
    diagnoser: new CloudFormationStackDiagnoser({
      sdk,
      sourceTracer: {
        traceResource: () => Promise.resolve(undefined),
        traceStack: () => Promise.resolve(undefined),
      },
      ioHelper,
      topLevelStackHierarchicalId: FAKE_STACK.hierarchicalId,
    }),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    Tags: [{ Key: 'Key', Value: 'NewValue' }],
  });
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommand(DescribeChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DescribeStacksCommand, {
    StackName: 'withouterrors',
  });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(GetTemplateCommand, {
    StackName: 'withouterrors',
    TemplateStage: 'Original',
  });
});

test('deployStack reports no change if describeChangeSet returns an error that indicates no change', async () => {
  // GIVEN — force the change set to report no changes
  givenStackExists();
  fakeCfn.overrideChangeSetChanges = [];

  // WHEN
  const deployResult = await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(deployResult.type === 'did-deploy-stack' && deployResult.noOp).toEqual(true);
});

test.each<[string, StackStatus | undefined, boolean]>([
  ['new stack', undefined, false],
  ['new stack', undefined, true],
  ['unexecuted CREATE change set', StackStatus.REVIEW_IN_PROGRESS, false],
  ['unexecuted CREATE change set', StackStatus.REVIEW_IN_PROGRESS, true],
])('empty change set does not warn about an unsuccessful deployment for %s (%s) with force=%s', async (_description, stackStatus, forceDeployment) => {
  if (stackStatus) {
    givenStackExists({ StackStatus: stackStatus });
  }
  fakeCfn.overrideChangeSetChanges = [];

  const result = await testDeployStack({ ...standardDeployStackArguments(), forceDeployment });

  expect(result.type === 'did-deploy-stack' && result.noOp).toBe(true);
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    level: 'warn',
    message: expect.stringContaining('this does not indicate a successful deployment'),
  }));
  expect(mockCloudFormationClient).toHaveReceivedCommand(DeleteChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test.each([false, true])('empty change set warns about UPDATE_FAILED with force=%s', async (forceDeployment) => {
  givenStackExists({ StackStatus: StackStatus.UPDATE_FAILED });
  givenTemplateIs(defaultTargetTemplate());
  fakeCfn.overrideChangeSetChanges = [];

  const result = await testDeployStack({
    ...standardDeployStackArguments(),
    forceDeployment,
  });

  expect(result.type === 'did-deploy-stack' && result.noOp).toBe(true);
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    level: 'warn',
    message: expect.stringContaining('withouterrors, but the stack is in UPDATE_FAILED'),
  }));
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('all resources are already up-to-date'),
  }));
  expect(mockCloudFormationClient).toHaveReceivedCommand(DeleteChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test.each([
  StackStatus.CREATE_COMPLETE,
  StackStatus.UPDATE_COMPLETE,
  StackStatus.IMPORT_COMPLETE,
])('empty change set keeps the force warning for %s', async (stackStatus) => {
  givenStackExists({ StackStatus: stackStatus });
  fakeCfn.overrideChangeSetChanges = [];

  await testDeployStack({ ...standardDeployStackArguments(), forceDeployment: true });

  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    level: 'warn',
    message: expect.stringContaining('all resources are already up-to-date'),
  }));
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('this does not indicate a successful deployment'),
  }));
});

test.each<[StackStatus, boolean, boolean]>([
  [StackStatus.UPDATE_ROLLBACK_COMPLETE, false, false],
  [StackStatus.UPDATE_ROLLBACK_COMPLETE, true, false],
  [StackStatus.UPDATE_ROLLBACK_COMPLETE, true, true],
  [StackStatus.IMPORT_ROLLBACK_COMPLETE, false, false],
  [StackStatus.IMPORT_ROLLBACK_COMPLETE, true, false],
  [StackStatus.IMPORT_ROLLBACK_COMPLETE, true, true],
])('empty change set gives rollback guidance for %s with execute=%s and force=%s', async (stackStatus, execute, forceDeployment) => {
  givenStackExists({ StackStatus: stackStatus });
  fakeCfn.overrideChangeSetChanges = [];

  const result = await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute },
    forceDeployment,
  });

  expect(result.type === 'did-deploy-stack' && result.noOp).toBe(true);
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    level: 'warn',
    message: expect.stringContaining(`stack is in ${stackStatus}`),
  }));
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    level: 'warn',
    message: expect.stringContaining('The previous deployment rolled back; review the stack events before retrying.'),
  }));
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('resolve the stack status'),
  }));
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('all resources are already up-to-date'),
  }));
  // Pre-creation cleanup always runs; only execution deletes the new empty change set.
  expect(mockCloudFormationClient).toHaveReceivedCommandTimes(DeleteChangeSetCommand, execute ? 2 : 1);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('describes the change set again without property values when it would hide a template difference (#2036)', async () => {
  // GIVEN - a JSON string built with `Stack.toJsonString()` gains a key. CloudFormation reports the
  // change when described without property values, and leaves it out, without a warning, when
  // described with them.
  const json = (lastFragment: string) => ({ 'Fn::Join': ['', ['{"stack":"', { Ref: 'AWS::StackName' }, lastFragment]] });
  const parameterTemplate = (value: any) => ({ Resources: { Param: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: value } } } });
  const parameterValueChange: Change = {
    Type: 'Resource',
    ResourceChange: {
      Action: 'Modify',
      LogicalResourceId: 'Param',
      ResourceType: 'AWS::SSM::Parameter',
      Replacement: 'False',
      Details: [{ Target: { Attribute: 'Properties', Name: 'Value', RequiresRecreation: 'Never' }, Evaluation: 'Static', ChangeSource: 'DirectModification' }],
    },
  };
  givenStackExists();
  givenTemplateIs(parameterTemplate(json('","a":"1"}')));
  fakeCfn.overrideChangeSetChanges = [parameterValueChange];
  mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).callsFake(async (input) => ({
    ...await fakeCfn.describeChangeSet(input),
    Changes: [],
  }));

  // WHEN - deploy prepares the change set before showing the approval diff
  const result = await testDeployStack({
    ...standardDeployStackArguments(testStack({ stackName: 'withouterrors', template: parameterTemplate(json('","a":"1","b":"2"}')) })),
    deploymentMethod: { method: 'change-set', execute: false },
    willExecuteChangeSet: true,
  });

  // THEN - the change set is described again, and the returned description, which the approval
  // diff uses, includes the change
  const withoutPropertyValues = mockCloudFormationClient.commandCalls(DescribeChangeSetCommand)
    .filter((call) => call.args[0].input.IncludePropertyValues === false);
  expect(withoutPropertyValues).toHaveLength(1);
  expect(result.type === 'did-deploy-stack' ? result.changeSet?.Changes : undefined).toEqual([parameterValueChange]);
});

test('deployStack throws error in case of early validation failures', async () => {
  mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
    ChangeSetName: 'cdk-deploy-change-set',
    Status: ChangeSetStatus.FAILED,
    StatusReason: '(AWS::EarlyValidation::SomeError). Blah blah blah.',
  });

  mockCloudFormationClient.on(DescribeEventsCommand).resolves({
    OperationEvents: [
      {
        ValidationStatus: 'FAILED',
        ValidationStatusReason: 'Resource already exists',
        ValidationPath: 'Resources/MyResource',
      },
    ],
  });

  await expect(
    testDeployStack({
      ...standardDeployStackArguments(),
    }),
  ).rejects.toThrow('Early validation failed for change set cdk-deploy-change-set');
});

test('deployStack warns when it cannot get the events in case of early validation errors', async () => {
  mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
    ChangeSetName: 'cdk-deploy-change-set',
    Status: ChangeSetStatus.FAILED,
    StatusReason: '(AWS::EarlyValidation::SomeError). Blah blah blah.',
  });

  mockCloudFormationClient.on(DescribeEventsCommand).rejectsOnce({
    message: 'AccessDenied',
  });

  await expect(
    testDeployStack({
      ...standardDeployStackArguments(),
    }),
  ).rejects.toThrow('Early validation failed for change set cdk-deploy-change-set');
});

test('even if ChangeSet error does not match pattern, DescribeEvents is called', async () => {
  mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
    ChangeSetName: 'cdk-deploy-change-set',
    Status: ChangeSetStatus.FAILED,
    StatusReason: 'Something somewhere went wrong, cannot be more specific than that.',
  });

  await expect(
    testDeployStack({
      ...standardDeployStackArguments(),
    }),
  ).rejects.toThrow();

  expect(mockCloudFormationClient).toHaveReceivedCommand(DescribeEventsCommand);
});

test('deploy not skipped if template did not change but one tag removed', async () => {
  // GIVEN
  givenStackExists({
    Tags: [
      { Key: 'Key1', Value: 'Value1' },
      { Key: 'Key2', Value: 'Value2' },
    ],
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    tags: [{ Key: 'Key1', Value: 'Value1' }],
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommand(DescribeChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DescribeStacksCommand, {
    StackName: 'withouterrors',
  });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(GetTemplateCommand, {
    StackName: 'withouterrors',
    TemplateStage: 'Original',
  });
});

test('deploy is not skipped if stack is in a _FAILED state', async () => {
  // GIVEN
  givenStackExists({
    StackStatus: StackStatus.DELETE_FAILED,
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    usePreviousParameters: true,
  }).catch(() => {
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('existing stack in UPDATE_ROLLBACK_COMPLETE state can be updated', async () => {
  // GIVEN
  givenStackExists({
    StackStatus: StackStatus.UPDATE_ROLLBACK_COMPLETE,
  });
  givenTemplateIs({ changed: 123 });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(DeleteStackCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.UPDATE,
  } as CreateChangeSetCommandInput);
});

test('deploy not skipped if template changed', async () => {
  // GIVEN
  givenStackExists();
  givenTemplateIs({ changed: 123 });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('not executed and no error if --no-execute is given', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('announces the change set as awaiting manual execution if --no-execute is given', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('waiting in review for manual execution (--no-execute)'),
  }));
});

test('does not announce the change set if the caller will execute it afterwards', async () => {
  // WHEN — willExecuteChangeSet marks this change set as the internal first
  // phase of an executing deployment
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
    willExecuteChangeSet: true,
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('waiting in review for manual execution (--no-execute)'),
  }));
});

test('empty change set is deleted if --execute is given', async () => {
  givenNoUpdatesAreToBePerformed();

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: true },
    forceDeployment: true, // Necessary to bypass "skip deploy"
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);

  // the first deletion is for any existing cdk change sets, the second is for the deleting the new empty change set
  expect(mockCloudFormationClient).toHaveReceivedCommandTimes(DeleteChangeSetCommand, 2);
});

test('empty change set is not deleted if --no-execute is given', async () => {
  givenStackExists();
  givenCurrentChangeSetIsEmpty();

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommand(CreateChangeSetCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);

  // the first deletion is for any existing cdk change sets
  expect(mockCloudFormationClient).toHaveReceivedCommandTimes(DeleteChangeSetCommand, 1);
});

test('use S3 url for stack deployment if present in Stack Artifact', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    stack: testStack({
      stackName: 'withouterrors',
      properties: {
        stackTemplateAssetObjectUrl: 'https://use-me-use-me/',
      },
    }),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    TemplateURL: 'https://use-me-use-me/',
  } as CreateChangeSetCommandInput);
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('use REST API S3 url with substituted placeholders if manifest url starts with s3://', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(
      testStack({
        stackName: 'withouterrors',
        properties: {
          stackTemplateAssetObjectUrl: 's3://use-me-use-me-${AWS::AccountId}/object',
        },
      }),
    ),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    TemplateURL: 'https://s3.bermuda-triangle-1337.amazonaws.com/use-me-use-me-123456789/object',
  } as CreateChangeSetCommandInput);
  expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('changeset is created when stack exists in REVIEW_IN_PROGRESS status', async () => {
  // GIVEN
  givenStackExists({
    StackStatus: StackStatus.REVIEW_IN_PROGRESS,
    Tags: [
      { Key: 'Key1', Value: 'Value1' },
      { Key: 'Key2', Value: 'Value2' },
    ],
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.CREATE,
    StackName: 'withouterrors',
  } as CreateChangeSetCommandInput);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('changeset is updated when stack exists in CREATE_COMPLETE status', async () => {
  // GIVEN
  givenStackExists({
    Tags: [
      { Key: 'Key1', Value: 'Value1' },
      { Key: 'Key2', Value: 'Value2' },
    ],
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method: 'change-set', execute: false },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ...expect.anything,
    ChangeSetType: ChangeSetType.UPDATE,
    StackName: 'withouterrors',
  } as CreateChangeSetCommandInput);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

test('deploy with termination protection enabled', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_TERMINATION_PROTECTION),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(UpdateTerminationProtectionCommand, {
    StackName: 'termination-protection',
    EnableTerminationProtection: true,
  });
});

test('updateTerminationProtection not called when termination protection is undefined', async () => {
  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(UpdateTerminationProtectionCommand);
});

test('updateTerminationProtection called when termination protection is undefined and stack has termination protection', async () => {
  // GIVEN
  givenStackExists({
    EnableTerminationProtection: true,
  });

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(UpdateTerminationProtectionCommand, {
    StackName: 'withouterrors',
    EnableTerminationProtection: false,
  });
});

test.each([
  ['change-set' as const],
  ['direct' as const],
])('termination protection change is reported when it is the only change (method=%s)', async (method) => {
  // GIVEN
  givenStackExists({ EnableTerminationProtection: true });
  givenTemplateIs(defaultTargetTemplate());
  givenCurrentChangeSetIsEmpty();
  if (method === 'direct') {
    mockCloudFormationClient.on(UpdateStackCommand).rejects(new Error('No updates are to be performed.'));
  }

  // WHEN
  const ret = await testDeployStack({
    ...standardDeployStackArguments(),
    deploymentMethod: { method },
  });

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(UpdateTerminationProtectionCommand, {
    StackName: 'withouterrors',
    EnableTerminationProtection: false,
  });
  expect(ret).toEqual(expect.objectContaining({ noOp: true }));
  ioHost.expectMessage({ containing: 'termination protection disabled', level: 'info' });
});

test('termination protection is not reported when it does not change', async () => {
  // GIVEN
  givenStackExists();
  givenCurrentChangeSetIsEmpty();

  // WHEN
  await testDeployStack({
    ...standardDeployStackArguments(),
    forceDeployment: true,
  });

  // THEN
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(UpdateTerminationProtectionCommand);
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
    message: expect.stringContaining('termination protection'),
  }));
});

describe('disable rollback', () => {
  test('by default, we do not disable rollback (and also do not pass the flag)', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandTimes(ExecuteChangeSetCommand, 1);
    expect(mockCloudFormationClient).not.toHaveReceivedCommandWith(ExecuteChangeSetCommand, {
      DisableRollback: expect.anything,
      ChangeSetName: expect.any(String),
    });
  });

  test('rollback can be disabled by setting rollback: false', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      rollback: false,
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(ExecuteChangeSetCommand, {
      ...expect.anything,
      DisableRollback: true,
    } as ExecuteChangeSetCommandInput);
  });
});

describe('import-existing-resources', () => {
  test('is disabled by default', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: {
        method: 'change-set',
      },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      ImportExistingResources: false,
    } as CreateChangeSetCommandInput);
  });

  test('is added to the CreateChangeSetCommandInput', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: {
        method: 'change-set',
        importExistingResources: true,
      },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      ImportExistingResources: true,
    } as CreateChangeSetCommandInput);
  });

  test('enhances error message with construct paths when changeset fails', async () => {
    // GIVE
    const stack = testStack({
      stackName: 'import-error-stack',
      template: {
        Resources: {
          DashboardsMyRoleABC123: {
            Type: 'AWS::IAM::Role',
            Metadata: { 'aws:cdk:path': 'import-error-stack/Dashboards/MyRole/Resource' },
          },
          AnotherResourceABC123: {
            Type: 'AWS::S3::Bucket',
            Metadata: { 'aws:cdk:path': 'import-error-stack/MyService/AnotherResource/Resource' },
          },
        },
      },
    });

    givenStackExists();
    fakeCfn.overrideChangeSetStatus = {
      status: 'FAILED',
      statusReason:
        'CloudFormation is attempting to import some resources because they already exist in your account. ' +
        "The resources must have the DeletionPolicy attribute set to 'Retain' or 'RetainExceptOnCreate' in the template for successful import. " +
        'The affected resources are DashboardsMyRoleABC123 ({RoleName=CloudWatchDashboards}), AnotherResourceABC123 ({BucketName=my-bucket})',
      executionStatus: 'UNAVAILABLE',
    };

    // THEN
    await expect(
      testDeployStack({
        ...standardDeployStackArguments(stack),
        deploymentMethod: {
          method: 'change-set',
          importExistingResources: true,
        },
      }),
    ).rejects.toMatchInlineSnapshot(`
      [DeploymentError: Failed to create change set cdk-deploy-change-set:
      import-error-stack/Dashboards/MyRole/Resource  (DashboardsMyRoleABC123)
        Automatic import of existing resource DashboardsMyRoleABC123 ({RoleName=CloudWatchDashboards}) needs a DeletionPolicy of
        'Retain' or 'RetainExceptOnCreate'. Set the removal policy to 'RemovalPolicy.RETAIN' or
        'RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE' (See
        https://docs.aws.amazon.com/cdk/v2/guide/resources.html#resources-removal)

      import-error-stack/MyService/AnotherResource/Resource  (AnotherResourceABC123)
        Automatic import of existing resource AnotherResourceABC123 ({BucketName=my-bucket}) needs a DeletionPolicy of 'Retain'
        or 'RetainExceptOnCreate'. Set the removal policy to 'RemovalPolicy.RETAIN' or
        'RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE' (See
        https://docs.aws.amazon.com/cdk/v2/guide/resources.html#resources-removal)]
    `);
  });

  test('falls back to logical ID when no construct path metadata exists', async () => {
    // GIVEN
    const stack = testStack({
      stackName: 'import-error-no-metadata',
      template: {
        Resources: {
          MyRoleF4B2B07F: {
            Type: 'AWS::IAM::Role',
          },
        },
      },
    });
    givenStackExists({ StackName: 'import-error-no-metadata' });
    fakeCfn.overrideChangeSetStatus = {
      status: 'FAILED',
      statusReason:
        'CloudFormation is attempting to import some resources because they already exist in your account. ' +
        "The resources must have the DeletionPolicy attribute set to 'Retain' or 'RetainExceptOnCreate' in the template for successful import. " +
        'The affected resources are MyRoleF4B2B07F ({RoleName=MyRole})',
      executionStatus: 'UNAVAILABLE',
    };

    // THEN - enhanced message with logical ID fallback (no construct path)
    await expect(
      testDeployStack({
        ...standardDeployStackArguments(stack),
        deploymentMethod: {
          method: 'change-set',
          importExistingResources: true,
        },
      }),
    ).rejects.toThrow(/import.*MyRoleF4B2B07F/);
  });
});

describe('revert-drift', () => {
  test('is disabled by default', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: {
        method: 'change-set',
      },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      DeploymentMode: undefined,
    });
  });

  test('is added to the CreateChangeSetCommandInput', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: {
        method: 'change-set',
        revertDrift: true,
      },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      DeploymentMode: 'REVERT_DRIFT',
    });
    const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
    expect(calls[0].args[0].input.IncludeNestedStacks).toBeUndefined();
  });
});

describe('express mode', () => {
  test('passes EXPRESS mode in DeploymentConfig when creating a new stack via change-set', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'change-set' },
      express: true,
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'EXPRESS',
      }),
    } as CreateChangeSetCommandInput);
  });

  test('passes STANDARD mode in DeploymentConfig by default', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'change-set' },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'STANDARD',
      }),
    } as CreateChangeSetCommandInput);
  });

  test('passes EXPRESS mode in DeploymentConfig when creating a stack via method=direct', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      express: true,
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateStackCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'EXPRESS',
      }),
    } as CreateStackCommandInput);
  });

  test('passes EXPRESS mode in DeploymentConfig when updating an existing stack via method=direct', async () => {
    // GIVEN
    givenStackExists();

    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      express: true,
      forceDeployment: true,
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(UpdateStackCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'EXPRESS',
      }),
    } as UpdateStackCommandInput);
  });

  test('express mode with rollback=true passes DisableRollback: false', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      express: true,
      rollback: true,
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateStackCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'EXPRESS',
        DisableRollback: false,
      }),
    } as CreateStackCommandInput);
  });

  test('express mode without rollback does not pass DisableRollback', async () => {
    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'direct' },
      express: true,
    });

    // THEN
    const calls = mockCloudFormationClient.commandCalls(CreateStackCommand);
    expect(calls[0].args[0].input.DeploymentConfig).toEqual({
      Mode: 'EXPRESS',
    });
  });

  test('hotswap fallback uses standard mode', async () => {
    // GIVEN - hotswap returns undefined (failure), triggering fallback
    (tryHotswapDeployment as jest.Mock).mockResolvedValue(undefined);

    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'STANDARD',
      }),
    } as CreateChangeSetCommandInput);
  });

  test('hotswap fallback with method=direct uses standard mode', async () => {
    // GIVEN - hotswap returns undefined (failure), triggering fallback
    (tryHotswapDeployment as jest.Mock).mockResolvedValue(undefined);

    // WHEN
    await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'hotswap', fallback: { method: 'direct' } },
    });

    // THEN
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateStackCommand, {
      ...expect.anything,
      DeploymentConfig: expect.objectContaining({
        Mode: 'STANDARD',
      }),
    } as CreateStackCommandInput);
  });
});

test.each([
  // From a failed state, a --no-rollback is possible as long as there is not a replacement
  [StackStatus.UPDATE_FAILED, 'no-rollback', 'no-replacement', 'did-deploy-stack'],
  [StackStatus.UPDATE_FAILED, 'no-rollback', 'replacement', 'failpaused-need-rollback-first'],
  // Any combination of UPDATE_FAILED & rollback always requires a rollback first
  [StackStatus.UPDATE_FAILED, 'rollback', 'replacement', 'failpaused-need-rollback-first'],
  [StackStatus.UPDATE_FAILED, 'rollback', 'no-replacement', 'failpaused-need-rollback-first'],
  // From a stable state, any deployment containing a replacement requires a regular deployment (--rollback)
  [StackStatus.UPDATE_COMPLETE, 'no-rollback', 'replacement', 'replacement-requires-rollback'],
] satisfies Array<[StackStatus, 'rollback' | 'no-rollback', 'replacement' | 'no-replacement', string]>)(
  'no-rollback and replacement is disadvised: %s %s %s -> %s',
  async (stackStatus, rollback, replacement, expectedType) => {
    // GIVEN
    givenStackExists({
      // First call
      StackStatus: stackStatus,
    });
    givenTemplateIs(FAKE_STACK.template);
    givenChangeSetContainsReplacement(replacement === 'replacement');

    // WHEN
    const result = await testDeployStack({
      ...standardDeployStackArguments(FAKE_STACK),
      rollback: rollback === 'rollback',
      forceDeployment: true, // Bypass 'canSkipDeploy'
    });

    // THEN
    expect(result.type).toEqual(expectedType);
  },
);

// CloudFormation's RollbackStack API is not supported for stacks last deployed
// with express mode, so `cdk deploy --express` (without an explicit `--rollback`)
// must never route through the rollback path. A replacement is refused before
// anything is executed, because CloudFormation rejects it on a disable-rollback
// stack. `--express --rollback` explicitly opts back into the rollback-enabled path.
test.each([
  // --express alone: rollback defaults off, so the replacement is refused before anything is submitted
  ['express, no explicit rollback', { express: true } as Partial<DeployStackApiOptions>, 'replacement-requires-rollback'],
  // --express --rollback: rollback is explicitly enabled, so the replacement deploys directly
  ['express with rollback=true', { express: true, rollback: true } as Partial<DeployStackApiOptions>, 'did-deploy-stack'],
] satisfies Array<[string, Partial<DeployStackApiOptions>, string]>)(
  'express mode and replacement from a stable state: %s -> %s',
  async (_name, options, expectedType) => {
    // GIVEN
    givenStackExists({
      StackStatus: StackStatus.UPDATE_COMPLETE,
    });
    givenTemplateIs(FAKE_STACK.template);
    givenChangeSetContainsReplacement(true);

    // WHEN
    const result = await advanceTime(testDeployStack({
      ...standardDeployStackArguments(FAKE_STACK),
      forceDeployment: true, // Bypass 'canSkipDeploy'
      ...options,
    }));

    // THEN
    expect(result.type).toEqual(expectedType);
  },
);

test('express mode with a replacement submits nothing for execution', async () => {
  // GIVEN
  givenStackExists({
    StackStatus: StackStatus.UPDATE_COMPLETE,
  });
  givenTemplateIs(FAKE_STACK.template);
  givenChangeSetContainsReplacement(true);

  // WHEN
  const result = await advanceTime(testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK),
    forceDeployment: true, // Bypass 'canSkipDeploy'
    express: true,
  }));

  // THEN
  expect(result.type).toEqual('replacement-requires-rollback');
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
});

// A stack last deployed with express mode that is in a paused fail state
// (UPDATE_FAILED) cannot be recovered via the RollbackStack API. `cdk deploy
// --express` must therefore never route to the rollback path; it fix-forwards
// via createChangeSet/UpdateStack, or refuses a replacement up front.
test.each([
  ['express, no explicit rollback, no-replacement', { express: true } as Partial<DeployStackApiOptions>, 'no-replacement', 'did-deploy-stack'],
  ['express, no explicit rollback, replacement', { express: true } as Partial<DeployStackApiOptions>, 'replacement', 'replacement-requires-rollback'],
  ['express with rollback=true, no-replacement', { express: true, rollback: true } as Partial<DeployStackApiOptions>, 'no-replacement', 'did-deploy-stack'],
  ['express with rollback=true, replacement', { express: true, rollback: true } as Partial<DeployStackApiOptions>, 'replacement', 'did-deploy-stack'],
] satisfies Array<[string, Partial<DeployStackApiOptions>, 'replacement' | 'no-replacement', string]>)(
  'failed express stack does not route to rollback: %s -> %s',
  async (_name, options, replacement, expectedType) => {
    // GIVEN
    givenStackExists({
      StackStatus: StackStatus.UPDATE_FAILED,
    });
    givenTemplateIs(FAKE_STACK.template);
    givenChangeSetContainsReplacement(replacement === 'replacement');

    // WHEN
    const result = await advanceTime(testDeployStack({
      ...standardDeployStackArguments(FAKE_STACK),
      forceDeployment: true, // Bypass 'canSkipDeploy'
      ...options,
    }));

    // THEN
    expect(result.type).toEqual(expectedType);
  },
);

test.each([
  ['1: UF, stack E, req E, rollback unset, replacement -> ExpressStackFailPaused', StackStatus.UPDATE_FAILED, 'EXPRESS', { express: true }, 'replacement', 'refused'],
  ['2: UF, stack E, req E, rollback on -> ExpressStackFailPaused', StackStatus.UPDATE_FAILED, 'EXPRESS', { express: true, rollback: true }, 'no-replacement', 'refused'],
  ['3: UF, stack E, req E, rollback off -> deploys', StackStatus.UPDATE_FAILED, 'EXPRESS', { express: true, rollback: false }, 'no-replacement', 'deploys'],
  ['4: UF, stack E, req E, rollback unset -> deploys', StackStatus.UPDATE_FAILED, 'EXPRESS', { express: true }, 'no-replacement', 'deploys'],
  ['5: UF, stack E, req E, rollback null -> deploys', StackStatus.UPDATE_FAILED, 'EXPRESS', { express: true, rollback: null as unknown as boolean }, 'no-replacement', 'deploys'],
  ['6: UF, stack E, req S, rollback unset -> ExpressStackFailPaused', StackStatus.UPDATE_FAILED, 'EXPRESS', {}, 'no-replacement', 'refused'],
  ['7: UC, stack E, req E, rollback on, replacement -> deploys', StackStatus.UPDATE_COMPLETE, 'EXPRESS', { express: true, rollback: true }, 'replacement', 'deploys'],
  ['8: URF, stack E, req E, rollback on -> not ExpressStackFailPaused', StackStatus.UPDATE_ROLLBACK_FAILED, 'EXPRESS', { express: true, rollback: true }, 'no-replacement', 'not-refused'],
  ['9: CF, stack E, req E, rollback on -> not ExpressStackFailPaused', StackStatus.CREATE_FAILED, 'EXPRESS', { express: true, rollback: true }, 'no-replacement', 'not-refused'],
  ['10: UF, stack -, req S, rollback unset -> previous result failpaused-need-rollback-first', StackStatus.UPDATE_FAILED, undefined, {}, 'no-replacement', 'failpaused-need-rollback-first'],
  ['11: UF, stack S, req E, rollback on -> not ExpressStackFailPaused', StackStatus.UPDATE_FAILED, 'STANDARD', { express: true, rollback: true }, 'no-replacement', 'not-refused'],
  ['12: UC, stack S, req S, rollback unset, replacement -> deploys', StackStatus.UPDATE_COMPLETE, 'STANDARD', {}, 'replacement', 'deploys'],
] satisfies Array<[string, StackStatus, 'EXPRESS' | 'STANDARD' | undefined, Partial<DeployStackApiOptions>, 'replacement' | 'no-replacement', string]>)(
  '%s',
  async (_name, stackStatus, mode, options, replacement, expected) => {
    // GIVEN
    givenStackExists({
      StackStatus: stackStatus,
      DeploymentConfig: mode ? { Mode: mode } : undefined,
    });
    givenTemplateIs(FAKE_STACK.template);
    givenChangeSetContainsReplacement(replacement === 'replacement');

    // WHEN
    const outcome = await advanceTime(testDeployStack({
      ...standardDeployStackArguments(FAKE_STACK),
      forceDeployment: true, // Bypass 'canSkipDeploy'
      ...options,
    })).then((result) => result, (error) => error);

    // THEN
    if (expected === 'refused') {
      expect(outcome).toMatchObject({
        name: 'ExpressStackFailPaused',
        message: expect.stringContaining(replacement === 'replacement' ? '--method=direct --no-rollback' : 'cdk deploy --express --no-rollback'),
      });
      expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
      return;
    }
    expect(outcome.name).not.toEqual('ExpressStackFailPaused');
    if (expected === 'deploys') {
      expect(outcome.type).toEqual('did-deploy-stack');
      expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
    } else if (expected !== 'not-refused') {
      expect(outcome.type).toEqual(expected);
    }
  },
);

test('assertIsSuccessfulDeployStackResult does what it says', () => {
  expect(() => assertIsSuccessfulDeployStackResult({ type: 'replacement-requires-rollback' })).toThrow();
});

describe('execute-change-set deployment method', () => {
  test('executes an existing change set without creating a new one', async () => {
    // GIVEN
    givenStackExists();
    givenChangeSetExists({
      Status: 'CREATE_COMPLETE',
      ChangeSetName: 'my-change-set',
      Changes: [{ Type: 'Resource' as const }],
    });

    // WHEN
    const result = await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
    });

    // THEN
    expect(result.type).toEqual('did-deploy-stack');
    expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
    expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  });

  test('reports the diagnosis when change set failed to create', async () => {
    // GIVEN
    givenStackExists();
    givenChangeSetExists({
      Status: 'FAILED',
      StatusReason: 'Something went wrong',
      ChangeSetName: 'my-change-set',
    });

    // THEN
    await expect(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
      }),
    ).rejects.toThrow(/Failed to create change set my-change-set[\s\S]*Something went wrong/);
  });

  test('throws when change set is in CREATE_PENDING status', async () => {
    // GIVEN
    givenStackExists();
    givenChangeSetExists({
      Status: 'CREATE_PENDING',
      ChangeSetName: 'my-change-set',
    });

    // THEN - we report that it hasn't settled rather than waiting for it
    await expect(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
      }),
    ).rejects.toThrow(/still being created.*CREATE_PENDING/);
  });

  test('throws without reason when status reason is absent', async () => {
    // GIVEN
    givenStackExists();
    givenChangeSetExists({
      Status: 'DELETE_COMPLETE',
      ChangeSetName: 'my-change-set',
    });

    // THEN
    await expect(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
      }),
    ).rejects.toThrow(/cannot be executed \(DELETE_COMPLETE\)$/);
  });

  test('returns replacement-requires-rollback when change set has replacement and rollback is disabled', async () => {
    // GIVEN
    givenStackExists();
    givenChangeSetExists({
      Status: 'CREATE_COMPLETE',
      ChangeSetName: 'my-change-set',
      Changes: [replacementChange()],
    });

    // WHEN
    const result = await advanceTime(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
        rollback: false,
      }),
    );

    // THEN
    expect(result.type).toEqual('replacement-requires-rollback');
    expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  });

  test('returns replacement-requires-rollback when the description silently leaves the replacement out (#2036)', async () => {
    // GIVEN - renaming the queue, with a name resolved at deploy time, replaces it. The change set's
    // IncludePropertyValues description leaves that out without a warning.
    const queueTemplate = (suffix: string) => ({
      Resources: {
        Queue4A7E3555: { Type: 'AWS::SQS::Queue', Properties: { QueueName: { 'Fn::Join': ['', [{ Ref: 'AWS::StackName' }, suffix]] } } },
      },
    });
    const queueReplacement = replacementChange();
    queueReplacement.ResourceChange!.Details![0].Target!.Name = 'QueueName';
    givenStackExists();
    givenTemplateIs(queueTemplate('-a'));
    givenChangeSetExists({
      Status: 'CREATE_COMPLETE',
      ChangeSetName: 'my-change-set',
      Changes: [queueReplacement],
    });
    mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).callsFake(async (input) => ({
      ...await fakeCfn.describeChangeSet(input),
      Changes: [],
    }));

    // WHEN
    const result = await advanceTime(
      testDeployStack({
        ...standardDeployStackArguments(testStack({ stackName: 'withouterrors', template: queueTemplate('-b') })),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
        rollback: false,
      }),
    );

    // THEN
    expect(result.type).toEqual('replacement-requires-rollback');
    expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
  });

  test('is never skipped by canSkipDeploy', async () => {
    // GIVEN - stack exists with identical template (would normally skip)
    givenStackExists();
    givenChangeSetExists({
      Status: 'CREATE_COMPLETE',
      ChangeSetName: 'my-change-set',
      Changes: [{ Type: 'Resource' as const }],
    });

    // WHEN
    const result = await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
    });

    // THEN - still executes despite identical template
    expect(result.type).toEqual('did-deploy-stack');
    expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  });

  test.each([
    ['13: recorded DisableRollback false, caller rollback off -> ExpressStackFailPaused', { DisableRollback: false }, { rollback: false }, 'no-replacement', 'refused'],
    ['14: recorded DisableRollback true, caller rollback on, no replacement -> deploys', { DisableRollback: true }, { rollback: true }, 'no-replacement', 'deploys'],
    ['15: recorded DisableRollback true, replacement -> ExpressStackFailPaused', { DisableRollback: true }, {}, 'replacement', 'refused'],
  ] satisfies Array<[string, DeploymentConfig, Partial<DeployStackApiOptions>, 'replacement' | 'no-replacement', 'refused' | 'deploys']>)(
    'existing express change set on a stuck express stack: %s',
    async (_name, recorded, options, replacement, expected) => {
      // GIVEN
      givenStackExists({
        StackStatus: StackStatus.UPDATE_FAILED,
        DeploymentConfig: { Mode: 'EXPRESS' },
      });
      givenChangeSetExists({
        Status: 'CREATE_COMPLETE',
        ChangeSetName: 'my-change-set',
        Changes: [replacement === 'replacement' ? replacementChange() : updateChange()],
        DeploymentConfig: { Mode: 'EXPRESS', ...recorded },
      });

      // WHEN
      const deployment = advanceTime(testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
        ...options,
      }));

      // THEN
      if (expected === 'refused') {
        await expect(deployment).rejects.toMatchObject({
          name: 'ExpressStackFailPaused',
          message: expect.stringContaining(replacement === 'replacement' ? '--method=direct --no-rollback' : 'cdk deploy --express --no-rollback'),
        });
        expect(mockCloudFormationClient).not.toHaveReceivedCommand(ExecuteChangeSetCommand);
      } else {
        expect((await deployment).type).toEqual('did-deploy-stack');
        expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
      }
    },
  );

  // CloudFormation rolls this back, so the replacement guard must not fire.
  test('17: UC, stack S, existing standard change set with a replacement, req E, rollback unset -> deploys', async () => {
    // GIVEN
    givenStackExists({
      StackStatus: StackStatus.UPDATE_COMPLETE,
      DeploymentConfig: { Mode: 'STANDARD' },
    });
    givenChangeSetExists({
      Status: 'CREATE_COMPLETE',
      ChangeSetName: 'my-change-set',
      Changes: [replacementChange()],
      DeploymentConfig: { Mode: 'STANDARD', DisableRollback: false },
    });

    // WHEN
    const result = await advanceTime(testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
      express: true,
    }));

    // THEN
    expect(result.type).toEqual('did-deploy-stack');
    expect(mockCloudFormationClient).toHaveReceivedCommand(ExecuteChangeSetCommand);
  });
});

describe('change set returned with execute:false', () => {
  test('returns changeSet description when execute is false', async () => {
    // GIVEN
    givenStackExists();

    // WHEN
    const result = await testDeployStack({
      ...standardDeployStackArguments(),
      deploymentMethod: { method: 'change-set', execute: false },
    });

    // THEN
    expect(result.type).toEqual('did-deploy-stack');
    assertIsSuccessfulDeployStackResult(result);
    expect(result.noOp).toBe(false);
    expect(result.changeSet).toBeDefined();
    expect(result.changeSet?.Status).toEqual('CREATE_COMPLETE');
  });

  test('does not return changeSet when change set is empty', async () => {
    // GIVEN
    givenNoUpdatesAreToBePerformed();

    // WHEN
    const result = await advanceTime(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'change-set', execute: false },
      }),
    );

    // THEN
    assertIsSuccessfulDeployStackResult(result);
    expect(result.noOp).toBe(true);
    expect(result.changeSet).toBeUndefined();
  });

  test('returns the empty change set when the caller will execute next', async () => {
    // GIVEN
    givenNoUpdatesAreToBePerformed();

    // WHEN
    const result = await advanceTime(
      testDeployStack({
        ...standardDeployStackArguments(),
        deploymentMethod: { method: 'change-set', execute: false },
        willExecuteChangeSet: true,
        forceDeployment: true,
      }),
    );

    // THEN
    assertIsSuccessfulDeployStackResult(result);
    expect(result.noOp).toBe(true);
    expect(result.changeSet).toBeDefined();
  });
});

test('passes IncludeNestedStacks to get nested stack error reporting', async () => {
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_NESTED_STACK),
  });

  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls[0].args[0].input).toHaveProperty('IncludeNestedStacks', true);
});

test('does not pass IncludeNestedStacks for import changesets', async () => {
  givenStackExists({ StackName: 'withnestedstack' });
  await testDeployStack({
    ...standardDeployStackArguments(FAKE_STACK_WITH_NESTED_STACK),
    resourcesToImport: [
      { ResourceType: 'AWS::S3::Bucket', LogicalResourceId: 'Bucket', ResourceIdentifier: { BucketName: 'my-bucket' } },
    ],
  });

  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  expect(calls.length).toBeGreaterThan(0);
  expect(calls[0].args[0].input.IncludeNestedStacks).toBeUndefined();
});

/**
 * Set up the mocks so that it looks like the stack exists to start with
 *
 * The last element of this array will be continuously repeated.
 */
function givenStackExists(overrides: Partial<Stack> & { StackName?: string } = {}) {
  const stackName = overrides.StackName ?? 'withouterrors';
  fakeCfn.createStackSync({
    ...baseResponse,
    StackName: stackName,
    ...overrides,
  });
  // Set the template to match the default FAKE_STACK template unless the test
  // explicitly sets it via givenTemplateIs
  fakeCfn.accessStack(stackName).template = defaultStartTemplate();
}

function givenChangeSetExists(options: Partial<DescribeChangeSetOutput> = {}) {
  const stack = fakeCfn.firstStack();

  fakeCfn.createChangeSetSync({
    StackName: stack.name,
    ChangeSetName: 'change-set',
    ...options,
  });
}

function givenCurrentChangeSetIsEmpty() {
  givenChangeSetExists({
    Status: ChangeSetStatus.FAILED,
    StatusReason: 'No updates are to be performed',
  });
}

function givenTemplateIs(template: any) {
  const stack = fakeCfn.firstStack();
  stack.template = template;
}

function givenNoUpdatesAreToBePerformed() {
  givenStackExists();
  givenTemplateIs(defaultTargetTemplate());
}

function replacementChange(): Change {
  return {
    Type: 'Resource',
    ResourceChange: {
      PolicyAction: 'ReplaceAndDelete',
      Action: 'Modify',
      LogicalResourceId: 'Queue4A7E3555',
      PhysicalResourceId: 'https://sqs.eu-west-1.amazonaws.com/111111111111/Queue4A7E3555-P9C8nK3uv8v6.fifo',
      ResourceType: 'AWS::SQS::Queue',
      Replacement: 'True',
      Scope: ['Properties'],
      Details: [
        {
          Target: {
            Attribute: 'Properties',
            Name: 'FifoQueue',
            RequiresRecreation: 'Always',
          },
          Evaluation: 'Static',
          ChangeSource: 'DirectModification',
        },
      ],
    },
  };
}

function updateChange(): Change {
  return {
    Type: 'Resource',
    ResourceChange: {
      Action: 'Modify',
      LogicalResourceId: 'Queue4A7E3555',
      ResourceType: 'AWS::SQS::Queue',
      Replacement: 'False',
    },
  };
}

function givenChangeSetContainsReplacement(replacement: boolean) {
  fakeCfn.overrideChangeSetChanges = replacement ? [replacementChange()] : [updateChange()];
}

function defaultStartTemplate() {
  return {
    Description: 'Default start template in deploy-stack.test.ts',
    Resources: {
      MyResource: {
        Type: 'Test::Resource::Type',
        Properties: {
          Foo: 'Foo',
        },
      },
    },
  };
}

/**
 * The default template that most stacks will update to
 */
function defaultTargetTemplate() {
  return {
    Description: 'Default start template in deploy-stack.test.ts',
    Resources: {
      MyResource: {
        Type: 'Test::Resource::Type',
        Properties: {
          Bar: 'Bar',
        },
      },
    },
  };
}
