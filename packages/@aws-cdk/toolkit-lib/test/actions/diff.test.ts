import * as fs from 'fs';
import * as path from 'path';
import { ResourceImpact } from '@aws-cdk/cloudformation-diff';
import { CreateChangeSetCommand, DeleteChangeSetCommand, DeleteStackCommand, DescribeChangeSetCommand, DescribeStacksCommand, GetTemplateCommand, ListStacksCommand } from '@aws-sdk/client-cloudformation';
import { GetParameterCommand } from '@aws-sdk/client-ssm';
import * as core from 'aws-cdk-lib/core';
import chalk from 'chalk';
import { DiffMethod } from '../../lib/actions/diff';
import { StackSelectionStrategy } from '../../lib/api/cloud-assembly';
import * as deployments from '../../lib/api/deployments';
import * as cfnApi from '../../lib/api/deployments/cfn-api';
import { Diagnosis } from '../../lib/api/diagnosing/diagnosis';
import { Toolkit } from '../../lib/toolkit';
import { builderFixture, cdkOutFixture, disposableCloudAssemblySource, TestIoHost } from '../_helpers';
import { jsonWithStackName, parameterValueChange } from '../_helpers/json-parameter';
import { mockCloudFormationClient, mockSSMClient, mockSdkProvider, restoreSdkMocksToDefault, setDefaultSTSMocks } from '../_helpers/mock-sdk';

let ioHost: TestIoHost;
let toolkit: Toolkit;

beforeEach(() => {
  jest.restoreAllMocks();
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  ioHost = new TestIoHost();
  toolkit = new Toolkit({ ioHost });

  // Some default implementations
  // Keep the real SdkProvider hermetic: hand out MockSdks and never resolve
  // ambient credentials (which can spawn `credential_process` helpers and hang).
  mockSdkProvider();

  jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
    deployedRootTemplate: {
      Parameters: {},
      Resources: {},
    },
    nestedStacks: [] as any,
  });
  jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(true);
  jest.spyOn(deployments.Deployments.prototype, 'resolveEnvironment').mockResolvedValue({
    name: 'aws://123456789012/us-east-1',
    account: '123456789012',
    region: 'us-east-1',
  });
});

