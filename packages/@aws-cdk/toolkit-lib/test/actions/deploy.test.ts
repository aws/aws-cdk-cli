import * as fs from 'fs';
import * as path from 'path';
import { StackParameters } from '../../lib/actions/deploy';
import { DEFAULT_DEPLOY_CHANGE_SET_NAME } from '../../lib/actions/deploy/private';
import type { DeployStackOptions, DeployStackResult } from '../../lib/api/deployments';
import * as deployments from '../../lib/api/deployments';
import { WorkGraphBuilder } from '../../lib/api/work-graph';
import { AnyChangeApprovalReason } from '../../lib/payloads';
import { Toolkit } from '../../lib/toolkit';
import { BootstrapError, ToolkitError } from '../../lib/toolkit/toolkit-error';
import { cdkOutFixture, disposableCloudAssemblySource, TestIoHost } from '../_helpers';

/**
 * Mirrors how a consumer (the integ-runner) finds a BootstrapError that
 * toolkit-lib wrapped on its way up the stack.
 */
function findBootstrapError(error: unknown): BootstrapError | undefined {
  let current = error;
  while (current) {
    if (ToolkitError.isBootstrapError(current)) {
      return current;
    }
    current = (current as Error).cause;
  }
  return undefined;
}

let ioHost: TestIoHost;
let toolkit: Toolkit;
let mockDeployStack: jest.SpyInstance<Promise<DeployStackResult>, [DeployStackOptions]>;

beforeEach(() => {
  jest.restoreAllMocks();
  ioHost = new TestIoHost();
  toolkit = new Toolkit({ ioHost });

  // Some default implementations
  mockDeployStack = jest.spyOn(deployments.Deployments.prototype, 'deployStack').mockResolvedValue({
    type: 'did-deploy-stack',
    stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
    outputs: {},
    noOp: false,
    deleteFailures: [],
    stabilizingResources: [],
  });
  jest.spyOn(deployments.Deployments.prototype, 'resolveEnvironment').mockResolvedValue({
    account: '11111111',
    region: 'aq-south-1',
    name: 'aws://11111111/aq-south-1',
  });
  jest.spyOn(deployments.Deployments.prototype, 'isSingleAssetPublished').mockResolvedValue(true);
  jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({ deployedRootTemplate: { Resources: {} }, nestedStacks: {} });
  jest.spyOn(deployments.Deployments.prototype, 'buildSingleAsset').mockImplementation();
  jest.spyOn(deployments.Deployments.prototype, 'publishSingleAsset').mockImplementation();
});

