import { explainKnownError } from '../../../lib/api/diagnosing/known-errors';
import type { ResourceError } from '../../../lib/api/stack-events/resource-errors';

function resourceError(message: string): ResourceError {
  return {
    stackArn: 'NestedStack',
    parentStackLogicalIds: ['NestedStackResource'],
    resourceType: 'AWS::CloudFormation::Stack',
    message,
  };
}

test('explains the resources per stack operation quota', () => {
  const context = explainKnownError(resourceError('Limit on the number of resources in a single stack operation exceeded'));

  expect(context).toEqual([expect.objectContaining({
    source: 'CloudFormation quota',
    messages: expect.arrayContaining([expect.stringContaining('Split the change into several smaller deployments')]),
    link: 'https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/cloudformation-limits.html',
  })]);
});

test('explains the quota when it is part of a longer status reason', () => {
  const context = explainKnownError(resourceError(
    'Embedded stack NestedStack was not successfully updated. ' +
    'Currently in UPDATE_ROLLBACK_IN_PROGRESS with reason: Limit on the number of resources in a single stack operation exceeded',
  ));

  expect(context).toHaveLength(1);
});

test('does not explain other errors', () => {
  expect(explainKnownError(resourceError('Resource handler returned message: "Access Denied"'))).toEqual([]);
});
