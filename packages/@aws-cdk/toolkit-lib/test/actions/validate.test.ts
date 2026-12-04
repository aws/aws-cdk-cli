import * as awsauth from '../../lib/api/aws-auth/private';
import { StackSelectionStrategy } from '../../lib/api/cloud-assembly';
import * as cfnApi from '../../lib/api/deployments/cfn-api';
import { Diagnosis } from '../../lib/api/diagnosing/diagnosis';
import { UNNAMED_EARLY_VALIDATION_RULE } from '../../lib/api/validate/early-validation-acknowledgements';
import { Toolkit } from '../../lib/toolkit';
import { builderFixture, cdkOutFixture, TestIoHost } from '../_helpers';
import { MockSdk, restoreSdkMocksToDefault, setDefaultSTSMocks } from '../_helpers/mock-sdk';

let ioHost: TestIoHost;
let toolkit: Toolkit;

beforeEach(() => {
  jest.restoreAllMocks();
  restoreSdkMocksToDefault();
  setDefaultSTSMocks();
  ioHost = new TestIoHost();
  toolkit = new Toolkit({ ioHost });
});

describe('validate', () => {
  test('returns failure when report contains failing plugin', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, { online: false });

    expect(result.conclusion).toBe('failure');
    expect(result.pluginReports).toHaveLength(2);
    expect(result.pluginReports[0].pluginName).toBe('TestPlugin');
    expect(result.pluginReports[0].conclusion).toBe('failure');
    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].ruleName).toBe('no-public-buckets');
    expect(result.pluginReports[0].violations[0].violatingConstructs[0].constructPath).toBe('Stack1/MyBucket/Resource');
  });

  test('returns success when all plugins pass', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-passing-validation');
    const result = await toolkit.validate(cx, { online: false });

    expect(result.conclusion).toBe('success');
    expect(result.pluginReports).toHaveLength(1);
    expect(result.pluginReports[0].conclusion).toBe('success');
    expect(result.pluginReports[0].violations).toHaveLength(0);
  });

  test('can invoke without options', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: false });

    expect(result.conclusion).toBe('success');
  });

  test('passes stack selector to synthesis', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, {
      stacks: { strategy: StackSelectionStrategy.ALL_STACKS },
      online: false,
    });

    expect(result.conclusion).toBe('failure');
  });

  test('parses violation details correctly', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, { online: false });

    const violation = result.pluginReports[0].violations[0];
    expect(violation.severity).toBe('error');
    expect(violation.suggestedFix).toBe('Set PublicAccessBlockConfiguration on the bucket');
    expect(violation.violatingConstructs).toHaveLength(1);
    expect(violation.violatingConstructs[0].cloudFormationResource?.logicalId).toBe('MyBucketF68F3FF0');
    expect(violation.violatingConstructs[0].cloudFormationResource?.templatePath).toBe('Stack1.template.json');
    expect(violation.violatingConstructs[0].cloudFormationResource?.propertyPaths).toEqual(['/Resources/MyBucketF68F3FF0']);
  });

  test('includes plugin version in report', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, { online: false });

    expect(result.pluginReports[0].pluginVersion).toBe('1.0.0');
    expect(result.pluginReports[1].pluginVersion).toBeUndefined();
  });

  test('throws on malformed report', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-malformed-validation-report');

    await expect(toolkit.validate(cx, { online: false })).rejects.toThrow();
  });

  test('parses stack traces correctly', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, { online: false });

    const construct = result.pluginReports[0].violations[0].violatingConstructs[0];
    expect(construct.stackTraces).toBeDefined();
    expect(construct.stackTraces![0]).toContain('new Bucket (lib/my-stack.ts:12:5)');
    expect(construct.stackTraces![0]).toContain('new MyStack (lib/my-stack.ts:30:5)');
  });

  test('IO message payload contains full ValidateResult', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    await toolkit.validate(cx, { online: false });

    const msg = ioHost.messages.find(
      (m) => m.code === 'CDK_TOOLKIT_E9600',
    );
    expect(msg).toBeDefined();
    expect(msg!.data).toMatchObject({
      conclusion: 'failure',
      pluginReports: expect.arrayContaining([
        expect.objectContaining({
          pluginName: 'TestPlugin',
          conclusion: 'failure',
        }),
      ]),
    });
  });

  test('fails on vaiolations for stacks nested under a grouping construct', async () => {
    // The stack's hierarchicalId is 'myGroup/MyStack', and the violating construct path is
    // 'myGroup/MyStack/MyBucket/Resource'. Violations must be matched on the full stack id prefix,
    // not on the first segment of the construct path only.
    const cx = await builderFixture(toolkit, 'stack-with-nested-validation-report');
    const result = await toolkit.validate(cx, { online: false });

    expect(result).toMatchObject({
      conclusion: 'failure',
      pluginReports: expect.arrayContaining([
        expect.objectContaining({
          violations: expect.arrayContaining([
            expect.objectContaining({
              ruleName: 'no-public-buckets',
              violatingConstructs: expect.arrayContaining([
                expect.objectContaining({
                  constructPath: 'myGroup/MyStack/MyBucket/Resource',
                }),
              ]),
            }),
          ]),
        }),
      ]),
    });
  });

  test('handles report with missing title field', async () => {
    const cx = await cdkOutFixture(toolkit, 'stack-with-no-title-validation');
    const result = await toolkit.validate(cx, { online: false });

    expect(result.conclusion).toBe('failure');
    expect(result.title).toBeUndefined();
    expect(result.pluginReports).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].ruleName).toBe('no-public-buckets');
  });
});

