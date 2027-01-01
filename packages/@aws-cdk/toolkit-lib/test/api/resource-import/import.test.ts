import {
  CreateChangeSetCommand,
  GetTemplateSummaryCommand,
  StackStatus,
} from '@aws-sdk/client-cloudformation';
import * as yaml from 'yaml';
import { Deployments } from '../../../lib/api/deployments';
import type { ImportMap, ResourceImporterProps } from '../../../lib/api/resource-import';
import { ResourceImporter } from '../../../lib/api/resource-import';
import { testStack } from '../../_helpers/assembly';
import { FakeCloudFormation } from '../../_helpers/fake-aws/fake-cloudformation';
import { advanceTime } from '../../_helpers/fake-time';
import { MockSdkProvider, mockCloudFormationClient, restoreSdkMocksToDefault } from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

function stackWithQueue(props: Record<string, unknown>) {
  return testStack({
    stackName: 'StackWithQueue',
    template: {
      Resources: {
        MyQueue: {
          Type: 'AWS::SQS::Queue',
          Properties: props,
        },
      },
    },
  });
}

const STACK_WITH_QUEUE = stackWithQueue({});

const STACK_WITH_NAMED_QUEUE = stackWithQueue({
  QueueName: 'TheQueueName',
});

function stackWithGlobalTable(props: Record<string, unknown>) {
  return testStack({
    stackName: 'StackWithTable',
    template: {
      Resources: {
        MyTable: {
          Type: 'AWS::DynamoDB::GlobalTable',
          Properties: props,
        },
      },
    },
  });
}

function stackWithKeySigningKey(props: Record<string, unknown>) {
  return testStack({
    stackName: 'StackWithKSK',
    template: {
      Resources: {
        MyKSK: {
          Type: 'AWS::Route53::KeySigningKey',
          Properties: props,
        },
      },
    },
  });
}

let sdkProvider: MockSdkProvider;
let deployments: Deployments;
let ioHost = new TestIoHost();
let ioHelper = ioHost.asHelper('deploy');
let props: ResourceImporterProps;
const fakeCfn = new FakeCloudFormation();

beforeEach(() => {
  jest.useFakeTimers();
  fakeCfn.reset();
  restoreSdkMocksToDefault();
  jest.resetAllMocks();
  fakeCfn.installUsingAwsMock(mockCloudFormationClient);

  // GetTemplateSummary returns ResourceIdentifierSummaries which the fake doesn't model.
  // Keep this as a hard mock on top of the fake.
  mockCloudFormationClient.on(GetTemplateSummaryCommand).resolves({
    ResourceIdentifierSummaries: [
      {
        ResourceType: 'AWS::SQS::Queue',
        ResourceIdentifiers: ['QueueName'],
      },
      {
        ResourceType: 'AWS::DynamoDB::GlobalTable',
        ResourceIdentifiers: ['TableName', 'TableArn', 'TableStreamArn'],
      },
      {
        ResourceType: 'AWS::Route53::KeySigningKey',
        ResourceIdentifiers: ['HostedZoneId,Name'],
      },
    ],
  });

  sdkProvider = new MockSdkProvider();
  deployments = new Deployments({
    sdkProvider,
    ioHelper,
  });
  props = {
    deployments,
    ioHelper,
  };
});

afterEach(() => {
  jest.useRealTimers();
});

function givenCurrentStack(stackName: string, template: any) {
  fakeCfn.createStackSync({
    StackName: stackName,
    StackStatus: StackStatus.UPDATE_COMPLETE,
  });
  fakeCfn.firstStack().template = template;
}

test('discovers importable resources', async () => {
  givenCurrentStack(STACK_WITH_QUEUE.stackName, {
    Resources: {},
  });

  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);
  const { additions } = await importer.discoverImportableResources();
  expect(additions).toEqual([
    expect.objectContaining({
      logicalId: 'MyQueue',
    }),
  ]);
});

test('non-addition changes are reported but do not throw', async () => {
  givenCurrentStack(STACK_WITH_QUEUE.stackName, {
    Resources: {
      SomethingThatDisappeared: {
        Type: 'AWS::S3::Bucket',
      },
    },
  });

  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);
  const result = await importer.discoverImportableResources();
  expect(result.hasNonAdditions).toBe(true);
  expect(result.nonAdditionNames).toContain('SomethingThatDisappeared');
  expect(result.additions).toEqual([
    expect.objectContaining({ logicalId: 'MyQueue' }),
  ]);
  expect(result.diffFormatter).toBeDefined();
});

