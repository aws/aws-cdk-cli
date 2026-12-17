import type { DiagnosedStack, StackDiagnosis, TracedResourceError } from '../../../lib/actions/diagnose';
import { Diagnosis } from '../../../lib/api/diagnosing/diagnosis';
import { policyViolationFromEarlyValidation, hostMessageFromDiagnosis } from '../../../lib/api/diagnosing/diagnosis-formatting';
import type { ActionLessMessage } from '../../../lib/api/io/private';
import { DeploymentError } from '../../../lib/toolkit/toolkit-error';
import { testStack } from '../../_helpers/assembly';

function toDiagnosis(result: StackDiagnosis): Diagnosis {
  switch (result.type) {
    case 'no-problem':
      return Diagnosis.noProblem();
    case 'problem':
      return Diagnosis.problem(result.detectedBy, result.problems);
    case 'error-diagnosing':
      return Diagnosis.errorDiagnosing(result.message);
  }
}

function diagnosedStack(stackName: string, result: StackDiagnosis): DiagnosedStack {
  return { stackName, hierarchicalId: stackName, result };
}

function tracedError(overrides: Partial<TracedResourceError> = {}): TracedResourceError {
  return {
    stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/MyStack/guid',
    topLevelStackHierarchicalId: 'MyStack',
    parentStackLogicalIds: [],
    logicalId: 'MyBucket',
    resourceType: 'AWS::S3::Bucket',
    message: 'Access Denied',
    sourceTrace: undefined,
    ...overrides,
  };
}