describe('validate --online', () => {
  beforeEach(() => {
    jest.spyOn(awsauth.SdkProvider.prototype, '_makeSdk').mockReturnValue(new MockSdk());
  });

  test('reports CloudFormation validation errors as a plugin report', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.problem(
        { type: 'early-validation', changeSetName: 'cdk-validate-change-set' },
        [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'BadResource',
            resourceType: 'AWS::Fake::DoesNotExist',
            message: 'Resource type AWS::Fake::DoesNotExist does not exist',
            errorCode: 'InvalidResourceType',
            sourceTrace: undefined,
          },
        ],
      ),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('failure');
    expect(result.pluginReports).toHaveLength(1);
    expect(result.pluginReports[0].pluginName).toBe('CloudFormation');
    expect(result.pluginReports[0].conclusion).toBe('failure');
    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].ruleName).toBe('InvalidResourceType');
    expect(result.pluginReports[0].violations[0].description).toBe('Resource type AWS::Fake::DoesNotExist does not exist');
    expect(result.pluginReports[0].violations[0].violatingConstructs[0].cloudFormationResource?.logicalId).toBe('BadResource');
  });

  test('passes when CloudFormation finds no problems', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem(),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('success');
    expect(result.pluginReports).toHaveLength(0);
  });

  test('reports early validation warnings as warnings, not failures', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem().withWarnings([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyBucket',
          resourceType: 'AWS::S3::Bucket',
          message: 'Bucket name may already be taken',
          errorCode: 'NAME_CONFLICT_VALIDATION',
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    // A WARN-mode early validation failed nothing, so the run is not a failure.
    expect(result.conclusion).toBe('success');
    expect(result.pluginReports[0].conclusion).toBe('success');
    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0]).toMatchObject({
      // A finding is named after the rule that produced it, which is its error code.
      ruleName: 'NAME_CONFLICT_VALIDATION',
      description: 'Bucket name may already be taken',
      severity: 'warning',
    });
  });

  test('a stack with both problems and warnings concludes failure and keeps both severities', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.problem(
        { type: 'early-validation', changeSetName: 'cdk-validate-change-set' },
        [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'BadPolicy',
            message: 'Required property [PolicyDocument] not found',
            errorCode: 'PropertyValidation',
            sourceTrace: undefined,
          },
        ],
      ).withWarnings([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyBucket',
          message: 'Bucket name may already be taken',
          errorCode: 'NameConflictValidation',
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('failure');
    expect(result.pluginReports[0].conclusion).toBe('failure');
    expect(result.pluginReports[0].violations.map((v) => v.severity)).toEqual(['fatal', 'warning']);
  });

  test('strips the document path suffix from a warning description', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem().withWarnings([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyBucket',
          message: 'Bucket name may already be taken (at /Resources/MyBucket)',
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations[0]).toMatchObject({
      ruleName: 'CloudFormationValidation',
      description: 'Bucket name may already be taken',
    });
  });

  test('an error code containing `::` is escaped so the rule ID stays parseable', async () => {
    // `::` separates a namespace from a rule name in a validation ID, so an error code that
    // contains it used to make the ID unparseable and threw 'Invalid validation rule ID' out of
    // `validate()` instead of reporting the finding.
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem().withWarnings([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyQueue',
          message: 'Queue would be removed',
          errorCode: 'AWS::Hooks::SomeHook',
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations[0]).toMatchObject({
      ruleName: 'AWS_Hooks_SomeHook',
    });
  });

  test('a warning CloudFormation did not name cannot be acknowledged', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem().withWarnings([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyBucket',
          message: 'Bucket name may already be taken',
          errorCode: UNNAMED_EARLY_VALIDATION_RULE,
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations[0]).toMatchObject({
      ruleName: 'CloudFormationValidation',
      ruleMetadata: { 'cdk:not-suppressible': 'true' },
    });
  });

  test('merges offline and online results', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.problem(
        { type: 'early-validation', changeSetName: 'cdk-validate-change-set' },
        [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'MyBucket',
            message: 'Property validation failure',
            errorCode: 'InvalidProperty',
            sourceTrace: undefined,
          },
        ],
      ),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('failure');
    // 2 from offline report + 1 from online
    expect(result.pluginReports).toHaveLength(3);
    expect(result.pluginReports[0].pluginName).toBe('TestPlugin');
    expect(result.pluginReports[1].pluginName).toBe('Construct Annotations');
    expect(result.pluginReports[2].pluginName).toBe('CloudFormation');
  });

  test('runs online validation by default when no options provided', async () => {
    const spy = jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem(),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    await toolkit.validate(cx);

    expect(spy).toHaveBeenCalled();
  });

  test('emits warning when online validation throws instead of reporting violation', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockRejectedValue(
      new Error('Access denied'),
    );

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('success');
    expect(result.pluginReports).toHaveLength(0);
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      level: 'warn',
      code: 'CDK_TOOLKIT_W9602',
      message: expect.stringContaining('Access denied'),
    }));
  });
});