test('asks human for resource identifiers', async () => {
  // GIVEN
  givenCurrentStack(STACK_WITH_QUEUE.stackName, { Resources: {} });
  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);
  const { additions } = await importer.discoverImportableResources();

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'TheQueueName');
  const importable = await importer.askForResourceIdentifiers(additions);

  // THEN
  expect(importable.resourceMap).toEqual({
    MyQueue: {
      QueueName: 'TheQueueName',
    },
  });
  expect(importable.importResources).toEqual([
    expect.objectContaining({
      logicalId: 'MyQueue',
    }),
  ]);
});

test('asks human to confirm automatic import if identifier is in template', async () => {
  // GIVEN
  givenCurrentStack(STACK_WITH_NAMED_QUEUE.stackName, { Resources: {} });
  const importer = new ResourceImporter(STACK_WITH_NAMED_QUEUE, props);
  const { additions } = await importer.discoverImportableResources();

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3100', 'yes');
  const importable = await importer.askForResourceIdentifiers(additions);

  // THEN
  expect(importable.resourceMap).toEqual({
    MyQueue: {
      QueueName: 'TheQueueName',
    },
  });
  expect(importable.importResources).toEqual([
    expect.objectContaining({
      logicalId: 'MyQueue',
    }),
  ]);
});

test('asks human to confirm automatic import if identifier is in template', async () => {
  // GIVEN
  givenCurrentStack(STACK_WITH_QUEUE.stackName, { Resources: {} });
  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);
  const { additions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: {
      MyQueue: { QueueName: 'TheQueueName' },
    },
  };

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap));

  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: STACK_WITH_QUEUE.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyQueue',
        ResourceIdentifier: { QueueName: 'TheQueueName' },
        ResourceType: 'AWS::SQS::Queue',
      },
    ],
  });
});

test('notification arns are passed to the import deployment', async () => {
  // GIVEN
  givenCurrentStack(STACK_WITH_QUEUE.stackName, { Resources: {} });
  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);
  const { additions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: {
      MyQueue: { QueueName: 'TheQueueName' },
    },
  };

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap, {
    notificationArns: ['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic'],
  }));

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: STACK_WITH_QUEUE.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    NotificationARNs: ['arn:aws:sns:bermuda-triangle-1337:123456789012:MyTopic'],
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyQueue',
        ResourceIdentifier: { QueueName: 'TheQueueName' },
        ResourceType: 'AWS::SQS::Queue',
      },
    ],
  });
});

test('issue 1575: importing resources does not mutate the cached deployed template', async () => {
  // GIVEN a deployed stack with no resources, importing MyQueue
  givenCurrentStack(STACK_WITH_QUEUE.stackName, { Resources: {} });
  const importer = new ResourceImporter(STACK_WITH_QUEUE, props);

  const first = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: first.additions,
    resourceMap: { MyQueue: { QueueName: 'TheQueueName' } },
  };

  // WHEN we run the import (which builds the import template from the cached deployed template)
  await advanceTime(importer.importResourcesFromMap(importMap));

  // THEN the cached deployed template must be untouched: MyQueue is still reported as a brand-new
  // addition on a subsequent discovery (it would not be if the import had added it to the cache).
  const second = await importer.discoverImportableResources();
  expect(second.additions).toEqual([
    expect.objectContaining({ logicalId: 'MyQueue' }),
  ]);
});

test('issue 1575: IMPORT change set preserves DependsOn order of non-imported resources', async () => {
  // GIVEN a deployed stack containing a resource whose DependsOn is NOT in alphabetical order.
  // (A CDK L2 Lambda reliably produces this: [ ...ServiceRoleDefaultPolicy, ...ServiceRole ].)
  const naturalOrder = ['MyFnServiceRoleDefaultPolicy', 'MyFnServiceRole'];
  const existingResource = () => ({
    Type: 'AWS::SQS::Queue',
    Properties: { QueueName: 'ExistingQueue' },
    DependsOn: [...naturalOrder],
  });

  const stackToImportInto = testStack({
    stackName: 'StackImport1575',
    template: {
      Resources: {
        Existing: existingResource(),
        MyQueue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'TheQueueName' } },
      },
    },
  });

  givenCurrentStack(stackToImportInto.stackName, {
    Resources: {
      Existing: existingResource(),
    },
  });

  const importer = new ResourceImporter(stackToImportInto, props);
  const { additions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: {
      MyQueue: { QueueName: 'TheQueueName' },
    },
  };

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap));

  // THEN - the submitted IMPORT template keeps the deployed (natural) DependsOn order, so the
  // non-imported `Existing` resource is byte-for-byte unchanged and not flagged as "modified".
  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  expect(calls.length).toBeGreaterThan(0);
  const submittedTemplate = yaml.parse((calls[calls.length - 1].args[0].input as any).TemplateBody);
  expect(submittedTemplate.Resources.Existing.DependsOn).toEqual(naturalOrder);
});

