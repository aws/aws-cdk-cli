import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'deploy of an unchanged stack sends no DeleteChangeSet',
  withDefaultFixture(async (fixture) => {
    await fixture.cdkDeploy('test-2');

    const secondDeploy = await fixture.cdkDeploy('test-2', { verboseLevel: 2 });
    expect(secondDeploy).toContain('skipping deployment (use --force to override)');

    expect(secondDeploy).toContain('CloudFormation.DescribeStacks(');
    expect(secondDeploy).not.toContain('CloudFormation.DeleteChangeSet(');
  }),
);