/**
 * The `stack-with-acknowledged-rules` fixture acknowledges `CloudFormation::SQS_QUEUE_REMOVED` on
 * `/Stack1`, the way `Validations.of(stack).acknowledge({ ... })` records it in the assembly.
 */
describe('validate --online acknowledgements', () => {
  beforeEach(() => {
    jest.spyOn(awsauth.SdkProvider.prototype, '_makeSdk').mockReturnValue(new MockSdk());
  });

  function warningDiagnosis(props: { errorCode?: string; logicalId?: string } = {}) {
    return Diagnosis.noProblem().withWarnings([
      {
        stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
        topLevelStackHierarchicalId: 'Stack1',
        parentStackLogicalIds: [],
        logicalId: props.logicalId ?? 'MyQueue',
        message: 'Queue would be removed',
        errorCode: 'errorCode' in props ? props.errorCode : 'SQS_QUEUE_REMOVED',
        sourceTrace: undefined,
      },
    ]);
  }

  test('an acknowledged warning is not reported', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: warningDiagnosis(),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-acknowledged-rules');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('success');
    expect(result.pluginReports[0].violations).toEqual([]);
  });

  test('an acknowledged warning is kept as an audit trail', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: warningDiagnosis(),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-acknowledged-rules');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].suppressedViolations).toEqual([expect.objectContaining({
      ruleName: 'SQS_QUEUE_REMOVED',
      acknowledgedId: 'CloudFormation::SQS_QUEUE_REMOVED',
      acknowledgedAt: 'Stack1',
      reason: 'the queue moved to another stack',
      acknowledgedStackTrace: 'at Object.<anonymous> (/app/lib/app.ts:12:28)',
    })]);
  });

  test('the same warning is reported in a stack that does not acknowledge it', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: warningDiagnosis(),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].suppressedViolations).toBeUndefined();
  });

  test('an acknowledgement of one rule does not silence another', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: warningDiagnosis({ errorCode: 'PROPERTY_VALIDATION' }),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-acknowledged-rules');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].ruleName).toBe('PROPERTY_VALIDATION');
  });

  test('a warning CloudFormation did not name stays, acknowledgements or not', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: warningDiagnosis({ errorCode: UNNAMED_EARLY_VALIDATION_RULE }),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-acknowledged-rules');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].ruleName).toBe('CloudFormationValidation');
  });

  test('an acknowledgement cannot silence a fatal problem', async () => {
    // Same rule name as the acknowledgement in the fixture, but a failed early validation is not
    // something a user may wave away.
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.problem(
        { type: 'early-validation', changeSetName: 'cdk-validate-change-set' },
        [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'MyQueue',
            message: 'Queue would be removed',
            errorCode: 'SQS_QUEUE_REMOVED',
            sourceTrace: undefined,
          },
        ],
      ),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-acknowledged-rules');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('failure');
    expect(result.pluginReports[0].violations).toHaveLength(1);
    expect(result.pluginReports[0].violations[0].severity).toBe('fatal');
  });
});
