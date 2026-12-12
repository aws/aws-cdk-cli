import { RequireApproval } from '@aws-cdk/cloud-assembly-schema';
import type { DeploymentMethod } from '@aws-cdk/toolkit-lib';
import { StackParameters, Toolkit } from '@aws-cdk/toolkit-lib';
import type { Change, ResourceAttribute } from '@aws-sdk/client-cloudformation';
import { CreateChangeSetCommand, DeleteChangeSetCommand, DescribeChangeSetCommand, DescribeStacksCommand, GetTemplateCommand, StackStatus } from '@aws-sdk/client-cloudformation';
import { Deployments, selectAllTopLevel, selectExact, selectOnlySingle, selectWithUpstream } from '../../lib/api';
import type { IoRequest } from '../../lib/api-private';
import { asIoHelper, IO } from '../../lib/api-private';
import { CdkToolkit } from '../../lib/cli/cdk-toolkit';
import { CliIoHost } from '../../lib/cli/io-host';
import { StackActivityProgress } from '../../lib/commands/deploy';
import type { TestStackArtifact } from '../_helpers';
import { instanceMockFrom, MockCloudExecutable } from '../_helpers';
import { IoHostRecorder } from '../_helpers/io-recorder';
import { mockCloudFormationClient, restoreSdkMocksToDefault } from '../_helpers/mock-sdk';

// ANSI escape codes get injected whenever chalk's (global, process-wide) color
// level is enabled. Strip them so the assertion compares the visible text.
const stripAnsi = (str: string): string => str.replace(/\u001b\[[0-9;]*[a-zA-Z]/g, '');

// `cdk deploy` emits a stream of messages to the user: synthesis timing,
// the (optional) require-approval prompt, the hotswap/concurrency warnings,
// per-stack progress, outputs, and the deployment/total timings.

// A small stack with one resource, so `deployStack` is actually invoked (the
// CLI short-circuits stacks with zero resources).
const STACK_A: TestStackArtifact = {
  stackName: 'Test-Stack-A',
  template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
  env: 'aws://123456789012/bermuda-triangle-1',
  properties: { tags: { Foo: 'Bar' } },
  displayName: 'Test-Stack-A-Display-Name',
};
const STACK_B: TestStackArtifact = {
  stackName: 'Test-Stack-B',
  template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
  env: 'aws://123456789012/bermuda-triangle-1',
  properties: { tags: { Hello: 'World' } },
};
// Depends on Test-Stack-A, used to exercise dependency-ordered deployment.
const STACK_C_DEPENDS_ON_A: TestStackArtifact = {
  stackName: 'Test-Stack-C',
  template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
  env: 'aws://123456789012/bermuda-triangle-1',
  depends: ['Test-Stack-A'],
};

let cloudExecutable: MockCloudExecutable;
let cloudFormation: jest.Mocked<Deployments>;
let toolkit: CdkToolkit;
let ioHost = CliIoHost.instance();
let recorder: IoHostRecorder;

async function makeToolkit(stacks: TestStackArtifact[] = [STACK_A, STACK_B]) {
  cloudExecutable = await MockCloudExecutable.create({ stacks }, undefined, ioHost, 'deploy');
  return new CdkToolkit({
    ioHost,
    cloudExecutable,
    configuration: cloudExecutable.configuration,
    sdkProvider: cloudExecutable.sdkProvider,
    deployments: cloudFormation,
  });
}

// A Stage-nested app: there are no top-level stacks, both stacks live inside a
// Stage, so their hierarchical ids are namespaced like `MyStage/StackName`.
// A bare `cdk deploy` (no selector, no `--all`) therefore cannot pick a single
// stack and must guide the user towards the Stage wildcard pattern.
async function makeStagedToolkit() {
  cloudExecutable = await MockCloudExecutable.create({
    stacks: [],
    nestedAssemblies: [{
      stacks: [
        {
          stackName: 'StackA',
          template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
          env: 'aws://123456789012/bermuda-triangle-1',
          displayName: 'MyStage/StackA',
        },
        {
          stackName: 'StackB',
          template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
          env: 'aws://123456789012/bermuda-triangle-1',
          displayName: 'MyStage/StackB',
        },
      ],
    }],
  }, undefined, ioHost, 'deploy');
  return new CdkToolkit({
    ioHost,
    cloudExecutable,
    configuration: cloudExecutable.configuration,
    sdkProvider: cloudExecutable.sdkProvider,
    deployments: cloudFormation,
  });
}

beforeEach(async () => {
  // Mirror the destroy test setup: a fresh singleton state and fresh mocks per test.
  jest.resetAllMocks();

  ioHost = CliIoHost.instance();
  ioHost.isCI = false;
  // Run as the `deploy` command so every message is tagged with the `deploy`
  // action, exactly as the real CLI would.
  ioHost.currentAction = 'deploy';
  ioHost.stackProgress = StackActivityProgress.BAR;

  cloudFormation = instanceMockFrom(Deployments);
  // The deploy flow reads the current template (for the approval diff), checks
  // whether assets are already published (so they can be skipped), and finally
  // prepares + executes the deployment. Individual
  // tests override `prepareStack`/`deployStack` when they need to.
  cloudFormation.readCurrentTemplate.mockResolvedValue({});
  cloudFormation.isSingleAssetPublished.mockResolvedValue(false);
  cloudFormation.prepareStack.mockResolvedValue({
    type: 'did-deploy-stack',
    noOp: false,
    outputs: {},
    stackArn: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-A/abcd',
    deleteFailures: [],
    stabilizingResources: [],
    changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
  });
  cloudFormation.deployStack.mockImplementation(async (options) => ({
    type: 'did-deploy-stack',
    stackArn: `arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/${options.stack.stackName}/abcd`,
    noOp: false,
    outputs: {},
    deleteFailures: [],
    stabilizingResources: [],
  }));

  toolkit = await makeToolkit();

  // Single recorder bound to the (singleton) ioHost; `resetAllMocks` scopes the
  // captured messages to each test.
  recorder = IoHostRecorder.create(ioHost);
});

afterEach(() => {
  // Snapshot every message the deploy path sent to the CliIoHost. Any change to
  // that stream shows up as a diff.
  recorder.matchSnapshot();
});

describe('require-approval', () => {
  test('--require-approval never deploys without prompting', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
  });

  test('--require-approval any-change prompts and proceeds when confirmed', async () => {
    // Answer the approval prompt the real way: a one-shot responder, so the
    // real requestResponse runs and the request is recorded in the snapshot.
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.ANYCHANGE,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
  });

  test('--require-approval any-change aborts and deploys nothing when declined', async () => {
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, false);

    await expect(toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.ANYCHANGE,
    })).rejects.toThrow(/Deployment cancelled/);

    // Declined before the change set was executed; the prepared change set is
    // cleaned up.
    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
    expect(cloudFormation.cleanupChangeSet).toHaveBeenCalledWith(expect.anything(), 'cdk-deploy-change-set');
  });

  test('the approval question is reframed with the CLI `--require-approval` flag', async () => {
    // Answer "yes" but keep the question visible (suppressQuestion=false) so the
    // recorder captures the effective, listener-reframed prompt text. The default
    // mock stack has no security-sensitive changes (permissionChangeType: none).
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.ANYCHANGE,
    });

    // toolkit-lib emits a flag-free motivation; the CLI's deploy listener adds
    // the `--require-approval` framing before the question reaches the user.
    const question = recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060');
    expect(question).toBeDefined();
    expect(stripAnsi(question!.message)).toBe(
      'Stack includes updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?',
    );
  });
});

