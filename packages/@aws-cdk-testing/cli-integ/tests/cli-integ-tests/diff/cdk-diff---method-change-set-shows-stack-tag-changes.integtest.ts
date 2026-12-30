import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'cdk diff --method=change-set shows stack tag changes',
  withDefaultFixture(async (fixture) => {
    await fixture.cdkDeploy('test-2');

    const args = ['diff', '--method=change-set', fixture.fullStackName('test-2')];
    const tagArgs = (tags: Record<string, string>) =>
      Object.entries(tags).map(([key, value]) => `--tags=${key}=${value}`);

    const conflictingAssembly = { modEnv: { DIFF_TEST_STACK_TAGS: JSON.stringify({ AssemblyOnly: 'ignored' }) } };
    const unchanged = await fixture.cdk([...args, ...tagArgs(fixture.testTags), '--fail'], conflictingAssembly);
    expect(unchanged).toContain('There were no differences');

    const changedValue = 'changed-stack-tag';
    const changed = [...args, ...tagArgs({ ...fixture.testTags, 'aws-cdk:integ:created': changedValue })];
    const diff = await fixture.cdk([...changed, '--fail-on=destructive']);
    expect(diff).toContain('AWS::SNS::Topic');
    expect(diff).toContain('Stack tags');
    expect(diff).toContain(changedValue);
    await expect(fixture.cdk([...changed, '--fail'])).rejects.toThrow('exited with error');

    // This assembly has no tags. Omitting the override exposes the removal.
    const removed = await fixture.cdk([...args, '--fail-on=never']);
    expect(removed).toContain('Stack tags');
    expect(removed).toContain('aws-cdk:integ:created');
  }),
);
