import type { DescribeStacksCommandOutput, Stack, StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { DeleteStackCommand, DescribeStacksCommand, ListImportsCommand, ListStackResourcesCommand, StackStatus } from '@aws-sdk/client-cloudformation';
import { DeleteRepositoryCommand } from '@aws-sdk/client-ecr';
import { DeleteBucketCommand, DeleteObjectsCommand, GetBucketLocationCommand, ListObjectVersionsCommand } from '@aws-sdk/client-s3';
import type { DestroyBootstrapOptions } from '../../../lib/api/bootstrap';
import { destroyBootstrap } from '../../../lib/api/bootstrap';
import { Mode } from '../../../lib/api/plugin';
import { AbortError } from '../../../lib/toolkit/toolkit-error';
import {
  mockCloudFormationClient,
  mockECRClient,
  mockS3Client,
  MockSdk,
  MockSdkProvider,
  mockSdkProvider,
  restoreSdkMocksToDefault,
} from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

const ENVIRONMENT = { account: '123456789012', region: 'us-east-1', name: 'aws://123456789012/us-east-1' };
const STACK_ID = 'arn:aws:cloudformation:us-east-1:123456789012:stack/CDKToolkit/a1b2c3d4';
const BUCKET = 'cdk-hnb659fds-assets-123456789012-us-east-1';
const REPOSITORY = 'cdk-hnb659fds-container-assets-123456789012-us-east-1';
const EXECUTION_ROLE = 'cdk-hnb659fds-cfn-exec-role-123456789012-us-east-1';
const EXECUTION_ROLE_ARN = `arn:aws:iam::123456789012:role/${EXECUTION_ROLE}`;
const EXPORT = 'CdkBootstrap-hnb659fds-FileAssetKeyArn';

const sdkProvider = new MockSdkProvider();
let ioHost: TestIoHost;
let forEnvironment: ReturnType<typeof mockSdkProvider>['forEnvironment'];

beforeEach(() => {
  jest.restoreAllMocks();
  restoreSdkMocksToDefault();
  forEnvironment = mockSdkProvider().forEnvironment;
  ioHost = new TestIoHost();
  ioHost.mockResponse('CDK_TOOLKIT_I9110', true);
  givenBootstrapStack();
  mockS3Client.on(ListObjectVersionsCommand)
    .resolvesOnce({ Versions: [{ Key: 'asset.zip', VersionId: 'v2' }], DeleteMarkers: [{ Key: 'asset.zip', VersionId: 'v1' }] })
    .resolves({});
});

test('deletes the bucket with all object versions, then the repository, then the stack', async () => {
  await expect(destroy()).resolves.toEqual({ noOp: false });

  expect(forEnvironment).toHaveBeenCalledWith(ENVIRONMENT, Mode.ForWriting);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(ListImportsCommand, { ExportName: EXPORT });
  expect(mockS3Client).toHaveReceivedCommandWith(DeleteObjectsCommand, {
    Bucket: BUCKET,
    ExpectedBucketOwner: ENVIRONMENT.account,
    Delete: { Objects: [{ Key: 'asset.zip', VersionId: 'v2' }, { Key: 'asset.zip', VersionId: 'v1' }], Quiet: true },
  });
  expect(mockS3Client).toHaveReceivedCommandWith(DeleteBucketCommand, { Bucket: BUCKET, ExpectedBucketOwner: ENVIRONMENT.account });
  expect(mockECRClient).toHaveReceivedCommandWith(DeleteRepositoryCommand, { repositoryName: REPOSITORY, force: true });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DeleteStackCommand, { StackName: STACK_ID });

  const [deleteObjects] = mockS3Client.commandCalls(DeleteObjectsCommand);
  const [deleteBucket] = mockS3Client.commandCalls(DeleteBucketCommand);
  const [deleteRepository] = mockECRClient.commandCalls(DeleteRepositoryCommand);
  const [deleteStack] = mockCloudFormationClient.commandCalls(DeleteStackCommand);
  expect(deleteObjects.calledBefore(deleteBucket)).toBe(true);
  expect(deleteBucket.calledBefore(deleteRepository)).toBe(true);
  expect(deleteRepository.calledBefore(deleteStack)).toBe(true);
});

