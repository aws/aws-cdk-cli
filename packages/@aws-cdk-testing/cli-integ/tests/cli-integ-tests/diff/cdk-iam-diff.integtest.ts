import { integTest, withDefaultFixture } from '../../../lib';

integTest(
  'IAM diff',
  withDefaultFixture(async (fixture) => {
    const output = await fixture.cdk(['diff', fixture.fullStackName('iam-test')]);

    // Roughly check for a table like this:
    //
    // ┌───┬─────────────────┬────────┬────────────────┬────────────────────────────-──┬───────────┬───────────────────────┐
    // │   │ Resource        │ Effect │ Action         │ Principal                     │ Condition │ Defined in            │
    // ├───┼─────────────────┼────────┼────────────────┼───────────────────────────────┼───────────┼───────────────────────┤
    // │ + │ ${SomeRole.Arn} │ Allow  │ sts:AssumeRole │ Service:ec2.amazonaws.com     │           │ <stack>/SomeRole      │
    // └───┴─────────────────┴────────┴────────────────┴───────────────────────────────┴───────────┴───────────────────────┘

    expect(output).toContain('${SomeRole.Arn}');
    expect(output).toContain('sts:AssumeRole');
    expect(output).toContain('ec2.amazonaws.com');
    expect(output).toContain('Defined in');
    expect(output).toContain(`${fixture.fullStackName('iam-test')}/SomeRole`);
  }),
);