test('issue 1915: IMPORT change set keeps non-ASCII characters that GetTemplate mangled', async () => {
  // GIVEN a deployed resource whose description holds an em dash. `GetTemplate` hands that back
  // with a literal '?' in its place, which is what the fake deployed template has here.
  const description = 'Scoped access \u2014 resources only.';
  const stackToImportInto = testStack({
    stackName: 'StackImport1915',
    template: {
      Resources: {
        Existing: { Type: 'AWS::IAM::ManagedPolicy', Properties: { Description: description } },
        MyQueue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'TheQueueName' } },
      },
    },
  });

  givenCurrentStack(stackToImportInto.stackName, {
    Resources: {
      Existing: {
        Type: 'AWS::IAM::ManagedPolicy',
        Properties: { Description: 'Scoped access ? resources only.' },
      },
    },
  });

  const importer = new ResourceImporter(stackToImportInto, props);
  const { additions, hasNonAdditions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: { MyQueue: { QueueName: 'TheQueueName' } },
  };

  // THEN - the mangled character is not a pending update, so import does not ask to confirm one
  expect(hasNonAdditions).toBe(false);

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap));

  // THEN - the submitted template carries the real character, so `Existing` is not a modification
  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  expect(calls.length).toBeGreaterThan(0);
  const submittedTemplate = yaml.parse((calls[calls.length - 1].args[0].input as any).TemplateBody);
  expect(submittedTemplate.Resources.Existing.Properties.Description).toEqual(description);
});

test('issue 1915: a real change to a non-ASCII string is still submitted as deployed', async () => {
  // GIVEN a deployed value that is not just the mangled form of the local one
  const stackToImportInto = testStack({
    stackName: 'StackImport1915Changed',
    template: {
      Resources: {
        Existing: {
          Type: 'AWS::IAM::ManagedPolicy',
          Properties: { Description: 'Something else \u2014 entirely.' },
        },
        MyQueue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'TheQueueName' } },
      },
    },
  });

  givenCurrentStack(stackToImportInto.stackName, {
    Resources: {
      Existing: {
        Type: 'AWS::IAM::ManagedPolicy',
        Properties: { Description: 'Scoped access ? resources only.' },
      },
    },
  });

  const importer = new ResourceImporter(stackToImportInto, props);
  const { additions, hasNonAdditions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: { MyQueue: { QueueName: 'TheQueueName' } },
  };

  // THEN - it is still reported as a pending update
  expect(hasNonAdditions).toBe(true);

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap));

  // THEN - the deployed value is left alone, the import does not quietly apply the local change
  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  const submittedTemplate = yaml.parse((calls[calls.length - 1].args[0].input as any).TemplateBody);
  expect(submittedTemplate.Resources.Existing.Properties.Description).toEqual('Scoped access ? resources only.');
});

test('issue 1915: a deployed literal ? replaced by a non-ASCII character is treated as mangling', async () => {
  // GIVEN a deployed value that really holds a '?', and a local edit that puts an em dash in its
  // place. `GetTemplate` output looks the same for this and for a mangled em dash, so the two
  // cannot be told apart.
  const description = 'Ready\u2014';
  const stackToImportInto = testStack({
    stackName: 'StackImport1915Literal',
    template: {
      Resources: {
        Existing: { Type: 'AWS::IAM::ManagedPolicy', Properties: { Description: description } },
        MyQueue: { Type: 'AWS::SQS::Queue', Properties: { QueueName: 'TheQueueName' } },
      },
    },
  });

  givenCurrentStack(stackToImportInto.stackName, {
    Resources: {
      Existing: { Type: 'AWS::IAM::ManagedPolicy', Properties: { Description: 'Ready?' } },
    },
  });

  const debugIoHost = new TestIoHost('debug');
  const importer = new ResourceImporter(stackToImportInto, { ...props, ioHelper: debugIoHost.asHelper('import') });
  const { additions, hasNonAdditions } = await importer.discoverImportableResources();
  const importMap: ImportMap = {
    importResources: additions,
    resourceMap: { MyQueue: { QueueName: 'TheQueueName' } },
  };

  // WHEN
  await advanceTime(importer.importResourcesFromMap(importMap));

  // THEN - the local value is submitted and it is not reported as a pending update. The values
  // that were swapped in are listed in a debug message so a rejected import can be traced.
  expect(hasNonAdditions).toBe(false);
  const calls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
  const submittedTemplate = yaml.parse((calls[calls.length - 1].args[0].input as any).TemplateBody);
  expect(submittedTemplate.Resources.Existing.Properties.Description).toEqual(description);
  expect(debugIoHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    level: 'debug',
    message: expect.stringContaining('Resources.Existing.Properties.Description'),
  }));
});