describe('require-approval with security changes', () => {
  test('the approval shows the security diff and mentions security-sensitive updates', async () => {
    // Removing an IAM role from the deployed stack is a (non-broadening) security change
    cloudFormation.readCurrentTemplate.mockResolvedValue({
      Resources: {
        TemplateName: { Type: 'AWS::CDK::Test' },
        Role: {
          Type: 'AWS::IAM::Role',
          Properties: {
            AssumeRolePolicyDocument: {
              Version: '2012-10-17',
              Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }],
            },
          },
        },
      },
    });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.ANYCHANGE,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    const messages = recorder.entries().map((e) => stripAnsi(e.message));
    expect(messages).toContainEqual(expect.stringContaining('IAM Statement Changes'));
    const question = recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060');
    expect(stripAnsi(question!.message)).toBe(
      'Stack includes security-sensitive updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?',
    );
  });
});

describe('require-approval destructive', () => {
  beforeEach(() => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
  });

  test('deploys without prompting when no resource is replaced or deleted', async () => {
    // The deployed stack is empty, so the deployment only adds resources
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.DESTRUCTIVE,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060')).toBeUndefined();
  });

  test('prompts and lists the destructive changes when a resource would be deleted', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          TemplateName: { Type: 'AWS::CDK::Test' },
          OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Test-Stack-A/OldTopic/Resource' } },
        },
      },
      nestedStacks: {},
    });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.DESTRUCTIVE,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    const messages = recorder.entries().map((e) => stripAnsi(e.message));
    expect(messages).toContainEqual(expect.stringContaining('Test-Stack-A-Display-Name: AWS::SNS::Topic Test-Stack-A/OldTopic OldTopic will be destroyed'));
    const question = recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060');
    expect(stripAnsi(question!.message)).toBe(
      'Stack includes destructive updates and "--require-approval" is set to \'destructive\'.\nDo you wish to deploy these changes?',
    );
  });

  test('prompts when a resource in a nested stack would be deleted', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({
      deployedRootTemplate: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
      nestedStacks: {
        Nested: {
          physicalName: 'NestedStack',
          deployedTemplate: { Resources: { NestedTopic: { Type: 'AWS::SNS::Topic' } } },
          generatedTemplate: { Resources: {} },
          nestedStackTemplates: {},
        },
      },
    });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.DESTRUCTIVE,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    const messages = recorder.entries().map((e) => stripAnsi(e.message));
    expect(messages).toContainEqual(expect.stringContaining('NestedStack: AWS::SNS::Topic NestedTopic will be destroyed'));
  });

  test('aborts and deploys nothing when the destructive change is declined', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          TemplateName: { Type: 'AWS::CDK::Test' },
          OldTopic: { Type: 'AWS::SNS::Topic' },
        },
      },
      nestedStacks: {},
    });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, false);

    await expect(toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.DESTRUCTIVE,
    })).rejects.toThrow(/Deployment cancelled/);

    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
  });
});

