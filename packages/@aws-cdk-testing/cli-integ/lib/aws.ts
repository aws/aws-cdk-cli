import * as fs from 'fs';
import * as https from 'https';
import {
  CloudFormationClient,
  DeleteStackCommand,
  DescribeStacksCommand,
  UpdateTerminationProtectionCommand,
  GetTemplateCommand,
  type Stack,
} from '@aws-sdk/client-cloudformation';
import { CloudWatchClient, DeleteAlarmsCommand, DescribeAlarmsCommand, PutMetricAlarmCommand } from '@aws-sdk/client-cloudwatch';
import { DynamoDB } from '@aws-sdk/client-dynamodb';
import { BatchDeleteImageCommand, DeleteRepositoryCommand, ECRClient, ListImagesCommand } from '@aws-sdk/client-ecr';
import { ECRPUBLICClient } from '@aws-sdk/client-ecr-public';
import { ECSClient } from '@aws-sdk/client-ecs';
import { CreateRoleCommand, DeleteRoleCommand, DeleteRolePolicyCommand, IAMClient, ListRolePoliciesCommand, PutRolePolicyCommand } from '@aws-sdk/client-iam';
import { LambdaClient } from '@aws-sdk/client-lambda';
import {
  S3Client,
  DeleteObjectsCommand,
  ListObjectVersionsCommand,
  type ObjectIdentifier,
  DeleteBucketCommand,
} from '@aws-sdk/client-s3';
import { SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { CreateTopicCommand, DeleteTopicCommand, SNSClient } from '@aws-sdk/client-sns';
import { DeleteParameterCommand, PutParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { SSOClient } from '@aws-sdk/client-sso';
import { AssumeRoleCommand, STSClient, GetCallerIdentityCommand } from '@aws-sdk/client-sts';
import { fromIni, fromNodeProviderChain } from '@aws-sdk/credential-providers';
import type { AwsCredentialIdentity, AwsCredentialIdentityProvider, NodeHttpHandlerOptions } from '@smithy/types';
import { ConfiguredRetryStrategy } from '@smithy/util-retry';
import * as yaml from 'yaml';

interface ClientConfig {
  readonly credentials: AwsCredentialIdentityProvider | AwsCredentialIdentity;
  readonly region: string;
  readonly retryStrategy: ConfiguredRetryStrategy;
  readonly requestHandler?: NodeHttpHandlerOptions;
  readonly endpoint?: string;
}

/**
 * A non-default endpoint that serves every AWS service, like a local emulator
 */
export interface AwsEndpoint {
  /**
   * The URL of the endpoint, e.g. `https://127.0.0.1:9297`
   */
  readonly url: string;

  /**
   * Path to the CA certificate that signed the endpoint's TLS certificate
   */
  readonly caBundlePath: string;
}

export const CREDENTIAL_ENV_VARS = [
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
  'AWS_SESSION_TOKEN',
];

export class AwsClients {
  public static async forIdentity(
    randomString: string,
    region: string,
    testTags: Record<string, string>,
    identity: AwsCredentialIdentity,
    output: NodeJS.WritableStream,
    endpoint?: AwsEndpoint,
  ) {
    return new AwsClients(randomString, region, output, testTags, identity, endpoint);
  }

  public static async forRegion(randomString: string, region: string, testTags: Record<string, string>, output: NodeJS.WritableStream) {
    return new AwsClients(randomString, region, output, testTags, undefined);
  }

  private readonly config: ClientConfig;

  /**
   * Order-sensitive map keyed by JSON representation for speedy duplicate checks.
   */
  private readonly resourcesToCleanup: Record<string, CleanupResource> = {};

  public readonly cloudFormation: CloudFormationClient;
  public readonly cloudWatch: CloudWatchClient;
  public readonly s3: S3Client;
  public readonly ecr: ECRClient;
  public readonly ecrPublic: ECRPUBLICClient;
  public readonly ecs: ECSClient;
  public readonly sso: SSOClient;
  public readonly ssm: SSMClient;
  public readonly sns: SNSClient;
  public readonly iam: IAMClient;
  public readonly lambda: LambdaClient;
  public readonly sts: STSClient;
  public readonly secretsManager: SecretsManagerClient;
  public readonly dynamoDb: DynamoDB;

  private constructor(
    /** A random string to use for temporary resources, like roles (should preferably match unique test-specific randomString) */
    private readonly randomString: string,
    public readonly region: string,
    private readonly output: NodeJS.WritableStream,
    public readonly testTags: Record<string, string>,
    public readonly identity?: AwsCredentialIdentity,
    public readonly endpoint?: AwsEndpoint) {
    this.config = {
      credentials: this.identity ?? chainableCredentials(this.region),
      region: this.region,
      retryStrategy: new ConfiguredRetryStrategy(9, (attempt: number) => attempt ** 500),
      ...(this.endpoint ? {
        endpoint: this.endpoint.url,
        requestHandler: { httpsAgent: new https.Agent({ ca: fs.readFileSync(this.endpoint.caBundlePath) }) },
      } : {}),
    };

    this.cloudFormation = new CloudFormationClient(this.config);
    this.cloudWatch = new CloudWatchClient(this.config);
    this.s3 = new S3Client(this.config);
    this.ecr = new ECRClient(this.config);
    // Not on the custom endpoint: this client only issues tokens for `docker login public.ecr.aws`,
    // which always goes to the real registry, so the token has to come from real AWS too.
    this.ecrPublic = new ECRPUBLICClient({
      credentials: this.config.credentials,
      retryStrategy: this.config.retryStrategy,
      region: 'us-east-1', // public gallery is only available in us-east-1
    });
    this.ecs = new ECSClient(this.config);
    this.sso = new SSOClient(this.config);
    this.ssm = new SSMClient(this.config);
    this.sns = new SNSClient(this.config);
    this.iam = new IAMClient(this.config);
    this.lambda = new LambdaClient(this.config);
    this.sts = new STSClient(this.config);
    this.secretsManager = new SecretsManagerClient(this.config);
    this.dynamoDb = new DynamoDB(this.config);
  }

  /**
   * Append this to the list of resources to potentially delete at the end of the test
   *
   * You can safely queue the same resource multiple times, it will only be deleted once.
   *
   * You can safely queue resources that are managed by CloudFormation; we will let CloudFormation
   * manage the deletion of those resources.
   */
  public queueResourceCleanup(...resources: CleanupResource[]) {
    for (const resource of resources) {
      this.resourcesToCleanup[JSON.stringify(resource)] = resource;
    }
  }

  /**
   * Remove the given resource(s) from the resources that will be deleted.
   */
  public unqueueResourceCleanup(...resources: CleanupResource[]) {
    for (const resource of resources) {
      delete this.resourcesToCleanup[JSON.stringify(resource)];
    }
  }

  public async dispose() {
    try {
      await this.cleanupResources();
    } catch (e: any) {
      this.output.write(`⚠️ Error during cleanup: ${e.message}\n`);
    }
  }

  public async account(): Promise<string> {
    // Reduce # of retries, we use this as a circuit breaker for detecting no-config
    const stsClient = new STSClient({
      credentials: this.config.credentials,
      region: this.config.region,
      endpoint: this.config.endpoint,
      requestHandler: this.config.requestHandler,
      maxAttempts: 2,
    });

    return (await stsClient.send(new GetCallerIdentityCommand({}))).Account!;
  }

  /**
   * If the clients already has an established identity (via atmosphere for example),
   * return an environment variable map activating it.
   *
   * Otherwise, returns undefined.
   */
  public identityEnv(): Record<string, string> | undefined {
    return this.identity ? {
      AWS_ACCESS_KEY_ID: this.identity.accessKeyId,
      AWS_SECRET_ACCESS_KEY: this.identity.secretAccessKey,
      AWS_SESSION_TOKEN: this.identity.sessionToken!,

      // unset any previously used profile because the SDK will prefer
      // this over static env credentials. this is relevant for tests running on CodeBuild
      // because we use a profile as our main credentials source.
      AWS_PROFILE: '',
    } : undefined;
  }

  /**
   * If the clients use a non-default endpoint, return an environment variable map
   * that points subprocesses at it.
   *
   * Otherwise, returns undefined.
   */
  public endpointEnv(): Record<string, string> | undefined {
    return this.endpoint ? {
      AWS_ENDPOINT_URL: this.endpoint.url,
      AWS_CA_BUNDLE: this.endpoint.caBundlePath,
    } : undefined;
  }

  /**
   * Resolve the current identity or identity provider to credentials
   */
  public async credentials() {
    const x = this.config.credentials;
    if (isAwsCredentialIdentity(x)) {
      return x;
    }
    return x();
  }

  public async deleteStacks(...stackNames: string[]) {
    if (stackNames.length === 0) {
      return;
    }

    // We purposely do all stacks serially, because they've been ordered
    // to do the bootstrap stack last.
    for (const stackName of stackNames) {
      await this.cloudFormation.send(
        new UpdateTerminationProtectionCommand({
          EnableTerminationProtection: false,
          StackName: stackName,
        }),
      );
      await this.cloudFormation.send(
        new DeleteStackCommand({
          StackName: stackName,
        }),
      );

      await retry(this.output, `Deleting ${stackName}`, retry.forSeconds(600), async () => {
        const status = await this.stackStatus(stackName);
        if (status !== undefined && status.endsWith('_FAILED')) {
          throw retry.abort(new Error(`'${stackName}' is in state '${status}'`));
        }
        if (status !== undefined) {
          throw new Error(`Delete of '${stackName}' not complete yet, status: '${status}'`);
        }
      });
    }
  }

  public async stackTemplate(stackName: string): Promise<any | undefined> {
    try {
      const response = await this.cloudFormation.send(new GetTemplateCommand({
        StackName: stackName,
      }));
      return response.TemplateBody ? yaml.parse(response.TemplateBody, { schema: 'core' }) : undefined;
    } catch (e: any) {
      if (isStackMissingError(e)) {
        return undefined;
      }
      throw e;
    }
  }

  public async stackStatus(stackName: string): Promise<string | undefined> {
    try {
      return (
        await this.cloudFormation.send(
          new DescribeStacksCommand({
            StackName: stackName,
          }),
        )
      ).Stacks?.[0].StackStatus;
    } catch (e: any) {
      if (isStackMissingError(e)) {
        return undefined;
      }
      throw e;
    }
  }

  public async emptyBucket(bucketName: string, options?: { bypassGovernance?: boolean }) {
    try {
      const objects = await this.s3.send(
        new ListObjectVersionsCommand({
          Bucket: bucketName,
        }),
      );

      const deletes = [...(objects.Versions || []), ...(objects.DeleteMarkers || [])].reduce((acc, obj) => {
        if (typeof obj.VersionId !== 'undefined' && typeof obj.Key !== 'undefined') {
          acc.push({ Key: obj.Key, VersionId: obj.VersionId });
        } else if (typeof obj.Key !== 'undefined') {
          acc.push({ Key: obj.Key });
        }
        return acc;
      }, [] as ObjectIdentifier[]);

      if (deletes.length === 0) {
        return;
      }

      return await this.s3.send(
        new DeleteObjectsCommand({
          Bucket: bucketName,
          Delete: {
            Objects: deletes,
            Quiet: false,
          },
          BypassGovernanceRetention: options?.bypassGovernance ? true : undefined,
        }),
      );
    } catch (e: any) {
      if (isBucketMissingError(e)) {
        return;
      }
      throw e;
    }
  }

  public async deleteImageRepository(repositoryName: string) {
    await this.ecr.send(
      new DeleteRepositoryCommand({
        repositoryName: repositoryName,
        force: true,
      }),
    );
  }

  public async emptyImageRepository(repositoryName: string) {
    try {
      // Test repositories hold a handful of images, so one page is enough.
      const { imageIds = [] } = await this.ecr.send(new ListImagesCommand({ repositoryName }));
      if (imageIds.length === 0) {
        return;
      }
      // Warn instead of throwing, so the rest of the cleanup queue still runs.
      const { failures = [] } = await this.ecr.send(new BatchDeleteImageCommand({ repositoryName, imageIds }));
      if (failures.length > 0) {
        this.output.write(`⚠ Failed to delete ${failures.length} image(s) from ${repositoryName}: ${JSON.stringify(failures)}\n`);
      }
    } catch (e: any) {
      if (e.name === 'RepositoryNotFoundException') {
        return;
      }
      throw e;
    }
  }

  public async deleteBucket(bucketName: string) {
    try {
      await this.emptyBucket(bucketName);

      await this.s3.send(
        new DeleteBucketCommand({
          Bucket: bucketName,
        }),
      );
    } catch (e: any) {
      if (isBucketMissingError(e)) {
        return;
      }
      throw e;
    }
  }

  public async temporaryTopic(topicName: string) {
    const response = await this.sns.send(new CreateTopicCommand({
      Name: topicName,
      Tags: this.apiTags(),
    }));
    this.queueResourceCleanup({ type: 'topic', topicArn: response.TopicArn! });

    return response.TopicArn!;
  }

  public async deleteTopic(topicArn: string) {
    try {
      await this.sns.send(
        new DeleteTopicCommand({
          TopicArn: topicArn,
        }),
      );
    } catch (e: any) {
      if (e.name === 'NotFound') {
        return;
      }
      throw e;
    }
  }

  /**
   * Create a CloudWatch metric alarm that will be cleaned up when the AwsClients object is cleaned up.
   *
   * The alarm references a custom metric that is never published, so it stays in INSUFFICIENT_DATA
   * and never enters ALARM state. It exists only so a deploy can reference it as a rollback trigger.
   *
   * Returns the ARN of the created alarm.
   */
  public async temporaryAlarm(alarmName: string) {
    await this.cloudWatch.send(new PutMetricAlarmCommand({
      AlarmName: alarmName,
      ComparisonOperator: 'GreaterThanThreshold',
      EvaluationPeriods: 1,
      MetricName: 'Errors',
      Namespace: 'CDK/IntegTest',
      Period: 60,
      Statistic: 'Sum',
      Threshold: 1,
      Tags: this.apiTags(),
    }));
    this.queueResourceCleanup({ type: 'cloudwatch-alarm', alarmName });

    // Read the ARN back rather than constructing it, so the partition (aws, aws-us-gov, aws-cn) is correct.
    const described = await this.cloudWatch.send(new DescribeAlarmsCommand({
      AlarmNames: [alarmName],
      AlarmTypes: ['MetricAlarm'],
    }));
    const alarmArn = described.MetricAlarms?.[0]?.AlarmArn;
    if (!alarmArn) {
      throw new Error(`DescribeAlarms did not return an ARN for alarm ${alarmName}`);
    }
    return alarmArn;
  }

  public async deleteAlarm(alarmName: string) {
    await this.cloudWatch.send(new DeleteAlarmsCommand({
      AlarmNames: [alarmName],
    }));
  }

  public async temporarySsmParameter(parameterName: string, parameterValue: string, op: 'create' | 'update') {
    await this.ssm.send(new PutParameterCommand({
      Name: parameterName,
      Value: parameterValue,
      Type: 'String',
      ...op === 'create' ? { Tags: this.apiTags() } : undefined,
      ...op === 'update' ? { Overwrite: true } : undefined,
    }));
    this.queueResourceCleanup({ type: 'ssm-parameter', parameterName });
  }

  public async deleteSsmParameter(parameterName: string) {
    try {
      await this.ssm.send(
        new DeleteParameterCommand({
          Name: parameterName,
        }),
      );
    } catch (e: any) {
      if (e.name === 'ParameterNotFound') {
        return;
      }
      throw e;
    }
  }

  /**
   * Create a role that will be cleaned up when the AwsClients object is cleaned up
   */
  public async temporaryRole(namePrefix: string, assumeRolePolicyStatements: any[], policyStatements: any[]) {
    const response = await this.iam.send(new CreateRoleCommand({
      RoleName: `${namePrefix}-${this.randomString}`,
      AssumeRolePolicyDocument: JSON.stringify({
        Version: '2012-10-17',
        Statement: assumeRolePolicyStatements,
      }, undefined, 2),
      Tags: [
        {
          Key: 'deleteme',
          Value: 'true',
        },
        ...this.apiTags(),
      ],
    }));
    await this.iam.send(new PutRolePolicyCommand({
      RoleName: `${namePrefix}-${this.randomString}`,
      PolicyName: 'DefaultPolicy',
      PolicyDocument: JSON.stringify({
        Version: '2012-10-17',
        Statement: policyStatements,
      }, undefined, 2),
    }));

    this.queueResourceCleanup({ type: 'role', roleName: response.Role!.RoleName! });

    return response.Role?.Arn ?? '*CreateRole did not return an ARN*';
  }

  public async waitForAssumeRole(roleArn: string) {
    await retryOnMatchingErrors(
      () => this.sts.send(new AssumeRoleCommand({
        RoleArn: roleArn,
        RoleSessionName: 'test-existence',
      })),
      ['AccessDenied'],
      retry.forSeconds(60),
    );
  }

  public async deleteRole(name: string) {
    const policiesResponse = await this.iam.send(new ListRolePoliciesCommand({
      RoleName: name,
    }));

    for (const policyName of policiesResponse.PolicyNames ?? []) {
      await this.iam.send(new DeleteRolePolicyCommand({
        RoleName: name,
        PolicyName: policyName,
      }));
    }

    await this.iam.send(new DeleteRoleCommand({
      RoleName: name,
    }));
  }

  public apiTags() {
    return Object.entries(this.testTags).map(([key, value]) => ({ Key: key, Value: value }));
  }

  public async cleanupResources() {
    for (const [key, resource] of Object.entries(this.resourcesToCleanup)) {
      switch (resource.type) {
        case 'bucket':
          await this.deleteBucket(resource.bucketName);
          break;

        case 'bucket-contents':
          await this.emptyBucket(resource.bucketName);
          break;

        case 'ecr-repository':
          await this.deleteImageRepository(resource.repositoryName);
          break;
        case 'ecr-repository-contents':
          await this.emptyImageRepository(resource.repositoryName);
          break;

        case 'role':
          await this.deleteRole(resource.roleName);
          break;

        case 'topic':
          await this.deleteTopic(resource.topicArn);
          break;

        case 'cloudwatch-alarm':
          await this.deleteAlarm(resource.alarmName);
          break;

        case 'ssm-parameter':
          await this.deleteSsmParameter(resource.parameterName);
          break;

        default:
          assertNever(resource);
      }

      delete this.resourcesToCleanup[key];
    }
  }
}

export function isStackMissingError(e: Error) {
  return e.message.indexOf('does not exist') > -1;
}

export function isBucketMissingError(e: Error) {
  return e.message.indexOf('does not exist') > -1;
}

/**
 * Retry an async operation until a deadline is hit.
 *
 * Use `retry.forSeconds()` to construct a deadline relative to right now.
 *
 * Exceptions will cause the operation to retry. Use `retry.abort` to annotate an exception
 * to stop the retry and end in a failure.
 */
export async function retry<A>(
  output: NodeJS.WritableStream,
  operation: string,
  deadline: Date,
  block: () => Promise<A>,
): Promise<A> {
  let i = 0;
  output.write(`💈 ${operation}\n`);
  while (true) {
    try {
      i++;
      const ret = await block();
      output.write(`💈 ${operation}: succeeded after ${i} attempts\n`);
      return ret;
    } catch (e: any) {
      if (e.abort || Date.now() > deadline.getTime()) {
        throw new Error(`${operation}: did not succeed after ${i} attempts: ${e}`);
      }
      output.write(`⏳ ${operation} (${e.message})\n`);
      await sleep(5000);
    }
  }
}

/**
 * Make a deadline for the `retry` function relative to the current time.
 */
retry.forSeconds = (seconds: number): Date => {
  return new Date(Date.now() + seconds * 1000);
};

/**
 * Annotate an error to stop the retrying
 */
retry.abort = (e: Error): Error => {
  (e as any).abort = true;
  return e;
};

export function outputFromStack(key: string, stack: Stack): string | undefined {
  return (stack.Outputs ?? []).find((o) => o.OutputKey === key)?.OutputValue;
}

export async function sleep(ms: number) {
  return new Promise((ok) => setTimeout(ok, ms));
}

/**
 * Retry an async operation with error filtering until a deadline is hit.
 *
 * Use `retry.forSeconds()` to construct a deadline relative to right now.
 *
 * Only retries on errors with matching names in errorNames array.
 */
export async function retryOnMatchingErrors<T>(
  operation: () => Promise<T>,
  errorNames: string[],
  deadline: Date,
  interval: number = 5000,
): Promise<T> {
  let i = 0;
  while (true) {
    try {
      i++;
      return await operation();
    } catch (e: any) {
      if (Date.now() > deadline.getTime()) {
        throw new Error(`Operation did not succeed after ${i} attempts: ${e}`);
      }
      if (!errorNames.includes(e.name)) {
        throw e;
      }
      await sleep(interval);
    }
  }
}

function chainableCredentials(region: string): AwsCredentialIdentityProvider {
  if ((process.env.CODEBUILD_BUILD_ARN || process.env.GITHUB_RUN_ID) && process.env.AWS_PROFILE) {
    // in codebuild we must assume the role that the cdk uses
    // otherwise credentials will just be picked up by the normal sdk
    // heuristics and expire after an hour.
    return fromIni({
      clientConfig: { region },
    });
  }

  // Otherwise just get what's default
  return fromNodeProviderChain({ clientConfig: { region } });
}

function isAwsCredentialIdentity(x: any): x is AwsCredentialIdentity {
  return Boolean(x && typeof x === 'object' && x.accessKeyId);
}

export type CleanupResource =
  | { type: 'bucket'; bucketName: string }
  | { type: 'bucket-contents'; bucketName: string }
  | { type: 'ecr-repository'; repositoryName: string }
  | { type: 'ecr-repository-contents'; repositoryName: string }
  | { type: 'role'; roleName: string }
  | { type: 'topic'; topicArn: string }
  | { type: 'cloudwatch-alarm'; alarmName: string }
  | { type: 'ssm-parameter'; parameterName: string }
  ;

function assertNever(x: never): never {
  throw new Error(`Unexpected value: ${x}`);
}