describe('diff', () => {
  test('reports destructive changes per stack', async () => {
    // GIVEN
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Stack1/OldTopic/Resource' } },
        },
      },
      nestedStacks: [] as any,
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.TemplateOnly(),
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I4002',
      data: expect.objectContaining({
        destructiveChanges: [{
          stackName: 'Stack1',
          logicalId: 'OldTopic',
          resourceType: 'AWS::SNS::Topic',
          constructPath: 'Stack1/OldTopic/Resource',
          impact: 'WILL_DESTROY',
        }],
      }),
    }));
  });

  test.each([
    [0, []],
    [1, ['"b"', '"d"']],
    [undefined, ['"a"', '"b"', '"d"', '"e"']],
  ])('with contextLines %p, shows the unchanged lines %p', async (contextLines, expected) => {
    // GIVEN
    const properties = (changed: string) => ({ Something: ['a', 'b', changed, 'd', 'e'] });
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          SomeResource: { Type: 'AWS::SomeService::SomeResource', Properties: properties('old-value') },
        },
      },
      nestedStacks: [] as any,
    });
    const cx = await toolkit.fromAssemblyBuilder(async () => {
      const app = new core.App();
      const stack = new core.Stack(app, 'Stack1');
      new core.CfnResource(stack, 'SomeResource', {
        type: 'AWS::SomeService::SomeResource',
        properties: properties('new-value'),
      });
      return app.synth();
    });

    // WHEN
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.TemplateOnly(),
      contextLines,
    });

    // THEN
    const message = ioHost.notifySpy.mock.calls.map(([msg]) => msg).find(msg => msg.code === 'CDK_TOOLKIT_I4002')!.message;
    expect(message).toContain('"old-value"');
    expect(message).toContain('"new-value"');
    expect(['"a"', '"b"', '"d"', '"e"'].filter(line => message.includes(line))).toEqual(expected);
  });

  test.each([NaN, -1, 1.5])('rejects contextLines %p', async (contextLines) => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await expect(toolkit.diff(cx, { contextLines }))
      .rejects.toThrow(`The number of context lines must be 0 or a positive integer, got: ${contextLines}`);
  });

  test('sends diff to IoHost', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4001',
      message: expect.stringContaining('✨ Number of stacks with differences: 1'),
      data: expect.objectContaining({
        numStacksWithChanges: 1,
        diffs: expect.objectContaining({
          Stack1: expect.anything(),
        }),
      }),
    }));
  });

  test('returns diff', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(result.Stack1).toMatchObject(expect.objectContaining({
      resources: {
        diffs: expect.objectContaining({
          MyBucketF68F3FF0: expect.objectContaining({
            isAddition: true,
            isRemoval: false,
            oldValue: undefined,
            newValue: {
              Type: 'AWS::S3::Bucket',
              UpdateReplacePolicy: 'Retain',
              DeletionPolicy: 'Retain',
              Metadata: { 'aws:cdk:path': 'Stack1/MyBucket/Resource' },
            },
          }),
        }),
      },
    }));
  });

  const resources = {
    OldLogicalID: {
      Type: 'AWS::S3::Bucket',
      UpdateReplacePolicy: 'Retain',
      DeletionPolicy: 'Retain',
      Metadata: { 'aws:cdk:path': 'Stack1/OldLogicalID/Resource' },
    },
  };

  test('returns diff augmented with moves', async () => {
    // GIVEN
    mockCloudFormationClient.on(ListStacksCommand).resolves({
      StackSummaries: [
        {
          StackName: 'Stack1',
          StackId: 'arn:aws:cloudformation:us-east-1:999999999999:stack/Stack1',
          StackStatus: 'CREATE_COMPLETE',
          CreationTime: new Date(),
        },
      ],
    });

    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Parameters: {},
        resources,
      },
      nestedStacks: [] as any,
    });

    mockCloudFormationClient
      .on(GetTemplateCommand, {
        StackName: 'Stack1',
      })
      .resolves({
        TemplateBody: JSON.stringify({
          Resources: resources,
        }),
      });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      includeMoves: true,
    });

    // THEN
    expect(result.Stack1).toMatchObject(expect.objectContaining({
      resources: {
        diffs: expect.objectContaining({
          MyBucketF68F3FF0: expect.objectContaining({
            isAddition: true,
            isRemoval: false,
            oldValue: undefined,
            move: {
              direction: 'from',
              resourceLogicalId: 'OldLogicalID',
              stackName: 'Stack1',
            },
            newValue: {
              Type: 'AWS::S3::Bucket',
              UpdateReplacePolicy: 'Retain',
              DeletionPolicy: 'Retain',
              Metadata: { 'aws:cdk:path': 'Stack1/MyBucket/Resource' },
            },
          }),
        }),
      },
    }));
  });

  test('returns multiple template diffs', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-different-stacks');
    const result = await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(result.Stack1).toMatchObject(expect.objectContaining({
      resources: {
        diffs: expect.objectContaining({
          MyBucketF68F3FF0: expect.objectContaining({
            isAddition: true,
            isRemoval: false,
            oldValue: undefined,
            newValue: {
              Type: 'AWS::S3::Bucket',
              UpdateReplacePolicy: 'Retain',
              DeletionPolicy: 'Retain',
              Metadata: { 'aws:cdk:path': 'Stack1/MyBucket/Resource' },
            },
          }),
        }),
      },
    }));
    expect(result.Stack2).toMatchObject(expect.objectContaining({
      resources: {
        diffs: expect.objectContaining({
          MyQueueE6CA6235: expect.objectContaining({
            isAddition: true,
            isRemoval: false,
            oldValue: undefined,
            newValue: {
              Type: 'AWS::SQS::Queue',
              UpdateReplacePolicy: 'Delete',
              DeletionPolicy: 'Delete',
              Metadata: { 'aws:cdk:path': 'Stack2/MyQueue/Resource' },
            },
          }),
        }),
      },
    }));
  });

  test('security diff', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-role');
    const result = await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.PATTERN_MUST_MATCH_SINGLE, patterns: ['Stack1'] },
      method: DiffMethod.TemplateOnly({ compareAgainstProcessedTemplate: true }),
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'warn',
      message: expect.stringContaining('This deployment will make potentially sensitive changes according to your current security approval level'),
    }));
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      data: expect.objectContaining({
        formattedDiff: expect.objectContaining({
          security: expect.stringContaining((chalk.underline(chalk.bold('IAM Statement Changes')))),
        }),
      }),
    }));

    expect(result.Stack1).toMatchObject(expect.objectContaining({
      iamChanges: expect.objectContaining({
        statements: expect.objectContaining({
          additions: [expect.objectContaining({
            actions: expect.objectContaining({
              not: false,
              values: ['sts:AssumeRole'],
            }),
            condition: undefined,
            effect: 'Allow',
            principals: expect.objectContaining({
              not: false,
              values: ['AWS:arn'],
            }),
          })],
          removals: [],
        }),
      }),
    }));
  });

  test('no security diff', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      data: expect.objectContaining({
        formattedDiff: expect.objectContaining({
          security: undefined,
        }),
      }),
    }));
  });

  test('security diff detects changes in nested stacks', async () => {
    // GIVEN - mock nested stacks with IAM
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          IamChild: { Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: 'url' } },
          IamChild2: { Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: 'url' } },
          NoSecChild: { Type: 'AWS::CloudFormation::Stack', Properties: { TemplateURL: 'url' } },
        },
      },
      nestedStacks: {
        IamChild: {
          deployedTemplate: {},
          generatedTemplate: {
            Resources: {
              Role: {
                Type: 'AWS::IAM::Role',
                Properties: {
                  AssumeRolePolicyDocument: {
                    Statement: [{ Effect: 'Allow', Principal: { Service: 'lambda.amazonaws.com' }, Action: 'sts:AssumeRole' }],
                  },
                },
              },
            },
          },
          physicalName: 'IamChild',
          nestedStackTemplates: {},
        },
        IamChild2: {
          deployedTemplate: {},
          generatedTemplate: {
            Resources: {
              Role: {
                Type: 'AWS::IAM::Role',
                Properties: {
                  AssumeRolePolicyDocument: {
                    Statement: [{ Effect: 'Allow', Principal: { Service: 'ec2.amazonaws.com' }, Action: 'sts:AssumeRole' }],
                  },
                },
              },
            },
          },
          physicalName: 'IamChild2',
          nestedStackTemplates: {},
        },
        NoSecChild: {
          deployedTemplate: {},
          generatedTemplate: {
            Resources: { Topic: { Type: 'AWS::SNS::Topic' } },
          },
          physicalName: 'NoSecChild',
          nestedStackTemplates: {},
        },
      },
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.TemplateOnly({ compareAgainstProcessedTemplate: true }),
    });

    // THEN - security diff should contain nested stack IAM changes
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'warn',
      message: expect.stringContaining('This deployment will make potentially sensitive changes'),
    }));
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      data: expect.objectContaining({
        formattedDiff: expect.objectContaining({
          security: expect.stringContaining('sts:AssumeRole'),
        }),
      }),
    }));

    // Verify security change count is reported
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      data: expect.objectContaining({
        numStacksWithSecurityChanges: 2,
      }),
    }));
  });

  test('TemplateOnly diff method does not try to find changeSet', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.TemplateOnly({ compareAgainstProcessedTemplate: true }),
    });

    // THEN
    expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining('Could not create a change set'),
    }));
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4001',
      message: expect.stringContaining('✨ Number of stacks with differences: 1'),
    }));
  });

  test('shows a change in termination protection of the deployed stack', async () => {
    // GIVEN
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {},
      nestedStacks: {},
      deployedStackProperties: { terminationProtection: true },
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.TemplateOnly(),
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      message: expect.stringContaining('TerminationProtection: enabled to disabled'),
      data: expect.objectContaining({
        numStacksWithChanges: 1,
        terminationProtectionChange: expect.objectContaining({ oldValue: true, newValue: false }),
      }),
    }));
  });

  describe('DiffMethod.ChangeSet', () => {
    test('ChangeSet diff method falls back to template only if changeset not found', async () => {
      // WHEN
      ioHost.level = 'debug';
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet(),
      });

      // THEN
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'diff',
        level: 'info',
        message: expect.stringContaining('Could not create a change set, will base the diff on template differences'),
      }));
    });

    test('ChangeSet diff method with import existing resources option enabled', async () => {
      // Setup mock BEFORE calling the function
      const createDiffChangeSetMock = jest.spyOn(cfnApi, 'createDiffChangeSet').mockImplementationOnce(async () => {
        return {
          changeSet: {
            $metadata: {},
            Changes: [
              {
                ResourceChange: {
                  Action: 'Import',
                  LogicalResourceId: 'MyBucketF68F3FF0',
                },
              },
            ],
          },
          diagnosis: Diagnosis.noProblem(),
        };
      });

      // WHEN
      ioHost.level = 'debug';
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ importExistingResources: true }),
      });

      // THEN
      expect(createDiffChangeSetMock).toHaveBeenCalled();
      expect(result.Stack1.resources.get('MyBucketF68F3FF0').isImport).toBe(true);
    });

    test('ChangeSet diff method throws if changeSet fails and fallBackToTemplate = false', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await expect(async () => toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      })).rejects.toThrow(/Could not create a change set, and '--method=change-set' was specified/);
    });

    test('ChangeSet diff cleans up the failed change set and empty stack when validation fails', async () => {
      // GIVEN - a new stack whose CREATE change set fails early validation
      // (e.g. a resource that already exists), which would otherwise leave the
      // change set orphaned and the stack stuck in REVIEW_IN_PROGRESS.
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({ Stacks: [] });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({
        Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff-change-set/abc',
        StackId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1/def',
      });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'FAILED',
        StatusReason: "Resource of type 'AWS::S3::Bucket' with identifier 'mybucket' already exists.",
        ExecutionStatus: 'UNAVAILABLE',
        Changes: [],
      });

      // WHEN - the diff falls back to a template diff (default fallbackToTemplate = true)
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet(),
      });

      // THEN - the failed change set is deleted and the empty stack is cleaned up
      const deleteChangeSetCalls = mockCloudFormationClient.commandCalls(DeleteChangeSetCommand);
      expect(deleteChangeSetCalls.length).toBeGreaterThan(0);
      expect(deleteChangeSetCalls[0].args[0].input).toEqual(expect.objectContaining({
        ChangeSetName: expect.stringContaining('cdk-diff-change-set'),
      }));

      const deleteStackCalls = mockCloudFormationClient.commandCalls(DeleteStackCommand);
      expect(deleteStackCalls.length).toBeGreaterThan(0);

      // AND - the reason the change set failed is surfaced (not just hidden behind -v)
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        level: 'warn',
        message: expect.stringContaining('failed'),
      }));
    });

    test('ChangeSet diff method creates changeset for new stacks when fallBackToTemplate = false', async () => {
      // GIVEN - stack doesn't exist
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({ Stacks: [] });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff' });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - a CREATE changeset was made
      const createCalls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
      expect(createCalls).toHaveLength(1);
      expect(createCalls[0].args[0].input).toEqual(expect.objectContaining({
        ChangeSetType: 'CREATE',
      }));
    });

    test('ChangeSet diff method uses the provided change set name', async () => {
      // GIVEN - stack doesn't exist
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({ Stacks: [] });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/my-custom-change-set' });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false, changeSetName: 'my-custom-change-set' }),
      });

      // THEN - the changeset was created with the custom name
      const createCalls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
      expect(createCalls).toHaveLength(1);
      expect(createCalls[0].args[0].input).toEqual(expect.objectContaining({
        ChangeSetName: 'my-custom-change-set',
      }));
    });

    test('ChangeSet diff method defaults to a uniquely named change set', async () => {
      // GIVEN - stack doesn't exist
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({ Stacks: [] });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff' });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN - diffing twice without an explicit change set name
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - each diff used its own unique name
      const names = mockCloudFormationClient.commandCalls(CreateChangeSetCommand)
        .map((call) => call.args[0].input.ChangeSetName);
      expect(names).toHaveLength(2);
      expect(names[0]).toMatch(/^cdk-diff-change-set-.+/);
      expect(names[1]).toMatch(/^cdk-diff-change-set-.+/);
      expect(names[0]).not.toEqual(names[1]);
    });

    test('ChangeSet diff deletes stack created in REVIEW_IN_PROGRESS for new stacks', async () => {
      // GIVEN - stack doesn't exist
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({ Stacks: [] });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({
        Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff',
        StackId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1/fake-id',
      });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the stack is deleted after the changeset is cleaned up
      expect(mockCloudFormationClient).toHaveReceivedCommandWith(DeleteStackCommand, {
        StackName: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1/fake-id',
      });
    });

    test('ChangeSet diff waits for the REVIEW_IN_PROGRESS stack to finish deleting', async () => {
      // GIVEN - stack doesn't exist, so the CREATE change set leaves a shell stack behind
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(false);
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({
        Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff',
        StackId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1/fake-id',
      });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      let deleteIssued = false;
      let statusReadsAfterDelete = 0;
      mockCloudFormationClient.on(DeleteStackCommand).callsFake(() => {
        deleteIssued = true;
        return {};
      });
      mockCloudFormationClient.on(DescribeStacksCommand).callsFake(() => {
        if (deleteIssued) {
          statusReadsAfterDelete += 1;
        }
        return { Stacks: [] };
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the diff does not return until the shell stack's deletion has been confirmed.
      // Without the wait DeleteStack is fire-and-forget, so a `cdk deploy` started straight after a
      // `cdk diff` reads the still-deleting shell and fails on GetTemplate.
      expect(deleteIssued).toBe(true);
      expect(statusReadsAfterDelete).toBeGreaterThan(0);
    });

    test('ChangeSet diff describes the change set with IncludePropertyValues so deploy-time-only changes are surfaced', async () => {
      // GIVEN - an existing stack
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(true);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({
        Stacks: [{ StackName: 'Stack1', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() }],
      });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff' });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the change set was described requesting property values (BeforeContext/AfterContext)
      const describeCalls = mockCloudFormationClient.commandCalls(DescribeChangeSetCommand);
      expect(describeCalls.length).toBeGreaterThan(0);
      expect(describeCalls.some(call => (call.args[0].input as any).IncludePropertyValues === true)).toBe(true);
    });

    test('ChangeSet diff keeps changes that CloudFormation drops from the IncludePropertyValues description (issue #1780)', async () => {
      // GIVEN - an existing stack whose deployed template differs from the new template
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(true);
      jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
        deployedRootTemplate: {
          Resources: {
            MyBucketF68F3FF0: {
              Type: 'AWS::S3::Bucket',
              Properties: { BucketName: 'old-name' },
              UpdateReplacePolicy: 'Retain',
              DeletionPolicy: 'Retain',
              Metadata: { 'aws:cdk:path': 'Stack1/MyBucket/Resource' },
            },
          },
        },
        nestedStacks: [] as any,
      });
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({
        Stacks: [{ StackName: 'Stack1', StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() }],
      });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff' });

      // CloudFormation drops the ResourceChange from the IncludePropertyValues response...
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).resolves({
        Status: 'CREATE_COMPLETE',
        StatusReason: '[WARN] --include-property-values option can return incomplete ChangeSet data because: Logical Id: MyBucketF68F3FF0, failed property validation',
        Changes: [],
      });
      // ...while the plain response still reports the change
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: false }).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [
          {
            Type: 'Resource',
            ResourceChange: {
              Action: 'Modify',
              LogicalResourceId: 'MyBucketF68F3FF0',
              ResourceType: 'AWS::S3::Bucket',
              Replacement: 'True',
              Scope: ['Properties'],
              Details: [{
                Target: { Attribute: 'Properties', Name: 'BucketName', RequiresRecreation: 'Always' },
                Evaluation: 'Static',
                ChangeSource: 'DirectModification',
              }],
            },
          },
        ],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the change set was described both with and without property values
      const describeCalls = mockCloudFormationClient.commandCalls(DescribeChangeSetCommand);
      expect(describeCalls.some(call => (call.args[0].input as any).IncludePropertyValues === true)).toBe(true);
      expect(describeCalls.some(call => (call.args[0].input as any).IncludePropertyValues === false)).toBe(true);

      // THEN - the property change is not erased from the diff
      const bucketChange = result.Stack1.resources.get('MyBucketF68F3FF0');
      expect(bucketChange.isDifferent).toBe(true);
      expect(bucketChange.propertyUpdates.BucketName.isDifferent).toBe(true);
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'diff',
        level: 'result',
        code: 'CDK_TOOLKIT_I4001',
        message: expect.stringContaining('✨ Number of stacks with differences: 1'),
      }));
    });

    test('ChangeSet diff shows an added key in JSON built with an intrinsic that CloudFormation silently drops (issue #2036)', async () => {
      // GIVEN - the deployed parameter holds the same JSON without key "b"
      givenDeployedProperty('Param165332EC', 'Value', jsonWithStackName({ a: '1' }));
      givenChangeSetCanBeCreated('Stack1');

      // CloudFormation leaves the change out of the IncludePropertyValues description, without a warning...
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).resolves({
        Status: 'CREATE_COMPLETE',
        ExecutionStatus: 'AVAILABLE',
        Changes: [],
      });
      // ...while the plain description still reports it
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: false }).resolves({
        Status: 'CREATE_COMPLETE',
        ExecutionStatus: 'AVAILABLE',
        Changes: [parameterValueChange('Param165332EC')],
      });

      // WHEN
      const cx = await builderFixture(toolkit, 'stack-with-json-parameter');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the added key is shown as an update
      const valueChange = result.Stack1.resources.get('Param165332EC').propertyUpdates.Value;
      expect(valueChange.newValue).toEqual(jsonWithStackName({ a: '1', b: '2' }));
      expect(valueChange.isDifferent).toBe(true);
      expect(valueChange.changeImpact).toEqual(ResourceImpact.WILL_UPDATE);
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'diff',
        level: 'result',
        code: 'CDK_TOOLKIT_I4001',
        message: expect.stringContaining('✨ Number of stacks with differences: 1'),
      }));
    });

    test('ChangeSet diff shows an added key in JSON in a nested stack that CloudFormation silently drops (issue #2036)', async () => {
      // GIVEN - a nested stack whose parameter gains key "b"
      const rootChangeSetId = 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff';
      const nestedChangeSetId = 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff-nested/nested';
      const nestedParameter = (value: unknown) => ({
        Resources: { Param: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: value } } },
      });
      jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockImplementation(async (stack) => ({
        deployedRootTemplate: stack.template,
        nestedStacks: {
          NestedStack: {
            deployedTemplate: nestedParameter(jsonWithStackName({ a: '1' })),
            generatedTemplate: nestedParameter(jsonWithStackName({ a: '1', b: '2' })),
            physicalName: 'Stack1-NestedStack-ABC',
            nestedStackTemplates: {},
          },
        },
      }));
      givenChangeSetCanBeCreated('Stack1');

      // The root change set reports the nested stack update...
      mockCloudFormationClient.on(DescribeChangeSetCommand, { ChangeSetName: rootChangeSetId }).resolves({
        Status: 'CREATE_COMPLETE',
        ExecutionStatus: 'AVAILABLE',
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'NestedStack',
            PhysicalResourceId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1-NestedStack-ABC/abc',
            ResourceType: 'AWS::CloudFormation::Stack',
            ChangeSetId: nestedChangeSetId,
          },
        }],
      });
      // ...and the nested change set leaves the parameter change out of its IncludePropertyValues description
      mockCloudFormationClient.on(DescribeChangeSetCommand, { ChangeSetName: nestedChangeSetId, IncludePropertyValues: true }).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });
      mockCloudFormationClient.on(DescribeChangeSetCommand, { ChangeSetName: nestedChangeSetId, IncludePropertyValues: false }).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [parameterValueChange('Param')],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the nested diff shows the change
      const valueChange = result['Stack1-NestedStack-ABC'].resources.get('Param').propertyUpdates.Value;
      expect(valueChange.isDifferent).toBe(true);
      expect(valueChange.changeImpact).toEqual(ResourceImpact.WILL_UPDATE);
    });

    test('ChangeSet diff still hides a rewrite that resolves to the same value, Fn::Sub to Fn::Join', async () => {
      // GIVEN - the deployed parameter builds the same JSON with Fn::Sub instead of Fn::Join
      givenDeployedProperty('Param165332EC', 'Value', { 'Fn::Sub': '{"stack":"${AWS::StackName}","a":"1","b":"2"}' });
      givenChangeSetCanBeCreated('Stack1');

      // CloudFormation reports no change, with or without property values
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        ExecutionStatus: 'AVAILABLE',
        Changes: [],
      });

      // WHEN
      const cx = await builderFixture(toolkit, 'stack-with-json-parameter');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - the plain description was consulted, and the textual difference stays hidden
      const plainDescribes = mockCloudFormationClient.commandCalls(DescribeChangeSetCommand)
        .filter((call) => call.args[0].input.IncludePropertyValues === false);
      expect(plainDescribes).toHaveLength(1);
      expect(result.Stack1.differenceCount).toBe(0);
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'diff',
        level: 'result',
        code: 'CDK_TOOLKIT_I4001',
        message: expect.stringContaining('✨ Number of stacks with differences: 0'),
      }));
    });

    test('ChangeSet diff treats DELETE_IN_PROGRESS stack as non-existent', async () => {
      // GIVEN - stack is in DELETE_IN_PROGRESS (from a previous diff cleanup)
      jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(true);
      mockCloudFormationClient.on(DescribeStacksCommand).resolves({
        Stacks: [{ StackName: 'Stack1', StackStatus: 'DELETE_IN_PROGRESS', CreationTime: new Date() }],
      });
      mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
      mockCloudFormationClient.on(CreateChangeSetCommand).resolves({ Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff' });
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
        Status: 'CREATE_COMPLETE',
        Changes: [],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.ChangeSet({ fallbackToTemplate: false }),
      });

      // THEN - a CREATE changeset was made (not UPDATE)
      const createCalls = mockCloudFormationClient.commandCalls(CreateChangeSetCommand);
      expect(createCalls).toHaveLength(1);
      expect(createCalls[0].args[0].input).toEqual(expect.objectContaining({
        ChangeSetType: 'CREATE',
      }));
    });
  });

  describe('DiffMethod.LocalFile', () => {
    test('fails with multiple stacks', async () => {
      // WHEN + THEN
      const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
      await expect(async () => toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.LocalFile(path.join(__dirname, '..', '_fixtures', 'stack-with-bucket', 'cdk.out', 'Stack1.template.json')),
      })).rejects.toThrow(/Can only select one stack when comparing to fixed template./);
    });

    test('fails with bad file path', async () => {
      // WHEN + THEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await expect(async () => toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.LocalFile(path.join(__dirname, 'blah.json')),
      })).rejects.toThrow(/There is no file at/);
    });

    test('returns regular diff', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.LocalFile(path.join(__dirname, '..', '_fixtures', 'two-empty-stacks', 'cdk.out', 'Stack1.template.json')),
      });

      // THEN
      expect(result.Stack1).toMatchObject(expect.objectContaining({
        resources: {
          diffs: expect.objectContaining({
            MyBucketF68F3FF0: expect.objectContaining({
              isAddition: true,
              isRemoval: false,
              oldValue: undefined,
              newValue: {
                Type: 'AWS::S3::Bucket',
                UpdateReplacePolicy: 'Retain',
                DeletionPolicy: 'Retain',
                Metadata: { 'aws:cdk:path': 'Stack1/MyBucket/Resource' },
              },
            }),
          }),
        },
      }));
    });

    test('returns security diff', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      const result = await toolkit.diff(cx, {
        stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
        method: DiffMethod.LocalFile(path.join(__dirname, '..', '_fixtures', 'two-empty-stacks', 'cdk.out', 'Stack1.template.json')),
      });

      // THEN
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        action: 'diff',
        level: 'warn',
        message: expect.stringContaining('This deployment will make potentially sensitive changes according to your current security approval level'),
      }));
      expect(result.Stack1).toMatchObject(expect.objectContaining({
        iamChanges: expect.objectContaining({
          statements: expect.objectContaining({
            additions: [expect.objectContaining({
              actions: expect.objectContaining({
                not: false,
                values: ['sts:AssumeRole'],
              }),
              condition: undefined,
              effect: 'Allow',
              principals: expect.objectContaining({
                not: false,
                values: ['AWS:arn'],
              }),
            })],
            removals: [],
          }),
        }),
      }));
    });
  });

  test('action disposes of assembly produced by source', async () => {
    // GIVEN
    const [assemblySource, mockDispose, realDispose] = await disposableCloudAssemblySource(toolkit);

    // WHEN
    await toolkit.diff(assemblySource, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(mockDispose).toHaveBeenCalled();
    await realDispose();
  });
});