describe('hostMessageFromDiagnosis', () => {
  test('no-problem', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', { type: 'no-problem' }));
    expect(redactTime(msg)).toMatchSnapshot();
    expect(msg.code).toBe('CDK_TOOLKIT_I9500');
  });

  test('error-diagnosing', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'error-diagnosing',
      message: 'Something went wrong',
    }));
    expect(redactTime(msg)).toMatchSnapshot();
    expect(msg.code).toBe('CDK_TOOLKIT_W9501');
  });

  test('deployment failure with resource errors', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'Resource update failed' },
      problems: [
        tracedError({ logicalId: 'MyBucket', message: 'Access Denied', resourceType: 'AWS::S3::Bucket' }),
        tracedError({ logicalId: 'MyFunc', message: 'Handler error: timeout', resourceType: 'AWS::Lambda::Function' }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
    expect(msg.code).toBe('CDK_TOOLKIT_E9500');
  });

  test('deployment failure with additional diagnostic context', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'CREATE_FAILED', statusReason: 'Resource creation failed' },
      problems: [
        tracedError({
          logicalId: 'Service',
          resourceType: 'AWS::ECS::Service',
          message: "Error occurred during operation 'ECS Deployment Circuit Breaker was triggered'.",
          additionalContext: [
            {
              source: 'ECS Stopped Tasks',
              messages: [
                'Task stopped: CannotPullContainerError: image not found',
                '(2 other failed task(s) not shown)',
              ],
              link: 'https://us-east-1.console.aws.amazon.com/ecs/v2/clusters/c/services/s/tasks',
              linkLabel: 'Tasks',
            },
            {
              source: 'CloudWatch Logs',
              messages: ['No CloudWatch Logs found.'],
            },
          ],
        }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
    // The self-describing message and the labeled link must appear...
    expect(msg.message).toContain('Task stopped: CannotPullContainerError: image not found');
    expect(msg.message).toContain('Tasks: https://us-east-1.console.aws.amazon.com/ecs/v2/clusters/c/services/s/tasks');
    expect(msg.message).toContain('No CloudWatch Logs found.');
    // ...but the structured `source` identifiers must NOT be rendered as headers.
    expect(msg.message).not.toContain('ECS Stopped Tasks');
    expect(msg.message).not.toContain('CloudWatch Logs:');
  });

  test('deployment failure without resource errors', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'Resource update failed' },
      problems: [],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('change set failure with resource errors', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'change-set', changeSetName: 'cdk-deploy-cs', changeSetStatus: 'FAILED', statusReason: 'Template error' },
      problems: [
        tracedError({ logicalId: 'MyBucket', message: 'Invalid property', resourceType: 'AWS::S3::Bucket' }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('change set failure with multiple errors for the same resource', () => {
    const diagnosis = {
      type: 'problem',
      detectedBy: {
        type: 'early-validation',
        changeSetName: 'my-cs',
      },
      problems: [
        {
          errorCode: 'PROPERTY_VALIDATION_VALIDATION_ERROR',
          logicalId: 'BadPolicy',
          message: 'Required property [PolicyDocument] not found (at /Resources/BadPolicy/Properties)',
          parentStackLogicalIds: [],
          physicalId: undefined,
          resourceType: 'AWS::IAM::Policy',
          sourceTrace: undefined,
          stackArn: '',
          topLevelStackHierarchicalId: 'TestStack',
        },
        {
          errorCode: 'PROPERTY_VALIDATION_VALIDATION_ERROR',
          logicalId: 'BadPolicy',
          message: 'Required property [PolicyName] not found (at /Resources/BadPolicy/Properties)',
          parentStackLogicalIds: [],
          physicalId: undefined,
          resourceType: 'AWS::IAM::Policy',
          sourceTrace: undefined,
          stackArn: '',
          topLevelStackHierarchicalId: 'TestStack',
        },
      ],
    } satisfies StackDiagnosis;

    // THEN
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', diagnosis));
    // Want to see both errors represented in the output
    expect(msg.message).toMatchSnapshot();
    expect(msg.message).toContain('[PolicyDocument]');
    expect(msg.message).toContain('[PolicyName]');
  });

  test('change set failure without resource errors', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'change-set', changeSetName: 'cdk-deploy-cs', changeSetStatus: 'FAILED', statusReason: 'Template format error' },
      problems: [],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('early validation failure with resource errors', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'early-validation', changeSetName: 'cdk-deploy-cs' },
      problems: [
        tracedError({ logicalId: 'MyBucket', message: 'Resource already exists (at /Resources/MyBucket)', resourceType: 'AWS::S3::Bucket' }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('resource error with source trace', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'failed' },
      problems: [
        tracedError({
          logicalId: 'MyBucket',
          message: 'Access Denied',
          sourceTrace: {
            constructPath: 'MyStack/MyBucket/Resource',
            creationStackTrace: ['at new Bucket (lib/bucket.ts:42)', 'at new MyStack (lib/stack.ts:10)'],
          },
        }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('resource error in nested stack without source trace', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'failed' },
      problems: [
        tracedError({
          logicalId: 'MyBucket',
          parentStackLogicalIds: ['NestedStackA'],
          message: 'Access Denied',
          sourceTrace: undefined,
        }),
      ],
    }));
    expect(redactTime(msg)).toMatchSnapshot();
  });

  test('warnings are not rendered for a healthy stack', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'no-problem',
      warnings: [tracedError({ message: 'Bucket name may already be taken' })],
    }));

    expect(msg.code).toBe('CDK_TOOLKIT_I9500');
    expect(msg.message).not.toContain('Bucket name may already be taken');
  });

  test('warnings are not rendered among the problems of a failed stack', () => {
    const msg = hostMessageFromDiagnosis(diagnosedStack('MyStack', {
      type: 'problem',
      detectedBy: { type: 'early-validation', changeSetName: 'cdk-deploy-cs' },
      problems: [tracedError({ message: 'Required property [PolicyDocument] not found' })],
      warnings: [tracedError({ message: 'Bucket name may already be taken' })],
    }));

    expect(msg.code).toBe('CDK_TOOLKIT_E9500');
    expect(msg.message).toContain('Required property [PolicyDocument] not found');
    expect(msg.message).not.toContain('Bucket name may already be taken');
  });
});

describe('StackDiagnosis.withWarnings', () => {
  function problemDiagnosis() {
    return Diagnosis.problem(
      { type: 'early-validation', changeSetName: 'my-cs' },
      [tracedError({ message: 'Required property [PolicyDocument] not found' })],
    );
  }

  test.each([
    ['no-problem', () => Diagnosis.noProblem()],
    ['problem', () => problemDiagnosis()],
    ['error-diagnosing', () => Diagnosis.errorDiagnosing('could not look')],
  ])('a %s diagnosis has no warnings by default', (_name, make) => {
    expect(make().warnings).toEqual([]);
  });

  test('adding no warnings returns the same diagnosis', () => {
    const diagnosis = Diagnosis.noProblem();

    expect(diagnosis.withWarnings([])).toBe(diagnosis);
  });

  test('warnings do not turn a healthy stack into a problem', () => {
    const diagnosis = Diagnosis.noProblem().withWarnings([tracedError({ message: 'Bucket name may already be taken' })]);

    expect(diagnosis.type).toBe('no-problem');
    expect(diagnosis.isNoProblem).toBe(true);
    expect(diagnosis.warnings).toEqual([expect.objectContaining({ message: 'Bucket name may already be taken' })]);
  });

  test('warnings accumulate over repeated calls, in the order they were added', () => {
    const diagnosis = Diagnosis.noProblem()
      .withWarnings([tracedError({ message: 'first' })])
      .withWarnings([tracedError({ message: 'second' }), tracedError({ message: 'third' })]);

    expect(diagnosis.warnings.map((w) => w.message)).toEqual(['first', 'second', 'third']);
  });

  test('warnings are carried alongside the problems of a failed diagnosis', () => {
    const diagnosis = problemDiagnosis().withWarnings([tracedError({ message: 'Bucket name may already be taken' })]);

    expect(diagnosis.result).toMatchObject({
      type: 'problem',
      detectedBy: { type: 'early-validation', changeSetName: 'my-cs' },
      problems: [expect.objectContaining({ message: 'Required property [PolicyDocument] not found' })],
      warnings: [expect.objectContaining({ message: 'Bucket name may already be taken' })],
    });
  });

  test('warnings do not replace the message of an error-diagnosing diagnosis', () => {
    const diagnosis = Diagnosis.errorDiagnosing('could not look').withWarnings([tracedError()]);

    expect(diagnosis.result).toMatchObject({
      type: 'error-diagnosing',
      message: 'could not look',
      warnings: [expect.anything()],
    });
  });
});