describe('--allow-change', () => {
  const deploy = (requireApproval: RequireApproval, allowChange: string[], deploymentMethod: DeploymentMethod = { method: 'change-set' }) =>
    toolkit.deploy({ selector: selectExact('Test-Stack-A-Display-Name'), deploymentMethod, requireApproval, allowChange });
  const question = () => recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060');
  // toolkit-lib always sends the approval request, and the CLI host decides whether to ask
  const asked = () => requests.some(msg => !(ioHost as any).skipApprovalStep(msg));
  let requests: Array<IoRequest<any, boolean>>;
  let stopRecording: () => void;
  const messages = () => recorder.entries().map((e) => stripAnsi(e.message));

  afterEach(() => {
    stopRecording();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    requests = [];
    stopRecording = ioHost.on(IO.CDK_TOOLKIT_I5060, (msg) => {
      requests.push(msg as IoRequest<any, boolean>);
    });
    // The deployment is made by toolkit-lib, which creates its own deployments: send them to the mock
    for (const method of [
      'readCurrentTemplateWithNestedStacks', 'prepareStack', 'deployStack', 'resolveEnvironment',
      'isSingleAssetPublished', 'buildSingleAsset', 'publishSingleAsset', 'cleanupChangeSet', 'stackExists',
    ] as const) {
      jest.spyOn(Deployments.prototype, method).mockImplementation((...args: any[]) => (cloudFormation[method] as any)(...args));
    }
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          TemplateName: { Type: 'AWS::CDK::Test' },
          OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Test-Stack-A/OldTopic/Resource' } },
        },
      },
      nestedStacks: {},
    });
  });

  test('--require-approval destructive does not prompt when all destructive changes are allowed, and lists them', async () => {
    await deploy(RequireApproval.DESTRUCTIVE, ['Test-Stack-A/OldTopic']);

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(asked()).toBe(false);
    expect(messages()).toContainEqual(expect.stringContaining(
      "1 change(s) allowed by --allow-change (--require-approval=destructive):\n  Test-Stack-A/OldTopic (allowed by 'Test-Stack-A/OldTopic')",
    ));
  });

  test('--require-approval destructive prompts when a change is only allowed for other checks', async () => {
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.DESTRUCTIVE, ['any-change,broadening=AWS::SNS::Topic']);
    expect(messages()).toContainEqual(expect.stringContaining('Destructive changes:\n  Test-Stack-A-Display-Name: AWS::SNS::Topic Test-Stack-A/OldTopic OldTopic will be destroyed'));

    expect(asked()).toBe(true);
    expect(messages()).toContainEqual(expect.stringContaining('AWS::SNS::Topic Test-Stack-A/OldTopic OldTopic will be destroyed'));
  });

  const prepareWithChanges = (...changes: Change[]) => cloudFormation.prepareStack.mockResolvedValue({
    type: 'did-deploy-stack',
    noOp: false,
    outputs: {},
    stackArn: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-A/abcd',
    deleteFailures: [],
    stabilizingResources: [],
    changeSet: { Status: 'CREATE_COMPLETE', Changes: changes, ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
  });
  const addTemplateName: Change = { Type: 'Resource', ResourceChange: { Action: 'Add', LogicalResourceId: 'TemplateName', ResourceType: 'AWS::CDK::Test' } };

  test('--require-approval any-change does not prompt when all changes are allowed', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
    prepareWithChanges(addTemplateName);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(asked()).toBe(false);
  });

  test('--require-approval any-change prompts when the change set has a change that the diff does not show', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
    prepareWithChanges(addTemplateName, { Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'Hidden', ResourceType: 'AWS::Serverless::Function' } });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(asked()).toBe(true);
  });

  test('--require-approval any-change prompts when the stack has nested stacks, whose change sets are not read', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({
      deployedRootTemplate: {},
      nestedStacks: {
        Nested: { physicalName: 'Nested', deployedTemplate: {}, generatedTemplate: {}, nestedStackTemplates: {} },
      },
    });
    prepareWithChanges(addTemplateName);
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(asked()).toBe(true);
  });

  test('--require-approval any-change prompts when the outputs change too', async () => {
    toolkit = await makeToolkit([{ ...STACK_A, template: { ...STACK_A.template, Outputs: { Out: { Value: 'new' } } } }]);
    recorder = IoHostRecorder.create(ioHost);
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
    prepareWithChanges(addTemplateName);
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(asked()).toBe(true);
  });

  describe('--require-approval any-change with allowed properties', () => {
    const fn = (s3Key: string) => ({
      Type: 'AWS::Lambda::Function',
      Properties: { Code: { S3Bucket: 'bucket', S3Key: s3Key } },
    });
    const modifyFunction = (...details: Array<{ Attribute: ResourceAttribute; Name?: string }>): Change => ({
      Type: 'Resource',
      ResourceChange: {
        Action: 'Modify',
        LogicalResourceId: 'Fn',
        ResourceType: 'AWS::Lambda::Function',
        Details: details.map(target => ({ Target: target })),
      },
    });

    beforeEach(async () => {
      toolkit = await makeToolkit([{ ...STACK_A, template: { Resources: { Fn: fn('new.zip') } } }]);
      recorder = IoHostRecorder.create(ioHost);
      cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: { Resources: { Fn: fn('old.zip') } }, nestedStacks: {} });
    });

    test('does not prompt when the change set only changes allowed properties', async () => {
      prepareWithChanges(modifyFunction({ Attribute: 'Properties', Name: 'Code' }));

      await deploy(RequireApproval.ANYCHANGE, ['AWS::Lambda::Function#Code']);

      expect(asked()).toBe(false);
    });

    test('prompts when the change set changes something else on the same resource', async () => {
      prepareWithChanges(modifyFunction({ Attribute: 'Properties', Name: 'Code' }, { Attribute: 'Tags' }));
      ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

      await deploy(RequireApproval.ANYCHANGE, ['AWS::Lambda::Function#Code']);

      expect(asked()).toBe(true);
    });
  });

  test('--require-approval any-change prompts when some changes are not allowed', async () => {
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    // Removing the topic is not allowed
    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(asked()).toBe(true);
  });

  test('--require-approval broadening does not prompt when the security changes are allowed', async () => {
    const role = (actions: string[]) => ({
      Type: 'AWS::IAM::Role',
      Properties: {
        AssumeRolePolicyDocument: {
          Version: '2012-10-17',
          Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }],
        },
        Policies: [{ PolicyName: 'Inline', PolicyDocument: { Version: '2012-10-17', Statement: [{ Effect: 'Allow', Action: actions, Resource: '*' }] } }],
      },
      Metadata: { 'aws:cdk:path': 'Test-Stack-A/MyRole/Resource' },
    });
    toolkit = await makeToolkit([{ ...STACK_A, template: { Resources: { Role: role(['s3:*']) } } }]);
    recorder = IoHostRecorder.create(ioHost);
    cloudFormation.readCurrentTemplate.mockResolvedValue({ Resources: { Role: role(['s3:GetObject']) } });

    await deploy(RequireApproval.BROADENING, ['broadening=Test-Stack-A/MyRole']);

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(asked()).toBe(false);
    expect(messages()).toContainEqual(expect.stringContaining("Test-Stack-A/MyRole (allowed by 'broadening=Test-Stack-A/MyRole')"));
  });

  test('--require-approval any-change still prompts when the values are only for other checks', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['destructive=AWS::CDK::Test']);

    expect(asked()).toBe(true);
  });

  test('--require-approval any-change still prompts without a change set, which could show changes the templates do not', async () => {
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: {}, nestedStacks: {} });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test'], { method: 'direct' });

    expect(asked()).toBe(true);
  });

  test('--require-approval any-change still prompts when the diff shows no change', async () => {
    cloudFormation.readCurrentTemplate.mockResolvedValue(STACK_A.template);
    cloudFormation.readCurrentTemplateWithNestedStacks.mockResolvedValue({ deployedRootTemplate: STACK_A.template, nestedStacks: {} });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);

    await deploy(RequireApproval.ANYCHANGE, ['AWS::CDK::Test']);

    expect(asked()).toBe(true);
  });

  test('is passed on to toolkit-lib with --method=execute-change-set', async () => {
    const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy').mockResolvedValue(undefined as any);

    await deploy(RequireApproval.DESTRUCTIVE, ['AWS::SNS::Topic'], { method: 'execute-change-set', changeSetName: 'my-change-set' });

    expect(toolkitDeploySpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ allowChange: ['AWS::SNS::Topic'] }));
  });

  test('passes the deploy options to toolkit-lib when a value applies to the approval check', async () => {
    const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy').mockResolvedValue(undefined as any);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.DESTRUCTIVE,
      allowChange: ['AWS::SNS::Topic'],
      roleArn: 'arn:aws:iam::123456789012:role/Deploy',
      parameters: { Param: 'value' },
      usePreviousParameters: false,
      outputsFile: 'outputs.json',
      concurrency: 2,
      progress: StackActivityProgress.BAR,
      force: true,
      rollback: false,
      tags: [{ Key: 'Team', Value: 'cdk' }],
      notificationArns: ['arn:aws:sns:us-east-1:123456789012:Topic'],
      express: true,
      traceLogs: true,
    });

    expect(toolkitDeploySpy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      stacks: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      allowChange: ['AWS::SNS::Topic'],
      roleArn: 'arn:aws:iam::123456789012:role/Deploy',
      parameters: StackParameters.exactly({ Param: 'value' }),
      outputsFile: 'outputs.json',
      concurrency: 2,
      forceDeployment: true,
      forceAssetPublishing: true,
      orphanFailedResourcesDuringRollback: true,
      rollback: false,
      tags: [{ Key: 'Team', Value: 'cdk' }],
      notificationArns: ['arn:aws:sns:us-east-1:123456789012:Topic'],
      express: true,
    }));
    // Logs are only traced in watch mode
    expect(toolkitDeploySpy.mock.calls[0][1]?.traceLogs).toBeUndefined();
    expect(cloudFormation.prepareStack).not.toHaveBeenCalled();
    // The "bar" progress does not support concurrency, the same as without `--allow-change`
    expect(ioHost.stackProgress).toBe(StackActivityProgress.EVENTS);
    expect(messages()).toContainEqual(expect.stringContaining('The --concurrency flag does not support --progress "bar"'));
  });

  test.each([
    [true, true],
    [false, undefined],
  ])('with --force=%s, answers the questions that the CLI does not ask', async (force: boolean, rollbackAnswer: boolean | undefined) => {
    const answers: Record<string, unknown> = {};
    jest.spyOn(Toolkit.prototype, 'deploy').mockImplementation(async () => {
      if (force) {
        answers.rollback = await ioHost.requestResponse(IO.CDK_TOOLKIT_I5050.req('Roll back first', { motivation: 'Stack is in a paused fail state' }));
      }
      answers.deleteEmptyStack = await ioHost.requestResponse(IO.CDK_TOOLKIT_I7010.req('Are you sure you want to delete: Stack', { motivation: 'Destroying' }));
      return undefined as any;
    });

    await toolkit.deploy({ selector: selectExact('Test-Stack-A-Display-Name'), requireApproval: RequireApproval.DESTRUCTIVE, allowChange: ['AWS::SNS::Topic'], force });

    expect(answers).toEqual({ rollback: rollbackAnswer, deleteEmptyStack: true });
    if (force) {
      expect(messages()).toContainEqual('Stack is in a paused fail state (--force).');
    }
  });

  test('leaves the deployment to the CLI when no value applies to the approval check', async () => {
    const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy');

    await deploy(RequireApproval.NEVER, ['AWS::SNS::Topic']);
    await deploy(RequireApproval.DESTRUCTIVE, ['any-change=AWS::SNS::Topic']).catch(() => undefined);

    expect(toolkitDeploySpy).not.toHaveBeenCalled();
  });
});