test('re-lists from the start after deleting each batch until the bucket is empty', async () => {
  mockS3Client.on(ListObjectVersionsCommand)
    .resolvesOnce({ Versions: [{ Key: 'a', VersionId: '1' }], IsTruncated: true })
    .resolvesOnce({ DeleteMarkers: [{ Key: 'b', VersionId: '2' }] })
    .resolves({});

  await destroy();

  expect(mockS3Client).toHaveReceivedCommandTimes(DeleteObjectsCommand, 2);
  expect(mockS3Client.commandCalls(ListObjectVersionsCommand).map((call) => call.args[0].input))
    .toEqual(Array(3).fill({ Bucket: BUCKET, ExpectedBucketOwner: ENVIRONMENT.account, MaxKeys: 1000 }));
});

test('deletes nothing else when object versions cannot be deleted', async () => {
  mockS3Client.on(DeleteObjectsCommand).resolves({
    Errors: [{ Key: 'asset.zip', VersionId: 'v2', Code: 'AccessDenied', Message: 'Access Denied' }],
  });

  await expect(destroy()).rejects.toThrow(`Failed to delete 1 object version from bucket ${BUCKET} (asset.zip: Access Denied)`);
  expect(mockS3Client).not.toHaveReceivedCommand(DeleteBucketCommand);
  expect(mockECRClient).not.toHaveReceivedCommand(DeleteRepositoryCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(DeleteStackCommand);
});

test('does not delete the stack when the repository cannot be deleted', async () => {
  mockECRClient.on(DeleteRepositoryCommand).rejects(awsError('AccessDeniedException', 'not authorized to delete repository'));

  await expect(destroy()).rejects.toThrow('not authorized to delete repository');
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(DeleteStackCommand);
});

test('resumes a partial run, in which the bucket and the repository are already gone', async () => {
  mockS3Client.on(ListObjectVersionsCommand).rejects(awsError('NoSuchBucket', 'The specified bucket does not exist'));
  mockECRClient.on(DeleteRepositoryCommand).rejects(awsError('RepositoryNotFoundException', `The repository with name '${REPOSITORY}' does not exist`));

  await expect(destroy()).resolves.toEqual({ noOp: false });
  expect(mockS3Client).not.toHaveReceivedCommand(DeleteBucketCommand);
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DeleteStackCommand, { StackName: STACK_ID });
});

test('asks for confirmation with the environment, the dependent stacks and the trusted accounts', async () => {
  givenBootstrapStack({
    Parameters: [
      { ParameterKey: 'Qualifier', ParameterValue: 'hnb659fds' },
      { ParameterKey: 'TrustedAccounts', ParameterValue: '111111111111,222222222222' },
      { ParameterKey: 'TrustedAccountsForLookup', ParameterValue: '333333333333' },
    ],
  }, {
    Stacks: [
      deployedStack('MyAppStack', { RoleARN: EXECUTION_ROLE_ARN }),
      deployedStack('MyAppStack-NestedStack', { RoleARN: EXECUTION_ROLE_ARN, ParentId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/MyAppStack/1' }),
      deployedStack('OtherBootstrapUser', { RoleARN: 'arn:aws:iam::123456789012:role/cdk-other-cfn-exec-role-123456789012-us-east-1' }),
      deployedStack('ManuallyDeployed'),
    ],
    NextToken: 'page-2',
  });
  mockCloudFormationClient.on(DescribeStacksCommand, { NextToken: 'page-2' }).resolves({
    Stacks: [deployedStack('MyOtherStack', { RoleARN: EXECUTION_ROLE_ARN })],
  });

  await destroy();

  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
    code: 'CDK_TOOLKIT_I9110',
    defaultResponse: false,
    message: [
      'You are about to destroy the CDK bootstrap stack in:',
      '  Account   : 123456789012',
      '  Region    : us-east-1',
      '  Stack     : CDKToolkit',
      '  Qualifier : hnb659fds',
      '',
      "⚠️  The following stacks use this bootstrap. If you no longer need them, answer N and run 'cdk destroy' on them first; once the bootstrap is gone, they may no longer be deployable or destroyable through CDK until you bootstrap again:",
      '  - MyAppStack',
      '  - MyOtherStack',
      '⚠️  Trusted accounts 111111111111, 222222222222 will no longer be able to deploy into this environment.',
      '⚠️  Lookup-trusted account 333333333333 will no longer be able to look up values in this environment.',
      '',
      `This will permanently delete all assets in the staging bucket ${BUCKET} and the ECR repository ${REPOSITORY}.`,
      'The bootstrap stack can be re-created with `cdk bootstrap`, but stored assets cannot be recovered.',
      '',
      'Are you sure you want to proceed?',
    ].join('\n'),
  }));
});

