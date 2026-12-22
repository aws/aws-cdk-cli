import { ResourceStatus, StackStatus } from '@aws-sdk/client-cloudformation';
import type { StackEvent } from '@aws-sdk/client-cloudformation';
import chalk from 'chalk';
import type { StabilizingResource } from '../../lib/toolkit/types';
import { formatExpressStabilizationWarning, isStabilizingResourceEvent } from '../../lib/util/cfn-express';

// Disable chalk for predictable assertions.
(chalk as any).level = 0;

function stackEvent(overrides: Partial<StackEvent> = {}): StackEvent {
  return {
    StackId: 'arn:aws:cloudformation:us-east-1:123456789012:stack/MyStack/abc',
    EventId: 'event-id',
    StackName: 'MyStack',
    Timestamp: new Date('2026-12-22T00:00:00Z'),
    LogicalResourceId: 'MyBucket',
    PhysicalResourceId: 'my-bucket',
    ResourceType: 'AWS::S3::Bucket',
    ResourceStatus: ResourceStatus.CREATE_COMPLETE,
    ResourceStatusReason: 'Resource creation Initiated',
    ...overrides,
  };
}

function stabilizing(...logicalResourceIds: string[]): StabilizingResource[] {
  return logicalResourceIds.map((logicalResourceId) => ({
    logicalResourceId,
    resourceType: 'AWS::S3::Bucket',
    reason: 'Resource creation Initiated',
  }));
}

describe('isStabilizingResourceEvent', () => {
  test.each([
    ResourceStatus.CREATE_COMPLETE,
    ResourceStatus.UPDATE_COMPLETE,
    ResourceStatus.DELETE_COMPLETE,
  ])('returns true for a %s resource event', (status) => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: status }))).toBe(true);
  });

  test.each<[string, Partial<StackEvent>]>([
    ['the root stack', { ResourceType: 'AWS::CloudFormation::Stack', ResourceStatus: StackStatus.CREATE_COMPLETE, LogicalResourceId: 'MyStack' }],
    ['CDKMetadata', { ResourceType: 'AWS::CDK::Metadata', LogicalResourceId: 'CDKMetadata' }],
    ['an in-progress status', { ResourceStatus: ResourceStatus.CREATE_IN_PROGRESS }],
    ['a failed status', { ResourceStatus: ResourceStatus.CREATE_FAILED }],
    ['a missing status', { ResourceStatus: undefined }],
    ['a missing reason', { ResourceStatusReason: undefined }],
    ['a missing logical id', { LogicalResourceId: undefined }],
  ])('returns false for %s', (_name, overrides) => {
    expect(isStabilizingResourceEvent(stackEvent(overrides))).toBe(false);
  });
});

describe('formatExpressStabilizationWarning', () => {
  test('returns undefined for an empty list', () => {
    expect(formatExpressStabilizationWarning([], 'deploy')).toBeUndefined();
  });

  test.each([
    [['MyBucket'], 'MyBucket'],
    [['A', 'B', 'C', 'D', 'E'], 'A, B, C, D, E'],
    [['A', 'B', 'C', 'D', 'E', 'F'], 'A, B, C, D, E, ...and 1 more...'],
    [['A', 'B', 'C', 'D', 'E', 'F', 'G'], 'A, B, C, D, E, ...and 2 more...'],
  ])('lists %j as %s', (ids, list) => {
    expect(formatExpressStabilizationWarning(stabilizing(...ids), 'deploy')).toBe(
      `⚠️  Stack deployed using Express Mode. Resources still stabilizing: ${list}\n`,
    );
  });

  test.each([
    ['destroy', '⚠️  Stack deleted using Express Mode. Resources still tearing down: MyBucket\n'],
    ['bootstrap', '⚠️  Created bootstrap stack using Express Mode. Resources still stabilizing: MyBucket\n'],
  ] as const)('uses %s wording', (mode, expected) => {
    expect(formatExpressStabilizationWarning(stabilizing('MyBucket'), mode)).toBe(expected);
  });
});
