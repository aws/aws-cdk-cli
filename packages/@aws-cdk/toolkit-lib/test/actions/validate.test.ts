import * as awsauth from '../../lib/api/aws-auth/private';
import { StackSelectionStrategy } from '../../lib/api/cloud-assembly';
import * as cfnApi from '../../lib/api/deployments/cfn-api';
import { Diagnosis } from '../../lib/api/diagnosing/diagnosis';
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

  test('validates only the stacks matched by the stack selector', async () => {
    jest.spyOn(awsauth.SdkProvider.prototype, '_makeSdk').mockReturnValue(new MockSdk());
    const spy = jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem(),
    });

    const cx = await builderFixture(toolkit, 'two-empty-stacks');
    await toolkit.validate(cx, {
      stacks: { strategy: StackSelectionStrategy.PATTERN_MATCH, patterns: ['Stack1'] },
      online: true,
    });

    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      stack: expect.objectContaining({ hierarchicalId: 'Stack1' }),
    }));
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
    // Untraced, so we don't know the template; the resource is located by stack and logical ID
    expect(result.pluginReports[0].violations[0].violatingConstructs[0].violationMetadata?.['cfn:resourceLocation']).toBe('Stack1/BadResource');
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
        [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'MyBucket',
            message: 'Bucket name may already be taken',
            errorCode: 'NameConflictValidation',
            sourceTrace: undefined,
          },
        ],
      ),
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
      diagnosis: Diagnosis.noProblem([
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
    // `::` separates a namespace from a rule name in a validation ID, needs to be stripped out
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem([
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

  test('a warning-only report is reported but concludes success', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem([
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

    expect(result.conclusion).toBe('success');
    expect(result.pluginReports[0]).toMatchObject({
      pluginName: 'CloudFormation',
      conclusion: 'success',
    });
    expect(result.pluginReports[0].violations.map((v) => v.severity)).toEqual(['warning']);
  });

  test('one stack\'s fatal problem fails the report even though another stack only warns', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet')
      .mockResolvedValueOnce({
        changeSet: { $metadata: {} } as any,
        diagnosis: Diagnosis.noProblem([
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
      })
      .mockResolvedValueOnce({
        changeSet: { $metadata: {} } as any,
        diagnosis: Diagnosis.problem(
          { type: 'early-validation', changeSetName: 'cdk-validate-change-set' },
          [
            {
              stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack2',
              topLevelStackHierarchicalId: 'Stack2',
              parentStackLogicalIds: [],
              logicalId: 'BadPolicy',
              message: 'Required property [PolicyDocument] not found',
              errorCode: 'PropertyValidation',
              sourceTrace: undefined,
            },
          ],
        ),
      });

    const cx = await builderFixture(toolkit, 'two-empty-stacks');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.conclusion).toBe('failure');
    expect(result.pluginReports[0].conclusion).toBe('failure');
    expect(result.pluginReports[0].violations.map((v) => v.severity)).toEqual(['warning', 'fatal']);
  });

  test('a warning is attributed to the construct it was traced back to', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: 'MyBucket',
          message: 'Bucket name may already be taken',
          errorCode: 'NameConflictValidation',
          sourceTrace: {
            constructPath: 'Stack1/MyBucket/Resource',
            assemblyRelativeTemplateFile: 'Stack1.template.json',
            creationStackTrace: ['at new Bucket (lib/bucket.ts:42)', 'at new Stack1 (lib/stack.ts:10)'],
          },
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations[0].violatingConstructs).toEqual([{
      constructPath: 'Stack1/MyBucket/Resource',
      cloudFormationResource: {
        templatePath: 'Stack1.template.json',
        logicalId: 'MyBucket',
      },
      stackTraces: ['at new Bucket (lib/bucket.ts:42)\nat new Stack1 (lib/stack.ts:10)'],
      violationMetadata: undefined,
    }]);
  });

  test('a warning without a logical ID is attributed to the stack itself', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.noProblem([
        {
          stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
          topLevelStackHierarchicalId: 'Stack1',
          parentStackLogicalIds: [],
          logicalId: '',
          message: 'Stack is approaching the resource limit',
          errorCode: 'StackLimitValidation',
          sourceTrace: undefined,
        },
      ]),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports[0].violations[0].violatingConstructs).toEqual([{
      constructPath: '',
      cloudFormationResource: undefined,
      stackTraces: [],
      violationMetadata: { 'cfn:resourceLocation': 'Stack1' },
    }]);
  });

  test('reports a stack that could not be diagnosed', async () => {
    jest.spyOn(cfnApi, 'createValidationChangeSet').mockResolvedValue({
      changeSet: { $metadata: {} } as any,
      diagnosis: Diagnosis.errorDiagnosing('could not read the events'),
    });

    const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
    const result = await toolkit.validate(cx, { online: true });

    expect(result.pluginReports).toEqual([expect.objectContaining({
      pluginName: 'CloudFormation',
      preamble: 'Stack Stack1: error diagnosing: could not read the events',
      violations: [],
    })]);
    const message = ioHost.notifySpy.mock.calls.map(([m]) => m).find((m) => m.code === 'CDK_TOOLKIT_E9600')?.message;
    expect(message).toContain('Stack Stack1: error diagnosing: could not read the events');
  });

  describe('onlineWarnings', () => {
    /**
     * An online diagnosis with one fatal problem and one warning on the same stack.
     *
     * Like the real diagnoser, only reports the warning if warnings are asked for.
     */
    function givenProblemAndWarning() {
      jest.spyOn(cfnApi, 'createValidationChangeSet').mockImplementation(async (_ioHelper, options) => ({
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
          options.includeWarnings ? [
            {
              stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
              topLevelStackHierarchicalId: 'Stack1',
              parentStackLogicalIds: [],
              logicalId: 'MyBucket',
              message: 'Bucket name may already be taken',
              errorCode: 'NameConflictValidation',
              sourceTrace: undefined,
            },
          ] : [],
        ),
      }));
    }

    /**
     * An online diagnosis with nothing but a warning.
     *
     * Like the real diagnoser, only reports the warning if warnings are asked for.
     */
    function givenWarningOnly() {
      jest.spyOn(cfnApi, 'createValidationChangeSet').mockImplementation(async (_ioHelper, options) => ({
        changeSet: { $metadata: {} } as any,
        diagnosis: Diagnosis.noProblem(options.includeWarnings ? [
          {
            stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/Stack1',
            topLevelStackHierarchicalId: 'Stack1',
            parentStackLogicalIds: [],
            logicalId: 'MyBucket',
            message: 'Bucket name may already be taken',
            errorCode: 'NameConflictValidation',
            sourceTrace: undefined,
          },
        ] : []),
      }));
    }

    test('drops the warnings but keeps the fatal problems', async () => {
      givenProblemAndWarning();

      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.validate(cx, { online: true, onlineWarnings: false });

      expect(result.conclusion).toBe('failure');
      expect(result.pluginReports[0].violations).toEqual([
        expect.objectContaining({ severity: 'fatal', ruleName: 'PropertyValidation' }),
      ]);
    });

    test.each([undefined, true])('keeps the warnings when %p', async (onlineWarnings) => {
      givenProblemAndWarning();

      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.validate(cx, { online: true, onlineWarnings });

      expect(result.pluginReports[0].violations.map((v) => v.severity)).toEqual(['fatal', 'warning']);
    });

    test('tells once how to hide CloudFormation warnings, instead of offering to acknowledge each one', async () => {
      givenWarningOnly();

      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.validate(cx, { online: true });

      const message = ioHost.notifySpy.mock.calls.map(([m]) => m).find((m) => m.code === 'CDK_TOOLKIT_E9600')?.message;
      expect(message).toContain("Acknowledge all CloudFormation warnings with '--no-online-warnings'");
      expect(message).not.toContain("Acknowledge with '");
    });

    test('does not mention hiding CloudFormation warnings if there are none', async () => {
      givenProblemAndWarning();

      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      await toolkit.validate(cx, { online: true, onlineWarnings: false });

      const message = ioHost.notifySpy.mock.calls.map(([m]) => m).find((m) => m.code === 'CDK_TOOLKIT_E9600')?.message;
      expect(message).not.toContain('--no-online-warnings');
    });

    test('a stack with nothing but hidden warnings produces no report output in the CLI', async () => {
      givenWarningOnly();

      const cx = await cdkOutFixture(toolkit, 'stack-with-bucket');
      const result = await toolkit.validate(cx, { online: true, onlineWarnings: false });

      // Nothing left to report: no empty CloudFormation report goes out, and `cdk validate` passes.
      expect(result.conclusion).toBe('success');
      expect(result.pluginReports).toHaveLength(0);
    });

    test('does not hide warnings reported by an offline plugin', async () => {
      givenWarningOnly();

      // The offline fixture reports its own violations from a validation-report.json.
      const cx = await cdkOutFixture(toolkit, 'stack-with-validation-report');
      const result = await toolkit.validate(cx, { online: true, onlineWarnings: false });

      expect(result.pluginReports.map((r) => r.pluginName)).toEqual(['TestPlugin', 'Construct Annotations']);
      expect(result.pluginReports[0].violations).toHaveLength(1);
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
