import { randomUUID } from 'node:crypto';
import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'deploy --method=direct - early validation error',
  withDefaultFixture(async (fixture) => {
    const bucketName = randomUUID();

    // First, deploy a stack that creates a bucket with a custom name, which we expect to succeed
    await fixture.cdkDeploy('early-validation-stack1', {
      modEnv: {
        BUCKET_NAME: bucketName,
      },
    });

    // Then deploy a different instance of the stack directly (without a change set), that creates another
    // bucket with the same name. CloudFormation rejects the operation during validation and emits no
    // resource-level events, so the details must be read from DescribeEvents.
    const stdErr = await fixture.cdkDeploy('early-validation-stack2', {
      options: ['--method=direct'],
      modEnv: {
        BUCKET_NAME: bucketName,
      },
      allowErrExit: true,
    });

    expect(stdErr).toContain(`Resource of type 'AWS::S3::Bucket' with identifier '${bucketName}' already exists`);
    // The failing resource is identified by its construct path, so the user can find it in their app
    expect(stdErr).toContain('/MyBucket/Resource');
  }),
);
