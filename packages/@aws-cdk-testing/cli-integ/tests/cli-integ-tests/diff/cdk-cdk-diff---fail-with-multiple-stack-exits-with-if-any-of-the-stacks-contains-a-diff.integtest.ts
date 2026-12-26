import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'cdk diff --fail with multiple stack exits with if any of the stacks contains a diff',
  withDefaultFixture(async (fixture) => {
    // cdkDeploy passes these tags on the command line. Include them in the assembly used by diff.
    const options = { modEnv: { DIFF_TEST_STACK_TAGS: JSON.stringify(fixture.testTags) } };

    // GIVEN
    await fixture.cdkDeploy('test-1');
    const diff1 = await fixture.cdk(['diff', fixture.fullStackName('test-1')], options);
    expect(diff1).toContain('There were no differences');

    const diff2 = await fixture.cdk(['diff', fixture.fullStackName('test-2')], options);
    expect(diff2).toContain('AWS::SNS::Topic');

    // WHEN / THEN
    await expect(
      fixture.cdk(['diff', '--fail', fixture.fullStackName('test-1'), fixture.fullStackName('test-2')], options),
    ).rejects.toThrow('exited with error');
  }),
);

