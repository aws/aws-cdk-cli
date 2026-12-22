import { integTest, withSpecificFixture } from '../../../lib';

integTest(
  'cdk deploy --allow-change skips any-change approval only when every change is allowed',
  withSpecificFixture('destructive-changes-app', async (fixture) => {
    const stackName = 'destructive-changes';
    const fullStackName = fixture.fullStackName(stackName);

    // GIVEN
    await fixture.cdkDeploy(stackName);

    // WHEN - only a property that is allowed changes. The decision is made from the change set that the deployment creates.
    // The CLI runs as a subprocess without a TTY, so a deployment that requires approval would fail.
    const allowed = await fixture.cdkDeploy(stackName, {
      options: ['--require-approval=any-change', '--allow-change', `${fullStackName}/UpdatedQueue#VisibilityTimeout`],
      neverRequireApproval: false,
      modEnv: { DESTRUCTIVE_CHANGES_VISIBILITY_TIMEOUT: '120' },
    });

    // THEN - the deployment lists the allowed change and goes through without asking
    expect(allowed).toContain('1 change(s) allowed by --allow-change (--require-approval=any-change)');
    expect(allowed).toContain(`${fullStackName}/UpdatedQueue#VisibilityTimeout (allowed by`);

    // WHEN - another resource changes too
    // THEN - the deployment asks for approval, which fails without a TTY
    await expect(fixture.cdkDeploy(stackName, {
      options: ['--require-approval=any-change', '--allow-change', `${fullStackName}/UpdatedQueue#VisibilityTimeout`],
      neverRequireApproval: false,
      modEnv: { DESTRUCTIVE_CHANGES_VISIBILITY_TIMEOUT: '180', DESTRUCTIVE_CHANGES_QUEUE_NAME: `cdktest-${fixture.randomString}-replaced` },
    })).rejects.toThrow('exited with error');
  }),
);