describe('deployment method', () => {
  test('--method=direct deploys without creating a change set upfront', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'direct' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.prepareStack).not.toHaveBeenCalled();
    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ deploymentMethod: { method: 'direct' } }),
    );
  });

  test('--no-execute prepares a change set without executing it', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set', execute: false },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.prepareStack).toHaveBeenCalledTimes(1);
    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
  });

  test('--hotswap warns that it introduces drift and should not be used in production', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'hotswap' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
  });

  test('--hotswap-fallback emits the drift warning and forwards the fallback method to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      // `--hotswap-fallback` is `hotswap` with a CloudFormation fallback, so it
      // is still gated by the same drift warning as plain `--hotswap`.
      deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({
        deploymentMethod: { method: 'hotswap', fallback: { method: 'change-set' } },
      }),
    );
  });

  test('--revert-drift is carried on the change-set method into prepareStack', async () => {
    // `--revert-drift` is only valid with the (default) change-set method; it
    // rides along on the `deploymentMethod` and is forwarded when the change set
    // is prepared.
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set', revertDrift: true },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.prepareStack).toHaveBeenCalledWith(
      expect.objectContaining({
        deploymentMethod: expect.objectContaining({ method: 'change-set', revertDrift: true }),
      }),
    );
  });

  test('--method=execute-change-set delegates to toolkit-lib without synthesizing or calling deployStack', async () => {
    // The execute-change-set flow short-circuits at the top of `deploy()` and
    // delegates to the toolkit-lib `Toolkit.deploy` (the change set already
    // exists).
    const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy').mockResolvedValue(undefined as any);

    try {
      await toolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
        requireApproval: RequireApproval.NEVER,
      });

      expect(toolkitDeploySpy).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
          parameters: undefined,
        }),
      );
      expect(cloudFormation.prepareStack).not.toHaveBeenCalled();
      expect(cloudFormation.deployStack).not.toHaveBeenCalled();
    } finally {
      toolkitDeploySpy.mockRestore();
    }
  });
});