test('importing resources from migrate strips cdk metadata and outputs', async () => {
  // GIVEN
  const MyQueue = {
    Type: 'AWS::SQS::Queue',
    Properties: {},
  };
  const stack = {
    stackName: 'StackWithQueue',
    template: {
      Resources: {
        MyQueue,
        CDKMetadata: {
          Type: 'AWS::CDK::Metadata',
          Properties: {
            Analytics: 'exists',
          },
        },
      },
      Outputs: {
        Output: {
          Description: 'There is an output',
          Value: 'OutputValue',
        },
      },
    },
  };

  givenCurrentStack(stack.stackName, stack);
  const importer = new ResourceImporter(testStack(stack), props);
  const migrateMap = [
    {
      LogicalResourceId: 'MyQueue',
      ResourceIdentifier: { QueueName: 'TheQueueName' },
      ResourceType: 'AWS::SQS::Queue',
    },
  ];

  // WHEN
  await advanceTime(importer.importResourcesFromMigrate(migrateMap, STACK_WITH_QUEUE.template));

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: STACK_WITH_QUEUE.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyQueue',
        ResourceIdentifier: { QueueName: 'TheQueueName' },
        ResourceType: 'AWS::SQS::Queue',
      },
    ],
  });
});

test('only use one identifier if multiple are in template', async () => {
  // GIVEN
  const stack = stackWithGlobalTable({
    TableName: 'TheTableName',
    TableArn: 'ThisFieldDoesntExistInReality',
    TableStreamArn: 'NorDoesThisOne',
  });

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3100', 'yes');
  await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: stack.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyTable',
        ResourceIdentifier: { TableName: 'TheTableName' },
        ResourceType: 'AWS::DynamoDB::GlobalTable',
      },
    ],
  });
});

test('only ask user for one identifier if multiple possible ones are possible', async () => {
  // GIVEN -- no identifiers in template, so ask user
  const stack = stackWithGlobalTable({});

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'Banana');
  const importable = await advanceTime(importTemplateFromClean(stack));

  // THEN -- only asked once
  expect(ioHost.requestSpy).toHaveBeenCalledTimes(1);
  expect(importable.resourceMap).toEqual({
    MyTable: { TableName: 'Banana' },
  });
});

test('ask identifier if the value in the template is a CFN intrinsic', async () => {
  // GIVEN -- identifier in template is a CFN intrinsic so it doesn't count
  const stack = stackWithQueue({
    QueueName: { Ref: 'SomeParam' },
  });

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'Banana');
  const importable = await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(importable.resourceMap).toEqual({
    MyQueue: { QueueName: 'Banana' },
  });
});

test('take compound identifiers from the template if found', async () => {
  // GIVEN
  const stack = stackWithKeySigningKey({
    HostedZoneId: 'z-123',
    Name: 'KeyName',
  });

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3100', 'yes');
  await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: stack.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyKSK',
        ResourceIdentifier: { HostedZoneId: 'z-123', Name: 'KeyName' },
        ResourceType: 'AWS::Route53::KeySigningKey',
      },
    ],
  });
});

test('ask user for compound identifiers if not found', async () => {
  // GIVEN
  const stack = stackWithKeySigningKey({});

  // WHEN
  ioHost.mockResponse('CDK_TOOLKIT_I3110', 'Banana');
  await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: stack.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyKSK',
        ResourceIdentifier: { HostedZoneId: 'Banana', Name: 'Banana' },
        ResourceType: 'AWS::Route53::KeySigningKey',
      },
    ],
  });
});

test('do not ask for second part of compound identifier if the user skips the first', async () => {
  // GIVEN
  const stack = stackWithKeySigningKey({});

  // WHEN
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', '');
  const importMap = await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(importMap.resourceMap).toEqual({});
});

/**
 * Do a full import cycle with the given stack template
 */
async function importTemplateFromClean(stack: ReturnType<typeof testStack>) {
  givenCurrentStack(stack.stackName, { Resources: {} });
  const importer = new ResourceImporter(stack, props);
  const { additions } = await importer.discoverImportableResources();
  const importable = await importer.askForResourceIdentifiers(additions);
  await importer.importResourcesFromMap(importable);
  return importable;
}