describe('StackDiagnosis.throwOnError', () => {
  test('does not throw for no-problem', () => {
    expect(() => toDiagnosis({ type: 'no-problem' }).throwOnError()).not.toThrow();
  });

  test('throws DeploymentError for error-diagnosing', () => {
    expect(() => toDiagnosis({
      type: 'error-diagnosing',
      message: 'Could not diagnose',
    }).throwOnError()).toThrow(DeploymentError);
  });

  test('throws DeploymentError with correct error code for deployment failure', () => {
    expect(() => toDiagnosis({
      type: 'problem',
      detectedBy: { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'failed' },
      problems: [tracedError({ errorCode: 'S3:AccessDenied' })],
    }).throwOnError()).toThrow(expect.objectContaining({
      deploymentErrorCode: 'S3:AccessDenied',
    }));
  });

  test('throws DeploymentError with default error code for change set failure', () => {
    expect(() => toDiagnosis({
      type: 'problem',
      detectedBy: { type: 'change-set', changeSetName: 'cs', changeSetStatus: 'FAILED', statusReason: 'err' },
      problems: [tracedError()],
    }).throwOnError()).toThrow(expect.objectContaining({
      deploymentErrorCode: 'ChangeSetCreationFailed',
    }));
  });

  test('throws DeploymentError with default error code for early validation failure', () => {
    expect(() => toDiagnosis({
      type: 'problem',
      detectedBy: { type: 'early-validation', changeSetName: 'cs' },
      problems: [tracedError()],
    }).throwOnError()).toThrow(expect.objectContaining({
      deploymentErrorCode: 'EarlyValidationFailure',
    }));
  });

  test('does not throw for no-problem with warnings', () => {
    const diagnosis = Diagnosis.noProblem().withWarnings([tracedError({ message: 'Bucket name may already be taken' })]);

    expect(() => diagnosis.throwOnError()).not.toThrow();
  });

  test('throws for a problem with warnings, and keeps the warnings out of the error message', () => {
    const diagnosis = Diagnosis.problem(
      { type: 'early-validation', changeSetName: 'cs' },
      [tracedError({ message: 'Required property [PolicyDocument] not found' })],
    ).withWarnings([tracedError({ message: 'Bucket name may already be taken' })]);

    expect(() => diagnosis.throwOnError()).toThrow(DeploymentError);
    try {
      diagnosis.throwOnError();
    } catch (e: any) {
      expect(e.message).toContain('Required property [PolicyDocument] not found');
      expect(e.message).not.toContain('Bucket name may already be taken');
    }
  });

  test('throws its own message for error-diagnosing with warnings', () => {
    const diagnosis = Diagnosis.errorDiagnosing('could not look').withWarnings([tracedError()]);

    expect(() => diagnosis.throwOnError()).toThrow(expect.objectContaining({
      deploymentErrorCode: 'ErrorDiagnosisFailed',
      message: 'could not look',
    }));
  });
});

