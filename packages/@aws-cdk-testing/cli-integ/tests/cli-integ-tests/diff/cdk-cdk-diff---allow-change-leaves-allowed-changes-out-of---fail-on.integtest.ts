import { integTest, withSpecificFixture } from '../../../lib';

integTest(
  'cdk diff --allow-change leaves allowed changes out of --fail-on',
  withSpecificFixture('destructive-changes-app', async (fixture) => {
    const stackName = fixture.fullStackName('destructive-changes');

    // GIVEN
    await fixture.cdkDeploy('destructive-changes');

    // The diff replaces one queue (by changing its name) and deletes another
    const destructiveEnv = {
      DESTRUCTIVE_CHANGES_QUEUE_NAME: `cdktest-${fixture.randomString}-replaced`,
      DESTRUCTIVE_CHANGES_REMOVE_QUEUE: 'true',
    };

    // WHEN - the deleted queue is allowed by its construct path, which starts with the stack.
    // The queue only exists in the deployed template, so this matches the path in its metadata.
    const partlyAllowed = await fixture.cdk(['diff', '--fail-on=destructive', '--allow-change', `${stackName}/RemovedQueue`, stackName], {
      modEnv: destructiveEnv,
      allowErrExit: true,
    });

    // THEN - the replacement still fails the diff, and the deletion is listed as allowed
    expect(partlyAllowed).toContain('Found 1 destructive change(s) (--fail-on=destructive)');
    expect(partlyAllowed).toMatch(/: AWS::SQS::Queue \S+\/ReplacedQueue ReplacedQueue\w+ will be replaced/);
    expect(partlyAllowed).toContain(`${stackName}/RemovedQueue (allowed by '${stackName}/RemovedQueue')`);

    // WHEN - the replacement is allowed too, by the property that causes it. Whether the property
    // replaces the queue comes from the change set that `cdk diff` creates. The test deploys with stack tags
    // that `cdk diff` does not pass, so the change set also removes the tags of the queue, which are allowed too.
    const allAllowed = await fixture.cdk([
      'diff', '--fail-on=destructive',
      '--allow-change', `${stackName}/RemovedQueue`,
      '--allow-change', 'destructive=AWS::SQS::Queue#QueueName',
      '--allow-change', 'destructive=**#Tags',
      stackName,
    ], { modEnv: destructiveEnv });

    // THEN - the command succeeds and lists both changes as allowed...
    expect(allAllowed).toContain('2 change(s) allowed by --allow-change (--fail-on=destructive)');
    expect(allAllowed).toContain(`${stackName}/ReplacedQueue#QueueName (allowed by 'destructive=AWS::SQS::Queue#QueueName')`);
    expect(allAllowed).not.toContain('❌');

    // ...but the diff itself still shows both changes (`[~] ... replace`, `[-] ... destroy`)
    expect(allAllowed).toMatch(/AWS::SQS::Queue \S+\/ReplacedQueue ReplacedQueue\w+ replace/);
    expect(allAllowed).toMatch(/AWS::SQS::Queue \S+\/RemovedQueue RemovedQueue\w+ destroy/);

    // WHEN - only a property that is allowed changes, with --fail-on=any-change (and the tags, as above)
    const onlyAllowedProperty = await fixture.cdk([
      'diff', '--fail-on=any-change',
      '--allow-change', `${stackName}/UpdatedQueue#VisibilityTimeout`,
      '--allow-change', '**#Tags',
      stackName,
    ], { modEnv: { DESTRUCTIVE_CHANGES_VISIBILITY_TIMEOUT: '120' } });

    // THEN - the command succeeds, but still counts the stack as changed
    expect(onlyAllowedProperty).toContain('Number of stacks with differences: 1');
    expect(onlyAllowedProperty).toContain(`${stackName}/UpdatedQueue#VisibilityTimeout (allowed by`);
  }),
);
