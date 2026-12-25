import { DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { DescribeRepositoriesCommand, ListImagesCommand } from '@aws-sdk/client-ecr';
import { HeadBucketCommand, ListObjectVersionsCommand, PutObjectCommand } from '@aws-sdk/client-s3';
import { integTest, outputFromStack, withoutBootstrap } from '../../../lib';

integTest('bootstrap --destroy removes the bootstrap stack and its assets', withoutBootstrap(async (fixture) => {
  const bootstrapStackName = fixture.bootstrapStackName;
  const account = await fixture.aws.account();
  const destroyArgs = [
    'bootstrap', '--destroy', `aws://${account}/${fixture.aws.region}`,
    '--toolkit-stack-name', bootstrapStackName, '--qualifier', fixture.qualifier,
    // Ignored with --destroy: as a CloudFormation service role, it would fail the stack delete
    '--role-arn', `arn:aws:iam::${account}:role/does-not-exist`,
  ];
  const appOptions = [
    '--toolkit-stack-name', bootstrapStackName,
    '--context', `@aws-cdk/core:bootstrapQualifier=${fixture.qualifier}`,
    '--context', '@aws-cdk/core:newStyleStackSynthesis=1',
  ];

  await fixture.cdkBootstrapModern({
    toolkitStackName: bootstrapStackName,
    cfnExecutionPolicy: 'arn:aws:iam::aws:policy/AdministratorAccess',
  });
  const bootstrapStack = (await fixture.aws.cloudFormation.send(new DescribeStacksCommand({ StackName: bootstrapStackName }))).Stacks![0];
  const bucketName = outputFromStack('BucketName', bootstrapStack)!;
  const repositoryName = outputFromStack('ImageRepositoryName', bootstrapStack)!;
  // The stack retains its bucket, so the bucket needs its own cleanup
  fixture.aws.queueResourceCleanup({ type: 'bucket', bucketName });

  // Publishes the template and a container image through this bootstrap; two versions of one key on top
  await fixture.cdkDeploy('docker', { options: appOptions });
  await fixture.aws.s3.send(new PutObjectCommand({ Bucket: bucketName, Key: 'asset.txt', Body: 'v1' }));
  await fixture.aws.s3.send(new PutObjectCommand({ Bucket: bucketName, Key: 'asset.txt', Body: 'v2' }));

  const declined = await fixture.cdk(destroyArgs, {
    allowErrExit: true,
    interact: [{ prompt: /Are you sure you want to proceed\? \(y\/N\):/, input: 'n' }],
    modEnv: { FORCE_COLOR: '0' },
  });
  expect(declined).toContain(`  - ${fixture.fullStackName('docker')}`);
  expect(declined).toContain('Bootstrap destroy cancelled');
  expect(await fixture.aws.stackStatus(bootstrapStackName)).toBeDefined();
  const versions = await fixture.aws.s3.send(new ListObjectVersionsCommand({ Bucket: bucketName, Prefix: 'asset.txt' }));
  expect(versions.Versions).toHaveLength(2);
  const images = await fixture.aws.ecr.send(new ListImagesCommand({ repositoryName }));
  expect(images.imageIds?.length).toBeGreaterThan(0);

  // The app stack needs the bootstrap roles to be destroyed, so it goes first
  await fixture.cdkDestroy('docker', { options: appOptions });
  await fixture.cdk([...destroyArgs, '--yes']);

  await expect(fixture.aws.s3.send(new HeadBucketCommand({ Bucket: bucketName }))).rejects.toMatchObject({ name: 'NotFound' });
  await expect(fixture.aws.ecr.send(new DescribeRepositoriesCommand({ repositoryNames: [repositoryName] })))
    .rejects.toMatchObject({ name: 'RepositoryNotFoundException' });
  // CloudFormation deleted StagingBucketPolicy and ContainerAssetsRepository after we had deleted their bucket and repository
  expect(await fixture.aws.stackStatus(bootstrapStackName)).toBeUndefined();
}, { setup: { ecrLogin: true } }));
