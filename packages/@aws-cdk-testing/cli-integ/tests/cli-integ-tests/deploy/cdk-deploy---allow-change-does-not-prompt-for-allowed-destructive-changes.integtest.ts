import { ListStackResourcesCommand } from '@aws-sdk/client-cloudformation';
import { integTest, withSpecificFixture } from '../../../lib';

integTest(
  'cdk deploy --allow-change does not prompt for allowed destructive changes',
  withSpecificFixture('destructive-changes-app', async (fixture) => {
    const stackName = 'destructive-changes';

    // GIVEN
    await fixture.cdkDeploy(stackName);

    // WHEN - the deployment deletes a queue that is allowed by its resource type.
    // The CLI runs as a subprocess without a TTY, so a deployment that requires approval would fail.
    const output = await fixture.cdkDeploy(stackName, {
      options: ['--require-approval=destructive', '--allow-change', 'destructive=AWS::SQS::Queue'],
      neverRequireApproval: false,
      modEnv: { DESTRUCTIVE_CHANGES_REMOVE_QUEUE: 'true' },
    });

    // THEN - the deployment lists the allowed change, went through without asking, and the queue is gone
    expect(output).toContain('1 change(s) allowed by --allow-change (--require-approval=destructive)');
    expect(output).toContain(`${fixture.fullStackName(stackName)}/RemovedQueue (allowed by 'destructive=AWS::SQS::Queue')`);
    const resources = await fixture.aws.cloudFormation.send(new ListStackResourcesCommand({
      StackName: fixture.fullStackName(stackName),
    }));
    expect(resources.StackResourceSummaries?.map((r) => r.LogicalResourceId)).not.toContainEqual(expect.stringMatching(/^RemovedQueue/));
  }),
);