describe('approval question with --method=execute-change-set', () => {
  // toolkit-lib puts the diff in front of the question it asks
  async function deployAskingFrom(message: string, motivation?: string, permissionChangeType = 'none') {
    const toolkitDeploySpy = jest.spyOn(Toolkit.prototype, 'deploy').mockImplementation(async () => {
      await ioHost.requestResponse({
        time: new Date(),
        level: 'info',
        action: 'deploy',
        code: 'CDK_TOOLKIT_I5060',
        message,
        data: { motivation, permissionChangeType, destructiveChanges: [] },
        defaultResponse: true,
      });
      return undefined as any;
    });
    ioHost.respondOnce(IO.CDK_TOOLKIT_I5060, true, false);
    try {
      await toolkit.deploy({
        selector: selectWithUpstream('Test-Stack-A-Display-Name'),
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'MyChangeSet' },
        requireApproval: RequireApproval.ANYCHANGE,
      });
    } finally {
      toolkitDeploySpy.mockRestore();
    }
    return stripAnsi(recorder.entries().find((e) => e.code === 'CDK_TOOLKIT_I5060')!.message);
  }

  test('keeps the diff in front of the reworded question', async () => {
    const question = await deployAskingFrom(
      'Resources\n[~] AWS::SQS::Queue Queue Queue4A7E3555\n\nStack includes updates. Do you wish to deploy these changes?',
      'Stack includes updates',
    );

    expect(question).toBe(
      'Resources\n[~] AWS::SQS::Queue Queue Queue4A7E3555\n\n' +
      'Stack includes updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?',
    );
  });

  test('keeps a diff that contains the motivation text', async () => {
    const question = await deployAskingFrom(
      'Outputs\n[+] Output Note: Stack includes updates\n\nStack includes updates. Do you wish to deploy these changes?',
      'Stack includes updates',
    );

    expect(question).toBe(
      'Outputs\n[+] Output Note: Stack includes updates\n\n' +
      'Stack includes updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?',
    );
  });

  test('does not repeat the question when the motivation is empty', async () => {
    // An empty motivation would otherwise be found at the end of the message, keeping the whole question in front
    const question = await deployAskingFrom('Stack includes updates. Do you wish to deploy these changes?', '');

    expect(question).toBe('Stack includes updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?');
  });

  test('keeps the diff of security-sensitive updates and says they are security-sensitive', async () => {
    const question = await deployAskingFrom(
      'IAM Statement Changes\n[+] Allow sqs:SendMessage\n\nStack includes security-sensitive updates. Do you wish to deploy these changes?',
      'Stack includes security-sensitive updates',
      'broadening',
    );

    expect(question).toBe(
      'IAM Statement Changes\n[+] Allow sqs:SendMessage\n\n' +
      'Stack includes security-sensitive updates and "--require-approval" is set to \'any-change\'.\nDo you wish to deploy these changes?',
    );
  });
});

