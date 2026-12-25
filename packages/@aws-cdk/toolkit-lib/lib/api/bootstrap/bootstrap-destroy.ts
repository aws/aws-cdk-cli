import type * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { StackResourceSummary } from '@aws-sdk/client-cloudformation';
import { BUCKET_NAME_OUTPUT, REPOSITORY_NAME_OUTPUT } from './bootstrap-props';
import { splitCfnArray } from './private/bootstrap-parameters';
import type { BootstrapDestroyOptions } from '../../actions/bootstrap';
import { AbortError, ToolkitError } from '../../toolkit/toolkit-error';
import { formatErrorMessage } from '../../util';
import type { ICloudFormationClient, IECRClient, IS3Client, SDK, SdkProvider } from '../aws-auth/private';
import { CloudFormationStack } from '../cloudformation';
import { deleteStackAndWait } from '../deployments/deploy-stack';
import { IO, type IoHelper } from '../io/private';
import { Mode } from '../plugin';

/**
 * Options for destroying the bootstrap stack of an environment
 */
export interface DestroyBootstrapOptions extends BootstrapDestroyOptions {
  /**
   * The name of the bootstrap stack to destroy
   */
  readonly toolkitStackName: string;
}

/**
 * The result of destroying the bootstrap stack of an environment
 */
export interface DestroyBootstrapResult {
  /**
   * Whether there was nothing to destroy
   */
  readonly noOp: boolean;
}

/**
 * The resources of a bootstrap stack that are deleted before the stack itself
 */
interface BootstrapAssetStores {
  readonly bucketName: string;
  readonly repositoryName?: string;
}

/**
 * Destroy the bootstrap stack of an environment, with all assets in its staging bucket and repository
 *
 * Requests a confirmation (`CDK_TOOLKIT_I9110`) that defaults to `false` before deleting anything,
 * and throws an `AbortError` if it is declined.
 */
export async function destroyBootstrap(
  environment: cxapi.Environment,
  sdkProvider: SdkProvider,
  ioHelper: IoHelper,
  options: DestroyBootstrapOptions,
): Promise<DestroyBootstrapResult> {
  const resolvedEnvironment = await sdkProvider.resolveEnvironment(environment);
  const sdk = (await sdkProvider.forEnvironment(resolvedEnvironment, Mode.ForWriting)).sdk;
  const cfn = sdk.cloudFormation();

  const stack = await CloudFormationStack.lookup(cfn, options.toolkitStackName);
  if (!stack.exists) {
    await ioHelper.defaults.info(`Bootstrap stack ${options.toolkitStackName} does not exist, nothing to destroy`);
    return { noOp: true };
  }
  // For example, an earlier run was interrupted while CloudFormation was deleting the stack
  if (stack.stackStatus.name === 'DELETE_IN_PROGRESS') {
    await ioHelper.defaults.info(`Bootstrap stack ${stack.stackName} is already being deleted, waiting for the deletion to finish`);
    await deleteStackAndWait(cfn, ioHelper, stack);
    await warnIfBucketRetained(ioHelper, sdk.s3(), stack.outputs[BUCKET_NAME_OUTPUT], resolvedEnvironment.account);
    return { noOp: false };
  }
  assertDestroyable(resolvedEnvironment, stack, options);
  await assertExportsNotImported(cfn, stack);
  const resources = await cfn.listStackResources({ StackName: stack.stackId });
  const assetStores = findAssetStores(stack, resources);
  const executionRoleName = resources.find((resource) => resource.LogicalResourceId === 'CloudFormationExecutionRole')?.PhysicalResourceId;
  const dependents = executionRoleName ? await findDependentStacks(sdk, cfn, executionRoleName) : [];
  await confirmDestroy(ioHelper, resolvedEnvironment, stack, assetStores, dependents);

  await ioHelper.defaults.info(`Deleting bucket ${assetStores.bucketName} and all versions of its objects`);
  await deleteBucket(sdk.s3(), assetStores.bucketName, resolvedEnvironment.account);
  if (assetStores.repositoryName) {
    await ioHelper.defaults.info(`Deleting repository ${assetStores.repositoryName} with all images`);
    await deleteRepository(sdk.ecr(), assetStores.repositoryName);
  }
  // Last, so that an interrupted run leaves the stack, and a re-run finds the bucket and repository names again
  await ioHelper.defaults.info(`Deleting stack ${stack.stackName}, which can take a few minutes`);
  await deleteStackAndWait(cfn, ioHelper, stack);
  return { noOp: false };
}

