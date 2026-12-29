import type * as cxapi from '@aws-cdk/cloud-assembly-api';
import type {
  ListStackResourcesCommandInput,
  StackResourceSummary,
} from '@aws-sdk/client-cloudformation';
import {
  ListExportsCommand,
  ListStackResourcesCommand,
  StackStatus,
} from '@aws-sdk/client-cloudformation';
import type { SdkProvider } from '../../../lib/api/aws-auth/private';
import { findCloudWatchLogGroups } from '../../../lib/api/logs-monitor';
import type { TestStackArtifact } from '../../_helpers/assembly';
import { testStack } from '../../_helpers/assembly';
import {
  mockCloudFormationClient,
  MockSdk,
  MockSdkProvider,
  restoreSdkMocksToDefault,
  setDefaultSTSMocks,
} from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

let sdk: MockSdk;
let logsMockSdkProvider: SdkProvider;

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper('deploy');

beforeEach(() => {
  logsMockSdkProvider = new MockSdkProvider();
  sdk = new MockSdk();
  sdk.getUrlSuffix = () => Promise.resolve('amazonaws.com');
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  jest.resetAllMocks();
  // clear the array
  currentCfnStackResources.splice(0);
  mockCloudFormationClient.on(ListStackResourcesCommand).callsFake((input: ListStackResourcesCommandInput) => {
    if (input.StackName !== STACK_NAME) {
      throw new Error(
        `Expected Stack name in listStackResources() call to be: '${STACK_NAME}', but received: ${input.StackName}'`,
      );
    }
    return {
      StackResourceSummaries: currentCfnStackResources,
    };
  });
});

test('add log groups from lambda function', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        Func: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            FunctionName: 'my-function',
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/aws/lambda/my-function']);
});

test('add log groups from lambda function when using custom LoggingConfig', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        Func: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            FunctionName: 'my-function',
            LoggingConfig: {
              LogGroup: '/this/custom/my-custom-log-group',
            },
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/this/custom/my-custom-log-group']);
});

test('add log groups from lambda function when using custom LoggingConfig using Ref', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        MyCustomLogGroupLogicalId: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: '/this/custom/my-custom-log-group',
          },
        },
        Func: {
          Type: 'AWS::Lambda::Function',
          Properties: {
            FunctionName: 'my-function',
            LoggingConfig: {
              LogGroup: {
                Ref: 'MyCustomLogGroupLogicalId',
              },
            },
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/this/custom/my-custom-log-group']);
});

test.each([
  ['Fn::Join', { 'Fn::Join': ['', ['/this/', { Ref: 'AWS::Region' }, '/my-custom-log-group']] }],
  ['Fn::Sub', { 'Fn::Sub': '/this/${AWS::Region}/my-custom-log-group' }],
])('add log groups from lambda function when the name of the referenced log group uses %s', async (_, logGroupName) => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        MyCustomLogGroupLogicalId: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: logGroupName,
          },
        },
        Func: lambdaFunctionLoggingTo({ Ref: 'MyCustomLogGroupLogicalId' }),
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/this/here/my-custom-log-group']);
});

test('add log groups from lambda function when the name of the referenced log group depends on a parameter', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Parameters: {
        Name: {
          Type: 'AWS::SSM::Parameter::Value<String>',
          Default: '/parameter/with/the/name',
        },
      },
      Resources: {
        MyCustomLogGroupLogicalId: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: { Ref: 'Name' },
          },
        },
        Func: lambdaFunctionLoggingTo({ Ref: 'MyCustomLogGroupLogicalId' }),
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('MyCustomLogGroupLogicalId', 'AWS::Logs::LogGroup', '/this/custom/my-custom-log-group'));
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(new Set(result.logGroupNames)).toEqual(new Set(['/this/custom/my-custom-log-group']));
});

test.each([
  ['a name with tokens', { 'Fn::Join': ['', ['/this/', { Ref: 'AWS::Region' }, '/my-custom-log-group']] }, '/this/here/my-custom-log-group'],
  ['the name exported by another stack', { 'Fn::ImportValue': 'other-stack:LogGroupName' }, '/this/other/my-custom-log-group'],
  ['the ARN exported by another stack', {
    'Fn::Select': [6, { 'Fn::Split': [':', { 'Fn::ImportValue': 'other-stack:LogGroupArn' }] }],
  }, '/this/other/my-custom-log-group'],
])('add log groups from lambda function when using custom LoggingConfig using %s', async (_, logGroup, expected) => {
  // GIVEN
  mockCloudFormationClient.on(ListExportsCommand).resolves({
    Exports: [
      { Name: 'other-stack:LogGroupName', Value: '/this/other/my-custom-log-group' },
      { Name: 'other-stack:LogGroupArn', Value: 'arn:aws:logs:here:123456789012:log-group:/this/other/my-custom-log-group:*' },
    ],
  });
  const cdkStackArtifact = cdkStackArtifactOf({ template: { Resources: { Func: lambdaFunctionLoggingTo(logGroup) } } });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual([expected]);
});

