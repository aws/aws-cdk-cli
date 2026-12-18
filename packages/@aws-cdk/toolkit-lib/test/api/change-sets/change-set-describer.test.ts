import type { DescribeChangeSetCommandOutput } from '@aws-sdk/client-cloudformation';
import { DescribeChangeSetCommand } from '@aws-sdk/client-cloudformation';
import type { TracedResourceError } from '../../../lib/actions/diagnose';
import type { ICloudFormationClient } from '../../../lib/api/aws-auth/private';
import type { ChangeSetDescriberProps } from '../../../lib/api/change-sets';
import { ChangeSetDescriber } from '../../../lib/api/change-sets';
import { Diagnosis } from '../../../lib/api/diagnosing/diagnosis';
import type { CloudFormationStackDiagnoser } from '../../../lib/api/diagnosing/stack-diagnoser';
import { testStack } from '../../_helpers/assembly';
import { jsonWithStackName, parameterValueChange } from '../../_helpers/json-parameter';
import { MockSdk, mockCloudFormationClient, restoreSdkMocksToDefault } from '../../_helpers/mock-sdk';
import { TestIoHost } from '../../_helpers/test-io-host';

const ioHost = new TestIoHost();
const ioHelper = ioHost.asHelper('diff');
const diagnoser = { diagnoseChangeSet: async () => ({ type: 'no-problem' }) } as unknown as CloudFormationStackDiagnoser;

/**
 * A diagnoser that always returns the given diagnosis, whatever the change set looks like.
 */
function diagnoserReturning(diagnosis: Diagnosis): CloudFormationStackDiagnoser {
  return { diagnoseChangeSet: async () => diagnosis } as unknown as CloudFormationStackDiagnoser;
}

function tracedError(overrides: Partial<TracedResourceError> = {}): TracedResourceError {
  return {
    stackArn: 'arn:aws:cloudformation:us-east-1:123456789012:stack/my-stack/guid',
    topLevelStackHierarchicalId: 'my-stack',
    parentStackLogicalIds: [],
    logicalId: 'MyBucket',
    resourceType: 'AWS::S3::Bucket',
    message: 'bucket name may be taken',
    errorCode: 'NameConflictValidation',
    sourceTrace: undefined,
    ...overrides,
  };
}

/**
 * The warning CloudFormation adds to `StatusReason` when it dropped data from a response that was
 * requested with `IncludePropertyValues`. See https://github.com/aws/aws-cdk-cli/issues/1780
 */
const INCOMPLETE_DATA_WARNING = '[WARN] --include-property-values option can return incomplete ChangeSet data because: Logical Id: DataSource, failed property validation';

let cfn: ICloudFormationClient;

beforeEach(() => {
  restoreSdkMocksToDefault();
  cfn = new MockSdk().cloudFormation();
});

function describer(props: Partial<ChangeSetDescriberProps> = {}) {
  return new ChangeSetDescriber({
    cfn,
    ioHelper,
    stackNameOrArn: 'my-stack',
    changeSetNameOrArn: 'my-change-set',
    // Identical templates, so the template check never asks for a second description.
    templates: { deployed: {}, generated: {} },
    ...props,
  });
}

/**
 * Make DescribeChangeSet return `detailed` when property values are requested, and `plain` otherwise.
 *
 * The detailed response carries the incomplete-data warning, so that the describer goes looking for
 * what CloudFormation dropped.
 */
function mockFlaggedResponses(detailed: Partial<DescribeChangeSetCommandOutput>, plain: Partial<DescribeChangeSetCommandOutput>) {
  mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).resolves({
    Status: 'CREATE_COMPLETE',
    StatusReason: INCOMPLETE_DATA_WARNING,
    ...detailed,
  });
  mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: false }).resolves({ Status: 'CREATE_COMPLETE', ...plain });
}

function plainDescribeCalls() {
  return mockCloudFormationClient.commandCalls(DescribeChangeSetCommand)
    .filter((call) => call.args[0].input.IncludePropertyValues === false);
}

