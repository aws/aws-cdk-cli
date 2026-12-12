import { integTest, withSpecificFixture } from '../../../lib';

integTest(
  'cdk diff --allow-change allows a code-only Lambda update',
  withSpecificFixture('allow-change-asset-app', async (fixture) => {
    const stackName = fixture.fullStackName('allow-change-asset');

    // GIVEN
    await fixture.cdkDeploy('allow-change-asset');

    // WHEN - only the code of the function changes. This changes its `Code` property and its asset metadata.
    // The test deploys with stack tags, which `cdk diff` does not pass, so they are allowed too.
    const diff = (allowChange: string[]) => fixture.cdk(['diff', '--fail-on=any-change', ...allowChange.flatMap(v => ['--allow-change', v]), stackName], {
      modEnv: { ALLOW_CHANGE_CODE_VERSION: '2' },
      allowErrExit: true,
    });

    // THEN - without allowing the code, the diff fails
    await expect(fixture.cdk(['diff', '--fail-on=any-change', '--allow-change', '**#Tags', stackName], {
      modEnv: { ALLOW_CHANGE_CODE_VERSION: '2' },
    })).rejects.toThrow('exited with error');

    // THEN - allowing the code allows the whole update, including the asset metadata
    const allowed = await diff(['AWS::Lambda::Function#Code', '**#Tags']);
    expect(allowed).toContain(`${stackName}/Handler#Code (allowed by 'AWS::Lambda::Function#Code')`);
    expect(allowed).not.toContain('❌');
  }),
);