test('a log group that cannot be determined does not hide the other log groups', async () => {
  // GIVEN
  mockCloudFormationClient.on(ListExportsCommand).rejects(new Error('not authorized to perform: cloudformation:ListExports'));
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        Func: lambdaFunctionLoggingTo({ 'Fn::ImportValue': 'other-stack:LogGroupName' }),
        Func2: lambdaFunctionLoggingTo('/this/custom/my-custom-log-group'),
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));
  pushStackResourceSummaries(stackSummaryOf('Func2', 'AWS::Lambda::Function', 'my-function2'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/this/custom/my-custom-log-group']);
});

test('add log groups from lambda function without physical name', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        Func: {
          Type: 'AWS::Lambda::Function',
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('Func', 'AWS::Lambda::Function', 'my-function'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['/aws/lambda/my-function']);
});

test('empty template', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {},
  });

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual([]);
});

test('add log groups from ECS Task Definitions', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        LogGroup: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: 'log_group',
          },
        },
        Def: {
          Type: 'AWS::ECS::TaskDefinition',
          Properties: {
            Family: 'app',
            ContainerDefinitions: [
              {
                LogConfiguration: {
                  LogDriver: 'awslogs',
                  Options: {
                    'awslogs-group': { Ref: 'LogGroup' },
                  },
                },
              },
            ],
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('LogGroup', 'AWS::Logs::LogGroup', 'log_group'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['log_group']);
});

test('add log groups from State Machines', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        LogGroup: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: 'log_group',
          },
        },
        Def: {
          Type: 'AWS::StepFunctions::StateMachine',
          Properties: {
            LoggingConfiguration: {
              Destinations: [
                {
                  CloudWatchLogsLogGroup: {
                    LogGroupArn: {
                      'Fn::GetAtt': ['LogGroup', 'Arn'],
                    },
                  },
                },
              ],
            },
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('LogGroup', 'AWS::Logs::LogGroup', 'log_group'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['log_group']);
});

test('excluded log groups are not added', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        LogGroup: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: 'log_group',
          },
        },
        LogGroup2: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: 'log_group2',
          },
        },
        Def: {
          Type: 'AWS::CodeBuild::Project',
          Properties: {
            PojectName: 'project',
            LogsConfig: {
              CloudWatchLogs: {
                GroupName: { Ref: 'LogGroup' },
              },
            },
          },
        },
        FlowLog: {
          Type: 'AWS::EC2::FlowLog',
          Properties: {
            LogDestination: { Ref: 'LogGroup' },
          },
        },
        FlowLog2: {
          Type: 'AWS::EC2::FlowLog',
          Properties: {
            LogDestination: {
              'Fn::GetAtt': ['LogGroup2', 'Arn'],
            },
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('LogGroup', 'AWS::Logs::LogGroup', 'log_group'));
  pushStackResourceSummaries(stackSummaryOf('LogGroup2', 'AWS::Logs::LogGroup', 'log_group2'));
  pushStackResourceSummaries(stackSummaryOf('FlowLog', 'AWS::EC2::FlowLog', 'flow_log'));
  pushStackResourceSummaries(stackSummaryOf('FlowLog2', 'AWS::EC2::FlowLog', 'flow_log2'));
  pushStackResourceSummaries(stackSummaryOf('Def', 'AWS::CodeBuild:Project', 'project'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual([]);
});

test('unassociated log groups are added', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        LogGroup: {
          Type: 'AWS::Logs::LogGroup',
          Properties: {
            LogGroupName: 'log_group',
          },
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('LogGroup', 'AWS::Logs::LogGroup', 'log_group'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['log_group']);
});

test('log groups without physical names are added', async () => {
  // GIVEN
  const cdkStackArtifact = cdkStackArtifactOf({
    template: {
      Resources: {
        LogGroup: {
          Type: 'AWS::Logs::LogGroup',
        },
      },
    },
  });
  pushStackResourceSummaries(stackSummaryOf('LogGroup', 'AWS::Logs::LogGroup', 'log_group'));

  // WHEN
  const result = await findCloudWatchLogGroups(logsMockSdkProvider, ioHelper, cdkStackArtifact);

  // THEN
  expect(result.logGroupNames).toEqual(['log_group']);
});

const STACK_NAME = 'withouterrors';
const currentCfnStackResources: StackResourceSummary[] = [];

function pushStackResourceSummaries(...items: StackResourceSummary[]) {
  currentCfnStackResources.push(...items);
}

function stackSummaryOf(logicalId: string, resourceType: string, physicalResourceId: string): StackResourceSummary {
  return {
    LogicalResourceId: logicalId,
    PhysicalResourceId: physicalResourceId,
    ResourceType: resourceType,
    ResourceStatus: StackStatus.CREATE_COMPLETE,
    LastUpdatedTimestamp: new Date(),
  };
}

function lambdaFunctionLoggingTo(logGroup: any) {
  return {
    Type: 'AWS::Lambda::Function',
    Properties: {
      LoggingConfig: {
        LogGroup: logGroup,
      },
    },
  };
}

function cdkStackArtifactOf(testStackArtifact: Partial<TestStackArtifact> = {}): cxapi.CloudFormationStackArtifact {
  return testStack({
    stackName: STACK_NAME,
    ...testStackArtifact,
  });
}
