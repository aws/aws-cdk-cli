import { integTest, withSpecificFixture } from '../../../lib';

integTest(
  'cdk deploy --allow-change skips any-change approval for a code-only Lambda update',
  withSpecificFixture('allow-change-asset-app', async (fixture) => {
    const stackName = 'allow-change-asset';
    const fullStackName = fixture.fullStackName(stackName);

    // GIVEN
    await fixture.cdkDeploy(stackName);

    // WHEN - only the code of the function changes. The change set reports the `Code` property and the asset
    // metadata. The CLI runs as a subprocess without a TTY, so a deployment that requires approval would fail.
    const allowed = await fixture.cdkDeploy(stackName, {
      options: ['--require-approval=any-change', '--allow-change', 'AWS::Lambda::Function#Code'],
      neverRequireApproval: false,
      modEnv: { ALLOW_CHANGE_CODE_VERSION: '2' },
    });

    // THEN - the deployment lists the allowed change and goes through without asking
    expect(allowed).toContain(`${fullStackName}/Handler#Code (allowed by 'AWS::Lambda::Function#Code')`);
    expect(allowed).not.toContain('Approval is still required');
  }),
);