/**
 * Make the deployed template the template being diffed, except for one property of one resource
 */
function givenDeployedProperty(logicalId: string, propertyName: string, value: unknown) {
  jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockImplementation(async (stack) => {
    const deployedRootTemplate = JSON.parse(JSON.stringify(stack.template));
    deployedRootTemplate.Resources[logicalId].Properties[propertyName] = value;
    return { deployedRootTemplate, nestedStacks: {} };
  });
}

/**
 * Make CloudFormation create a change set for the deployed stack `stackName`
 */
function givenChangeSetCanBeCreated(stackName: string) {
  jest.spyOn(deployments.Deployments.prototype, 'stackExists').mockResolvedValue(true);
  mockCloudFormationClient.on(DescribeStacksCommand).resolves({
    Stacks: [{ StackName: stackName, StackStatus: 'CREATE_COMPLETE', CreationTime: new Date() }],
  });
  mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
  mockCloudFormationClient.on(CreateChangeSetCommand).resolves({
    Id: 'arn:aws:cloudformation:us-east-1:123456789012:changeSet/cdk-diff',
    StackId: `arn:aws:cloudformation:us-east-1:123456789012:stack/${stackName}/abc`,
  });
}

describe('environment annotation', () => {
  test('the stack header shows the environment the stack will be deployed to', async () => {
    // GIVEN - `resolveEnvironment` is mocked in the global beforeEach

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      message: expect.stringContaining(`Stack ${chalk.bold('Stack1')}${chalk.grey(' (aws://123456789012/us-east-1)')}`),
    }));
  });

  test('a local file diff is not annotated, because it never resolves an environment', async () => {
    // GIVEN - `resolveEnvironment` is mocked in the global beforeEach and would
    // return a real environment if it were called; a LocalFile diff must stay offline

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.diff(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      method: DiffMethod.LocalFile(path.join(__dirname, '..', '_fixtures', 'two-empty-stacks', 'cdk.out', 'Stack1.template.json')),
    });

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'diff',
      level: 'result',
      code: 'CDK_TOOLKIT_I4002',
      message: expect.not.stringContaining('aws://'),
    }));
  });
});

