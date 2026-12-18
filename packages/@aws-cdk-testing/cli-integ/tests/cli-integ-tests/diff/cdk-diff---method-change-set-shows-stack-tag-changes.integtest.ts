import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'cdk diff --method=change-set shows stack tag changes',
  withDefaultFixture(async (fixture) => {
    await fixture.cdkDeploy('test-2');

    const changedValue = 'changed-stack-tag';
    const options = {
      modEnv: {
        DIFF_TEST_STACK_TAGS: JSON.stringify({ ...fixture.testTags, 'aws-cdk:integ:created': changedValue }),
      },
    };
    const args = ['diff', '--method=change-set', fixture.fullStackName('test-2')];
    const diff = await fixture.cdk([...args, '--fail-on=destructive'], options);
    expect(diff).toContain('AWS::SNS::Topic');
    expect(diff).toContain('Stack tags');
    expect(diff).toContain(changedValue);

    await expect(fixture.cdk([...args, '--fail'], options)).rejects.toThrow('exited with error');
  }),
);
