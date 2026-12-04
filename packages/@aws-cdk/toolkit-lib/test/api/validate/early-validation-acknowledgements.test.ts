import type { CloudFormationStackArtifact, MetadataEntryResult } from '@aws-cdk/cloud-assembly-api';
import type { PolicyViolationJson } from '@aws-cdk/cloud-assembly-schema';
import type { EarlyValidationAcknowledgement } from '../../../lib/api/validate/early-validation-acknowledgements';
import {
  ACKNOWLEDGED_RULES_METADATA_TYPE,
  UNNAMED_EARLY_VALIDATION_RULE,
  earlyValidationErrorCode,
  partitionAcknowledged,
  readAcknowledgements,
  violationRuleFields,
} from '../../../lib/api/validate/early-validation-acknowledgements';

const CONTROL_VALIDATION_NAME = 'SQS_QUEUE_REMOVED | AWS::Controls::SQSQueueRemoved';

function warning(props: Partial<PolicyViolationJson> & { constructPath?: string } = {}): PolicyViolationJson {
  const { constructPath, ...overrides } = props;
  return {
    ruleName: 'SQS_QUEUE_REMOVED',
    description: 'the queue would be removed',
    severity: 'warning',
    violatingConstructs: [{ constructPath: constructPath ?? 'Stack1/MyQueue/Resource' }],
    ...overrides,
  };
}

function ack(props: Partial<EarlyValidationAcknowledgement> = {}): EarlyValidationAcknowledgement {
  return {
    id: 'CloudFormation::SQS_QUEUE_REMOVED',
    acknowledgedAt: 'Stack1/MyQueue/Resource',
    ...props,
  };
}

/**
 * A stand-in for a stack artifact that only has to answer `findMetadataByType`.
 */
function stackWithMetadata(entries: MetadataEntryResult[]): CloudFormationStackArtifact {
  return {
    findMetadataByType: (type: string) => entries.filter((e) => e.type === type),
  } as unknown as CloudFormationStackArtifact;
}

describe('earlyValidationErrorCode', () => {
  test('a control is coded after its control ID, not its type', () => {
    // The type name is redundant with the ID and is full of `::`, which is reserved in a rule ID.
    expect(earlyValidationErrorCode(CONTROL_VALIDATION_NAME)).toBe('SQS_QUEUE_REMOVED');
  });

  test('a built-in validation keeps its name', () => {
    expect(earlyValidationErrorCode('PROPERTY_VALIDATION')).toBe('PROPERTY_VALIDATION');
  });

  test.each([
    ['undefined', undefined],
    ['an empty string', ''],
    ['whitespace', '   '],
  ])('a validation named %s gets the unnamed code', (_what, validationName) => {
    // Nothing identifies it, so there is nothing a user could name in an acknowledgement.
    expect(earlyValidationErrorCode(validationName)).toBe(UNNAMED_EARLY_VALIDATION_RULE);
  });

  test('a type-shaped name that is not a control composite is escaped', () => {
    expect(earlyValidationErrorCode('AWS::Hooks::SomeHook')).toBe('AWS_Hooks_SomeHook');
  });

  test('surrounding whitespace is ignored', () => {
    expect(earlyValidationErrorCode('  PROPERTY_VALIDATION  ')).toBe('PROPERTY_VALIDATION');
  });
});

describe('violationRuleFields', () => {
  test('reports a finding under its error code', () => {
    expect(violationRuleFields('SQS_QUEUE_REMOVED')).toEqual({
      ruleName: 'SQS_QUEUE_REMOVED',
    });
  });

  test('escapes an error code that is not already a valid rule name', () => {
    // Error codes of findings that are not early validations are not escaped at the source.
    expect(violationRuleFields('AWS::Hooks::SomeHook')).toEqual({
      ruleName: 'AWS_Hooks_SomeHook',
    });
  });

  test.each([
    ['the unnamed code', UNNAMED_EARLY_VALIDATION_RULE],
    ['no code at all', undefined],
  ])('marks a finding with %s unsuppressible', (_what, errorCode) => {
    expect(violationRuleFields(errorCode)).toEqual({
      ruleName: UNNAMED_EARLY_VALIDATION_RULE,
      ruleMetadata: { 'cdk:not-suppressible': 'true' },
    });
  });
});