describe('no-op deploy', () => {
  test('a change set with no changes still prints outputs, timing and the stack ARN', async () => {
    cloudFormation.prepareStack.mockResolvedValue({
      type: 'did-deploy-stack',
      noOp: true,
      outputs: { BucketName: 'my-bucket' },
      stackArn: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-A/abcd',
      deleteFailures: [],
      stabilizingResources: [],
      changeSet: { Status: 'CREATE_COMPLETE', Changes: [], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} },
    });

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    // noOp prepare result is final; the execute call is skipped.
    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
  });
});

describe('unchanged stack', () => {
  // Run the real Deployments against a mocked CloudFormation that already has
  // this exact template deployed, so the skip check in deployStack is exercised.
  const STACK_UNCHANGED: TestStackArtifact = {
    stackName: 'Test-Stack-Unchanged',
    template: { Resources: { TemplateName: { Type: 'AWS::CDK::Test' } } },
    env: 'aws://123456789012/bermuda-triangle-1',
  };

  beforeEach(async () => {
    restoreSdkMocksToDefault();
    mockCloudFormationClient
      .on(DescribeStacksCommand)
      .resolves({
        Stacks: [{
          StackName: 'Test-Stack-Unchanged',
          StackId: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-Unchanged/abcd',
          StackStatus: StackStatus.CREATE_COMPLETE,
          CreationTime: new Date(),
        }],
      })
      .on(GetTemplateCommand)
      .resolves({ TemplateBody: JSON.stringify(STACK_UNCHANGED.template) })
      // Fail fast instead of polling for a change set if the skip regresses.
      .on(DescribeChangeSetCommand)
      .rejects(new Error('an unchanged stack must not create a change set'))
      .on(CreateChangeSetCommand)
      .rejects(new Error('an unchanged stack must not create a change set'));

    cloudExecutable = await MockCloudExecutable.create({ stacks: [STACK_UNCHANGED] }, undefined, ioHost, 'deploy');
    toolkit = new CdkToolkit({
      ioHost,
      cloudExecutable,
      configuration: cloudExecutable.configuration,
      sdkProvider: cloudExecutable.sdkProvider,
      deployments: new Deployments({
        sdkProvider: cloudExecutable.sdkProvider,
        ioHelper: asIoHelper(ioHost, 'deploy'),
      }),
    });
  });

  test('the change-set method skips the deployment without creating a change set', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-Unchanged'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(mockCloudFormationClient).not.toHaveReceivedCommand(CreateChangeSetCommand);
    expect(mockCloudFormationClient).not.toHaveReceivedCommand(DeleteChangeSetCommand);
    expect(mockCloudFormationClient).toHaveReceivedCommandTimes(DescribeStacksCommand, 1);
  });
});