describe('allowChange', () => {
  const stackDiff = () => ioHost.notifySpy.mock.calls.find(([msg]) => msg.code === 'CDK_TOOLKIT_I4002')?.[0].data;
  const diffResult = () => ioHost.notifySpy.mock.calls.find(([msg]) => msg.code === 'CDK_TOOLKIT_I4001')?.[0].data;
  const deployed = (resources: Record<string, any>) => {
    const template = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_fixtures', 'stack-with-bucket', 'cdk.out', 'Stack1.template.json'), 'utf-8'));
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: { ...template, Resources: { ...template.Resources, ...resources } },
      nestedStacks: {},
    });
  };
  const diff = async (allowChange?: string[]) => toolkit.diff(await cdkOutFixture(toolkit, 'stack-with-bucket'), {
    stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    method: DiffMethod.TemplateOnly(),
    allowChange,
  });

  test('the stack diff has no checks without allowChange', async () => {
    await diff();

    expect(stackDiff().checks).toBeUndefined();
    expect(diffResult().unmatchedAllowChange).toBeUndefined();
  });

  test('reports what each check finds after the allowed changes are left out', async () => {
    deployed({ OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Stack1/OldTopic/Resource' } } });

    await diff(['Stack1/OldTopic']);

    const data = stackDiff();
    // The existing fields and the formatted diff are unchanged
    expect(data.destructiveChanges).toEqual([expect.objectContaining({ logicalId: 'OldTopic' })]);
    expect(data.formattedDiff.diff).toContain('OldTopic');
    expect(data.checks).toEqual({
      hasChanges: false,
      permissionChanges: 'none',
      destructiveChanges: [],
      allowedChanges: {
        anyChange: [expect.objectContaining({ logicalId: 'OldTopic', rule: 'Stack1/OldTopic' })],
        broadening: [],
        destructive: [expect.objectContaining({ logicalId: 'OldTopic', rule: 'Stack1/OldTopic' })],
      },
    });
  });

  test('a change that is not allowed is still a change', async () => {
    deployed({ OldTopic: { Type: 'AWS::SNS::Topic' }, OldQueue: { Type: 'AWS::SQS::Queue' } });

    await diff(['AWS::SNS::Topic']);

    expect(stackDiff().checks).toEqual(expect.objectContaining({
      hasChanges: true,
      destructiveChanges: [expect.objectContaining({ logicalId: 'OldQueue' })],
    }));
  });

  test('does not warn about broadening changes that are allowed', async () => {
    // A new role broadens permissions
    const cx = await builderFixture(toolkit, 'stack-with-role');
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: { Resources: {} },
      nestedStacks: {},
    });
    const warned = () => ioHost.notifySpy.mock.calls.some(([msg]) => msg.code === 'CDK_TOOLKIT_W4003');

    await toolkit.diff(cx, { stacks: { strategy: StackSelectionStrategy.ALL_STACKS }, method: DiffMethod.TemplateOnly() });
    expect(warned()).toBe(true);

    ioHost.notifySpy.mockClear();
    await toolkit.diff(cx, { stacks: { strategy: StackSelectionStrategy.ALL_STACKS }, method: DiffMethod.TemplateOnly(), allowChange: ['**'] });
    expect(warned()).toBe(false);
  });

  test('reports the values that do not select any resource', async () => {
    deployed({});

    await diff(['AWS::S3::Bucket', 'AWS::SQS::Queue', 'Stack1/Missing']);

    expect(diffResult().unmatchedAllowChange).toEqual(['AWS::SQS::Queue', 'Stack1/Missing']);
  });

  test('rejects an invalid value before synthesis', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const produce = jest.spyOn(cx, 'produce');

    await expect(toolkit.diff(cx, { allowChange: ['destrucitve=AWS::S3::Bucket'] })).rejects.toThrow(/destrucitve/);
    expect(produce).not.toHaveBeenCalled();
  });
});