test.each([
  ['the warnings', {}, '  Qualifier : hnb659fds\n\nThis will permanently delete'],
  ['the qualifier row', { Parameters: [] }, '  Stack     : CDKToolkit\n\nThis will permanently delete'],
])('leaves out %s when they do not apply', async (_, stack, expected) => {
  givenBootstrapStack(stack);

  await destroy();

  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(expected) }));
});

test('matches dependent stacks by the execution role ARN in the partition of the account', async () => {
  jest.spyOn(MockSdk.prototype, 'currentAccount').mockResolvedValue({ accountId: '123456789012', partition: 'aws-cn' });
  givenBootstrapStack({}, {
    Stacks: [
      deployedStack('MyAppStack', { RoleARN: `arn:aws-cn:iam::123456789012:role/${EXECUTION_ROLE}` }),
      deployedStack('OtherPartitionStack', { RoleARN: EXECUTION_ROLE_ARN }),
    ],
  });

  await destroy();

  const [[request]] = ioHost.requestSpy.mock.calls;
  expect(request.message).toContain('\n  - MyAppStack\n');
  expect(request.message).not.toContain('OtherPartitionStack');
});

test('deletes nothing when the confirmation is declined, which is the default', async () => {
  ioHost.requestSpy.mockReset();

  const error = await destroy().catch((e) => e);
  expect(AbortError.isAbortError(error)).toBe(true);
  expect(error.message).toBe('Bootstrap destroy cancelled');
  expectNothingDeleted();
});

test('fails when the bootstrap stack cannot be read', async () => {
  mockCloudFormationClient.on(DescribeStacksCommand, { StackName: 'CDKToolkit' })
    .rejects(awsError('AccessDenied', 'User is not authorized to perform: cloudformation:DescribeStacks'));

  await expect(destroy()).rejects.toThrow('not authorized to perform: cloudformation:DescribeStacks');
  expectNothingDeleted();
});

test('reports that there is nothing to destroy when the bootstrap stack does not exist', async () => {
  mockCloudFormationClient.on(DescribeStacksCommand, { StackName: 'CDKToolkit' })
    .rejects(awsError('ValidationError', 'Stack with id CDKToolkit does not exist'));

  await expect(destroy()).resolves.toEqual({ noOp: true });
  ioHost.expectMessage({ containing: 'Bootstrap stack CDKToolkit does not exist, nothing to destroy' });
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('only waits for the deletion when an earlier run left the stack being deleted', async () => {
  givenBootstrapStack({ StackStatus: 'DELETE_IN_PROGRESS' });
  // The exports of a stack that is being deleted no longer exist
  mockCloudFormationClient.on(ListImportsCommand).rejects(awsError('ValidationError', `Export '${EXPORT}' does not exist.`));
  mockS3Client.on(GetBucketLocationCommand).rejects(awsError('NoSuchBucket', 'The specified bucket does not exist'));

  await expect(destroy({ qualifier: 'myqualifier' })).resolves.toEqual({ noOp: false });
  ioHost.expectMessage({ containing: 'Bootstrap stack CDKToolkit is already being deleted, waiting for the deletion to finish' });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DescribeStacksCommand, { StackName: STACK_ID });
  expect(mockS3Client).toHaveReceivedCommandWith(GetBucketLocationCommand, { Bucket: BUCKET, ExpectedBucketOwner: ENVIRONMENT.account });
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ListImportsCommand);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expect(ioHost.notifySpy).not.toHaveBeenCalledWith(expect.objectContaining({ level: 'warn' }));
  expectNothingDeleted();
});