describe('outputs', () => {
  test('stack outputs are printed after a successful deploy', async () => {
    cloudFormation.deployStack.mockResolvedValue({
      type: 'did-deploy-stack',
      stackArn: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-A/abcd',
      noOp: false,
      outputs: { BucketName: 'my-bucket', QueueUrl: 'https://example.com/q' },
      deleteFailures: [],
      stabilizingResources: [],
    });

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
  });
});

describe('multi-stack selection', () => {
  test('--all deploys every stack', async () => {
    await toolkit.deploy({
      selector: selectAllTopLevel(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(2);
  });

  test('--exclusively deploys only the requested stack, skipping its dependencies', async () => {
    toolkit = await makeToolkit([STACK_A, STACK_C_DEPENDS_ON_A]);

    await toolkit.deploy({
      selector: selectExact('Test-Stack-C'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    });

    // Only Test-Stack-C, not its dependency Test-Stack-A.
    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(1);
    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ deployName: 'Test-Stack-C' }),
    );
  });

  test('--concurrency > 1 forces "events" progress and deploys in dependency order', async () => {
    toolkit = await makeToolkit([STACK_A, STACK_C_DEPENDS_ON_A]);

    await toolkit.deploy({
      selector: selectAllTopLevel(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      concurrency: 5,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(2);
  });

  test('--concurrency > 1 with --progress=bar warns that it is switching to "events"', async () => {
    await toolkit.deploy({
      selector: selectAllTopLevel(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      concurrency: 5,
      progress: StackActivityProgress.BAR,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(2);
  });

  test('--concurrency > 1 with --progress=errors-only keeps "errors-only" progress', async () => {
    await toolkit.deploy({
      selector: selectAllTopLevel(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      concurrency: 5,
      progress: StackActivityProgress.ERRORS_ONLY,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledTimes(2);
    expect(ioHost.stackProgress).toBe(StackActivityProgress.ERRORS_ONLY);
  });

  test('no selector on a Stage-nested app fails with guidance towards the Stage wildcard pattern', async () => {
    // GIVEN an app whose stacks all live inside a Stage.
    toolkit = await makeStagedToolkit();

    // WHEN a bare `cdk deploy` runs (no selector, no `--all`), THEN the command
    // synthesizes and then aborts at stack selection: the snapshot captures the
    // IO stream up to that point. The thrown error additionally points the user
    // at the pattern that selects the Stage's stacks (e.g. `'MyStage/*'`),
    // instead of only suggesting `--all`.
    const error = await toolkit.deploy({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    }).catch((e) => e);

    expect(stripAnsi(error.message)).toContain('Since this app includes more than a single stack');
    expect(stripAnsi(error.message)).toContain('Some of these stacks are nested inside a Stage');
    expect(stripAnsi(error.message)).toContain("'MyStage/*'");
    // Selection failed before anything was deployed.
    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
  });

  test('no selector on a flat multi-stack app fails without mentioning Stages', async () => {
    // GIVEN a flat app with only top-level stacks (the default STACK_A/STACK_B).
    // WHEN a bare `cdk deploy` runs, THEN it still fails for lack of a selector,
    // but the Stage-specific guidance must not appear.
    const error = await toolkit.deploy({
      selector: selectOnlySingle(),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    }).catch((e) => e);

    expect(stripAnsi(error.message)).toContain('Since this app includes more than a single stack');
    expect(stripAnsi(error.message)).not.toContain('Some of these stacks are nested inside a Stage');
    expect(cloudFormation.deployStack).not.toHaveBeenCalled();
  });
});

describe('deploy parameters forwarded to CloudFormation', () => {
  test('--role-arn is forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      roleArn: 'arn:aws:iam::123456789012:role/DeployRole',
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ roleArn: 'arn:aws:iam::123456789012:role/DeployRole' }),
    );
  });

  test('--tags are forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      tags: [{ Key: 'Owner', Value: 'team-cdk' }],
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ tags: [{ Key: 'Owner', Value: 'team-cdk' }] }),
    );
  });

  test('--notification-arns are forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      notificationArns: ['arn:aws:sns:bermuda-triangle-1:123456789012:MyTopic'],
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ notificationArns: ['arn:aws:sns:bermuda-triangle-1:123456789012:MyTopic'] }),
    );
  });

  test('rollback triggers are converted and forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      rollbackConfiguration: {
        triggers: [{ arn: 'arn:aws:cloudwatch:bermuda-triangle-1:123456789012:alarm:MyAlarm' }],
        monitoringTimeInMinutes: 10,
      },
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({
        rollbackConfiguration: {
          RollbackTriggers: [
            { Arn: 'arn:aws:cloudwatch:bermuda-triangle-1:123456789012:alarm:MyAlarm', Type: 'AWS::CloudWatch::Alarm' },
          ],
          MonitoringTimeInMinutes: 10,
        },
      }),
    );
  });

  test('an invalid rollback trigger arn is rejected', async () => {
    await expect(toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      rollbackConfiguration: {
        triggers: [{ arn: 'arn:aws:sns:bermuda-triangle-1:123456789012:not-an-alarm' }],
      },
    })).rejects.toThrow(/not a valid CloudWatch alarm arn/);
  });

  test('--no-rollback is forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      rollback: false,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ rollback: false }),
    );
  });

  test('--parameters are forwarded to deployStack', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      parameters: { MyParam: 'MyValue' },
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ parameters: expect.objectContaining({ MyParam: 'MyValue' }) }),
    );
  });

  test('--build-exclude is forwarded to deployStack as reuseAssets', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      reuseAssets: ['asset-hash-1', 'asset-hash-2'],
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ reuseAssets: ['asset-hash-1', 'asset-hash-2'] }),
    );
  });

  test('--force skips the published-asset check and forces the deployment', async () => {
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      force: true,
    });

    // With --force, skips checking whether we published the asset
    // `isSingleAssetPublished` is never consulted
    expect(cloudFormation.isSingleAssetPublished).not.toHaveBeenCalled();
    // the deployment is forced regardless of whether the template changed.
    expect(cloudFormation.prepareStack).toHaveBeenCalledWith(
      expect.objectContaining({ forceDeployment: true }),
    );
  });
});