describe('deploy', () => {
  test('deploy from builder', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
    await toolkit.deploy(cx);

    // THEN
    successfulDeployment();
  });

  test('emits resource counters', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
    await toolkit.deploy(cx);

    // THEN
    const deploy = ioHost.notifySpy.mock.calls.map(cs => cs[0]).filter(c => c.code === 'CDK_TOOLKIT_I5001');
    expect(deploy).toContainEqual(expect.objectContaining({
      data: expect.objectContaining({
        counters: expect.objectContaining({
          resources: 1,
        }),
      }),
    }));
  });

  test('request response contains security diff', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-role');
    await toolkit.deploy(cx);

    // THEN
    const request = ioHost.requestSpy.mock.calls[0][0].message.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');

    // Message includes formatted security diff
    expect(request).toContain(`Stack Stack1
IAM Statement Changes
┌───┬─────────────┬────────┬────────────────┬───────────┬───────────┬─────────────┐
│   │ Resource    │ Effect │ Action         │ Principal │ Condition │ Defined in  │
├───┼─────────────┼────────┼────────────────┼───────────┼───────────┼─────────────┤
│ + │ $\{Role.Arn\} │ Allow  │ sts:AssumeRole │ AWS:arn   │           │ Stack1/Role │
└───┴─────────────┴────────┴────────────────┴───────────┴───────────┴─────────────┘
`);
    // Request response returns template diff
    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      action: 'deploy',
      level: 'info',
      code: 'CDK_TOOLKIT_I5060',
      message: expect.stringContaining('Do you wish to deploy these changes?'),
      data: expect.objectContaining({
        motivation: 'Stack includes security-sensitive updates',
        permissionChangeType: 'broadening',
        templateDiffs: expect.objectContaining({
          Stack1: expect.objectContaining({
            resources: expect.objectContaining({
              diffs: expect.objectContaining({
                Role1ABCC5F0: expect.objectContaining({
                  newValue: expect.objectContaining({
                    Type: 'AWS::IAM::Role',
                    Properties: expect.anything(),
                  }),
                }),
              }),
            }),
          }),
        }),
      }),
    }));
  });

  test('request response contains stack diff when there are no security changes', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    // THEN
    const request = ioHost.requestSpy.mock.calls[0][0].message.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');

    // Message includes formatted stack diff (not just security diff)
    expect(request).toContain('AWS::S3::Bucket');
    expect(request).toContain('Do you wish to deploy these changes?');

    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I5060',
      data: expect.objectContaining({
        motivation: 'Stack includes updates',
        permissionChangeType: 'none',
      }),
    }));
  });

  test('request message puts the diff in front of the motivation', async () => {
    // The CLI rewords the question after the motivation and keeps the diff in front of it,
    // so it relies on this layout
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    const request = ioHost.requestSpy.mock.calls[0][0];
    const message = request.message.replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
    const motivationIndex = message.lastIndexOf(request.data.motivation);
    expect(message.slice(0, motivationIndex)).toContain('AWS::S3::Bucket');
    expect(message.slice(motivationIndex)).toBe(`${request.data.motivation}. Do you wish to deploy these changes?`);
  });

  test('request response contains destructive changes', async () => {
    // GIVEN
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Stack1/OldTopic/Resource' } },
        },
      },
      nestedStacks: {},
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    // THEN
    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I5060',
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

  test('request response contains destructive changes in nested stacks', async () => {
    // GIVEN
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: { Resources: {} },
      nestedStacks: {
        Nested: {
          physicalName: 'NestedStack',
          deployedTemplate: { Resources: { NestedTopic: { Type: 'AWS::SNS::Topic' } } },
          generatedTemplate: { Resources: {} },
          nestedStackTemplates: {},
        },
      },
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    // THEN
    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I5060',
      data: expect.objectContaining({
        destructiveChanges: [expect.objectContaining({ stackName: 'NestedStack', logicalId: 'NestedTopic', impact: 'WILL_DESTROY' })],
      }),
    }));
  });

  test('request response has no destructive changes for a new stack', async () => {
    // WHEN
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    // THEN
    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      code: 'CDK_TOOLKIT_I5060',
      data: expect.objectContaining({ destructiveChanges: [] }),
    }));
  });

  describe('two-phase deploy with change-set approval', () => {
    test('calls deployStack with execute:false then execute-change-set', async () => {
      // GIVEN
      jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: false,
        deleteFailures: [],
        stabilizingResources: [],
        outputs: {},
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: DEFAULT_DEPLOY_CHANGE_SET_NAME, $metadata: {} } as any,
      });
      mockDeployStack
        .mockReset()
        .mockResolvedValueOnce({
          type: 'did-deploy-stack',
          noOp: false,
          deleteFailures: [],
          stabilizingResources: [],
          outputs: {},
          stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'change-set' },
      });

      // THEN
      expect(mockDeployStack).toHaveBeenCalledTimes(1);
      expect(mockDeployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: expect.objectContaining({ method: 'execute-change-set' }),
        }),
      );
    });

    test('execute-change-set describes the change set with the deployed template, so the approval diff can be completed (#2036)', async () => {
      // GIVEN
      const deployedRootTemplate = { Resources: { Param: { Type: 'AWS::SSM::Parameter', Properties: { Type: 'String', Value: 'deployed' } } } };
      jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({ deployedRootTemplate, nestedStacks: {} });
      const describeChangeSet = jest.spyOn(deployments.Deployments.prototype, 'describeChangeSet').mockResolvedValue({
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [], $metadata: {} },
      } as any);

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'execute-change-set', changeSetName: 'my-change-set' },
      });

      // THEN
      expect(describeChangeSet).toHaveBeenCalledWith(expect.anything(), 'my-change-set', deployedRootTemplate, undefined);
    });

    test('uses template-only diff with method=direct', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'direct' },
      });

      // THEN — only one deployStack call with direct method
      expect(mockDeployStack).toHaveBeenCalledTimes(1);
      expect(mockDeployStack).toHaveBeenCalledWith(
        expect.objectContaining({
          deploymentMethod: { method: 'direct' },
        }),
      );
    });

    test('skips execute when prepare returns noOp', async () => {
      // GIVEN
      jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: true,
        deleteFailures: [],
        stabilizingResources: [],
        outputs: {},
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      });
      jest.spyOn(deployments.Deployments.prototype, 'cleanupChangeSet').mockResolvedValue();

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — no deployStack call, prepare was final
      expect(mockDeployStack).toHaveBeenCalledTimes(0);
    });

    test('noOp deploy still prints outputs, deployment time, and stack ARN', async () => {
      // GIVEN
      jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: true,
        deleteFailures: [],
        stabilizingResources: [],
        outputs: { BucketName: 'my-bucket' },
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      });
      jest.spyOn(deployments.Deployments.prototype, 'cleanupChangeSet').mockResolvedValue();

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — outputs, stack ARN, and success message are printed
      expect(mockDeployStack).toHaveBeenCalledTimes(0);
      ioHost.expectMessage({ containing: '(no changes)' });
      ioHost.expectMessage({ containing: 'BucketName' });
      ioHost.expectMessage({ containing: 'arn:aws:cloudformation:region:account:stack/test-stack' });
    });

    test('noOp deploy skips the require-approval prompt', async () => {
      // GIVEN
      jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: true,
        deleteFailures: [],
        stabilizingResources: [],
        outputs: {},
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      });
      jest.spyOn(deployments.Deployments.prototype, 'cleanupChangeSet').mockResolvedValue();

      // WHEN — stack-with-role would normally trigger the security-sensitive
      // approval prompt, but a no-op change set means there is nothing for the
      // user to approve.
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'change-set' },
      });

      // THEN — no CDK_TOOLKIT_I5060 request was issued
      expect(ioHost.requestSpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_I5060',
      }));
    });

    test('non-executing change-set skips deploy loop', async () => {
      // GIVEN
      jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValueOnce({
        type: 'did-deploy-stack',
        noOp: false,
        deleteFailures: [],
        stabilizingResources: [],
        outputs: {},
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        changeSet: { Status: 'CREATE_COMPLETE', Changes: [{ Type: 'Resource' }], ChangeSetName: 'cdk-deploy-change-set', $metadata: {} } as any,
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.deploy(cx, {
        deploymentMethod: { method: 'change-set', execute: false },
      });

      // THEN — no deployStack call, prepare was final
      expect(mockDeployStack).toHaveBeenCalledTimes(0);
    });
  });

  describe('deployment options', () => {
    test('parameters are passed in', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        parameters: StackParameters.exactly({
          'my-param': 'my-value',
        }),
      });

      // passed through correctly to Deployments
      expect(mockDeployStack).toHaveBeenCalledWith(expect.objectContaining({
        parameters: { 'my-param': 'my-value' },
      }));

      successfulDeployment();
    });

    test('express option is passed in', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        express: true,
      });

      // passed through correctly to Deployments
      expect(mockDeployStack).toHaveBeenCalledWith(expect.objectContaining({
        express: true,
      }));

      successfulDeployment();
    });

    test('stackEventPollingInterval option is passed in', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        stackEventPollingInterval: 10_000,
      });

      // passed through correctly to Deployments
      expect(mockDeployStack).toHaveBeenCalledWith(expect.objectContaining({
        stackEventPollingInterval: 10_000,
      }));

      successfulDeployment();
    });

    test('reports how many early validation warnings the deployment produced', async () => {
      // GIVEN
      mockDeployStack.mockResolvedValueOnce({
        type: 'did-deploy-stack',
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        outputs: {},
        noOp: false,
        deleteFailures: [],
        stabilizingResources: [],
        earlyValidationWarnings: 2,
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      // THEN
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5903',
        level: 'warn',
        message: expect.stringContaining('2 warnings'),
      }));
    });

    test('does not report a warning count when there were none', async () => {
      // A direct or hotswap deployment never populates the count, so it must stay silent.
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5903',
      }));
    });

    test('does not report a warning count when the deployment failed', async () => {
      // GIVEN
      mockDeployStack.mockRejectedValueOnce(new Error('deployment blew up'));

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await expect(toolkit.deploy(cx)).rejects.toThrow('deployment blew up');

      // THEN
      expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5903',
      }));
    });

    test('warns about resources still stabilizing in Express Mode', async () => {
      // GIVEN
      mockDeployStack.mockResolvedValueOnce({
        type: 'did-deploy-stack',
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        outputs: {},
        noOp: false,
        deleteFailures: [],
        stabilizingResources: [
          { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
        ],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        express: true,
      });

      // THEN
      expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5902',
        message: expect.stringContaining('still stabilizing: MyBucket'),
      }));
    });

    test('does not warn about stabilizing resources when not in Express Mode', async () => {
      // GIVEN
      mockDeployStack.mockResolvedValueOnce({
        type: 'did-deploy-stack',
        stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
        outputs: {},
        noOp: false,
        deleteFailures: [],
        stabilizingResources: [
          { logicalResourceId: 'MyBucket', resourceType: 'AWS::S3::Bucket', reason: 'stabilizing' },
        ],
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      // THEN
      expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({
        code: 'CDK_TOOLKIT_W5902',
      }));
    });

    test('notification arns are passed in', async () => {
      // WHEN
      const arn = 'arn:aws:sns:us-east-1:1111111111:resource';
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx, {
        notificationArns: [arn],
      });

      // passed through correctly to Deployments
      expect(mockDeployStack).toHaveBeenCalledWith(expect.objectContaining({
        notificationArns: [arn],
      }));

      successfulDeployment();
    });

    test('notification arns from stack are passed in', async () => {
      // WHEN
      const arn = 'arn:aws:sns:us-east-1:222222222222:resource';
      const cx = await cdkOutFixture(toolkit, 'stack-with-notification-arns');
      await toolkit.deploy(cx, {
        notificationArns: [arn],
      });

      // passed through correctly to Deployments
      expect(mockDeployStack).toHaveBeenCalledWith(expect.objectContaining({
        notificationArns: [
          arn,
          'arn:aws:sns:us-east-1:1111111111:resource',
          'arn:aws:sns:us-east-1:1111111111:other-resource',
        ],
      }));

      successfulDeployment();
    });

    test('non sns notification arn results in error', async () => {
      // WHEN
      const arn = 'arn:aws:sqs:us-east-1:1111111111:resource';
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await expect(async () => toolkit.deploy(cx, {
        notificationArns: [arn],
      })).rejects.toThrow(/Notification arn arn:aws:sqs:us-east-1:1111111111:resource is not a valid arn for an SNS topic/);
    });

    test('a BootstrapError from deployment remains discoverable via the cause chain', async () => {
      // GIVEN - deployment fails because the environment is not bootstrapped
      const bootstrapError = new BootstrapError(
        'OutdatedBootstrapStack',
        "This CDK deployment requires bootstrap stack version '6', found '5'",
        { account: '11111111', region: 'aq-south-1' },
      );
      mockDeployStack.mockRejectedValue(bootstrapError);

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      const error = await toolkit.deploy(cx).then(() => undefined, (e) => e);

      // THEN - the stack name banner and error code are preserved...
      expect(error.message).toMatch(/failed:/);
      expect(error.name).toBe('OutdatedBootstrapStack');

      // ...and the BootstrapError is still reachable through the causes, which
      // is how the integ-runner detects a non-bootstrapped environment
      expect(findBootstrapError(error)?.environment).toEqual({
        account: '11111111',
        region: 'aq-south-1',
      });
    });

    test('forceAssetPublishing: true option is used for asset publishing', async () => {
      const publishSingleAsset = jest.spyOn(deployments.Deployments.prototype, 'publishSingleAsset').mockImplementation();

      const cx = await cdkOutFixture(toolkit, 'stack-with-asset');
      await toolkit.deploy(cx, {
        forceAssetPublishing: true,
      });

      // THEN
      expect(publishSingleAsset).toHaveBeenCalledWith(expect.anything(), expect.anything(), expect.objectContaining({
        forcePublish: true,
      }));
    });

    describe('assetBuildConcurrency', () => {
      let buildSpy: jest.SpyInstance;

      afterEach(() => {
        buildSpy?.mockRestore();
      });

      test('is passed when assetParallelism is true', async () => {
        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const cx = await cdkOutFixture(toolkit, 'stack-with-asset');

        await toolkit.deploy(cx, {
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
        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const cx = await cdkOutFixture(toolkit, 'stack-with-asset');

        await toolkit.deploy(cx, {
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
        const mockWorkGraph = {
          doParallel: jest.fn().mockResolvedValue(undefined),
          removeUnnecessaryAssets: jest.fn().mockResolvedValue(undefined),
        };
        buildSpy = jest.spyOn(WorkGraphBuilder.prototype, 'build').mockReturnValue(mockWorkGraph as any);

        const cx = await cdkOutFixture(toolkit, 'stack-with-asset');

        await toolkit.deploy(cx, {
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
  });

  describe('deployment results', () => {
    test('did-deploy-result', async () => {
      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      // THEN
      successfulDeployment();
    });

    test('failpaused-need-rollback-first', async () => {
      const rollbackSpy = jest.spyOn(toolkit as any, '_rollback').mockResolvedValue({});

      // GIVEN
      mockDeployStack.mockImplementation(async (params) => {
        if (params.rollback === true) {
          return {
            type: 'did-deploy-stack',
            stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
            outputs: {},
            noOp: false,
            deleteFailures: [],
            stabilizingResources: [],
          } satisfies DeployStackResult;
        } else {
          return {
            type: 'failpaused-need-rollback-first',
            reason: 'replacement',
            status: 'asdf',
          } satisfies DeployStackResult;
        }
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      // THEN
      // We called rollback
      expect(rollbackSpy).toHaveBeenCalledTimes(1);
      successfulDeployment();
    });

    test('replacement-requires-rollback', async () => {
      // GIVEN
      mockDeployStack.mockImplementation(async (params) => {
        if (params.rollback === true) {
          return {
            type: 'did-deploy-stack',
            stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
            outputs: {},
            noOp: false,
            deleteFailures: [],
            stabilizingResources: [],
          } satisfies DeployStackResult;
        } else {
          return {
            type: 'replacement-requires-rollback',
          } satisfies DeployStackResult;
        }
      });

      // WHEN
      const cx = await cdkOutFixture(toolkit, 'stack-with-role');
      await toolkit.deploy(cx);

      // THEN
      successfulDeployment();
    });
  });

  test('deploy returns stack information', async () => {
    // GIVEN
    mockDeployStack.mockResolvedValue({
      type: 'did-deploy-stack',
      stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      outputs: {
        OutputKey1: 'OutputValue1',
        OutputKey2: 'OutputValue2',
      },
      noOp: false,
      deleteFailures: [],
      stabilizingResources: [],
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
    const result = await toolkit.deploy(cx);

    // THEN
    expect(result).toEqual({
      stacks: [
        {
          stackName: 'Stack1',
          hierarchicalId: 'Stack1',
          environment: {
            // This wouldn't normally work like this, but this is the information in the manifest so that's what we assert
            account: 'unknown-account',
            region: 'unknown-region',
          },
          // This just comes from the mocked function above
          stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
          outputs: {
            OutputKey1: 'OutputValue1',
            OutputKey2: 'OutputValue2',
          },
          deleteFailures: [],
        },
        {
          stackName: 'Stack2',
          hierarchicalId: 'Stack2',
          environment: {
            // This wouldn't normally work like this, but this is the information in the manifest so that's what we assert
            account: 'unknown-account',
            region: 'unknown-region',
          },
          // This just comes from the mocked function above
          stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
          outputs: {
            OutputKey1: 'OutputValue1',
            OutputKey2: 'OutputValue2',
            // omg
          },
          deleteFailures: [],
        },
      ],
    });
  });

  test('deploy contains nested assembly hierarchical id', async () => {
    // GIVEN
    mockDeployStack.mockResolvedValue({
      type: 'did-deploy-stack',
      stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      outputs: {
        OutputKey1: 'OutputValue1',
        OutputKey2: 'OutputValue2',
      },
      noOp: false,
      deleteFailures: [],
      stabilizingResources: [],
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'nested-assembly');
    const result = await toolkit.deploy(cx);

    // THEN
    expect(result).toEqual({
      stacks: [
        expect.objectContaining({
          hierarchicalId: 'Stage/Stack1',
        }),
      ],
    });
  });

  test('deploy result includes deleteFailures from the deployment', async () => {
    // GIVEN
    mockDeployStack.mockResolvedValue({
      type: 'did-deploy-stack',
      stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
      outputs: {},
      noOp: false,
      deleteFailures: [
        {
          logicalResourceId: 'MyBucket',
          physicalResourceId: 'my-bucket-12345',
          resourceType: 'AWS::S3::Bucket',
          reason: 'The bucket is not empty',
        },
      ],
      stabilizingResources: [],
    });

    // WHEN
    const cx = await cdkOutFixture(toolkit, 'two-empty-stacks');
    const result = await toolkit.deploy(cx);

    // THEN
    for (const stack of result.stacks) {
      expect(stack.deleteFailures).toEqual([
        {
          logicalResourceId: 'MyBucket',
          physicalResourceId: 'my-bucket-12345',
          resourceType: 'AWS::S3::Bucket',
          reason: 'The bucket is not empty',
        },
      ]);
    }
  });

  test('action disposes of assembly produced by source', async () => {
    // GIVEN
    const [assemblySource, mockDispose, realDispose] = await disposableCloudAssemblySource(toolkit);

    // WHEN
    await toolkit.deploy(assemblySource);

    // THEN
    expect(mockDispose).toHaveBeenCalled();
    await realDispose();
  });
});

function successfulDeployment() {
  expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
    action: 'deploy',
    level: 'info',
    code: 'CDK_TOOLKIT_I5000',
    message: expect.stringContaining('Deployment time:'),
  }));
}

describe('allowChange', () => {
  const confirmation = () => ioHost.requestSpy.mock.calls.find(([msg]) => msg.code === 'CDK_TOOLKIT_I5060')?.[0].data;
  const prepareWithChanges = (...changes: any[]) => jest.spyOn(deployments.Deployments.prototype, 'prepareStack').mockResolvedValue({
    type: 'did-deploy-stack',
    noOp: false,
    deleteFailures: [],
    stabilizingResources: [],
    outputs: {},
    stackArn: 'arn:aws:cloudformation:region:account:stack/test-stack',
    changeSet: { Status: 'CREATE_COMPLETE', Changes: changes, ChangeSetName: DEFAULT_DEPLOY_CHANGE_SET_NAME, $metadata: {} } as any,
  });
  const addBucket = { Type: 'Resource', ResourceChange: { Action: 'Add', LogicalResourceId: 'MyBucketF68F3FF0', ResourceType: 'AWS::S3::Bucket' } };
  // The deployed template is the same as the new one, except that the bucket is new
  const deployedWithoutBucket = () => {
    const template = JSON.parse(fs.readFileSync(path.join(__dirname, '..', '_fixtures', 'stack-with-bucket', 'cdk.out', 'Stack1.template.json'), 'utf-8'));
    delete template.Resources.MyBucketF68F3FF0;
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({ deployedRootTemplate: template, nestedStacks: {} });
  };

  test('the confirmation request has no checks without allowChange', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx);

    expect(confirmation().checks).toBeUndefined();
  });

  test('leaves the allowed destructive changes out of the destructive check, and reports them', async () => {
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: {
        Resources: {
          OldTopic: { Type: 'AWS::SNS::Topic', Metadata: { 'aws:cdk:path': 'Stack1/OldTopic/Resource' } },
          OldQueue: { Type: 'AWS::SQS::Queue', Metadata: { 'aws:cdk:path': 'Stack1/OldQueue/Resource' } },
        },
      },
      nestedStacks: {},
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { allowChange: ['Stack1/OldTopic'] });

    const data = confirmation();
    // The existing fields are unchanged
    expect(data.destructiveChanges).toHaveLength(2);
    expect(data.checks.destructiveChanges).toEqual([expect.objectContaining({ logicalId: 'OldQueue' })]);
    expect(data.checks.allowedChanges.destructive).toEqual([
      { stackName: 'Stack1', logicalId: 'OldTopic', resourceType: 'AWS::SNS::Topic', constructPath: 'Stack1/OldTopic/Resource', rule: 'Stack1/OldTopic' },
    ]);
  });

  test('a value only applies to the checks it names', async () => {
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: { Resources: { OldTopic: { Type: 'AWS::SNS::Topic' } } },
      nestedStacks: {},
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { allowChange: ['any-change,broadening=AWS::SNS::Topic'] });

    expect(confirmation().checks.destructiveChanges).toEqual([expect.objectContaining({ logicalId: 'OldTopic' })]);
    expect(confirmation().checks.allowedChanges.destructive).toEqual([]);
  });

  test('has no changes for the any-change check when every change of the change set is allowed', async () => {
    prepareWithChanges(addBucket);
    deployedWithoutBucket();

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { deploymentMethod: { method: 'change-set' }, allowChange: ['AWS::S3::Bucket'] });

    expect(confirmation().checks.hasChanges).toBe(false);
    expect(confirmation().checks.hasChangesReason).toBeUndefined();
    expect(confirmation().checks.allowedChanges.anyChange).toEqual([expect.objectContaining({ logicalId: 'MyBucketF68F3FF0' })]);
  });

  test.each([
    ['the change set has a change that is not allowed', { method: 'change-set' }, [addBucket, { Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'Hidden', ResourceType: 'AWS::Serverless::Function' } }],
      AnyChangeApprovalReason.CHANGE_SET_CHANGES],
    ['the deployment has no change set', { method: 'direct' }, [addBucket], AnyChangeApprovalReason.NO_CHANGE_SET],
  ])('has changes for the any-change check when %s', async (_: string, deploymentMethod: any, changes: any[], reason: AnyChangeApprovalReason) => {
    prepareWithChanges(...changes);
    deployedWithoutBucket();

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { deploymentMethod, allowChange: ['AWS::S3::Bucket'] });

    expect(confirmation().checks).toEqual(expect.objectContaining({ hasChanges: true, hasChangesReason: reason }));
  });

  test('has changes for the any-change check when the stack has nested stacks', async () => {
    prepareWithChanges(addBucket);
    jest.spyOn(deployments.Deployments.prototype, 'readCurrentTemplateWithNestedStacks').mockResolvedValue({
      deployedRootTemplate: { Resources: {} },
      nestedStacks: { Nested: { physicalName: 'Nested', deployedTemplate: {}, generatedTemplate: {}, nestedStackTemplates: {} } },
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { deploymentMethod: { method: 'change-set' }, allowChange: ['AWS::S3::Bucket'] });

    expect(confirmation().checks).toEqual(expect.objectContaining({
      hasChanges: true,
      hasChangesReason: AnyChangeApprovalReason.NESTED_STACKS,
    }));
  });

  test('has changes for the any-change check without a reason when no value applies to it', async () => {
    prepareWithChanges(addBucket);
    deployedWithoutBucket();

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.deploy(cx, { deploymentMethod: { method: 'change-set' }, allowChange: ['destructive=AWS::S3::Bucket'] });

    expect(confirmation().checks.hasChanges).toBe(true);
    expect(confirmation().checks.hasChangesReason).toBeUndefined();
  });

  test('rejects an invalid value before synthesis', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const produce = jest.spyOn(cx, 'produce');

    await expect(toolkit.deploy(cx, { allowChange: ['destrucitve=AWS::S3::Bucket'] })).rejects.toThrow(/destrucitve/);
    expect(produce).not.toHaveBeenCalled();
  });
});
