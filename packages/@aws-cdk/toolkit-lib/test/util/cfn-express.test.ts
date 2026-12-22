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
  test('returns true for a COMPLETE resource event with a reason and logical id', () => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: ResourceStatus.CREATE_COMPLETE }))).toBe(true);
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: ResourceStatus.UPDATE_COMPLETE }))).toBe(true);
  });

  test('returns true for DELETE_COMPLETE, which the destroy warning lists', () => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: ResourceStatus.DELETE_COMPLETE }))).toBe(true);
  });

  test('returns false for AWS::CloudFormation::Stack events', () => {
    const event = stackEvent({
      ResourceType: 'AWS::CloudFormation::Stack',
      ResourceStatus: StackStatus.CREATE_COMPLETE,
      LogicalResourceId: 'MyStack',
    });
    expect(isStabilizingResourceEvent(event)).toBe(false);
  });

  test('returns false for AWS::CDK::Metadata events', () => {
    const event = stackEvent({ ResourceType: 'AWS::CDK::Metadata', LogicalResourceId: 'CDKMetadata' });
    expect(isStabilizingResourceEvent(event)).toBe(false);
  });

  test('returns false when the resource status is not COMPLETE', () => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: ResourceStatus.CREATE_IN_PROGRESS }))).toBe(false);
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: ResourceStatus.CREATE_FAILED }))).toBe(false);
  });

  test('returns false when ResourceStatus is missing', () => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatus: undefined }))).toBe(false);
  });

  test('returns false when ResourceStatusReason is missing', () => {
    expect(isStabilizingResourceEvent(stackEvent({ ResourceStatusReason: undefined }))).toBe(false);
  });

  test('returns false when LogicalResourceId is missing', () => {
    expect(isStabilizingResourceEvent(stackEvent({ LogicalResourceId: undefined }))).toBe(false);
  });
});

describe('formatExpressStabilizationWarning', () => {
  test('returns undefined for an empty list', () => {
    expect(formatExpressStabilizationWarning([], 'deploy')).toBeUndefined();
  });

  test('lists a single resource name', () => {
    expect(formatExpressStabilizationWarning(stabilizing('MyBucket'), 'deploy')).toBe(
      '⚠️  Stack deployed using Express Mode. Resources still stabilizing: MyBucket\n',
    );
  });

  test('lists exactly five names without a remainder', () => {
    expect(formatExpressStabilizationWarning(stabilizing('A', 'B', 'C', 'D', 'E'), 'deploy')).toBe(
      '⚠️  Stack deployed using Express Mode. Resources still stabilizing: A, B, C, D, E\n',
    );
  });

  test('shows the first five names and a count of the rest when there are six', () => {
    expect(formatExpressStabilizationWarning(stabilizing('A', 'B', 'C', 'D', 'E', 'F'), 'deploy')).toBe(
      '⚠️  Stack deployed using Express Mode. Resources still stabilizing: A, B, C, D, E, ...and 1 more...\n',
    );
  });

  test('counts every resource beyond the first five', () => {
    expect(formatExpressStabilizationWarning(stabilizing('A', 'B', 'C', 'D', 'E', 'F', 'G'), 'deploy')).toBe(
      '⚠️  Stack deployed using Express Mode. Resources still stabilizing: A, B, C, D, E, ...and 2 more...\n',
    );
  });

  test('uses destroy wording', () => {
    expect(formatExpressStabilizationWarning(stabilizing('MyBucket'), 'destroy')).toBe(
      '⚠️  Stack deleted using Express Mode. Resources still tearing down: MyBucket\n',
    );
  });

  test('uses bootstrap wording', () => {
    expect(formatExpressStabilizationWarning(stabilizing('MyBucket'), 'bootstrap')).toBe(
      '⚠️  Created bootstrap stack using Express Mode. Resources still stabilizing: MyBucket\n',
    );
  });
});