describe('ChangeSetDescriber', () => {
  test('restores a resource change that CloudFormation dropped from the detailed response', async () => {
    // GIVEN - https://github.com/aws/aws-cdk-cli/issues/1780: with IncludePropertyValues,
    // CFN drops the ResourceChange, leaving only a WARN in StatusReason
    mockFlaggedResponses(
      {
        Changes: [],
      },
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'DataSource',
            ResourceType: 'AWS::QBusiness::DataSource',
            Replacement: 'False',
            Scope: ['Properties'],
            Details: [{
              Target: { Attribute: 'Properties', Name: 'Configuration', RequiresRecreation: 'Never' },
              Evaluation: 'Static',
              ChangeSource: 'DirectModification',
            }],
          },
        }],
      },
    );

    // WHEN
    const { changeSet: description } = await describer().waitForReport({ diagnoser });

    // THEN
    expect(description.Changes).toHaveLength(1);
    expect(description.Changes?.[0].ResourceChange?.LogicalResourceId).toEqual('DataSource');
    expect(description.Changes?.[0].ResourceChange?.Details?.[0].Target?.Name).toEqual('Configuration');
  });

  test('keeps the real status reason rather than the incomplete-data warning', async () => {
    // GIVEN - a change set that failed to create, described as incomplete. The real reason is what
    // tells the diagnoser this was an early validation failure, so the warning must not displace it.
    mockFlaggedResponses(
      { Status: 'FAILED', Changes: [] },
      { Status: 'FAILED', StatusReason: '(AWS::EarlyValidation::SomeError). Blah blah blah.', Changes: [] },
    );

    // WHEN
    const description = await describer().describeCurrentState();

    // THEN
    expect(description.StatusReason).toEqual('(AWS::EarlyValidation::SomeError). Blah blah blah.');
  });

  test('keeps the detailed change (with property values) when a resource is present in both responses', async () => {
    // GIVEN
    mockFlaggedResponses(
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'Bucket',
            ResourceType: 'AWS::S3::Bucket',
            BeforeContext: '{"Properties":{"BucketName":"old"}}',
            AfterContext: '{"Properties":{"BucketName":"new"}}',
            Details: [{
              Target: { Attribute: 'Properties', Name: 'BucketName', RequiresRecreation: 'Always', BeforeValue: 'old', AfterValue: 'new' },
              ChangeSource: 'DirectModification',
            }],
          },
        }],
      },
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'Bucket',
            ResourceType: 'AWS::S3::Bucket',
            Details: [{
              Target: { Attribute: 'Properties', Name: 'BucketName', RequiresRecreation: 'Always' },
              ChangeSource: 'DirectModification',
            }],
          },
        }],
      },
    );

    // WHEN
    const { changeSet: description } = await describer().waitForReport({ diagnoser });

    // THEN - no duplicates, and the value-carrying detailed change wins
    expect(description.Changes).toHaveLength(1);
    expect(description.Changes?.[0].ResourceChange?.BeforeContext).toEqual('{"Properties":{"BucketName":"old"}}');
    expect(description.Changes?.[0].ResourceChange?.Details).toHaveLength(1);
    expect(description.Changes?.[0].ResourceChange?.Details?.[0].Target?.BeforeValue).toEqual('old');
  });

  test('restores per-property change details dropped from the detailed response', async () => {
    // GIVEN - the resource is present in both, but the detailed response is missing a detail
    mockFlaggedResponses(
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'DataSource',
            Details: [{
              Target: { Attribute: 'Properties', Name: 'DisplayName', RequiresRecreation: 'Never', BeforeValue: 'a', AfterValue: 'b' },
              ChangeSource: 'DirectModification',
            }],
          },
        }],
      },
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'DataSource',
            Details: [
              {
                Target: { Attribute: 'Properties', Name: 'DisplayName', RequiresRecreation: 'Never' },
                ChangeSource: 'DirectModification',
              },
              {
                Target: { Attribute: 'Properties', Name: 'Configuration', RequiresRecreation: 'Never' },
                ChangeSource: 'DirectModification',
              },
            ],
          },
        }],
      },
    );

    // WHEN
    const { changeSet: description } = await describer().waitForReport({ diagnoser });

    // THEN
    const details = description.Changes?.[0].ResourceChange?.Details;
    expect(details).toHaveLength(2);
    // the detail present in both keeps its detailed (value-carrying) version
    expect(details?.find((d) => d.Target?.Name === 'DisplayName')?.Target?.BeforeValue).toEqual('a');
    // the dropped detail is restored
    expect(details?.find((d) => d.Target?.Name === 'Configuration')).toBeDefined();
  });

  test('does not treat details with a different change source as the same change', async () => {
    // GIVEN
    mockFlaggedResponses(
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'Bucket',
            Details: [{
              Target: { Attribute: 'Properties', Name: 'BucketName', RequiresRecreation: 'Always' },
              Evaluation: 'Static',
              ChangeSource: 'DirectModification',
            }],
          },
        }],
      },
      {
        Changes: [{
          Type: 'Resource',
          ResourceChange: {
            Action: 'Modify',
            LogicalResourceId: 'Bucket',
            Details: [{
              Target: { Attribute: 'Properties', Name: 'BucketName', RequiresRecreation: 'Always' },
              Evaluation: 'Dynamic',
              ChangeSource: 'ParameterReference',
              CausingEntity: 'MyParam',
            }],
          },
        }],
      },
    );

    // WHEN
    const { changeSet: description } = await describer().waitForReport({ diagnoser });

    // THEN
    expect(description.Changes?.[0].ResourceChange?.Details).toHaveLength(2);
  });

  test('skips plain changes that cannot be correlated by logical id', async () => {
    // GIVEN
    mockFlaggedResponses(
      { Changes: [] },
      { Changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify' } }] },
    );

    // WHEN
    const { changeSet: description } = await describer().waitForReport({ diagnoser });

    // THEN
    expect(description.Changes).toHaveLength(0);
  });

  test('logs that it is describing the change set again', async () => {
    // GIVEN
    ioHost.level = 'debug';
    mockFlaggedResponses(
      { Changes: [] },
      { Changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'DataSource' } }] },
    );

    // WHEN
    await describer().describeCurrentState();

    // THEN
    expect(ioHost.notifySpy).toHaveBeenCalledWith(expect.objectContaining({
      level: 'debug',
      message: expect.stringContaining('was described with incomplete data'),
    }));
  });

  test('describes the change set a second time when CloudFormation flags the response as incomplete', async () => {
    // GIVEN
    mockFlaggedResponses({ Changes: [] }, { Changes: [] });

    // WHEN
    await describer().waitForReport({ diagnoser });

    // THEN
    expect(plainDescribeCalls()).toHaveLength(1);
  });

  test('does not describe the change set a second time when the response is not flagged', async () => {
    // GIVEN - a normal response, without the incomplete-data warning
    mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({ Status: 'CREATE_COMPLETE', Changes: [] });

    // WHEN
    await describer().waitForReport({ diagnoser });

    // THEN - a single describe, with property values
    const calls = mockCloudFormationClient.commandCalls(DescribeChangeSetCommand);
    expect(calls).toHaveLength(1);
    expect(calls[0].args[0].input.IncludePropertyValues).toBe(true);
  });

  describe('with the templates (https://github.com/aws/aws-cdk-cli/issues/2036)', () => {
    // A JSON string built with `Stack.toJsonString()` gains a key. Described with
    // IncludePropertyValues, CloudFormation can leave such a change out without a warning.
    const templates = {
      deployed: jsonParameterTemplate({ a: '1' }),
      generated: jsonParameterTemplate({ a: '1', b: '2' }),
    };

    test('describes a created change set again without property values when it would hide a template difference', async () => {
      // GIVEN - the change is missing with property values, and present without them
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true }).resolves({ Status: 'CREATE_COMPLETE', Changes: [] });
      mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: false }).resolves({ Status: 'CREATE_COMPLETE', Changes: [parameterValueChange('Param')] });

      // WHEN
      const { changeSet } = await describer({ templates }).waitForReport({ diagnoser });

      // THEN - what the first description left out is put back
      expect(changeSet.Changes).toEqual([parameterValueChange('Param')]);
    });

    test('does not describe a created change set again when it mentions every template difference', async () => {
      // GIVEN
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({ Status: 'CREATE_COMPLETE', Changes: [parameterValueChange('Param')] });

      // WHEN
      await describer({ templates }).waitForReport({ diagnoser });

      // THEN - a single describe, with property values
      expect(mockCloudFormationClient.commandCalls(DescribeChangeSetCommand)).toHaveLength(1);
    });
  });

  test('does not describe a second time for an ordinary status reason', async () => {
    // GIVEN - an empty change set: FAILED with a status reason, but no warning. This is the common
    // case for a no-op diff or deploy, so it must not cost a second call.
    mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({
      Status: 'FAILED',
      StatusReason: "The submitted information didn't contain changes.",
      Changes: [],
    });

    // WHEN
    await describer().describeCurrentState();

    // THEN
    expect(mockCloudFormationClient.commandCalls(DescribeChangeSetCommand)).toHaveLength(1);
  });

  test('does not describe a second time while the change set is still creating', async () => {
    // GIVEN - still creating on the first poll, flagged as incomplete even then (which we don't
    // expect CloudFormation to do, but we should not pay for it if it does)
    mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: true })
      .resolvesOnce({ Status: 'CREATE_IN_PROGRESS', StatusReason: INCOMPLETE_DATA_WARNING })
      .resolves({ Status: 'CREATE_COMPLETE', StatusReason: INCOMPLETE_DATA_WARNING, Changes: [] });
    mockCloudFormationClient.on(DescribeChangeSetCommand, { IncludePropertyValues: false }).resolves({ Status: 'CREATE_COMPLETE', Changes: [] });

    // WHEN
    await describer().waitForReport({ diagnoser });

    // THEN - the plain describe only happened for the terminal state, not for the in-progress poll
    expect(plainDescribeCalls()).toHaveLength(1);
  });

  test('always fetches all pages of changes', async () => {
    // GIVEN - the first page carries a NextToken
    mockCloudFormationClient.on(DescribeChangeSetCommand)
      .callsFake((input) => {
        if (input.NextToken) {
          return {
            Status: 'CREATE_COMPLETE',
            Changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'Second' } }],
          };
        }
        return {
          Status: 'CREATE_COMPLETE',
          NextToken: 'page-2',
          Changes: [{ Type: 'Resource', ResourceChange: { Action: 'Modify', LogicalResourceId: 'First' } }],
        };
      });

    // WHEN
    const description = await describer().describeCurrentState();

    // THEN - changes from both pages are present
    expect(description.Changes?.map((c) => c.ResourceChange?.LogicalResourceId).sort()).toEqual(['First', 'Second']);
  });

  describe('waitAndThrowOnProblem', () => {
    const stackArtifact = testStack({ stackName: 'my-stack' });

    const failedChangeSet: Partial<DescribeChangeSetCommandOutput> = {
      Status: 'FAILED',
      StatusReason: '(AWS::EarlyValidation::SomeError). Blah blah blah.',
      ChangeSetName: 'my-change-set',
      Changes: [],
    };

    /**
     * The early validation problem the diagnoser finds, optionally alongside warnings.
     */
    function problem(warnings?: TracedResourceError[]): Diagnosis {
      return Diagnosis.problem(
        { type: 'early-validation', changeSetName: 'my-change-set' },
        [tracedError({ logicalId: 'MyQueue', resourceType: 'AWS::SQS::Queue', message: 'Required property [QueueName] not found', errorCode: 'PropertyValidation' })],
        warnings,
      );
    }

    const warning = tracedError({ logicalId: 'MyBucket', message: 'bucket name may be taken' });

    /**
     * An IoHost that strips the ANSI codes the validation report formatter adds, so the assertions
     * can look at the rendered text.
     */
    let reportHost: TestIoHost;

    /**
     * The validation report of the findings, as the user would see it.
     */
    function reportedViolations(): string | undefined {
      return reportHost.messages.find((m) => m.code === 'CDK_TOOLKIT_I9602')?.message;
    }

    beforeEach(() => {
      reportHost = new TestIoHost('info', true);
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves(failedChangeSet);
    });

    function reportingDescriber() {
      return describer({ ioHelper: reportHost.asHelper('deploy') });
    }

    test('reports the findings of a failed change set as a validation report', async () => {
      // WHEN
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(problem()),
        stackArtifact,
      })).rejects.toThrow();

      // THEN - the finding, at fatal severity, attributed to the resource it came from
      expect(reportedViolations()).toContain('FATAL Required property [QueueName] not found (CloudFormation)');
      expect(reportedViolations()).toContain('my-stack/MyQueue (MyQueue)');
    });

    test('the reported findings are not presented as acknowledgeable', async () => {
      // GIVEN - currently cannot acknowledge warnings is deploy, `--hide-online-warnings` only for validate
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(problem([warning])),
        stackArtifact,
      })).rejects.toThrow();

      // THEN
      expect(reportedViolations()).toContain('Rule CloudFormation::PropertyValidation');
      expect(reportedViolations()).toContain('Rule CloudFormation::NameConflictValidation');
      expect(reportedViolations()).not.toContain('--hide-online-warnings');
    });

    test('throws the caption only, because the details went out in the report', async () => {
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(problem()),
        stackArtifact,
      })).rejects.toThrow(expect.objectContaining({
        message: 'Early validation failed for change set my-change-set',
        deploymentErrorCode: 'PropertyValidation',
      }));
    });

    test('reports the warnings of a change set that failed to create, alongside its problems', async () => {
      // WHEN
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(problem([warning])),
        stackArtifact,
      })).rejects.toThrow();

      // THEN - both severities, the fatal one first
      expect(reportedViolations()).toContain('FATAL Required property [QueueName] not found');
      expect(reportedViolations()).toContain('WARNING bucket name may be taken');
    });

    test('reports the warnings of a change set that was created successfully, without failing', async () => {
      // GIVEN - a change set that created fine but whose events carried a WARN-level finding
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({ Status: 'CREATE_COMPLETE', ChangeSetName: 'my-change-set', Changes: [] });

      // WHEN
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(Diagnosis.noProblem([warning])),
        stackArtifact,
      })).resolves.toBeDefined();

      // THEN
      expect(reportedViolations()).toContain('WARNING bucket name may be taken');
    });

    test('reports the findings before throwing', async () => {
      // GIVEN - a caller that renders messages as they arrive sees nothing if we throw first
      let notifiedBeforeThrow = false;

      // WHEN
      await reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(problem()),
        stackArtifact,
      }).catch(() => {
        notifiedBeforeThrow = reportHost.notifySpy.mock.calls.some(([m]) => m.code === 'CDK_TOOLKIT_I9602');
      });

      // THEN
      expect(notifiedBeforeThrow).toBe(true);
    });

    test('reports nothing for a change set that created cleanly', async () => {
      // GIVEN
      mockCloudFormationClient.on(DescribeChangeSetCommand).resolves({ Status: 'CREATE_COMPLETE', ChangeSetName: 'my-change-set', Changes: [] });

      // WHEN
      await reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(Diagnosis.noProblem()),
        stackArtifact,
      });

      // THEN
      expect(reportedViolations()).toBeUndefined();
    });

    test('reports nothing when the diagnosis itself failed', async () => {
      // WHEN
      await expect(reportingDescriber().waitAndThrowOnProblem({
        diagnoser: diagnoserReturning(Diagnosis.errorDiagnosing('could not reach DescribeEvents')),
        stackArtifact,
      })).rejects.toThrow('could not reach DescribeEvents');

      // THEN
      expect(reportedViolations()).toBeUndefined();
    });
  });
});

/**
 * A template with one SSM parameter whose value is `Stack.toJsonString({ stack: Aws.STACK_NAME, ...values })`.
 */
function jsonParameterTemplate(values: Record<string, string>) {
  return {
    Resources: {
      Param: {
        Type: 'AWS::SSM::Parameter',
        Properties: {
          Type: 'String',
          Value: jsonWithStackName(values),
        },
      },
    },
  };
}
