import { DescribeStacksCommand } from '@aws-sdk/client-cloudformation';
import { integTest, outputFromStack, withoutBootstrap } from '../../../lib';

integTest('bootstrap --destroy resumes a partial run', withoutBootstrap(async (fixture) => {
  const bootstrapStackName = fixture.bootstrapStackName;

  await fixture.cdkBootstrapModern({
    toolkitStackName: bootstrapStackName,
    cfnExecutionPolicy: 'arn:aws:iam::aws:policy/AdministratorAccess',
  });
  const bootstrapStack = (await fixture.aws.cloudFormation.send(new DescribeStacksCommand({ StackName: bootstrapStackName }))).Stacks![0];
  const bucketName = outputFromStack('BucketName', bootstrapStack)!;
  // The stack retains its bucket, so the bucket needs its own cleanup
  fixture.aws.queueResourceCleanup({ type: 'bucket', bucketName });

  // A run that stopped before deleting the stack
  await fixture.aws.deleteBucket(bucketName);
  await fixture.aws.deleteImageRepository(outputFromStack('ImageRepositoryName', bootstrapStack)!);

  await fixture.cdk([
    'bootstrap', '--destroy', `aws://${await fixture.aws.account()}/${fixture.aws.region}`,
    '--toolkit-stack-name', bootstrapStackName, '--qualifier', fixture.qualifier, '--yes',
  ]);

  // The stack delete succeeded although the policy's bucket and the repository were already gone
  expect(await fixture.aws.stackStatus(bootstrapStackName)).toBeUndefined();
}));