describe('readAcknowledgements', () => {
  test('reads one acknowledgement per rule ID in an entry', () => {
    const stack = stackWithMetadata([{
      path: '/Stack1/MyQueue',
      type: ACKNOWLEDGED_RULES_METADATA_TYPE,
      data: {
        'CloudFormation::SQS_QUEUE_REMOVED': 'on purpose',
        'CloudFormation::PROPERTY_VALIDATION': 'also on purpose',
      },
      trace: ['at myApp (/app/lib/app.ts:5:3)', 'at Object.<anonymous>'],
    } as unknown as MetadataEntryResult]);

    expect(readAcknowledgements(stack)).toEqual([
      {
        id: 'CloudFormation::SQS_QUEUE_REMOVED',
        // The leading slash of a metadata path is not part of a construct path.
        acknowledgedAt: 'Stack1/MyQueue',
        reason: 'on purpose',
        acknowledgedStackTrace: 'at myApp (/app/lib/app.ts:5:3)\nat Object.<anonymous>',
      },
      {
        id: 'CloudFormation::PROPERTY_VALIDATION',
        acknowledgedAt: 'Stack1/MyQueue',
        reason: 'also on purpose',
        acknowledgedStackTrace: 'at myApp (/app/lib/app.ts:5:3)\nat Object.<anonymous>',
      },
    ]);
  });

  test('an acknowledgement without a reason or trace reports neither', () => {
    const stack = stackWithMetadata([{
      path: '/Stack1',
      type: ACKNOWLEDGED_RULES_METADATA_TYPE,
      data: { 'CloudFormation::SQS_QUEUE_REMOVED': '' },
    } as unknown as MetadataEntryResult]);

    expect(readAcknowledgements(stack)).toEqual([{
      id: 'CloudFormation::SQS_QUEUE_REMOVED',
      acknowledgedAt: 'Stack1',
      reason: undefined,
      acknowledgedStackTrace: undefined,
    }]);
  });

  test('ignores metadata of other types', () => {
    const stack = stackWithMetadata([{
      path: '/Stack1/MyQueue/Resource',
      type: 'aws:cdk:logicalId',
      data: 'MyQueueE6CA6235',
    } as unknown as MetadataEntryResult]);

    expect(readAcknowledgements(stack)).toEqual([]);
  });

  test('a stack with no metadata has no acknowledgements', () => {
    expect(readAcknowledgements(stackWithMetadata([]))).toEqual([]);
  });
});