function assertDestroyable(environment: cxapi.Environment, stack: CloudFormationStack, options: DestroyBootstrapOptions) {
  if (stack.stackStatus.isInProgress) {
    throw new ToolkitError(
      'BootstrapStackBusy',
      `Bootstrap stack ${stack.stackName} is ${stack.stackStatus.name}: wait for the operation to finish and try again`,
    );
  }
  if (stack.terminationProtection) {
    throw new ToolkitError(
      'BootstrapStackTerminationProtected',
      `Bootstrap stack ${stack.stackName} has termination protection enabled: disable it with 'aws cloudformation update-termination-protection --no-enable-termination-protection --stack-name ${stack.stackName} --region ${environment.region}' and try again`,
    );
  }
  const qualifier = stack.parameters.Qualifier;
  if (options.qualifier !== undefined && options.qualifier !== qualifier) {
    throw new ToolkitError(
      'BootstrapQualifierMismatch',
      `Bootstrap stack ${stack.stackName} has ${qualifier ? `qualifier '${qualifier}'` : 'no qualifier'}, not '${options.qualifier}': the bootstrap stack is selected with --toolkit-stack-name, not with --qualifier`,
    );
  }
  if (!stack.outputs[BUCKET_NAME_OUTPUT]) {
    throw new ToolkitError(
      'BootstrapBucketOutputMissing',
      `Stack ${stack.stackName} (${stack.stackStatus.name}) has no ${BUCKET_NAME_OUTPUT} output: check that --toolkit-stack-name names a CDK bootstrap stack`,
    );
  }
}

async function assertExportsNotImported(cfn: ICloudFormationClient, stack: CloudFormationStack) {
  for (const exportName of stack.exportNames) {
    const importers = await importingStacks(cfn, exportName);
    if (importers.length > 0) {
      throw new ToolkitError(
        'BootstrapExportImported',
        `Export ${exportName} of bootstrap stack ${stack.stackName} is imported by ${importers.join(', ')}: remove the imports and try again`,
      );
    }
  }
}

async function importingStacks(cfn: ICloudFormationClient, exportName: string): Promise<string[]> {
  try {
    return await cfn.paginatedListImports({ ExportName: exportName });
  } catch (e: any) {
    // CloudFormation rejects the request when nothing imports the export, and when the export is gone
    // because an earlier delete of the stack failed
    const message = formatErrorMessage(e);
    if (e.name === 'ValidationError' && (message.includes('is not imported by any stack') || message.includes(`Export '${exportName}' does not exist`))) {
      return [];
    }
    throw e;
  }
}

/**
 * Find the bucket and repository to delete, and fail unless the stack's outputs name its own resources
 *
 * Both bootstrap templates output the name of their staging bucket, and the modern one the name of its only repository.
 */
function findAssetStores(stack: CloudFormationStack, resources: StackResourceSummary[]): BootstrapAssetStores {
  const bucketName = stack.outputs[BUCKET_NAME_OUTPUT];
  const buckets = resources.filter((resource) => resource.ResourceType === 'AWS::S3::Bucket').map((resource) => resource.PhysicalResourceId);
  if (buckets.length !== 1 || buckets[0] !== bucketName) {
    throw new ToolkitError(
      'BootstrapBucketMismatch',
      `Stack ${stack.stackName} must have only the S3 bucket that its ${BUCKET_NAME_OUTPUT} output names (${bucketName}), but has ${buckets.length > 0 ? buckets.join(', ') : 'none'}: check that --toolkit-stack-name names a CDK bootstrap stack`,
    );
  }

  const repositoryName = stack.outputs[REPOSITORY_NAME_OUTPUT];
  const repositories = resources.filter((resource) => resource.ResourceType === 'AWS::ECR::Repository').map((resource) => resource.PhysicalResourceId);
  const unexpected = repositories.filter((name) => name !== repositoryName);
  if (unexpected.length > 0) {
    throw new ToolkitError(
      'BootstrapRepositoryMismatch',
      `Bootstrap stack ${stack.stackName} has ECR repositories that its ${REPOSITORY_NAME_OUTPUT} output does not name (${unexpected.join(', ')}): check that --toolkit-stack-name names a CDK bootstrap stack, and if it is an older one, run 'cdk bootstrap' to update it first`,
    );
  }
  return { bucketName, repositoryName: repositories.length > 0 ? repositoryName : undefined };
}

async function findDependentStacks(sdk: SDK, cfn: ICloudFormationClient, executionRoleName: string): Promise<string[]> {
  const { accountId, partition } = await sdk.currentAccount();
  const executionRoleArn = `arn:${partition}:iam::${accountId}:role/${executionRoleName}`;
  // Nested stacks are listed through their root stack
  return (await cfn.paginatedDescribeStacks({}))
    .filter((dependent) => dependent.RoleARN === executionRoleArn && !dependent.ParentId)
    .map((dependent) => dependent.StackName!);
}