describe('policyViolationFromEarlyValidation', () => {
  const stack = testStack({ stackName: 'MyStack' });

  const problemWithWarning = Diagnosis.problem(
    { type: 'early-validation', changeSetName: 'cdk-deploy-cs' },
    [tracedError({ logicalId: 'BadPolicy', message: 'Required property [PolicyDocument] not found', errorCode: 'PropertyValidation' })],
  ).withWarnings([
    tracedError({ logicalId: 'MyBucket', message: 'Bucket name may already be taken', errorCode: 'NameConflictValidation' }),
  ]).result;

  test('renders problems as fatal violations and warnings as warning violations', () => {
    const violations = policyViolationFromEarlyValidation(problemWithWarning, stack, {});

    expect(violations).toEqual([
      expect.objectContaining({ severity: 'fatal', ruleName: 'PropertyValidation' }),
      expect.objectContaining({ severity: 'warning', ruleName: 'NameConflictValidation' }),
    ]);
  });

  test('marks every violation as coming from a deployment when asked', () => {
    const violations = policyViolationFromEarlyValidation(problemWithWarning, stack, { fromDeploy: true });

    expect(violations.map((v) => v.ruleMetadata)).toEqual([
      { 'cdk:fromDeploy': 'true' },
      { 'cdk:fromDeploy': 'true' },
    ]);
  });

  test('leaves the deployment marker off by default, so `cdk validate` warnings stay acknowledgeable', () => {
    const violations = policyViolationFromEarlyValidation(problemWithWarning, stack, {});

    expect(violations.map((v) => v.ruleMetadata)).toEqual([undefined, undefined]);
  });

  test('drops the warnings but keeps the problems when warnings are hidden', () => {
    const violations = policyViolationFromEarlyValidation(problemWithWarning, stack, { removeWarnings: true });

    expect(violations).toEqual([
      expect.objectContaining({ severity: 'fatal', ruleName: 'PropertyValidation' }),
    ]);
  });

  test('a healthy diagnosis contributes nothing but its warnings', () => {
    const diagnosis = Diagnosis.noProblem().withWarnings([tracedError({ message: 'Bucket name may already be taken' })]).result;

    const violations = policyViolationFromEarlyValidation(diagnosis, stack, { fromDeploy: true });

    expect(violations).toEqual([expect.objectContaining({ severity: 'warning' })]);
  });

  test('a diagnosis that itself failed contributes nothing', () => {
    // There are no problems to report on an `error-diagnosing` result, and reading `problems` off
    // of it must not blow up.
    const diagnosis = Diagnosis.errorDiagnosing('could not reach DescribeEvents').result;

    expect(policyViolationFromEarlyValidation(diagnosis, stack, { fromDeploy: true })).toEqual([]);
  });

  test('a diagnosis with nothing at all yields no violations', () => {
    expect(policyViolationFromEarlyValidation(Diagnosis.noProblem().result, stack, { fromDeploy: true })).toEqual([]);
  });
});

describe('throwOnError({ detailsReportedSeparately })', () => {
  const earlyValidationFailure = Diagnosis.problem(
    { type: 'early-validation', changeSetName: 'cdk-deploy-cs' },
    [tracedError({ logicalId: 'BadPolicy', message: 'Required property [PolicyDocument] not found' })],
  );

  test('an early validation failure throws the caption only, leaving the details to the report', () => {
    expect(() => earlyValidationFailure.throwOnError({ detailsReportedSeparately: true })).toThrow(expect.objectContaining({
      message: 'Early validation failed for change set cdk-deploy-cs',
      deploymentErrorCode: 'EarlyValidationFailure',
    }));
  });

  test.each([undefined, { detailsReportedSeparately: false }])('an early validation failure throws the details with %p', (options) => {
    expect(() => earlyValidationFailure.throwOnError(options)).toThrow(/Required property \[PolicyDocument\] not found/);
  });

  test('a change set failure keeps its details: they are not reported separately', () => {
    const diagnosis = Diagnosis.problem(
      { type: 'change-set', changeSetName: 'cdk-deploy-cs', changeSetStatus: 'FAILED', statusReason: 'Template error' },
      [tracedError({ message: 'Invalid property' })],
    );

    expect(() => diagnosis.throwOnError({ detailsReportedSeparately: true })).toThrow(/Invalid property/);
  });

  test('a deployment failure keeps its details: they are not reported separately', () => {
    const diagnosis = Diagnosis.problem(
      { type: 'deployment', stackStatus: 'UPDATE_FAILED', statusReason: 'Resource update failed' },
      [tracedError({ message: 'Access Denied' })],
    );

    expect(() => diagnosis.throwOnError({ detailsReportedSeparately: true })).toThrow(/Access Denied/);
  });

  test('a healthy diagnosis still does not throw', () => {
    expect(() => Diagnosis.noProblem().throwOnError({ detailsReportedSeparately: true })).not.toThrow();
  });
});

function redactTime<A extends ActionLessMessage<any>>(msg: A): A {
  (msg as any).time = new Date(0);
  return msg;
}