test('warns about the retained bucket when the stack was being deleted outside this command', async () => {
  givenBootstrapStack({ StackStatus: 'DELETE_IN_PROGRESS' });
  mockS3Client.on(GetBucketLocationCommand).resolves({});

  await expect(destroy()).resolves.toEqual({ noOp: false });
  ioHost.expectMessage({ level: 'warn', containing: `Bucket ${BUCKET} still exists with its assets, because the bootstrap stack retains it` });
  expectNothingDeleted();
});

test('resumes after CloudFormation failed to delete the stack, whose exports are gone', async () => {
  givenBootstrapStack({ StackStatus: 'DELETE_FAILED' });
  mockS3Client.on(ListObjectVersionsCommand).rejects(awsError('NoSuchBucket', 'The specified bucket does not exist'));
  mockECRClient.on(DeleteRepositoryCommand).rejects(awsError('RepositoryNotFoundException', `The repository with name '${REPOSITORY}' does not exist`));
  mockCloudFormationClient.on(ListImportsCommand).rejects(awsError('ValidationError', `Export '${EXPORT}' does not exist.`));

  await expect(destroy()).resolves.toEqual({ noOp: false });
  expect(mockCloudFormationClient).toHaveReceivedCommandWith(DeleteStackCommand, { StackName: STACK_ID });
});

