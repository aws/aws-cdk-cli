import { DescribeStackDriftDetectionStatusCommand, DescribeStackResourceDriftsCommand, DetectStackDriftCommand } from '@aws-sdk/client-cloudformation';
import { GetParameterCommand } from '@aws-sdk/client-ssm';
import * as cdk from 'aws-cdk-lib';
import { StackSelectionStrategy } from '../../lib/api/cloud-assembly';
import { Mode } from '../../lib/api/plugin';
import { Toolkit } from '../../lib/toolkit';
import { autoCleanOutDir, builderFixture, TestIoHost } from '../_helpers';
import { mockCloudFormationClient, MockSdk, mockSdkProvider, mockSSMClient, restoreSdkMocksToDefault, setDefaultSTSMocks } from '../_helpers/mock-sdk';

let ioHost: TestIoHost;
let toolkit: Toolkit;

beforeEach(() => {
  jest.restoreAllMocks();
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  ioHost = new TestIoHost('info', true);
  toolkit = new Toolkit({ ioHost });

  // Some default implementations
  // Keep the real SdkProvider hermetic and avoid resolving ambient credentials.
  mockSdkProvider();
});

describe('drift', () => {
  test('checks stacks in different accounts using their configured roles', async () => {
    await using synthDir = autoCleanOutDir();
    const lookupAccount = '111111111111';
    const deployAccount = '222222222222';
    const lookupRole = `arn:aws:iam::${lookupAccount}:role/lookup-role`;
    const deployRole = `arn:aws:iam::${deployAccount}:role/deploy-role`;
    const roles = new Map([[lookupAccount, lookupRole], [deployAccount, deployRole]]);
    const { forEnvironment } = mockSdkProvider();
    forEnvironment.mockImplementation(async (environment, mode, options) => {
      const role = roles.get(environment.account);
      if (mode !== Mode.ForReading || options?.assumeRoleArn !== role) {
        throw new Error('Missing credentials for stack environment');
      }
      return { sdk: new MockSdk(), didAssumeRole: role !== undefined };
    });
    mockSSMClient.on(GetParameterCommand).resolves({ Parameter: { Value: '99' } });
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolves({ StackResourceDrifts: [] });

    const cx = await toolkit.fromAssemblyBuilder(async (props) => {
      const app = new cdk.App({ outdir: props.outdir, context: props.context });
      new cdk.Stack(app, 'Local', {
        env: { account: '123456789012', region: 'us-east-1' },
        synthesizer: new cdk.BootstraplessSynthesizer(),
      });
      new cdk.Stack(app, 'RemoteLookup', {
        env: { account: lookupAccount, region: 'us-east-1' },
        synthesizer: new cdk.DefaultStackSynthesizer({
          lookupRoleArn: lookupRole,
          lookupRoleExternalId: 'lookup-external-id',
        }),
      });
      new cdk.Stack(app, 'RemoteDeploy', {
        env: { account: deployAccount, region: 'us-west-2' },
        synthesizer: new cdk.DefaultStackSynthesizer({
          useLookupRoleForStackOperations: false,
          deployRoleArn: deployRole,
          deployRoleExternalId: 'deploy-external-id',
        }),
      });
      return app.synth();
    }, { outdir: synthDir.dir });

    const result = await toolkit.drift(cx, { stacks: { strategy: StackSelectionStrategy.ALL_STACKS } });

    expect(Object.keys(result).sort()).toEqual(['Local', 'RemoteDeploy', 'RemoteLookup']);
    expect(forEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ account: lookupAccount, region: 'us-east-1' }),
      Mode.ForReading,
      expect.objectContaining({ assumeRoleArn: lookupRole, assumeRoleExternalId: 'lookup-external-id' }),
    );
    expect(forEnvironment).toHaveBeenCalledWith(
      expect.objectContaining({ account: deployAccount, region: 'us-west-2' }),
      Mode.ForReading,
      expect.objectContaining({ assumeRoleArn: deployRole, assumeRoleExternalId: 'deploy-external-id' }),
    );
    for (const stackName of ['Local', 'RemoteDeploy', 'RemoteLookup']) {
      expect(mockCloudFormationClient).toHaveReceivedCommandWith(DetectStackDriftCommand, { StackName: stackName });
    }
  });

  test('reports drift from later pages instead of marking the resource unchecked', async () => {
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand)
      .resolvesOnce({ StackResourceDrifts: [], NextToken: 'page-2' })
      .resolvesOnce({
        StackResourceDrifts: [{
          StackId: 'some:stack:arn',
          StackResourceDriftStatus: 'DELETED',
          LogicalResourceId: 'MyBucketF68F3FF0',
          PhysicalResourceId: 'physical-id-1',
          ResourceType: 'AWS::S3::Bucket',
          Timestamp: new Date(),
        }],
      });

    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx, { stacks: { strategy: StackSelectionStrategy.ALL_STACKS } });

    expect(result.Stack1.numResourcesWithDrift).toBe(1);
    expect(result.Stack1.numResourcesUnchecked).toBe(0);
    ioHost.expectMessage({ containing: 'Deleted Resources', level: 'info' });
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(DescribeStackResourceDriftsCommand, {
      StackName: 'Stack1', NextToken: 'page-2',
    });
  });

  test('if no drift is returned, warn user', async () => {
    // GIVEN
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolvesOnce({});

    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(Object.keys(result).length).toBe(0);
    ioHost.expectMessage({ containing: 'No drift results available', level: 'warn' });
  });

  test('returns stack drift and ignores metadata resource', async () => {
    // GIVEN
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolvesOnce({
      StackResourceDrifts: [
        {
          StackId: 'some:stack:arn',
          StackResourceDriftStatus: 'MODIFIED',
          LogicalResourceId: 'MyBucketF68F3FF0',
          PhysicalResourceId: 'physical-id-1',
          ResourceType: 'AWS::S3::Bucket',
          PropertyDifferences: [{
            PropertyPath: '/BucketName',
            ExpectedValue: 'expected-name',
            ActualValue: 'actual-name',
            DifferenceType: 'NOT_EQUAL',
          }],
          Timestamp: new Date(Date.now()),
        },
      ],
    });

    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(result).toHaveProperty('Stack1');
    expect(result.Stack1.numResourcesWithDrift).toBe(1);
    expect(result.Stack1.numResourcesUnchecked).toBe(0);
    ioHost.expectMessage({ containing: 'Modified Resources', level: 'info' });
    ioHost.expectMessage({ containing: '[~] AWS::S3::Bucket MyBucket MyBucketF68F3FF0', level: 'info' });
  });

  test('can invoke drift action without options', async () => {
    // GIVEN
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolvesOnce({});

    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx);

    // THEN
    expect(Object.keys(result).length).toBe(0);
    ioHost.expectMessage({ containing: 'No drift results available' });
  });

  test('resources without a drift record are reported as unchecked in the detailed output and summary', async () => {
    ioHost.level = 'debug';
    // GIVEN - drift detection completes, but CloudFormation returns no drift
    // record for the bucket (e.g. the resource type does not support drift
    // detection)
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolvesOnce({
      StackResourceDrifts: [],
    });

    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(result.Stack1.numResourcesWithDrift).toBe(0);
    expect(result.Stack1.numResourcesUnchecked).toBe(1);
    expect(result.Stack1.formattedDrift.unchecked).toContain('MyBucketF68F3FF0');
    ioHost.expectMessage({ containing: 'Unchecked Resources', level: 'debug' });
    ioHost.expectMessage({ containing: 'AWS::S3::Bucket MyBucket MyBucketF68F3FF0', level: 'debug' });
    // the final tally includes the unchecked count
    ioHost.expectMessage({ containing: 'Number of resources with drift: 0 (1 unchecked)' });
  });

  test('summary has no unchecked suffix when all resources were checked', async () => {
    // GIVEN - every resource has a drift record
    mockCloudFormationClient.on(DetectStackDriftCommand).resolves({ StackDriftDetectionId: '12345' });
    mockCloudFormationClient.on(DescribeStackDriftDetectionStatusCommand).resolves({ DetectionStatus: 'DETECTION_COMPLETE' });
    mockCloudFormationClient.on(DescribeStackResourceDriftsCommand).resolvesOnce({
      StackResourceDrifts: [
        {
          StackId: 'some:stack:arn',
          StackResourceDriftStatus: 'IN_SYNC',
          LogicalResourceId: 'MyBucketF68F3FF0',
          PhysicalResourceId: 'physical-id-1',
          ResourceType: 'AWS::S3::Bucket',
          Timestamp: new Date(Date.now()),
        },
      ],
    });

    // WHEN
    const cx = await builderFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.drift(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
    });

    // THEN
    expect(result.Stack1.numResourcesWithDrift).toBe(0);
    expect(result.Stack1.numResourcesUnchecked).toBe(0);
    ioHost.expectMessage({ containing: 'Number of resources with drift: 0' });
    expect(() => ioHost.expectMessage({ containing: 'unchecked' })).toThrow();
  });
});