describe('deploy failures', () => {
  test('wraps a failed resource deployment with cause', async () => {
    // Error messages are not emitted to the IoHost, so the snapshot
    // shows the deploy stopping mid-flight rather than a failure line.
    const resourceFailure = Object.assign(
      new Error('Resource TemplateName did not stabilize (reason: CREATE_FAILED)'),
      { name: 'ResourceNotReady' },
    );
    cloudFormation.deployStack.mockRejectedValue(resourceFailure);

    const error = await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
    }).catch((e) => e);

    expect(stripAnsi(error.message)).toBe(
      '❌  Test-Stack-A failed to deploy',
    );
    expect(stripAnsi(error.cause.name)).toBe('ResourceNotReady');
    expect(stripAnsi(error.cause.message)).toContain(
      'Resource TemplateName did not stabilize (reason: CREATE_FAILED)',
    );
    expect(error.name).toBe('DeployStackFailed');
  });
});

describe('--express', () => {
  test('warns about resources still stabilizing when deployStack reports them', async () => {
    // Express Mode returns success while some resources are still settling; the
    // deploy path surfaces this as an extra warning listing those resources.
    cloudFormation.deployStack.mockResolvedValue({
      type: 'did-deploy-stack',
      stackArn: 'arn:aws:cloudformation:bermuda-triangle-1:123456789012:stack/Test-Stack-A/abcd',
      noOp: false,
      outputs: {},
      deleteFailures: [],
      stabilizingResources: [{
        logicalResourceId: 'MyResource',
        resourceType: 'AWS::S3::Bucket',
        reason: 'Resource operation completed using Express Mode. It may continue becoming available in the background.',
      }],
    });

    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      express: true,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ express: true }),
    );
  });

  test('does not warn when no resources are still stabilizing', async () => {
    // Express Mode is on, but the default mock reports an empty
    // `stabilizingResources`, so the deploy path emits no stabilization warning.
    await toolkit.deploy({
      selector: selectExact('Test-Stack-A-Display-Name'),
      deploymentMethod: { method: 'change-set' },
      requireApproval: RequireApproval.NEVER,
      express: true,
    });

    expect(cloudFormation.deployStack).toHaveBeenCalledWith(
      expect.objectContaining({ express: true }),
    );
  });
});