test.each([
  StackStatus.UPDATE_IN_PROGRESS,
  StackStatus.UPDATE_ROLLBACK_IN_PROGRESS,
  StackStatus.UPDATE_COMPLETE_CLEANUP_IN_PROGRESS,
])('stops before any other check when the stack is %s', async (status) => {
  givenBootstrapStack({ StackStatus: status, EnableTerminationProtection: true });

  await expect(destroy()).rejects.toThrow(`Bootstrap stack CDKToolkit is ${status}: wait for the operation to finish and try again`);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ListImportsCommand);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('stops before any other check when termination protection is enabled', async () => {
  givenBootstrapStack({ EnableTerminationProtection: true });

  await expect(destroy({ qualifier: 'myqualifier' })).rejects.toThrow(
    "'aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name CDKToolkit --region us-east-1'",
  );
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(ListImportsCommand);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test.each(['myqualifier', ''])('stops before deleting anything when the qualifier is %p', async (qualifier) => {
  await expect(destroy({ qualifier })).rejects.toThrow(
    `Bootstrap stack CDKToolkit has qualifier 'hnb659fds', not '${qualifier}': the bootstrap stack is selected with --toolkit-stack-name, not with --qualifier`,
  );
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test.each([
  StackStatus.CREATE_COMPLETE,
  StackStatus.ROLLBACK_COMPLETE,
  StackStatus.REVIEW_IN_PROGRESS,
])('stops before deleting anything when the %s stack has no bucket output', async (status) => {
  givenBootstrapStack({ StackStatus: status, Outputs: [] });

  await expect(destroy()).rejects.toThrow(`Stack CDKToolkit (${status}) has no BucketName output`);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test.each([
  ['no S3 bucket', [resource('Function', 'AWS::Lambda::Function', 'my-function')], 'none'],
  ['only another S3 bucket', [resource('StagingBucket', 'AWS::S3::Bucket', 'other-bucket')], 'other-bucket'],
  ['another S3 bucket next to the named one', [resource('StagingBucket', 'AWS::S3::Bucket', BUCKET), resource('OtherBucket', 'AWS::S3::Bucket', 'other-bucket')], `${BUCKET}, other-bucket`],
  ['the named S3 bucket twice', [resource('StagingBucket', 'AWS::S3::Bucket', BUCKET), resource('OtherBucket', 'AWS::S3::Bucket', BUCKET)], `${BUCKET}, ${BUCKET}`],
])('stops before deleting anything when the stack has %s', async (_, resources, buckets) => {
  mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({ StackResourceSummaries: resources });

  await expect(destroy()).rejects.toThrow(`Stack CDKToolkit must have only the S3 bucket that its BucketName output names (${BUCKET}), but has ${buckets}:`);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('finds the bucket by its name, whatever its logical ID', async () => {
  mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({
    StackResourceSummaries: [resource('AssetsBucket', 'AWS::S3::Bucket', BUCKET)],
  });

  await expect(destroy()).resolves.toEqual({ noOp: false });
  expect(mockS3Client).toHaveReceivedCommandWith(DeleteBucketCommand, { Bucket: BUCKET });
});

test('does not delete a repository that the stack does not own, even if its output names one', async () => {
  mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({
    StackResourceSummaries: [
      resource('StagingBucket', 'AWS::S3::Bucket', BUCKET),
      resource('CloudFormationExecutionRole', 'AWS::IAM::Role', EXECUTION_ROLE),
    ],
  });

  await expect(destroy()).resolves.toEqual({ noOp: false });
  expect(mockECRClient).not.toHaveReceivedCommand(DeleteRepositoryCommand);
  expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining(`staging bucket ${BUCKET}.\n`) }));
});

test.each([
  ['another repository', [{ OutputKey: 'ImageRepositoryName', OutputValue: REPOSITORY }], 'other-repository'],
  ['a repository but no repository output', [], `${REPOSITORY}, other-repository`],
])('stops before deleting anything when the stack has %s', async (_, repositoryOutputs, unexpected) => {
  givenBootstrapStack({ Outputs: [{ OutputKey: 'BucketName', OutputValue: BUCKET }, ...repositoryOutputs] });
  mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({
    StackResourceSummaries: [
      resource('StagingBucket', 'AWS::S3::Bucket', BUCKET),
      resource('ContainerAssetsRepository', 'AWS::ECR::Repository', REPOSITORY),
      resource('OtherRepository', 'AWS::ECR::Repository', 'other-repository'),
    ],
  });

  await expect(destroy()).rejects.toThrow(`Bootstrap stack CDKToolkit has ECR repositories that its ImageRepositoryName output does not name (${unexpected})`);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('suggests updating an older bootstrap stack whose repository has no output', async () => {
  givenBootstrapStack({ Outputs: [{ OutputKey: 'BucketName', OutputValue: BUCKET }] });

  await expect(destroy()).rejects.toThrow("and if it is an older one, run 'cdk bootstrap' to update it first");
});

describe('a legacy bootstrap stack, which has no qualifier and no repository', () => {
  beforeEach(() => {
    givenBootstrapStack({ Parameters: [], Outputs: [{ OutputKey: 'BucketName', OutputValue: BUCKET }] });
    mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({
      StackResourceSummaries: [resource('StagingBucket', 'AWS::S3::Bucket', BUCKET)],
    });
  });

  test('deletes the bucket and then the stack', async () => {
    await expect(destroy()).resolves.toEqual({ noOp: false });

    expect(ioHost.requestSpy).toHaveBeenCalledWith(expect.objectContaining({
      message: expect.stringContaining(`This will permanently delete all assets in the staging bucket ${BUCKET}.\n`),
    }));
    expect(mockS3Client).toHaveReceivedCommandWith(DeleteBucketCommand, { Bucket: BUCKET });
    expect(mockECRClient).not.toHaveReceivedCommand(DeleteRepositoryCommand);
    expect(mockCloudFormationClient).toHaveReceivedCommandWith(DeleteStackCommand, { StackName: STACK_ID });
    // Without an execution role, there are no dependent stacks to look up
    expect(mockCloudFormationClient.commandCalls(DescribeStacksCommand).map((call) => call.args[0].input.StackName)).not.toContain(undefined);
  });

  test('stops before deleting anything when a qualifier is required', async () => {
    await expect(destroy({ qualifier: 'hnb659fds' })).rejects.toThrow("Bootstrap stack CDKToolkit has no qualifier, not 'hnb659fds'");
    expect(ioHost.requestSpy).not.toHaveBeenCalled();
    expectNothingDeleted();
  });
});

test('stops before deleting anything when other stacks import an export', async () => {
  mockCloudFormationClient.on(ListImportsCommand).resolves({ Imports: ['ConsumerStack'], NextToken: 'page-2' });
  mockCloudFormationClient.on(ListImportsCommand, { NextToken: 'page-2' }).resolves({ Imports: ['OtherConsumerStack'] });

  await expect(destroy()).rejects.toThrow(`Export ${EXPORT} of bootstrap stack CDKToolkit is imported by ConsumerStack, OtherConsumerStack`);
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('stops before deleting anything when the imports cannot be listed', async () => {
  mockCloudFormationClient.on(ListImportsCommand).rejects(awsError('AccessDenied', 'User is not authorized to perform: cloudformation:ListImports'));

  await expect(destroy()).rejects.toThrow('not authorized to perform: cloudformation:ListImports');
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

test('stops before deleting anything when listing the imports fails with another validation error', async () => {
  mockCloudFormationClient.on(ListImportsCommand).rejects(awsError('ValidationError', 'ListImports validation failed'));

  await expect(destroy()).rejects.toThrow('ListImports validation failed');
  expect(ioHost.requestSpy).not.toHaveBeenCalled();
  expectNothingDeleted();
});

function destroy(options: Partial<DestroyBootstrapOptions> = {}) {
  return destroyBootstrap(ENVIRONMENT, sdkProvider, ioHost.asHelper('bootstrap'), { toolkitStackName: 'CDKToolkit', ...options });
}

function givenBootstrapStack(stack: Partial<Stack> = {}, stacks: Partial<DescribeStacksCommandOutput> = {}) {
  mockCloudFormationClient.on(DescribeStacksCommand).resolves(stacks);
  mockCloudFormationClient.on(DescribeStacksCommand, { StackName: 'CDKToolkit' }).resolves({
    Stacks: [deployedStack('CDKToolkit', {
      StackId: STACK_ID,
      Parameters: [{ ParameterKey: 'Qualifier', ParameterValue: 'hnb659fds' }],
      Outputs: [
        { OutputKey: 'BucketName', OutputValue: BUCKET },
        { OutputKey: 'ImageRepositoryName', OutputValue: REPOSITORY },
        { OutputKey: 'FileAssetKeyArn', OutputValue: 'AWS_MANAGED_KEY', ExportName: EXPORT },
      ],
      ...stack,
    })],
  });
  mockCloudFormationClient.on(DescribeStacksCommand, { StackName: STACK_ID }).resolves({
    Stacks: [deployedStack('CDKToolkit', { StackId: STACK_ID, StackStatus: 'DELETE_COMPLETE' })],
  });
  mockCloudFormationClient.on(ListImportsCommand).rejects(awsError('ValidationError', `Export '${EXPORT}' is not imported by any stack.`));
  mockCloudFormationClient.on(ListStackResourcesCommand, { StackName: STACK_ID }).resolves({
    StackResourceSummaries: [
      resource('StagingBucket', 'AWS::S3::Bucket', BUCKET),
      // Its physical ID is the name of its bucket
      resource('StagingBucketPolicy', 'AWS::S3::BucketPolicy', BUCKET),
      resource('CloudFormationExecutionRole', 'AWS::IAM::Role', EXECUTION_ROLE),
      resource('ContainerAssetsRepository', 'AWS::ECR::Repository', REPOSITORY),
    ],
  });
}

function deployedStack(stackName: string, props: Partial<Stack> = {}): Stack {
  return { StackName: stackName, StackStatus: 'CREATE_COMPLETE', CreationTime: new Date(), ...props };
}

function resource(logicalId: string, resourceType: string, physicalId: string): StackResourceSummary {
  return { LogicalResourceId: logicalId, ResourceType: resourceType, PhysicalResourceId: physicalId, ResourceStatus: 'CREATE_COMPLETE', LastUpdatedTimestamp: new Date() };
}

function awsError(name: string, message: string) {
  return Object.assign(new Error(message), { name });
}

function expectNothingDeleted() {
  expect(mockS3Client).not.toHaveReceivedCommand(DeleteObjectsCommand);
  expect(mockS3Client).not.toHaveReceivedCommand(DeleteBucketCommand);
  expect(mockECRClient).not.toHaveReceivedCommand(DeleteRepositoryCommand);
  expect(mockCloudFormationClient).not.toHaveReceivedCommand(DeleteStackCommand);
}
