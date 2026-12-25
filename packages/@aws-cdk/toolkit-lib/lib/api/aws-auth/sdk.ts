import type { SDKv3CompatibleCredentialProvider } from '@aws-cdk/cli-plugin-contract';
import type {
  FunctionConfiguration,
  GetSchemaCreationStatusCommandInput,
  GetSchemaCreationStatusCommandOutput,
  ListFunctionsCommandInput,
  StartSchemaCreationCommandInput,
  StartSchemaCreationCommandOutput,
  UpdateApiKeyCommandInput,
  UpdateApiKeyCommandOutput,
  UpdateFunctionCommandInput,
  UpdateFunctionCommandOutput,
  UpdateResolverCommandInput,
  UpdateResolverCommandOutput,
} from '@aws-sdk/client-appsync';
import {
  AppSyncClient,
  AppSyncServiceException,
  GetSchemaCreationStatusCommand,
  paginateListFunctions,
  StartSchemaCreationCommand,
  UpdateApiKeyCommand,
  UpdateFunctionCommand,
  UpdateResolverCommand,
} from '@aws-sdk/client-appsync';
import type {
  GetAgentRuntimeCommandInput,
  GetAgentRuntimeCommandOutput,
  UpdateAgentRuntimeCommandInput,
  UpdateAgentRuntimeCommandOutput,
} from '@aws-sdk/client-bedrock-agentcore-control';
import {
  BedrockAgentCoreControlClient,
  BedrockAgentCoreControlServiceException,
  GetAgentRuntimeCommand,
  UpdateAgentRuntimeCommand,
} from '@aws-sdk/client-bedrock-agentcore-control';
import type {
  GetResourceCommandInput,
  GetResourceCommandOutput,
  ListResourcesCommandInput,
  ListResourcesCommandOutput,
  UpdateResourceCommandInput,
  UpdateResourceCommandOutput,
} from '@aws-sdk/client-cloudcontrol';
import {
  UpdateResourceCommand,

  CloudControlClient,
  CloudControlServiceException,
  GetResourceCommand,
  ListResourcesCommand,
} from '@aws-sdk/client-cloudcontrol';
import type {
  ContinueUpdateRollbackCommandInput,
  ContinueUpdateRollbackCommandOutput,
  DescribeStackEventsCommandOutput,
  DescribeStackResourcesCommandInput,
  DescribeStackResourcesCommandOutput,
  ListStacksCommandInput,
  ListStacksCommandOutput,
  RollbackStackCommandInput,
  RollbackStackCommandOutput,
  StackResourceSummary,
  CreateChangeSetCommandInput,
  CreateChangeSetCommandOutput,
  CreateGeneratedTemplateCommandInput,
  CreateGeneratedTemplateCommandOutput,
  CreateStackCommandInput,
  CreateStackCommandOutput,
  CreateStackRefactorCommandInput,
  DeleteChangeSetCommandInput,
  DeleteChangeSetCommandOutput,
  DeleteGeneratedTemplateCommandInput,
  DeleteGeneratedTemplateCommandOutput,
  DeleteStackCommandInput,
  DeleteStackCommandOutput,
  DescribeChangeSetCommandInput,
  DescribeChangeSetCommandOutput,
  DescribeGeneratedTemplateCommandInput,
  DescribeGeneratedTemplateCommandOutput,
  DescribeResourceScanCommandInput,
  DescribeResourceScanCommandOutput,
  DescribeStackEventsCommandInput,
  DescribeStacksCommandInput,
  DescribeStacksCommandOutput,
  ExecuteChangeSetCommandInput,
  ExecuteChangeSetCommandOutput,
  GetGeneratedTemplateCommandInput,
  GetGeneratedTemplateCommandOutput,
  GetTemplateCommandInput,
  GetTemplateCommandOutput,
  GetTemplateSummaryCommandInput,
  GetTemplateSummaryCommandOutput,
  ListExportsCommandInput,
  ListExportsCommandOutput,
  ListImportsCommandInput,
  ListResourceScanRelatedResourcesCommandInput,
  ListResourceScanRelatedResourcesCommandOutput,
  ListResourceScanResourcesCommandInput,
  ListResourceScanResourcesCommandOutput,
  ListResourceScansCommandInput,
  ListResourceScansCommandOutput,
  ListStackResourcesCommandInput,
  StartResourceScanCommandInput,
  StartResourceScanCommandOutput,
  UpdateStackCommandInput,
  UpdateStackCommandOutput,
  UpdateTerminationProtectionCommandInput,
  UpdateTerminationProtectionCommandOutput,
  StackSummary,
  Stack,
  DescribeStackDriftDetectionStatusCommandInput,
  DescribeStackDriftDetectionStatusCommandOutput,
  DescribeStackResourceDriftsCommandOutput,
  DetectStackDriftCommandInput,
  DetectStackDriftCommandOutput,
  DetectStackResourceDriftCommandInput,
  DetectStackResourceDriftCommandOutput,
  DescribeStackResourceDriftsCommandInput,
  ExecuteStackRefactorCommandInput,
  DescribeStackRefactorCommandInput,
  CreateStackRefactorCommandOutput,
  ExecuteStackRefactorCommandOutput,
  DescribeEventsCommandOutput,
  DescribeEventsCommandInput,
  DescribeTypeCommandInput,
  DescribeTypeCommandOutput,
  GetHookResultCommandInput,
  GetHookResultCommandOutput,
  ListChangeSetsCommandInput,
  ListChangeSetsCommandOutput,
  ListHookResultsCommandInput,
  ListHookResultsCommandOutput,
} from '@aws-sdk/client-cloudformation';
import {
  paginateDescribeEvents,
  paginateDescribeStacks,
  paginateListImports,

  paginateListStacks,
  CloudFormationClient,
  CloudFormationServiceException,
  ContinueUpdateRollbackCommand,
  CreateChangeSetCommand,
  CreateGeneratedTemplateCommand,
  CreateStackCommand,
  CreateStackRefactorCommand,
  DeleteChangeSetCommand,
  DeleteGeneratedTemplateCommand,
  DeleteStackCommand,
  DescribeEventsCommand,
  DescribeChangeSetCommand,
  DescribeGeneratedTemplateCommand,
  DescribeResourceScanCommand,
  DescribeStackEventsCommand,
  DescribeStackResourcesCommand,
  DescribeStacksCommand,
  ExecuteChangeSetCommand,
  ExecuteStackRefactorCommand,
  GetGeneratedTemplateCommand,
  GetTemplateCommand,
  GetTemplateSummaryCommand,
  ListExportsCommand,
  ListResourceScanRelatedResourcesCommand,
  ListResourceScanResourcesCommand,
  ListResourceScansCommand,
  ListStacksCommand,
  paginateListStackResources,
  RollbackStackCommand,
  StartResourceScanCommand,
  UpdateStackCommand,
  UpdateTerminationProtectionCommand,
  DescribeStackDriftDetectionStatusCommand,
  DescribeStackResourceDriftsCommand,
  DetectStackDriftCommand,
  DetectStackResourceDriftCommand,
  waitUntilStackRefactorCreateComplete,
  waitUntilStackRefactorExecuteComplete,
  DescribeTypeCommand,
  GetHookResultCommand,
  ListChangeSetsCommand,
  ListHookResultsCommand,
} from '@aws-sdk/client-cloudformation';
import type { OperationEvent } from '@aws-sdk/client-cloudformation/dist-types/models/models_0';
import {
  CloudTrailClient,
  CloudTrailServiceException,
  LookupEventsCommand,
} from '@aws-sdk/client-cloudtrail';
import type {
  LookupEventsCommandInput,
  LookupEventsCommandOutput,
} from '@aws-sdk/client-cloudtrail';
import type {
  FilterLogEventsCommandInput,
  FilterLogEventsCommandOutput,
  DescribeLogGroupsCommandInput,
  DescribeLogGroupsCommandOutput,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  CloudWatchLogsClient,
  CloudWatchLogsServiceException,
  DescribeLogGroupsCommand,
  FilterLogEventsCommand,
} from '@aws-sdk/client-cloudwatch-logs';
import {
  CodeBuildClient,
  CodeBuildServiceException,
  UpdateProjectCommand,
  type UpdateProjectCommandInput,
  type UpdateProjectCommandOutput,
} from '@aws-sdk/client-codebuild';
import {
  DescribeAvailabilityZonesCommand,
  type DescribeAvailabilityZonesCommandInput,
  type DescribeAvailabilityZonesCommandOutput,
  DescribeImagesCommand,
  type DescribeImagesCommandInput,
  type DescribeImagesCommandOutput,
  DescribeInstancesCommand,
  type DescribeInstancesCommandInput,
  type DescribeInstancesCommandOutput,
  DescribeRouteTablesCommand,
  type DescribeRouteTablesCommandInput,
  type DescribeRouteTablesCommandOutput,
  DescribeSecurityGroupsCommand,
  type DescribeSecurityGroupsCommandInput,
  type DescribeSecurityGroupsCommandOutput,
  DescribeSubnetsCommand,
  type DescribeSubnetsCommandInput,
  type DescribeSubnetsCommandOutput,
  DescribeVpcEndpointServicesCommand,
  type DescribeVpcEndpointServicesCommandInput,
  type DescribeVpcEndpointServicesCommandOutput,
  DescribeVpcsCommand,
  type DescribeVpcsCommandInput,
  type DescribeVpcsCommandOutput,
  DescribeVpnGatewaysCommand,
  type DescribeVpnGatewaysCommandInput,
  type DescribeVpnGatewaysCommandOutput,
  EC2Client,
  EC2ServiceException,
} from '@aws-sdk/client-ec2';
import type {
  BatchDeleteImageCommandInput,
  BatchDeleteImageCommandOutput,
  ListImagesCommandInput,
  ListImagesCommandOutput,
  PutImageCommandInput,
  PutImageCommandOutput,
  BatchGetImageCommandInput,
  BatchGetImageCommandOutput,
  CreateRepositoryCommandInput,
  CreateRepositoryCommandOutput,
  DeleteRepositoryCommandInput,
  DeleteRepositoryCommandOutput,
  DescribeImagesCommandInput as ECRDescribeImagesCommandInput,
  DescribeImagesCommandOutput as ECRDescribeImagesCommandOutput,
  DescribeRepositoriesCommandInput,
  DescribeRepositoriesCommandOutput,
  GetAuthorizationTokenCommandInput,
  GetAuthorizationTokenCommandOutput,
  PutImageScanningConfigurationCommandInput,
  PutImageScanningConfigurationCommandOutput,
} from '@aws-sdk/client-ecr';
import {
  BatchDeleteImageCommand,
  CreateRepositoryCommand,
  DeleteRepositoryCommand,
  DescribeImagesCommand as ECRDescribeImagesCommand,
  DescribeRepositoriesCommand,
  ECRClient,
  ECRServiceException,
  GetAuthorizationTokenCommand,
  ListImagesCommand,
  PutImageCommand,
  PutImageScanningConfigurationCommand,
  BatchGetImageCommand,
} from '@aws-sdk/client-ecr';
import type {
  DescribeServicesCommandInput,
  DescribeServicesCommandOutput,
  DescribeTaskDefinitionCommandInput,
  DescribeTaskDefinitionCommandOutput,
  DescribeTasksCommandInput,
  DescribeTasksCommandOutput,
  ListTasksCommandInput,
  ListTasksCommandOutput,
  RegisterTaskDefinitionCommandInput,
  ListClustersCommandInput,
  ListClustersCommandOutput,
  RegisterTaskDefinitionCommandOutput,
  UpdateServiceCommandInput,
  UpdateServiceCommandOutput,
} from '@aws-sdk/client-ecs';
import {
  DescribeServicesCommand,
  DescribeTaskDefinitionCommand,
  DescribeTasksCommand,
  ECSClient,
  ECSServiceException,
  ListClustersCommand,
  ListTasksCommand,
  RegisterTaskDefinitionCommand,
  UpdateServiceCommand,
  waitUntilServicesStable,
} from '@aws-sdk/client-ecs';
import type {
  Listener,
  LoadBalancer,
  DescribeListenersCommandInput,
  DescribeListenersCommandOutput,
  DescribeLoadBalancersCommandInput,
  DescribeLoadBalancersCommandOutput,
  DescribeTagsCommandInput,
  DescribeTagsCommandOutput,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {
  DescribeListenersCommand,
  DescribeLoadBalancersCommand,
  DescribeTagsCommand,
  ElasticLoadBalancingV2Client,
  ElasticLoadBalancingV2ServiceException,
  paginateDescribeListeners,
  paginateDescribeLoadBalancers,
} from '@aws-sdk/client-elastic-load-balancing-v2';
import {
  CreatePolicyCommand,
  type CreatePolicyCommandInput,
  type CreatePolicyCommandOutput,
  GetPolicyCommand,
  type GetPolicyCommandInput,
  type GetPolicyCommandOutput,
  GetRoleCommand,
  type GetRoleCommandInput,
  type GetRoleCommandOutput,
  IAMClient,
  IAMServiceException,
} from '@aws-sdk/client-iam';
import {
  DescribeKeyCommand,
  type DescribeKeyCommandInput,
  type DescribeKeyCommandOutput,
  KMSClient,
  KMSServiceException,
  ListAliasesCommand,
  type ListAliasesCommandInput,
  type ListAliasesCommandOutput,
} from '@aws-sdk/client-kms';
import {
  GetFunctionConfigurationCommand,
  type GetFunctionConfigurationCommandInput,
  type GetFunctionConfigurationCommandOutput,
  InvokeCommand,
  type InvokeCommandInput,
  type InvokeCommandOutput,
  LambdaClient,
  LambdaServiceException,
  PublishVersionCommand,
  type PublishVersionCommandInput,
  type PublishVersionCommandOutput,
  UpdateAliasCommand,
  type UpdateAliasCommandInput,
  type UpdateAliasCommandOutput,
  UpdateFunctionCodeCommand,
  type UpdateFunctionCodeCommandInput,
  type UpdateFunctionCodeCommandOutput,
  UpdateFunctionConfigurationCommand,
  type UpdateFunctionConfigurationCommandInput,
  type UpdateFunctionConfigurationCommandOutput,
  waitUntilFunctionUpdatedV2,
} from '@aws-sdk/client-lambda';
import {
  GetHostedZoneCommand,
  type GetHostedZoneCommandInput,
  type GetHostedZoneCommandOutput,
  ListHostedZonesByNameCommand,
  type ListHostedZonesByNameCommandInput,
  type ListHostedZonesByNameCommandOutput,
  ListHostedZonesCommand,
  type ListHostedZonesCommandInput,
  type ListHostedZonesCommandOutput,
  Route53Client,
  Route53ServiceException,
} from '@aws-sdk/client-route-53';
import type {
  DeleteBucketCommandInput,
  DeleteBucketCommandOutput,
  DeleteObjectsCommandInput,
  DeleteObjectsCommandOutput,
  DeleteObjectTaggingCommandInput,
  DeleteObjectTaggingCommandOutput,
  GetObjectTaggingCommandInput,
  GetObjectTaggingCommandOutput,
  PutObjectTaggingCommandInput,
  PutObjectTaggingCommandOutput,
  CompleteMultipartUploadCommandOutput,
  GetBucketEncryptionCommandInput,
  GetBucketEncryptionCommandOutput,
  GetBucketLocationCommandInput,
  GetBucketLocationCommandOutput,
  GetObjectCommandInput,
  GetObjectCommandOutput,
  ListObjectsV2CommandInput,
  ListObjectsV2CommandOutput,
  ListObjectVersionsCommandInput,
  ListObjectVersionsCommandOutput,
  PutObjectCommandInput,
} from '@aws-sdk/client-s3';
import {
  DeleteBucketCommand,
  DeleteObjectsCommand,
  DeleteObjectTaggingCommand,
  GetBucketEncryptionCommand,
  GetBucketLocationCommand,
  GetObjectCommand,
  GetObjectTaggingCommand,
  ListObjectsV2Command,
  ListObjectVersionsCommand,
  PutObjectTaggingCommand,
  S3Client,
  S3ServiceException,
} from '@aws-sdk/client-s3';
import {
  GetSecretValueCommand,
  type GetSecretValueCommandInput,
  type GetSecretValueCommandOutput,
  SecretsManagerClient,
  SecretsManagerServiceException,
} from '@aws-sdk/client-secrets-manager';
import type {
  UpdateStateMachineCommandInput,
  UpdateStateMachineCommandOutput,
} from '@aws-sdk/client-sfn';
import {
  SFNClient,
  SFNServiceException,
  UpdateStateMachineCommand,
} from '@aws-sdk/client-sfn';
import {
  GetParameterCommand,
  type GetParameterCommandInput,
  type GetParameterCommandOutput,
  SSMClient,
  SSMServiceException,
} from '@aws-sdk/client-ssm';
import { GetCallerIdentityCommand, STSClient, STSServiceException } from '@aws-sdk/client-sts';
import { Upload } from '@aws-sdk/lib-storage';
import { getEndpointFromInstructions } from '@smithy/middleware-endpoint';
import type { WaiterResult } from '@smithy/util-waiter';
import { AccountAccessKeyCache } from './account-cache';
import type { RequestHandlerSettings } from './base-credentials';
import { cachedAsync } from './cached';
import { applyMiddleware } from './middleware';
import { cappedExponentialBackoff, sdkRetryStrategy, type SdkRetryStrategy } from './retry';
import type { ISdkLogger } from './sdk-logger';
import type { Account } from './sdk-provider';
import { traceMemberMethods } from './tracing';
import type { SdkRetrySettings } from './types';
import { defaultCliUserAgent } from './user-agent';
import { forceS3PathStyle } from '../../private/tools';
import { AuthenticationError, ToolkitError } from '../../toolkit/toolkit-error';
import { formatErrorMessage } from '../../util';
import type { IoHelper } from '../io/private';

export interface S3ClientOptions {
  /**
   * If APIs are used that require MD5 checksums.
   *
   * Some S3 APIs in SDKv2 have a bug that always requires them to use a MD5 checksum.
   * These APIs are not going to be supported in a FIPS environment.
   */
  needsMd5Checksums?: boolean;
}

/**
 * Additional SDK configuration options
 */
export interface SdkOptions {
  /**
   * Additional descriptive strings that indicate where the "AssumeRole" credentials are coming from
   *
   * Will be printed in an error message to help users diagnose auth problems.
   */
  readonly assumeRoleCredentialsSourceDescription?: string;
}

/**
 * A User-Agent token, sent as `aws-cdk/<key>#<value>`
 */
export interface UserAgentMetadata {
  /**
   * The name of the token, without the `aws-cdk/` prefix
   *
   * The prefix is always added.
   */
  readonly key: string;

  /**
   * The value of the token
   *
   * A `#` is replaced with `-`. Other characters that are not allowed in a User-Agent
   * are replaced with `-` by the AWS SDK.
   */
  readonly value: string;
}

/**
 * Characters allowed in a User-Agent token name, see `UA_NAME_ESCAPE_REGEX` in the AWS SDK
 *
 * This excludes `/`, so keys cannot carry their own prefix.
 */
const USER_AGENT_KEY_REGEX = /^[!$%&'*+\-.^_`|~\w]+$/;

// TODO: still some cleanup here. Make the pagination functions do all the work here instead of in individual packages.
// Also add async/await. Does that actually matter in this context? Find out and update accordingly.

// Also add notes to the PR about why you imported everything individually and used 'type' so reviewers don't have to ask.

export interface ConfigurationOptions {
  region: string;
  credentials: SDKv3CompatibleCredentialProvider;
  requestHandler: RequestHandlerSettings;
  retryStrategy: SdkRetryStrategy;
  customUserAgent: Array<[name: string, value?: string]>;
  logger?: ISdkLogger;
  s3DisableBodySigning?: boolean;
  computeChecksums?: boolean;
}

export interface IAppSyncClient {
  getSchemaCreationStatus(input: GetSchemaCreationStatusCommandInput): Promise<GetSchemaCreationStatusCommandOutput>;
  startSchemaCreation(input: StartSchemaCreationCommandInput): Promise<StartSchemaCreationCommandOutput>;
  updateApiKey(input: UpdateApiKeyCommandInput): Promise<UpdateApiKeyCommandOutput>;
  updateFunction(input: UpdateFunctionCommandInput): Promise<UpdateFunctionCommandOutput>;
  updateResolver(input: UpdateResolverCommandInput): Promise<UpdateResolverCommandOutput>;
  // Pagination functions
  listFunctions(input: ListFunctionsCommandInput): Promise<FunctionConfiguration[]>;
}

export interface IBedrockAgentCoreControlClient {
  getAgentRuntime(input: GetAgentRuntimeCommandInput): Promise<GetAgentRuntimeCommandOutput>;
  updateAgentRuntime(input: UpdateAgentRuntimeCommandInput): Promise<UpdateAgentRuntimeCommandOutput>;
}

export interface ICloudControlClient {
  listResources(input: ListResourcesCommandInput): Promise<ListResourcesCommandOutput>;
  getResource(input: GetResourceCommandInput): Promise<GetResourceCommandOutput>;
  updateResource(input: UpdateResourceCommandInput): Promise<UpdateResourceCommandOutput>;
}

export interface ICloudFormationClient {
  continueUpdateRollback(input: ContinueUpdateRollbackCommandInput): Promise<ContinueUpdateRollbackCommandOutput>;
  createChangeSet(input: CreateChangeSetCommandInput): Promise<CreateChangeSetCommandOutput>;
  createGeneratedTemplate(input: CreateGeneratedTemplateCommandInput): Promise<CreateGeneratedTemplateCommandOutput>;
  createStack(input: CreateStackCommandInput): Promise<CreateStackCommandOutput>;
  deleteChangeSet(input: DeleteChangeSetCommandInput): Promise<DeleteChangeSetCommandOutput>;
  deleteGeneratedTemplate(input: DeleteGeneratedTemplateCommandInput): Promise<DeleteGeneratedTemplateCommandOutput>;
  deleteStack(input: DeleteStackCommandInput): Promise<DeleteStackCommandOutput>;
  describeEvents(input: DescribeEventsCommandInput): Promise<DescribeEventsCommandOutput>;
  describeChangeSet(input: DescribeChangeSetCommandInput): Promise<DescribeChangeSetCommandOutput>;
  describeGeneratedTemplate(
    input: DescribeGeneratedTemplateCommandInput,
  ): Promise<DescribeGeneratedTemplateCommandOutput>;
  describeResourceScan(input: DescribeResourceScanCommandInput): Promise<DescribeResourceScanCommandOutput>;
  describeStackDriftDetectionStatus(input: DescribeStackDriftDetectionStatusCommandInput): Promise<DescribeStackDriftDetectionStatusCommandOutput>;
  describeStacks(input: DescribeStacksCommandInput): Promise<DescribeStacksCommandOutput>;
  describeStackResourceDrifts(input: DescribeStackResourceDriftsCommandInput): Promise<DescribeStackResourceDriftsCommandOutput>;
  describeStackResources(input: DescribeStackResourcesCommandInput): Promise<DescribeStackResourcesCommandOutput>;
  detectStackDrift(input: DetectStackDriftCommandInput): Promise<DetectStackDriftCommandOutput>;
  detectStackResourceDrift(input: DetectStackResourceDriftCommandInput): Promise<DetectStackResourceDriftCommandOutput>;
  describeType(input: DescribeTypeCommandInput): Promise<DescribeTypeCommandOutput>;
  executeChangeSet(input: ExecuteChangeSetCommandInput): Promise<ExecuteChangeSetCommandOutput>;
  getGeneratedTemplate(input: GetGeneratedTemplateCommandInput): Promise<GetGeneratedTemplateCommandOutput>;
  getTemplate(input: GetTemplateCommandInput): Promise<GetTemplateCommandOutput>;
  getTemplateSummary(input: GetTemplateSummaryCommandInput): Promise<GetTemplateSummaryCommandOutput>;
  listExports(input: ListExportsCommandInput): Promise<ListExportsCommandOutput>;
  listResourceScanRelatedResources(
    input: ListResourceScanRelatedResourcesCommandInput,
  ): Promise<ListResourceScanRelatedResourcesCommandOutput>;
  listResourceScanResources(
    input: ListResourceScanResourcesCommandInput,
  ): Promise<ListResourceScanResourcesCommandOutput>;
  listResourceScans(input?: ListResourceScansCommandInput): Promise<ListResourceScansCommandOutput>;
  listStacks(input: ListStacksCommandInput): Promise<ListStacksCommandOutput>;
  rollbackStack(input: RollbackStackCommandInput): Promise<RollbackStackCommandOutput>;
  startResourceScan(input: StartResourceScanCommandInput): Promise<StartResourceScanCommandOutput>;
  updateStack(input: UpdateStackCommandInput): Promise<UpdateStackCommandOutput>;
  updateTerminationProtection(
    input: UpdateTerminationProtectionCommandInput,
  ): Promise<UpdateTerminationProtectionCommandOutput>;
  // Pagination functions
  describeStackEvents(input: DescribeStackEventsCommandInput): Promise<DescribeStackEventsCommandOutput>;
  listStackResources(input: ListStackResourcesCommandInput): Promise<StackResourceSummary[]>;
  paginatedListStacks(input: ListStacksCommandInput): Promise<StackSummary[]>;
  paginatedDescribeStacks(input: DescribeStacksCommandInput): Promise<Stack[]>;
  paginatedListImports(input: ListImportsCommandInput): Promise<string[]>;
  paginatedDescribeEvents(input: DescribeEventsCommandInput): Promise<OperationEvent[]>;
  createStackRefactor(input: CreateStackRefactorCommandInput): Promise<CreateStackRefactorCommandOutput>;
  executeStackRefactor(input: ExecuteStackRefactorCommandInput): Promise<ExecuteStackRefactorCommandOutput>;
  waitUntilStackRefactorCreateComplete(input: DescribeStackRefactorCommandInput): Promise<WaiterResult>;
  waitUntilStackRefactorExecuteComplete(input: DescribeStackRefactorCommandInput): Promise<WaiterResult>;
  getHookResult(input: GetHookResultCommandInput): Promise<GetHookResultCommandOutput>;
  listChangeSets(input: ListChangeSetsCommandInput): Promise<ListChangeSetsCommandOutput>;
  listHookResults(input: ListHookResultsCommandInput): Promise<ListHookResultsCommandOutput>;
}

export interface ICloudWatchLogsClient {
  describeLogGroups(input: DescribeLogGroupsCommandInput): Promise<DescribeLogGroupsCommandOutput>;
  filterLogEvents(input: FilterLogEventsCommandInput): Promise<FilterLogEventsCommandOutput>;
}

export interface ICloudTrailClient {
  lookupEvents(input: LookupEventsCommandInput): Promise<LookupEventsCommandOutput>;
}

export interface ICodeBuildClient {
  updateProject(input: UpdateProjectCommandInput): Promise<UpdateProjectCommandOutput>;
}
export interface IEC2Client {
  describeAvailabilityZones(
    input: DescribeAvailabilityZonesCommandInput,
  ): Promise<DescribeAvailabilityZonesCommandOutput>;
  describeImages(input: DescribeImagesCommandInput): Promise<DescribeImagesCommandOutput>;
  describeInstances(input: DescribeInstancesCommandInput): Promise<DescribeInstancesCommandOutput>;
  describeRouteTables(input: DescribeRouteTablesCommandInput): Promise<DescribeRouteTablesCommandOutput>;
  describeSecurityGroups(input: DescribeSecurityGroupsCommandInput): Promise<DescribeSecurityGroupsCommandOutput>;
  describeSubnets(input: DescribeSubnetsCommandInput): Promise<DescribeSubnetsCommandOutput>;
  describeVpcEndpointServices(
    input: DescribeVpcEndpointServicesCommandInput,
  ): Promise<DescribeVpcEndpointServicesCommandOutput>;
  describeVpcs(input: DescribeVpcsCommandInput): Promise<DescribeVpcsCommandOutput>;
  describeVpnGateways(input: DescribeVpnGatewaysCommandInput): Promise<DescribeVpnGatewaysCommandOutput>;
}

export interface IECRClient {
  batchDeleteImage(input: BatchDeleteImageCommandInput): Promise<BatchDeleteImageCommandOutput>;
  batchGetImage(input: BatchGetImageCommandInput): Promise<BatchGetImageCommandOutput>;
  createRepository(input: CreateRepositoryCommandInput): Promise<CreateRepositoryCommandOutput>;
  deleteRepository(input: DeleteRepositoryCommandInput): Promise<DeleteRepositoryCommandOutput>;
  describeImages(input: ECRDescribeImagesCommandInput): Promise<ECRDescribeImagesCommandOutput>;
  describeRepositories(input: DescribeRepositoriesCommandInput): Promise<DescribeRepositoriesCommandOutput>;
  getAuthorizationToken(input: GetAuthorizationTokenCommandInput): Promise<GetAuthorizationTokenCommandOutput>;
  listImages(input: ListImagesCommandInput): Promise<ListImagesCommandOutput>;
  putImage(input: PutImageCommandInput): Promise<PutImageCommandOutput>;
  putImageScanningConfiguration(
    input: PutImageScanningConfigurationCommandInput,
  ): Promise<PutImageScanningConfigurationCommandOutput>;
}

export interface IECSClient {
  describeServices(input: DescribeServicesCommandInput): Promise<DescribeServicesCommandOutput>;
  describeTaskDefinition(input: DescribeTaskDefinitionCommandInput): Promise<DescribeTaskDefinitionCommandOutput>;
  describeTasks(input: DescribeTasksCommandInput): Promise<DescribeTasksCommandOutput>;
  listTasks(input: ListTasksCommandInput): Promise<ListTasksCommandOutput>;
  listClusters(input: ListClustersCommandInput): Promise<ListClustersCommandOutput>;
  registerTaskDefinition(input: RegisterTaskDefinitionCommandInput): Promise<RegisterTaskDefinitionCommandOutput>;
  updateService(input: UpdateServiceCommandInput): Promise<UpdateServiceCommandOutput>;
  // Waiters
  waitUntilServicesStable(input: DescribeServicesCommandInput, timeoutSeconds?: number): Promise<WaiterResult>;
}

export interface IElasticLoadBalancingV2Client {
  describeListeners(input: DescribeListenersCommandInput): Promise<DescribeListenersCommandOutput>;
  describeLoadBalancers(input: DescribeLoadBalancersCommandInput): Promise<DescribeLoadBalancersCommandOutput>;
  describeTags(input: DescribeTagsCommandInput): Promise<DescribeTagsCommandOutput>;
  // Pagination
  paginateDescribeListeners(input: DescribeListenersCommandInput): Promise<Listener[]>;
  paginateDescribeLoadBalancers(input: DescribeLoadBalancersCommandInput): Promise<LoadBalancer[]>;
}

export interface IIAMClient {
  createPolicy(input: CreatePolicyCommandInput): Promise<CreatePolicyCommandOutput>;
  getPolicy(input: GetPolicyCommandInput): Promise<GetPolicyCommandOutput>;
  getRole(input: GetRoleCommandInput): Promise<GetRoleCommandOutput>;
}

export interface IKMSClient {
  describeKey(input: DescribeKeyCommandInput): Promise<DescribeKeyCommandOutput>;
  listAliases(input: ListAliasesCommandInput): Promise<ListAliasesCommandOutput>;
}

export interface ILambdaClient {
  getFunctionConfiguration(input: GetFunctionConfigurationCommandInput): Promise<GetFunctionConfigurationCommandOutput>;
  invokeCommand(input: InvokeCommandInput): Promise<InvokeCommandOutput>;
  publishVersion(input: PublishVersionCommandInput): Promise<PublishVersionCommandOutput>;
  updateAlias(input: UpdateAliasCommandInput): Promise<UpdateAliasCommandOutput>;
  updateFunctionCode(input: UpdateFunctionCodeCommandInput): Promise<UpdateFunctionCodeCommandOutput>;
  updateFunctionConfiguration(
    input: UpdateFunctionConfigurationCommandInput,
  ): Promise<UpdateFunctionConfigurationCommandOutput>;
  // Waiters
  waitUntilFunctionUpdated(minDelaySeconds: number, maxDelaySeconds: number, input: UpdateFunctionConfigurationCommandInput): Promise<WaiterResult>;
}

export interface IRoute53Client {
  getHostedZone(input: GetHostedZoneCommandInput): Promise<GetHostedZoneCommandOutput>;
  listHostedZones(input: ListHostedZonesCommandInput): Promise<ListHostedZonesCommandOutput>;
  listHostedZonesByName(input: ListHostedZonesByNameCommandInput): Promise<ListHostedZonesByNameCommandOutput>;
}

export interface IS3Client {
  deleteBucket(input: DeleteBucketCommandInput): Promise<DeleteBucketCommandOutput>;
  deleteObjects(input: DeleteObjectsCommandInput): Promise<DeleteObjectsCommandOutput>;
  deleteObjectTagging(input: DeleteObjectTaggingCommandInput): Promise<DeleteObjectTaggingCommandOutput>;
  getBucketEncryption(input: GetBucketEncryptionCommandInput): Promise<GetBucketEncryptionCommandOutput>;
  getBucketLocation(input: GetBucketLocationCommandInput): Promise<GetBucketLocationCommandOutput>;
  getObject(input: GetObjectCommandInput): Promise<GetObjectCommandOutput>;
  getObjectTagging(input: GetObjectTaggingCommandInput): Promise<GetObjectTaggingCommandOutput>;
  listObjectsV2(input: ListObjectsV2CommandInput): Promise<ListObjectsV2CommandOutput>;
  listObjectVersions(input: ListObjectVersionsCommandInput): Promise<ListObjectVersionsCommandOutput>;
  putObjectTagging(input: PutObjectTaggingCommandInput): Promise<PutObjectTaggingCommandOutput>;
  upload(input: PutObjectCommandInput): Promise<CompleteMultipartUploadCommandOutput>;
}

export interface ISecretsManagerClient {
  getSecretValue(input: GetSecretValueCommandInput): Promise<GetSecretValueCommandOutput>;
}

export interface ISSMClient {
  getParameter(input: GetParameterCommandInput): Promise<GetParameterCommandOutput>;
}

export interface IStepFunctionsClient {
  updateStateMachine(input: UpdateStateMachineCommandInput): Promise<UpdateStateMachineCommandOutput>;
}

/**
 * Base functionality of SDK without credential fetching
 */
@traceMemberMethods
export class SDK {
  public readonly currentRegion: string;

  private readonly baseConfig: Omit<ConfigurationOptions, 'customUserAgent' | 'retryStrategy'>;

  /**
   * The legacy User-Agent string, sent as the first token
   */
  private customUserAgent: string;

  private readonly userAgentMetadata = new Map<string, string>();

  private readonly accountCache;

  /**
   * STS is used to check credential validity, don't do too many retries.
   */
  private readonly stsRetryStrategy: SdkRetryStrategy;

  /**
   * Whether we have proof that the credentials have not expired
   *
   * We need to do some manual plumbing around this because the JS SDKv2 treats `ExpiredToken`
   * as retriable and we have hefty retries on CFN calls making the CLI hang for a good 15 minutes
   * if the credentials have expired.
   */
  private _credentialsValidated = false;

  /**
   * A function to create debug messages
   */
  private readonly debug: (msg: string) => Promise<void>;

  constructor(
    private readonly credProvider: SDKv3CompatibleCredentialProvider,
    region: string,
    requestHandler: RequestHandlerSettings,
    ioHelper: IoHelper,
    private readonly retrySettings: SdkRetrySettings,
    logger?: ISdkLogger,
  ) {
    const debugFn = async (msg: string) => ioHelper.defaults.debug(msg);
    this.accountCache = new AccountAccessKeyCache(AccountAccessKeyCache.DEFAULT_PATH, debugFn);
    this.debug = debugFn;
    this.baseConfig = {
      region,
      credentials: credProvider,
      requestHandler,
      logger: logger ? makeSdkLoggerSafeByBindingThis(logger) : undefined,
    };
    this.stsRetryStrategy = sdkRetryStrategy(3, cappedExponentialBackoff(100, 15_000), retrySettings);
    this.customUserAgent = defaultCliUserAgent();
    this.currentRegion = region;
  }

  /**
   * The configuration to create SDK clients with
   *
   * Every access builds a new retry strategy, so each client gets its own retry quota and
   * adaptive rate limiter, as it would without an explicit strategy. STS clients are the
   * exception: they share `stsRetryStrategy`, which is fine because they all call STS.
   *
   * The legacy User-Agent string is passed through unchanged as the first token,
   * so it looks exactly like before. Metadata follows as separate tokens.
   */
  public get config(): ConfigurationOptions {
    return {
      ...this.baseConfig,
      retryStrategy: sdkRetryStrategy(7, cappedExponentialBackoff(300, 15_000), this.retrySettings),
      customUserAgent: [
        [this.customUserAgent],
        ...Array.from(this.userAgentMetadata, ([key, value]): [string, string] => [`aws-cdk/${key}`, value]),
      ],
    };
  }

  /**
   * Append data to the main `aws-cdk/<version>` User-Agent token
   *
   * The SDK escapes the separating spaces to dashes, so the appended data ends up
   * glued to the version, e.g. `aws-cdk/2.1100.0-cdk-hotswap/fallback`.
   * Existing callers keep using this so their data stays comparable with history.
   *
   * @deprecated pass `UserAgentMetadata` for new User-Agent data
   */
  public appendCustomUserAgent(userAgentData?: string): void;
  /**
   * Send `aws-cdk/<key>#<value>` as a separate User-Agent token
   *
   * The key must not include the `aws-cdk/` prefix, it is always added.
   * A `#` in the value is replaced with `-` so the token stays unambiguous.
   * Appending the same key again replaces its value.
   */
  public appendCustomUserAgent(metadata: UserAgentMetadata): void;
  public appendCustomUserAgent(data?: string | UserAgentMetadata): void {
    if (!data) {
      return;
    }

    if (typeof data === 'string') {
      this.customUserAgent = this.customUserAgent ? `${this.customUserAgent} ${data}` : data;
      return;
    }

    if (!USER_AGENT_KEY_REGEX.test(data.key)) {
      throw new ToolkitError(
        'InvalidUserAgentMetadataKey',
        `invalid User-Agent metadata key '${data.key}': use only letters, digits and !$%&'*+-.^_\`|~ (the 'aws-cdk/' prefix is added automatically)`,
      );
    }
    this.userAgentMetadata.set(data.key, data.value.replace(/#/g, '-'));
  }

  /**
   * Remove data previously added with `appendCustomUserAgent()`
   *
   * @deprecated pass `UserAgentMetadata` for new User-Agent data
   */
  public removeCustomUserAgent(userAgentData: string): void;
  /**
   * Remove the `aws-cdk/<key>` token previously added with `appendCustomUserAgent()`
   */
  public removeCustomUserAgent(metadata: UserAgentMetadata): void;
  public removeCustomUserAgent(data: string | UserAgentMetadata): void {
    if (typeof data === 'string') {
      this.customUserAgent = this.customUserAgent.replace(data, '');
      return;
    }

    this.userAgentMetadata.delete(data.key);
  }

  public appsync(): IAppSyncClient {
    const client = applyMiddleware(new AppSyncClient(this.config), AppSyncServiceException);
    return {
      getSchemaCreationStatus: (
        input: GetSchemaCreationStatusCommandInput,
      ): Promise<GetSchemaCreationStatusCommandOutput> => client.send(new GetSchemaCreationStatusCommand(input)),
      startSchemaCreation: (input: StartSchemaCreationCommandInput): Promise<StartSchemaCreationCommandOutput> =>
        client.send(new StartSchemaCreationCommand(input)),
      updateApiKey: (input: UpdateApiKeyCommandInput): Promise<UpdateApiKeyCommandOutput> =>
        client.send(new UpdateApiKeyCommand(input)),
      updateFunction: (input: UpdateFunctionCommandInput): Promise<UpdateFunctionCommandOutput> =>
        client.send(new UpdateFunctionCommand(input)),
      updateResolver: (input: UpdateResolverCommandInput): Promise<UpdateResolverCommandOutput> =>
        client.send(new UpdateResolverCommand(input)),

      // Pagination Functions
      listFunctions: async (input: ListFunctionsCommandInput): Promise<FunctionConfiguration[]> => {
        const functions = Array<FunctionConfiguration>();
        const paginator = paginateListFunctions({ client }, input);
        for await (const page of paginator) {
          functions.push(...(page.functions || []));
        }
        return functions;
      },
    };
  }

  public bedrockAgentCoreControl(): IBedrockAgentCoreControlClient {
    const client = applyMiddleware(new BedrockAgentCoreControlClient(this.config), BedrockAgentCoreControlServiceException);
    return {
      getAgentRuntime: (input: GetAgentRuntimeCommandInput): Promise<GetAgentRuntimeCommandOutput> =>
        client.send(new GetAgentRuntimeCommand(input)),
      updateAgentRuntime: (input: UpdateAgentRuntimeCommandInput): Promise<UpdateAgentRuntimeCommandOutput> =>
        client.send(new UpdateAgentRuntimeCommand(input)),
    };
  }

  public cloudControl(): ICloudControlClient {
    const client = applyMiddleware(new CloudControlClient(this.config), CloudControlServiceException);
    return {
      listResources: (input: ListResourcesCommandInput): Promise<ListResourcesCommandOutput> =>
        client.send(new ListResourcesCommand(input)),
      getResource: (input: GetResourceCommandInput): Promise<GetResourceCommandOutput> =>
        client.send(new GetResourceCommand(input)),
      updateResource: (input: UpdateResourceCommandInput): Promise<UpdateResourceCommandOutput> =>
        client.send(new UpdateResourceCommand(input)),
    };
  }

  public cloudFormation(): ICloudFormationClient {
    const client = applyMiddleware(new CloudFormationClient({
      ...this.config,
      retryStrategy: sdkRetryStrategy(7, cappedExponentialBackoff(1000, 15_000), this.retrySettings),
    }), CloudFormationServiceException);
    return {
      continueUpdateRollback: async (
        input: ContinueUpdateRollbackCommandInput,
      ): Promise<ContinueUpdateRollbackCommandOutput> => client.send(new ContinueUpdateRollbackCommand(input)),
      createChangeSet: (input: CreateChangeSetCommandInput): Promise<CreateChangeSetCommandOutput> =>
        client.send(new CreateChangeSetCommand(input)),
      createGeneratedTemplate: (
        input: CreateGeneratedTemplateCommandInput,
      ): Promise<CreateGeneratedTemplateCommandOutput> => client.send(new CreateGeneratedTemplateCommand(input)),
      createStack: (input: CreateStackCommandInput): Promise<CreateStackCommandOutput> =>
        client.send(new CreateStackCommand(input)),
      deleteChangeSet: (input: DeleteChangeSetCommandInput): Promise<DeleteChangeSetCommandOutput> =>
        client.send(new DeleteChangeSetCommand(input)),
      deleteGeneratedTemplate: (
        input: DeleteGeneratedTemplateCommandInput,
      ): Promise<DeleteGeneratedTemplateCommandOutput> => client.send(new DeleteGeneratedTemplateCommand(input)),
      deleteStack: (input: DeleteStackCommandInput): Promise<DeleteStackCommandOutput> =>
        client.send(new DeleteStackCommand(input)),
      detectStackDrift: (input: DetectStackDriftCommandInput): Promise<DetectStackDriftCommandOutput> =>
        client.send(new DetectStackDriftCommand(input)),
      detectStackResourceDrift: (input: DetectStackResourceDriftCommandInput): Promise<DetectStackResourceDriftCommandOutput> =>
        client.send(new DetectStackResourceDriftCommand(input)),
      describeEvents: (input: DescribeEventsCommandInput): Promise<DescribeEventsCommandOutput> =>
        client.send(new DescribeEventsCommand(input)),
      describeChangeSet: (input: DescribeChangeSetCommandInput): Promise<DescribeChangeSetCommandOutput> =>
        client.send(new DescribeChangeSetCommand(input)),
      describeGeneratedTemplate: (
        input: DescribeGeneratedTemplateCommandInput,
      ): Promise<DescribeGeneratedTemplateCommandOutput> => client.send(new DescribeGeneratedTemplateCommand(input)),
      describeResourceScan: (input: DescribeResourceScanCommandInput): Promise<DescribeResourceScanCommandOutput> =>
        client.send(new DescribeResourceScanCommand(input)),
      describeStackDriftDetectionStatus: (input: DescribeStackDriftDetectionStatusCommandInput):
      Promise<DescribeStackDriftDetectionStatusCommandOutput> => client.send(new DescribeStackDriftDetectionStatusCommand(input)),
      describeStackResourceDrifts: (input: DescribeStackResourceDriftsCommandInput): Promise<DescribeStackResourceDriftsCommandOutput> =>
        client.send(new DescribeStackResourceDriftsCommand(input)),
      describeStacks: (input: DescribeStacksCommandInput): Promise<DescribeStacksCommandOutput> =>
        client.send(new DescribeStacksCommand(input)),
      describeStackResources: (input: DescribeStackResourcesCommandInput): Promise<DescribeStackResourcesCommandOutput> =>
        client.send(new DescribeStackResourcesCommand(input)),
      describeType: (input: DescribeTypeCommandInput): Promise<DescribeTypeCommandOutput> =>
        client.send(new DescribeTypeCommand(input)),
      executeChangeSet: (input: ExecuteChangeSetCommandInput): Promise<ExecuteChangeSetCommandOutput> =>
        client.send(new ExecuteChangeSetCommand(input)),
      getGeneratedTemplate: (input: GetGeneratedTemplateCommandInput): Promise<GetGeneratedTemplateCommandOutput> =>
        client.send(new GetGeneratedTemplateCommand(input)),
      getTemplate: (input: GetTemplateCommandInput): Promise<GetTemplateCommandOutput> =>
        client.send(new GetTemplateCommand(input)),
      getTemplateSummary: (input: GetTemplateSummaryCommandInput): Promise<GetTemplateSummaryCommandOutput> =>
        client.send(new GetTemplateSummaryCommand(input)),
      listExports: (input: ListExportsCommandInput): Promise<ListExportsCommandOutput> =>
        client.send(new ListExportsCommand(input)),
      listResourceScanRelatedResources: (
        input: ListResourceScanRelatedResourcesCommandInput,
      ): Promise<ListResourceScanRelatedResourcesCommandOutput> =>
        client.send(new ListResourceScanRelatedResourcesCommand(input)),
      listResourceScanResources: (
        input: ListResourceScanResourcesCommandInput,
      ): Promise<ListResourceScanResourcesCommandOutput> => client.send(new ListResourceScanResourcesCommand(input)),
      listResourceScans: (input: ListResourceScansCommandInput): Promise<ListResourceScansCommandOutput> =>
        client.send(new ListResourceScansCommand(input)),
      listStacks: (input: ListStacksCommandInput): Promise<ListStacksCommandOutput> =>
        client.send(new ListStacksCommand(input)),
      rollbackStack: (input: RollbackStackCommandInput): Promise<RollbackStackCommandOutput> =>
        client.send(new RollbackStackCommand(input)),
      startResourceScan: (input: StartResourceScanCommandInput): Promise<StartResourceScanCommandOutput> =>
        client.send(new StartResourceScanCommand(input)),
      updateStack: (input: UpdateStackCommandInput): Promise<UpdateStackCommandOutput> =>
        client.send(new UpdateStackCommand(input)),
      updateTerminationProtection: (
        input: UpdateTerminationProtectionCommandInput,
      ): Promise<UpdateTerminationProtectionCommandOutput> =>
        client.send(new UpdateTerminationProtectionCommand(input)),
      describeStackEvents: (input: DescribeStackEventsCommandInput): Promise<DescribeStackEventsCommandOutput> => {
        return client.send(new DescribeStackEventsCommand(input));
      },
      listStackResources: async (input: ListStackResourcesCommandInput): Promise<StackResourceSummary[]> => {
        const stackResources = Array<StackResourceSummary>();
        const paginator = paginateListStackResources({ client }, input);
        for await (const page of paginator) {
          stackResources.push(...(page?.StackResourceSummaries || []));
        }
        return stackResources;
      },
      paginatedListStacks: async (input: ListStacksCommandInput): Promise<StackSummary[]> => {
        const stackResources = Array<StackSummary>();
        const paginator = paginateListStacks({ client }, input);
        for await (const page of paginator) {
          stackResources.push(...(page?.StackSummaries || []));
        }
        return stackResources;
      },
      paginatedDescribeStacks: async (input: DescribeStacksCommandInput): Promise<Stack[]> => {
        const stacks = Array<Stack>();
        const paginator = paginateDescribeStacks({ client }, input);
        for await (const page of paginator) {
          stacks.push(...(page?.Stacks || []));
        }
        return stacks;
      },
      paginatedListImports: async (input: ListImportsCommandInput): Promise<string[]> => {
        const imports = Array<string>();
        const paginator = paginateListImports({ client }, input);
        for await (const page of paginator) {
          imports.push(...(page?.Imports || []));
        }
        return imports;
      },
      paginatedDescribeEvents: async (input: DescribeEventsCommandInput): Promise<OperationEvent[]> => {
        const stackResources = Array<OperationEvent>();
        const paginator = paginateDescribeEvents({ client }, input);
        for await (const page of paginator) {
          stackResources.push(...(page.OperationEvents || []));
        }
        return stackResources;
      },
      createStackRefactor: (input: CreateStackRefactorCommandInput): Promise<CreateStackRefactorCommandOutput> => {
        return client.send(new CreateStackRefactorCommand(input));
      },
      executeStackRefactor: (input: ExecuteStackRefactorCommandInput): Promise<ExecuteStackRefactorCommandOutput> => {
        return client.send(new ExecuteStackRefactorCommand(input));
      },
      waitUntilStackRefactorCreateComplete: (input: DescribeStackRefactorCommandInput): Promise<WaiterResult> => {
        return waitUntilStackRefactorCreateComplete(
          {
            client,
            maxWaitTime: 600,
            minDelay: 6,
            maxDelay: 6,
          },
          input,
        );
      },
      waitUntilStackRefactorExecuteComplete: (input: DescribeStackRefactorCommandInput): Promise<WaiterResult> => {
        return waitUntilStackRefactorExecuteComplete(
          {
            client,
            maxWaitTime: 600,
            minDelay: 6,
            maxDelay: 6,
          },
          input,
        );
      },
      getHookResult: (input: GetHookResultCommandInput): Promise<GetHookResultCommandOutput> =>
        client.send(new GetHookResultCommand(input)),
      listChangeSets: (input) => client.send(new ListChangeSetsCommand(input)),
      listHookResults: (input: ListHookResultsCommandInput): Promise<ListHookResultsCommandOutput> =>
        client.send(new ListHookResultsCommand(input)),
    };
  }

  public cloudWatchLogs(): ICloudWatchLogsClient {
    const client = applyMiddleware(new CloudWatchLogsClient(this.config), CloudWatchLogsServiceException);
    return {
      describeLogGroups: (input: DescribeLogGroupsCommandInput): Promise<DescribeLogGroupsCommandOutput> =>
        client.send(new DescribeLogGroupsCommand(input)),
      filterLogEvents: (input: FilterLogEventsCommandInput): Promise<FilterLogEventsCommandOutput> =>
        client.send(new FilterLogEventsCommand(input)),
    };
  }

  public cloudTrail(): ICloudTrailClient {
    const client = applyMiddleware(new CloudTrailClient(this.config), CloudTrailServiceException);
    return {
      lookupEvents: (input: LookupEventsCommandInput): Promise<LookupEventsCommandOutput> =>
        client.send(new LookupEventsCommand(input)),
    };
  }

  public codeBuild(): ICodeBuildClient {
    const client = applyMiddleware(new CodeBuildClient(this.config), CodeBuildServiceException);
    return {
      updateProject: (input: UpdateProjectCommandInput): Promise<UpdateProjectCommandOutput> =>
        client.send(new UpdateProjectCommand(input)),
    };
  }

  public ec2(): IEC2Client {
    const client = applyMiddleware(new EC2Client(this.config), EC2ServiceException);
    return {
      describeAvailabilityZones: (
        input: DescribeAvailabilityZonesCommandInput,
      ): Promise<DescribeAvailabilityZonesCommandOutput> => client.send(new DescribeAvailabilityZonesCommand(input)),
      describeImages: (input: DescribeImagesCommandInput): Promise<DescribeImagesCommandOutput> =>
        client.send(new DescribeImagesCommand(input)),
      describeInstances: (input: DescribeInstancesCommandInput): Promise<DescribeInstancesCommandOutput> =>
        client.send(new DescribeInstancesCommand(input)),
      describeRouteTables: (input: DescribeRouteTablesCommandInput): Promise<DescribeRouteTablesCommandOutput> =>
        client.send(new DescribeRouteTablesCommand(input)),
      describeSecurityGroups: (
        input: DescribeSecurityGroupsCommandInput,
      ): Promise<DescribeSecurityGroupsCommandOutput> => client.send(new DescribeSecurityGroupsCommand(input)),
      describeSubnets: (input: DescribeSubnetsCommandInput): Promise<DescribeSubnetsCommandOutput> =>
        client.send(new DescribeSubnetsCommand(input)),
      describeVpcEndpointServices: (
        input: DescribeVpcEndpointServicesCommandInput,
      ): Promise<DescribeVpcEndpointServicesCommandOutput> =>
        client.send(new DescribeVpcEndpointServicesCommand(input)),
      describeVpcs: (input: DescribeVpcsCommandInput): Promise<DescribeVpcsCommandOutput> =>
        client.send(new DescribeVpcsCommand(input)),
      describeVpnGateways: (input: DescribeVpnGatewaysCommandInput): Promise<DescribeVpnGatewaysCommandOutput> =>
        client.send(new DescribeVpnGatewaysCommand(input)),
    };
  }

  public ecr(): IECRClient {
    const client = applyMiddleware(new ECRClient(this.config), ECRServiceException);
    return {
      batchDeleteImage: (input: BatchDeleteImageCommandInput): Promise<BatchDeleteImageCommandOutput> =>
        client.send(new BatchDeleteImageCommand(input)),
      batchGetImage: (input: BatchGetImageCommandInput): Promise<BatchGetImageCommandOutput> =>
        client.send(new BatchGetImageCommand(input)),
      createRepository: (input: CreateRepositoryCommandInput): Promise<CreateRepositoryCommandOutput> =>
        client.send(new CreateRepositoryCommand(input)),
      deleteRepository: (input: DeleteRepositoryCommandInput): Promise<DeleteRepositoryCommandOutput> =>
        client.send(new DeleteRepositoryCommand(input)),
      describeImages: (input: ECRDescribeImagesCommandInput): Promise<ECRDescribeImagesCommandOutput> =>
        client.send(new ECRDescribeImagesCommand(input)),
      describeRepositories: (input: DescribeRepositoriesCommandInput): Promise<DescribeRepositoriesCommandOutput> =>
        client.send(new DescribeRepositoriesCommand(input)),
      getAuthorizationToken: (input: GetAuthorizationTokenCommandInput): Promise<GetAuthorizationTokenCommandOutput> =>
        client.send(new GetAuthorizationTokenCommand(input)),
      listImages: (input: ListImagesCommandInput): Promise<ListImagesCommandOutput> =>
        client.send(new ListImagesCommand(input)),
      putImage: (input: PutImageCommandInput): Promise<PutImageCommandOutput> =>
        client.send(new PutImageCommand(input)),
      putImageScanningConfiguration: (
        input: PutImageScanningConfigurationCommandInput,
      ): Promise<PutImageScanningConfigurationCommandOutput> =>
        client.send(new PutImageScanningConfigurationCommand(input)),
    };
  }

  public ecs(): IECSClient {
    const client = applyMiddleware(new ECSClient(this.config), ECSServiceException);
    return {
      describeServices: (input: DescribeServicesCommandInput): Promise<DescribeServicesCommandOutput> =>
        client.send(new DescribeServicesCommand(input)),
      describeTaskDefinition: (input: DescribeTaskDefinitionCommandInput): Promise<DescribeTaskDefinitionCommandOutput> =>
        client.send(new DescribeTaskDefinitionCommand(input)),
      describeTasks: (input: DescribeTasksCommandInput): Promise<DescribeTasksCommandOutput> =>
        client.send(new DescribeTasksCommand(input)),
      listTasks: (input: ListTasksCommandInput): Promise<ListTasksCommandOutput> =>
        client.send(new ListTasksCommand(input)),
      listClusters: (input: ListClustersCommandInput): Promise<ListClustersCommandOutput> =>
        client.send(new ListClustersCommand(input)),
      registerTaskDefinition: (
        input: RegisterTaskDefinitionCommandInput,
      ): Promise<RegisterTaskDefinitionCommandOutput> => client.send(new RegisterTaskDefinitionCommand(input)),
      updateService: (input: UpdateServiceCommandInput): Promise<UpdateServiceCommandOutput> =>
        client.send(new UpdateServiceCommand(input)),
      // Waiters
      waitUntilServicesStable: (input: DescribeServicesCommandInput, timeoutSeconds?: number): Promise<WaiterResult> => {
        return waitUntilServicesStable(
          {
            client,
            maxWaitTime: timeoutSeconds ?? 600,
            minDelay: 6,
            maxDelay: 6,
          },
          input,
        );
      },
    };
  }

  public elbv2(): IElasticLoadBalancingV2Client {
    const client = applyMiddleware(new ElasticLoadBalancingV2Client(this.config), ElasticLoadBalancingV2ServiceException);
    return {
      describeListeners: (input: DescribeListenersCommandInput): Promise<DescribeListenersCommandOutput> =>
        client.send(new DescribeListenersCommand(input)),
      describeLoadBalancers: (input: DescribeLoadBalancersCommandInput): Promise<DescribeLoadBalancersCommandOutput> =>
        client.send(new DescribeLoadBalancersCommand(input)),
      describeTags: (input: DescribeTagsCommandInput): Promise<DescribeTagsCommandOutput> =>
        client.send(new DescribeTagsCommand(input)),
      // Pagination Functions
      paginateDescribeListeners: async (input: DescribeListenersCommandInput): Promise<Listener[]> => {
        const listeners = Array<Listener>();
        const paginator = paginateDescribeListeners({ client }, input);
        for await (const page of paginator) {
          listeners.push(...(page?.Listeners || []));
        }
        return listeners;
      },
      paginateDescribeLoadBalancers: async (input: DescribeLoadBalancersCommandInput): Promise<LoadBalancer[]> => {
        const loadBalancers = Array<LoadBalancer>();
        const paginator = paginateDescribeLoadBalancers({ client }, input);
        for await (const page of paginator) {
          loadBalancers.push(...(page?.LoadBalancers || []));
        }
        return loadBalancers;
      },
    };
  }

  public iam(): IIAMClient {
    const client = applyMiddleware(new IAMClient(this.config), IAMServiceException);
    return {
      createPolicy: (input: CreatePolicyCommandInput): Promise<CreatePolicyCommandOutput> =>
        client.send(new CreatePolicyCommand(input)),
      getPolicy: (input: GetPolicyCommandInput): Promise<GetPolicyCommandOutput> =>
        client.send(new GetPolicyCommand(input)),
      getRole: (input: GetRoleCommandInput): Promise<GetRoleCommandOutput> => client.send(new GetRoleCommand(input)),
    };
  }

  public kms(): IKMSClient {
    const client = applyMiddleware(new KMSClient(this.config), KMSServiceException);
    return {
      describeKey: (input: DescribeKeyCommandInput): Promise<DescribeKeyCommandOutput> =>
        client.send(new DescribeKeyCommand(input)),
      listAliases: (input: ListAliasesCommandInput): Promise<ListAliasesCommandOutput> =>
        client.send(new ListAliasesCommand(input)),
    };
  }

  public lambda(): ILambdaClient {
    const client = applyMiddleware(new LambdaClient(this.config), LambdaServiceException);
    return {
      getFunctionConfiguration: (input: GetFunctionConfigurationCommandInput): Promise<GetFunctionConfigurationCommandOutput> =>
        client.send(new GetFunctionConfigurationCommand(input)),
      invokeCommand: (input: InvokeCommandInput): Promise<InvokeCommandOutput> => client.send(new InvokeCommand(input)),
      publishVersion: (input: PublishVersionCommandInput): Promise<PublishVersionCommandOutput> =>
        client.send(new PublishVersionCommand(input)),
      updateAlias: (input: UpdateAliasCommandInput): Promise<UpdateAliasCommandOutput> =>
        client.send(new UpdateAliasCommand(input)),
      updateFunctionCode: (input: UpdateFunctionCodeCommandInput): Promise<UpdateFunctionCodeCommandOutput> =>
        client.send(new UpdateFunctionCodeCommand(input)),
      updateFunctionConfiguration: (
        input: UpdateFunctionConfigurationCommandInput,
      ): Promise<UpdateFunctionConfigurationCommandOutput> =>
        client.send(new UpdateFunctionConfigurationCommand(input)),
      // Waiters
      waitUntilFunctionUpdated: (
        minDelaySeconds: number,
        maxDelaySeconds: number,
        input: UpdateFunctionConfigurationCommandInput,
      ): Promise<WaiterResult> => {
        return waitUntilFunctionUpdatedV2(
          {
            client,
            maxDelay: maxDelaySeconds,
            minDelay: minDelaySeconds,
            maxWaitTime: maxDelaySeconds * 60,
          },
          input,
        );
      },
    };
  }

  public route53(): IRoute53Client {
    const client = applyMiddleware(new Route53Client(this.config), Route53ServiceException);
    return {
      getHostedZone: (input: GetHostedZoneCommandInput): Promise<GetHostedZoneCommandOutput> =>
        client.send(new GetHostedZoneCommand(input)),
      listHostedZones: (input: ListHostedZonesCommandInput): Promise<ListHostedZonesCommandOutput> =>
        client.send(new ListHostedZonesCommand(input)),
      listHostedZonesByName: (input: ListHostedZonesByNameCommandInput): Promise<ListHostedZonesByNameCommandOutput> =>
        client.send(new ListHostedZonesByNameCommand(input)),
    };
  }

  public s3(): IS3Client {
    const client = applyMiddleware(new S3Client({
      ...this.config,
      // Use path-style addressing for explicit opt-in or loopback endpoints.
      forcePathStyle: forceS3PathStyle(),
    }), S3ServiceException);
    return {
      deleteBucket: (input: DeleteBucketCommandInput): Promise<DeleteBucketCommandOutput> =>
        client.send(new DeleteBucketCommand(input)),
      deleteObjects: (input: DeleteObjectsCommandInput): Promise<DeleteObjectsCommandOutput> =>
        client.send(new DeleteObjectsCommand({
          ...input,
          ChecksumAlgorithm: 'SHA256',
        })),
      deleteObjectTagging: (input: DeleteObjectTaggingCommandInput): Promise<DeleteObjectTaggingCommandOutput> =>
        client.send(new DeleteObjectTaggingCommand(input)),
      getBucketEncryption: (input: GetBucketEncryptionCommandInput): Promise<GetBucketEncryptionCommandOutput> =>
        client.send(new GetBucketEncryptionCommand(input)),
      getBucketLocation: (input: GetBucketLocationCommandInput): Promise<GetBucketLocationCommandOutput> =>
        client.send(new GetBucketLocationCommand(input)),
      getObject: (input: GetObjectCommandInput): Promise<GetObjectCommandOutput> =>
        client.send(new GetObjectCommand(input)),
      getObjectTagging: (input: GetObjectTaggingCommandInput): Promise<GetObjectTaggingCommandOutput> =>
        client.send(new GetObjectTaggingCommand(input)),
      listObjectsV2: (input: ListObjectsV2CommandInput): Promise<ListObjectsV2CommandOutput> =>
        client.send(new ListObjectsV2Command(input)),
      listObjectVersions: (input: ListObjectVersionsCommandInput): Promise<ListObjectVersionsCommandOutput> =>
        client.send(new ListObjectVersionsCommand(input)),
      putObjectTagging: (input: PutObjectTaggingCommandInput): Promise<PutObjectTaggingCommandOutput> =>
        client.send(new PutObjectTaggingCommand({
          ...input,
          ChecksumAlgorithm: 'SHA256',
        })),
      upload: (input: PutObjectCommandInput): Promise<CompleteMultipartUploadCommandOutput> => {
        try {
          const upload = new Upload({
            client,
            params: { ...input, ChecksumAlgorithm: 'SHA256' },
          });

          return upload.done();
        } catch (e: any) {
          throw new AuthenticationError('S3UploadFailed', `Upload failed: ${formatErrorMessage(e)}`);
        }
      },
    };
  }

  public secretsManager(): ISecretsManagerClient {
    const client = applyMiddleware(new SecretsManagerClient(this.config), SecretsManagerServiceException);
    return {
      getSecretValue: (input: GetSecretValueCommandInput): Promise<GetSecretValueCommandOutput> =>
        client.send(new GetSecretValueCommand(input)),
    };
  }

  public ssm(): ISSMClient {
    const client = applyMiddleware(new SSMClient(this.config), SSMServiceException);
    return {
      getParameter: (input: GetParameterCommandInput): Promise<GetParameterCommandOutput> =>
        client.send(new GetParameterCommand(input)),
    };
  }

  public stepFunctions(): IStepFunctionsClient {
    const client = applyMiddleware(new SFNClient(this.config), SFNServiceException);
    return {
      updateStateMachine: (input: UpdateStateMachineCommandInput): Promise<UpdateStateMachineCommandOutput> =>
        client.send(new UpdateStateMachineCommand(input)),
    };
  }

  /**
   * The AWS SDK v3 requires a client config and a command in order to get an endpoint for
   * any given service.
   */
  public async getUrlSuffix(region: string): Promise<string> {
    const cfn = new CloudFormationClient({ region });
    const endpoint = await getEndpointFromInstructions({}, DescribeStackResourcesCommand, { ...cfn.config });
    return endpoint.url.hostname.split(`${region}.`).pop()!;
  }

  public async currentAccount(): Promise<Account> {
    return cachedAsync(this, CURRENT_ACCOUNT_KEY, async () => {
      const creds = await this.credProvider();
      return this.accountCache.fetch(creds.accessKeyId, async () => {
        // if we don't have one, resolve from STS and store in cache.
        await this.debug('Looking up default account ID from STS');
        const client = applyMiddleware(new STSClient({
          ...this.config,
          retryStrategy: this.stsRetryStrategy,
        }), STSServiceException);
        const command = new GetCallerIdentityCommand({});
        const result = await client.send(command);
        const accountId = result.Account;
        const partition = result.Arn!.split(':')[1];
        if (!accountId) {
          throw new AuthenticationError('NoAccountId', "STS didn't return an account ID");
        }
        await this.debug(`Default account ID: ${accountId}`);

        // Save another STS call later if this one already succeeded
        this._credentialsValidated = true;
        return { accountId, partition };
      });
    });
  }

  /**
   * Make sure the the current credentials are not expired
   */
  public async validateCredentials() {
    if (this._credentialsValidated) {
      return;
    }

    const client = applyMiddleware(new STSClient({ ...this.config, retryStrategy: this.stsRetryStrategy }), STSServiceException);
    await client.send(new GetCallerIdentityCommand({}));
    this._credentialsValidated = true;
  }
}

const CURRENT_ACCOUNT_KEY = Symbol('current_account_key');

/**
 * Make the SDK logger safe against raw function invocations
 *
 * The SDK expects the logger to be an object with a number of functions, but it
 * doesn't necessarily keep 'this' bound all the time; sometimes it will copy
 * functions off of the object and call them from a variable.
 *
 * By how JavaScript works, this drops the 'this' reference. Make sure 'this' is
 * bound at all times.
 *
 * @see https://github.com/aws/aws-sdk-js-v3/issues/7297
 */
function makeSdkLoggerSafeByBindingThis(logger: ISdkLogger): ISdkLogger {
  return {
    debug: logger.debug.bind(logger),
    info: logger.info.bind(logger),
    warn: logger.warn.bind(logger),
    error: logger.error.bind(logger),
  };
}