describe('partitionAcknowledged', () => {
  test('suppresses a warning acknowledged on its own construct', () => {
    const result = partitionAcknowledged([warning()], [ack()]);

    expect(result.violations).toEqual([]);
    expect(result.suppressedViolations).toHaveLength(1);
  });

  test('suppresses a warning acknowledged on an ancestor construct', () => {
    const result = partitionAcknowledged([warning()], [ack({ acknowledgedAt: 'Stack1' })]);

    expect(result.suppressedViolations).toHaveLength(1);
  });

  test('leaves a warning acknowledged on an unrelated construct', () => {
    const result = partitionAcknowledged([warning()], [ack({ acknowledgedAt: 'Stack1/OtherQueue' })]);

    expect(result.violations).toHaveLength(1);
    expect(result.suppressedViolations).toEqual([]);
  });

  test('a construct path is not matched on a partial segment', () => {
    // 'Stack1/MyQueue2' is not an ancestor of 'Stack1/MyQueue/Resource' despite the shared prefix.
    const result = partitionAcknowledged([warning()], [ack({ acknowledgedAt: 'Stack1/MyQu' })]);

    expect(result.violations).toHaveLength(1);
  });

  test('leaves a warning whose rule nothing acknowledges', () => {
    const result = partitionAcknowledged([warning()], [ack({ id: 'CloudFormation::SOMETHING_ELSE' })]);

    expect(result.violations).toHaveLength(1);
  });

  test('an acknowledgement in another namespace does not match', () => {
    // A bare id written in app code is stored under the annotation namespace, so it cannot
    // acknowledge a CloudFormation early validation finding.
    const result = partitionAcknowledged([warning()], [ack({ id: 'Annotation::SQS_QUEUE_REMOVED' })]);

    expect(result.violations).toHaveLength(1);
  });

  test('without acknowledgements everything is kept, by identity', () => {
    const violations = [warning()];
    const result = partitionAcknowledged(violations, []);

    expect(result.violations).toBe(violations);
    expect(result.suppressedViolations).toEqual([]);
  });

  describe('findings that may not be acknowledged', () => {
    test('a fatal problem is never suppressed', () => {
      const fatal = warning({ severity: 'fatal' });
      const result = partitionAcknowledged([fatal], [ack({ acknowledgedAt: 'Stack1' })]);

      expect(result.violations).toEqual([fatal]);
      expect(result.suppressedViolations).toEqual([]);
    });

    test('a finding marked unsuppressible is never suppressed', () => {
      const unnamed = warning({
        ruleName: UNNAMED_EARLY_VALIDATION_RULE,
        ruleMetadata: { 'cdk:not-suppressible': 'true' },
      });
      const result = partitionAcknowledged([unnamed], [ack({ id: `CloudFormation::${UNNAMED_EARLY_VALIDATION_RULE}`, acknowledgedAt: 'Stack1' })]);

      expect(result.violations).toEqual([unnamed]);
      expect(result.suppressedViolations).toEqual([]);
    });
  });

  describe('the suppressed violation', () => {
    test('records the acknowledgement it matched', () => {
      const result = partitionAcknowledged([warning()], [ack({
        acknowledgedAt: 'Stack1',
        reason: 'the queue moved to another stack',
        acknowledgedStackTrace: 'at myApp (/app/lib/app.ts:5:3)',
      })]);

      expect(result.suppressedViolations[0]).toEqual({
        ...warning(),
        acknowledgedId: 'CloudFormation::SQS_QUEUE_REMOVED',
        acknowledgedAt: 'Stack1',
        reason: 'the queue moved to another stack',
        acknowledgedStackTrace: 'at myApp (/app/lib/app.ts:5:3)',
      });
    });

    test('omits a reason that was not given', () => {
      const result = partitionAcknowledged([warning()], [ack()]);

      expect(result.suppressedViolations[0]).not.toHaveProperty('reason');
      expect(result.suppressedViolations[0]).not.toHaveProperty('acknowledgedStackTrace');
    });

    test('is attributed to the acknowledgement closest to the construct', () => {
      // Both apply; the one the user put on the resource is the one that explains this suppression.
      const result = partitionAcknowledged([warning()], [
        ack({ acknowledgedAt: 'Stack1', reason: 'stack-wide' }),
        ack({ acknowledgedAt: 'Stack1/MyQueue', reason: 'this queue only' }),
      ]);

      expect(result.suppressedViolations[0].reason).toBe('this queue only');
    });
  });

  test('partitions a mixed set of findings', () => {
    const kept = warning({ ruleName: 'PROPERTY_VALIDATION', constructPath: 'Stack1/MyBucket/Resource' });
    const result = partitionAcknowledged([warning(), kept], [ack({ acknowledgedAt: 'Stack1' })]);

    expect(result.violations).toEqual([kept]);
    expect(result.suppressedViolations.map((v) => v.ruleName)).toEqual(['SQS_QUEUE_REMOVED']);
  });
});
