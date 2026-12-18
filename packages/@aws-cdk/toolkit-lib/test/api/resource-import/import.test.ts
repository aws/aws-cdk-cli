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

function stackWithRecordSet(props: Record<string, unknown>) {
  return testStack({
    stackName: 'StackWithRecordSet',
    template: {
      Resources: {
        MyRecordSet: {
          Type: 'AWS::Route53::RecordSet',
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
      {
        ResourceType: 'AWS::Route53::RecordSet',
        ResourceIdentifiers: ['Name,HostedZoneId,Type,SetIdentifier'],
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

test('allows omitting optional later identifier properties after confirmation', async () => {
  // GIVEN
  const stack = stackWithRecordSet({
    Name: 'a.example.com.',
    HostedZoneId: 'Z123',
    Type: 'A',
  });

  // WHEN -- accept template defaults for Name, HostedZoneId, Type, omit SetIdentifier, and confirm
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'a.example.com.');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'Z123');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'A');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', '');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3100', true);
  await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
    code: 'CDK_TOOLKIT_I3110',
    data: expect.objectContaining({
      resource: expect.objectContaining({ idProp: 'SetIdentifier' }),
      responseDescription: 'empty to omit',
    }),
  }));
  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
    code: 'CDK_TOOLKIT_I3100',
    message: expect.stringContaining('(without SetIdentifier)'),
  }));
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(CreateChangeSetCommand, {
    ChangeSetName: expect.any(String),
    StackName: stack.stackName,
    TemplateBody: expect.any(String),
    ChangeSetType: 'IMPORT',
    ResourcesToImport: [
      {
        LogicalResourceId: 'MyRecordSet',
        ResourceIdentifier: {
          Name: 'a.example.com.',
          HostedZoneId: 'Z123',
          Type: 'A',
        },
        ResourceType: 'AWS::Route53::RecordSet',
      },
    ],
  });
});

test('uses empty to skip on first identifier property and skips resource when omitted confirmation is declined', async () => {
  // GIVEN
  const stack = stackWithRecordSet({});

  // WHEN -- enter Name, omit HostedZoneId, Type, SetIdentifier, then decline confirmation
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', 'a.example.com.');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', '');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', '');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3110', '');
  ioHost.mockResponseOnce('CDK_TOOLKIT_I3100', false);
  const importMap = await advanceTime(importTemplateFromClean(stack));

  // THEN
  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
    code: 'CDK_TOOLKIT_I3110',
    data: expect.objectContaining({
      resource: expect.objectContaining({ idProp: 'Name' }),
      responseDescription: 'empty to skip',
    }),
  }));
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