async function confirmDestroy(
  ioHelper: IoHelper,
  environment: cxapi.Environment,
  stack: CloudFormationStack,
  assetStores: BootstrapAssetStores,
  dependents: string[],
) {
  const qualifier = stack.parameters.Qualifier;
  const warnings = [
    ...(dependents.length > 0 ? [
      "⚠️  The following stacks use this bootstrap. If you no longer need them, answer N and run 'cdk destroy' on them first; once the bootstrap is gone, they may no longer be deployable or destroyable through CDK until you bootstrap again:",
      ...dependents.map((name) => `  - ${name}`),
    ] : []),
    ...trustWarning('Trusted', splitCfnArray(stack.parameters.TrustedAccounts), 'deploy into this environment'),
    ...trustWarning('Lookup-trusted', splitCfnArray(stack.parameters.TrustedAccountsForLookup), 'look up values in this environment'),
  ];
  const repository = assetStores.repositoryName ? ` and the ECR repository ${assetStores.repositoryName}` : '';
  const question = [
    'You are about to destroy the CDK bootstrap stack in:',
    `  Account   : ${environment.account}`,
    `  Region    : ${environment.region}`,
    `  Stack     : ${stack.stackName}`,
    ...(qualifier ? [`  Qualifier : ${qualifier}`] : []),
    '',
    ...(warnings.length > 0 ? [...warnings, ''] : []),
    `This will permanently delete all assets in the staging bucket ${assetStores.bucketName}${repository}.`,
    'The bootstrap stack can be re-created with `cdk bootstrap`, but stored assets cannot be recovered.',
    '',
    'Are you sure you want to proceed?',
  ].join('\n');

  const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I9110.req(question, {
    motivation: 'Destroying the bootstrap stack is an irreversible action',
  }));
  if (!confirmed) {
    throw new AbortError('BootstrapDestroyAborted', 'Bootstrap destroy cancelled');
  }
}

function trustWarning(label: string, accounts: string[], access: string): string[] {
  if (accounts.length === 0) {
    return [];
  }
  return [`⚠️  ${label} ${accounts.length === 1 ? 'account' : 'accounts'} ${accounts.join(', ')} will no longer be able to ${access}.`];
}

async function deleteBucket(s3: IS3Client, bucketName: string, account: string) {
  try {
    while (true) {
      // Deleted versions drop out of the listing, so every pass lists from the start.
      // 1000 is the most DeleteObjects accepts.
      const page = await s3.listObjectVersions({ Bucket: bucketName, ExpectedBucketOwner: account, MaxKeys: 1000 });
      const objects = [...(page.Versions ?? []), ...(page.DeleteMarkers ?? [])].map(({ Key, VersionId }) => ({ Key: Key!, VersionId }));
      if (objects.length === 0) {
        break;
      }
      const { Errors: errors = [] } = await s3.deleteObjects({
        Bucket: bucketName,
        ExpectedBucketOwner: account,
        Delete: { Objects: objects, Quiet: true },
      });
      if (errors.length > 0) {
        throw new ToolkitError(
          'BootstrapBucketNotEmptied',
          `Failed to delete ${errors.length} object ${errors.length === 1 ? 'version' : 'versions'} from bucket ${bucketName} (${errors[0].Key}: ${errors[0].Message})`,
        );
      }
    }
    await s3.deleteBucket({ Bucket: bucketName, ExpectedBucketOwner: account });
  } catch (e: any) {
    // Deleted by an earlier run
    if (e.name !== 'NoSuchBucket') {
      throw e;
    }
  }
}

async function warnIfBucketRetained(ioHelper: IoHelper, s3: IS3Client, bucketName: string | undefined, account: string) {
  if (!bucketName) {
    return;
  }
  try {
    await s3.getBucketLocation({ Bucket: bucketName, ExpectedBucketOwner: account });
  } catch {
    // The bucket is gone, or it is no longer ours
    return;
  }
  // The stack retains its bucket, so it survives a delete that was not started by this command
  await ioHelper.defaults.warn(`Bucket ${bucketName} still exists with its assets, because the bootstrap stack retains it: delete it yourself if you no longer need them`);
}

async function deleteRepository(ecr: IECRClient, repositoryName: string) {
  try {
    // force also deletes the images; deleting them one by one fails for the children of an image index
    await ecr.deleteRepository({ repositoryName, force: true });
  } catch (e: any) {
    // Deleted by an earlier run
    if (e.name !== 'RepositoryNotFoundException') {
      throw e;
    }
  }
}
