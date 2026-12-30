import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  "cdk diff --quiet does not print 'There were no differences' message for stacks which have no differences",
  withDefaultFixture(async (fixture) => {
    // GIVEN
    await fixture.cdkDeploy('test-1');

    // WHEN
    const stackName = fixture.fullStackName('test-1');
    const diff = await fixture.cdk(['diff', '--quiet', stackName], {
      modEnv: { DIFF_TEST_STACK_TAGS: JSON.stringify(fixture.testTags) },
    });

    // THEN
    expect(diff).not.toContain(`Stack ${stackName}`);
    expect(diff).not.toContain('There were no differences');
  }),
);

