import type { ChangeSetSummary, HookResultSummary, Stack } from '@aws-sdk/client-cloudformation';
import { ChangeSetStatus, ChangeType, DetailedStatus } from '@aws-sdk/client-cloudformation';
import type { ChangeSetResourceError } from './changeset-error-fetcher';
import { ChangeSetResourceErrorFetcher, describeEventsUnavailableAdvice, resourceErrorFromOperationEvent } from './changeset-error-fetcher';
import { attributedCloudTrailContexts, investigateStackViaCloudTrail } from './cloudtrail-investigation';
import { Diagnosis } from './diagnosis';
import { explainKnownError } from './known-errors';
import { investigateResource } from './resource-investigation';
import type { AdditionalDiagnosticContext, StackProblemSource, TracedResourceError } from '../../actions/diagnose';
import type { ICloudFormationClient, SDK } from '../aws-auth/sdk';
import { describeAllChangeSetPages } from '../change-sets';
import type { EnvironmentResources } from '../environment';
import type { IoHelper } from '../io/private/io-helper';
import type { ISourceTracer } from '../source-tracing/private/source-tracing';
import { PollRange, StackEventPoller } from '../stack-events';
import { fetchHookResultDetails, formatHookResultDetails, isFailedHookStatus, normalizeHookMessage } from '../stack-events/hook-result-details';
import type { ResourceError, ResourceErrors } from '../stack-events/resource-errors';
import { StackStatus } from '../stack-events/stack-status';

export interface CloudFormationStackDiagnoserProps {
  readonly sdk: SDK;
  readonly envResources?: EnvironmentResources;
  readonly sourceTracer: ISourceTracer;
  readonly ioHelper: IoHelper;
  readonly topLevelStackHierarchicalId: string;

  /**
   * Optionally: a function to return an SDK that can be used for additional
   * (readonly) exploratory calls.
   *
   * Typically, this should be an SDK that is primed with the "lookup" role, or similar.
   *
   * This is necessary because the "deploy" role will not typically have permissions to
   * do very much.
   *
   * Regardless, if lookups of additional information fail, they are emitted at debug
   * level and their information is simply not added to the output.
   */
  readonly additionalExplorationSdkProvider?: SdkProvider;

  /**
   * Whether to fetch the failure details of hooks that failed resources, via the
   * `GetHookResult` API, and attach them to the diagnosis.
   *
   * During a deployment the activity stream already shows these details live, so
   * `cdk deploy` leaves this off to avoid repeating them. `cdk diagnose` has no
   * live stream and enables it.
   *
   * @default false
   */
  readonly fetchHookFailureDetails?: boolean;

  /**
   * Whether or not to include warnings in the diagnosis.
   *
   * @default false
   */
  readonly includeWarnings?: boolean;
}

export type SdkProvider = () => Promise<SDK>;

/**
 * Diagnose a stack's failed state
 *
 * - First, determine the stack's state.
 * - If it is in a failed state, we started a deployment that failed. Describe the stack
 *   events, and try to determine the root cause from that.
 * - If it is in a normal state, see if there are any failed change sets. Either
 *   get the failure message from the change set, or get the failure events from
 *   the change set (early validation).
 *
 * This class works at the CloudFormation level, and does not deal with tracing
 * CloudFormation errors to construct code sources yet.
 */
/**
 * Options that affect how a diagnosis is performed.
 */
export interface DiagnoseOptions {
  /**
   * Whether CloudFormation rollback is enabled for this deployment.
   *
   * When rollback is enabled, failed resources are torn down before we can
   * inspect their runtime state (e.g. ECS tasks), so the investigation degrades
   * to durable sources and may suggest re-running with `--no-rollback`.
   *
   * @default true
   */
  readonly rollbackEnabled?: boolean;
}

export interface DiagnoseChangeSetOptions {
  /**
   * Report a change set that cannot be executed as a problem.
   *
   * By default only a change set that failed to create is a problem: one that contains no changes,
   * or that has since been deleted, is reported as healthy because for `deploy` those are normal
   * outcomes. Set this when you are about to execute the change set, so that anything other than
   * `CREATE_COMPLETE` is reported as a problem instead.
   *
   * @default false
   */
  readonly requireExecutable?: boolean;
}

export class CloudFormationStackDiagnoser {
  private readonly cfn: ICloudFormationClient;
  private parentStackLogicalIds: string[];
  private _additionalExplorationSdkPromise?: Promise<SDK | undefined>;
  private rollbackEnabled = true;

  constructor(private readonly props: CloudFormationStackDiagnoserProps) {
    this.cfn = this.props.sdk.cloudFormation();
    this.parentStackLogicalIds = [];
  }

  /**
   * Diagnose a stack's root cause given no pre-existing state
   */
  public async diagnoseFromFresh(stackName: string): Promise<Diagnosis> {
    try {
      const response = await this.cfn.describeStacks({ StackName: stackName });
      const stack = response.Stacks?.[0];
      if (!stack) {
        return Diagnosis.errorDiagnosing(`Stack with name ${stackName} not found`);
      }

      const status = StackStatus.fromStackDescription(stack);
      if (status.isInProgress) {
        return Diagnosis.errorDiagnosing(`Stack with name ${stackName} is currently being updated (${status.name}). Try again when it's finished.`);
      }

      if (status.isFailure || status.isRollbackSuccess) {
        return await this._diagnoseViaStackEvents(stack);
      }

      return await this._diagnoseChangeSetFailureFromStackName(stack);
    } catch (e: any) {
      return Diagnosis.errorDiagnosing(e.message);
    }
  }

  /**
   * Diagnose potential problems with the change set
   */
  public async diagnoseChangeSet(changeSet: ChangeSetSummary, options: DiagnoseChangeSetOptions = {}): Promise<Diagnosis> {
    try {
      return await this._diagnoseChangeSetFailure(changeSet, options);
    } catch (e: any) {
      return Diagnosis.errorDiagnosing(e.message);
    }
  }

  /**
   * Diagnose potential problems with the change set
   */
  public async diagnoseFromErrorCollection(
    errors: ResourceErrors,
    stack: Stack,
    allowFallback = true,
    options: DiagnoseOptions = {},
  ): Promise<Diagnosis> {
    this.rollbackEnabled = options.rollbackEnabled ?? true;
    if (errors.isEmpty()) {
      if (allowFallback) {
        // The monitor may not have seen failure events yet (race condition).
        // Fall back to polling stack events directly.
        try {
          return await this._diagnoseViaStackEvents(stack);
        } catch (e: any) {
          await this.props.ioHelper.defaults.debug(`Fallback diagnosis failed: ${e.message}`);
        }
      }
      return Diagnosis.noProblem();
    }

    return Diagnosis.problem(
      {
        type: 'deployment',
        stackStatus: stack.StackStatus ?? '',
        statusReason: stack.StackStatusReason ?? '',
      },
      await this.addCloudTrailContext(await this.enhanceErrors(errors.all), errors),
    );
  }

  /**
   * Run the stack-level CloudTrail investigation and attach its findings to the problems.
   *
   * One sweep per diagnosis (cdk diagnose or cdk deploy): the sweep covers the whole failure
   * window and correlates events to resources afterwards. A finding whose resource is itself
   * among the problems (matched by stack AND logical ID — logical IDs repeat across nested
   * stacks) is attached to that problem. Findings for other resources, and notes about the
   * scan itself, are labeled with the resource they belong to and reported at the stack
   * level. When run right after a deployment, the events may not be delivered yet, in which
   * case the output notifies the user.
   */
  private async addCloudTrailContext(problems: TracedResourceError[], errors: ResourceErrors): Promise<TracedResourceError[]> {
    const sdk = await this.additionalExplorationSdk();
    if (!sdk || problems.length === 0) {
      return problems;
    }

    let investigation;
    try {
      investigation = await investigateStackViaCloudTrail(sdk, errors.all, this.props.ioHelper, errors.principals);
    } catch (e: any) {
      await this.props.ioHelper.defaults.debug(`CloudTrail investigation failed: ${e.message}`);
      return problems;
    }
    if (!investigation) {
      return problems;
    }

    // Contexts whose resource is a reported problem attach to it; the rest are labeled with
    // their resource so they don't read as belonging to whatever problem carries them.
    const attachable = new Map<TracedResourceError, AdditionalDiagnosticContext[]>();
    const stackLevel: AdditionalDiagnosticContext[] = [];
    for (const attributed of attributedCloudTrailContexts(investigation)) {
      const problem = problems.find((p) => p.logicalId === attributed.logicalId && p.stackArn === attributed.stackArn);
      if (problem) {
        attachable.set(problem, [...(attachable.get(problem) ?? []), attributed.context]);
      } else {
        stackLevel.push({
          ...attributed.context,
          messages: attributed.context.messages.map((m) => `${attributed.description}: ${m}`),
        });
      }
    }
    if (investigation.notes.length > 0) {
      stackLevel.push({ source: 'CloudTrail', messages: investigation.notes });
    }

    return problems.map((p, i) => {
      const additional = [
        ...(attachable.get(p) ?? []),
        // Stack-level findings have no problem of their own to live under; report them once,
        // on the first problem, labeled with the resource they belong to.
        ...(i === 0 ? stackLevel : []),
      ];
      return additional.length > 0
        ? { ...p, additionalContext: [...(p.additionalContext ?? []), ...additional] }
        : p;
    });
  }

  /**
   * Diagnose a deployment failure via stack events
   *
   * This is the same logic that the deployment monitor uses.
   */
  private async _diagnoseViaStackEvents(stack: Stack): Promise<Diagnosis> {
    const poller = new StackEventPoller(this.cfn, {
      stackArn: stack.StackId!,
      initialPollRange: PollRange.mostRecentDeploymentAttempt(),
    });

    // Polling automatically updates the error collection, which is the main thing we care about.
    const polled = await poller.poll();

    // A stack operation can fail CloudFormation's own pre-provisioning validation (e.g. a resource name
    // that already exists). That produces no resource-level events in the stack event stream, only a
    // generic stack-level "Validation failed" event marked with the `VALIDATION_FAILED` detailed status.
    // The per-resource details are in `DescribeEvents`, queried by the operation that failed.
    //
    // The polled events can also come from nested stacks, and a nested stack's operation has its own
    // ID. So the event says which stack to query and which template to trace the errors against.
    const validationFailed = polled.find((e) => e.event.DetailedStatus === DetailedStatus.VALIDATION_FAILED && e.event.OperationId);
    if (poller.errors.isEmpty() && validationFailed) {
      const failedStackId = validationFailed.event.StackId ?? stack.StackId ?? '';
      const validationErrors = await this.fetchOperationValidationErrors(failedStackId, validationFailed.event.OperationId!);
      if (validationErrors.length > 0) {
        const parentLogicalIds = validationFailed.parentStackLogicalIds;
        const resourceErrors = validationErrors.map((e) => resourceErrorFromEarlyValidationError(failedStackId, parentLogicalIds, e));
        return Diagnosis.problem(
          {
            type: 'deployment',
            stackStatus: stack.StackStatus ?? '',
            statusReason: stack.StackStatusReason ?? '',
          },
          await this.enhanceErrors(resourceErrors),
        );
      }
    }

    return this.diagnoseFromErrorCollection(poller.errors, stack, false, { rollbackEnabled: this.rollbackEnabled });
  }

  /**
   * Fetch the validation errors of a failed stack operation, via `DescribeEvents`
   *
   * Best effort: if the API call fails (for example for lack of permissions), warn and
   * return an empty list so the caller falls back to the generic error.
   */
  private async fetchOperationValidationErrors(stackId: string, operationId: string): Promise<ChangeSetResourceError[]> {
    try {
      const events = await this.cfn.paginatedDescribeEvents({
        StackName: stackId,
        OperationId: operationId,
        Filters: { FailedEvents: true },
      });
      return events
        .filter((ev) => ev.EventType === 'VALIDATION_ERROR')
        .map(resourceErrorFromOperationEvent);
    } catch (e: any) {
      const advice = await describeEventsUnavailableAdvice(this.props.envResources);
      await this.props.ioHelper.defaults.warn(`Could not retrieve additional details about the validation failure (${e.message}). ${advice}`);
      return [];
    }
  }

  private async _diagnoseChangeSetFailureFromStackName(stack: Stack): Promise<Diagnosis> {
    const cs = (await this.cfn.listChangeSets({
      StackName: stack.StackId!,
    })).Summaries ?? [];

    const pending = cs.filter(x => x.Status === ChangeSetStatus.CREATE_IN_PROGRESS || x.Status === ChangeSetStatus.CREATE_PENDING);
    if (pending.length > 0) {
      return Diagnosis.errorDiagnosing(`Stack with name ${stack.StackName} has change sets currently being created (${pending[0].ChangeSetName}). Try again when it's finished.`);
    }

    const failed = cs.filter(x => x.Status === ChangeSetStatus.FAILED);
    if (failed.length === 0) {
      return Diagnosis.noProblem();
    }

    return this._diagnoseChangeSetFailure(failed[0]);
  }

  /**
   * Try to diagnose the reason that caused a changeset to fail to create
   *
   * There are a couple of different reasons this can happen, and we go through each of them in order.
   *
   * Usually this starts from trying to detect an error message pattern in the change set status reason,
   * and then potentially going to fetch additional information using additional API calls.
   */
  private async _diagnoseChangeSetFailure(changeSet: ChangeSetSummary, options: DiagnoseChangeSetOptions = {}): Promise<Diagnosis> {
    const diagnosis = await this._diagnoseChangeSetProblems(changeSet);

    // Nothing is wrong with the change set, but it still cannot be executed: it is either still
    // being created, contains no changes, or has been deleted. (A change set that *did* fail keeps
    // its own diagnosis, which explains the failure in much more detail than we could here.)
    if (options.requireExecutable && diagnosis.isNoProblem && changeSet.Status !== ChangeSetStatus.CREATE_COMPLETE) {
      return Diagnosis.problem({
        type: 'change-set-not-ready',
        changeSetName: changeSet.ChangeSetName ?? '',
        changeSetStatus: changeSet.Status ?? 'UNKNOWN',
        statusReason: changeSet.StatusReason ?? '',
      }, []);
    }

    return diagnosis;
  }

  /**
   * Fetch the early validation warnings of a change set that was created successfully.
   *
   * An early validation whose failure mode is `WARN` will not cause changeset creation to fail. The only
   * way to tell a changeset has warnings is to check `DescribeEvents` for any WARN level issues.
   *
   * Best-effort: if we fail to get access to the warnings, will report the issue at debug level since
   * missing warnings should not cause an otherwise health stack to fail.
   */
  private async _checkForChangeSetWarnings(changeSet: ChangeSetSummary): Promise<TracedResourceError[]> {
    try {
      const ev = await new ChangeSetResourceErrorFetcher(this.props.sdk, this.props.envResources)
        .fetchDetailsStructured(changeSet.ChangeSetName!, changeSet.StackName!);

      if (ev.type === 'could-not-check') {
        await this.props.ioHelper.defaults.debug(ev.message);
        return [];
      }

      return await this.tracedChangeSetIssues(changeSet, ev.warnings);
    } catch (e: any) {
      await this.props.ioHelper.defaults.debug(`Could not check change set ${changeSet.ChangeSetName} for early validation warnings: ${e.message}`);
      return [];
    }
  }

  /**
   * Turn change set issues (either errors or warnings) into source-traced resource errors.
   */
  private async tracedChangeSetIssues(
    changeSet: ChangeSetSummary,
    issues: readonly ChangeSetResourceError[],
  ): Promise<TracedResourceError[]> {
    return this.enhanceErrors(issues.map((i) => resourceErrorFromEarlyValidationError(changeSet.StackId ?? '', this.parentStackLogicalIds, i)));
  }

  private async _diagnoseChangeSetProblems(changeSet: ChangeSetSummary): Promise<Diagnosis> {
    if (changeSet.Status !== ChangeSetStatus.FAILED) {
      // check for warnings on successfully created changesets
      return changeSet.Status === 'CREATE_COMPLETE' && this.props.includeWarnings
        ? Diagnosis.noProblem(await this._checkForChangeSetWarnings(changeSet))
        : Diagnosis.noProblem();
    }

    if (changeSetHasNoChanges(changeSet)) {
      // This will lead to a change set that is FAILED but it's not actually a problem
      return Diagnosis.noProblem();
    }

    // We report early validation errors differently than generic changeset errors. Mostly
    // for historical reasons.
    const isEarlyValidationError = changeSet.StatusReason?.includes('AWS::EarlyValidation');
    if (isEarlyValidationError) {
      return this._reportChangeSetFailureFromEvents(changeSet, {
        type: 'early-validation',
        changeSetName: changeSet.ChangeSetName ?? '',
      });
    }

    // We will recurse into nested change sets if necessary.
    if (changeSet.StatusReason?.includes('Nested change set')) {
      return this._diagnoseNestedChangeSetFailure(changeSet);
    }

    // We special-case failed automatic imports. We know all the meat of the error details are in the
    // status reason, and nowhere else. We parse it specifically.
    const failedAutoErrors = this._tryDetectFailedAutoImport(changeSet);
    if (failedAutoErrors) {
      return Diagnosis.problem(
        {
          type: 'change-set',
          changeSetStatus: changeSet.Status ?? '',
          changeSetName: changeSet.ChangeSetName ?? '',
          statusReason: changeSet.StatusReason ?? '',
        },
        await this.enhanceErrors(failedAutoErrors),
      );
    }

    // Otherwise, a generic change set creation error where `DescribeEvents`
    // might or might not give additional information.
    return this._reportChangeSetFailureFromEvents(changeSet, {
      type: 'change-set',
      changeSetStatus: changeSet.Status ?? '',
      changeSetName: changeSet.ChangeSetName ?? '',
      statusReason: changeSet.StatusReason ?? '',
    });
  }

  /**
   * Try to read the resource-specific reasons for a changeset failure from `DescribeEvents`.
   *
   * If we couldn't read the events or there are 0 errors returned by that API, check whether
   * the change set was failed by CloudFormation Hooks and report those. Otherwise, return a
   * generic error.
   */
  private async _reportChangeSetFailureFromEvents(changeSet: ChangeSetSummary, detectedBy: StackProblemSource): Promise<Diagnosis> {
    const ev = await new ChangeSetResourceErrorFetcher(this.props.sdk, this.props.envResources)
      .fetchDetailsStructured(changeSet.ChangeSetName!, changeSet.StackName!);

    // if we have errors (and warnings) return them
    if (ev.type === 'resource-errors' && ev.errors.length > 0) {
      return Diagnosis.problem(
        detectedBy,
        await this.tracedChangeSetIssues(changeSet, ev.errors),
        this.props.includeWarnings ? await this.tracedChangeSetIssues(changeSet, ev.warnings) : [],
      );
    }

    // Otherwise, we will return a generic changeset error message. If there was a problem
    // checking, we log that for good measure but the result is the same.
    if (ev.type === 'could-not-check') {
      await this.props.ioHelper.defaults.warn(ev.message);
    }

    // The change set may have been failed by a CloudFormation Hook (e.g. a Lambda Hook
    // targeting change set operations). Those failures don't produce events; their
    // details are only available through the hook results APIs. If we can't fetch them
    // (e.g. lack of permissions), report the generic error with a warning attached, so
    // the user isn't left thinking there simply is no more detail to find.
    let hookErrors: ResourceError[] = [];
    let warnings: string[] = [];
    try {
      hookErrors = await this._changeSetHookErrors(changeSet);
    } catch (e: any) {
      const errorMessage = e instanceof Error ? e.message : String(e);
      warnings = [`Could not fetch extra hook failure detail for change set ${changeSet.ChangeSetName} (${errorMessage}). Run again with -v to see the full error.`];
    }
    if (hookErrors.length > 0) {
      return Diagnosis.problem(detectedBy, await this.enhanceErrors(hookErrors));
    }

    return this._nonSpecificChangeSetError(changeSet, detectedBy, warnings);
  }

  /**
   * Find the hooks that failed this change set, and return their failure details as resource errors.
   *
   * Failures of hooks with failure mode WARN don't fail a change set, so those are excluded.
   * Throws if hook results can't be listed (e.g. lack of permissions, or the API being
   * unavailable).
   */
  private async _changeSetHookErrors(changeSet: ChangeSetSummary): Promise<ResourceError[]> {
    const hookResults: HookResultSummary[] = (await this.cfn.listHookResults({
      TargetType: 'CHANGE_SET',
      TargetId: changeSet.ChangeSetId,
    })).HookResults ?? [];

    const failedHooks = hookResults.filter((r) => isFailedHookStatus(r.Status) && r.FailureMode === 'FAIL');

    const errors: ResourceError[] = [];
    for (const hook of failedHooks) {
      const details = await this._hookResultDetails(hook);
      errors.push({
        // It's about the stack, not a specific resource
        logicalId: undefined,
        message: `Hook '${hook.TypeName ?? 'unknown'}' failed${details ? `: ${details}` : ''}`,
        errorCode: 'HookFailed',
        parentStackLogicalIds: this.parentStackLogicalIds,
        stackArn: changeSet.StackId ?? '',
        physicalId: changeSet.StackId,
        resourceType: 'AWS::CloudFormation::Stack',
      });
    }
    return errors;
  }

  /**
   * Get the failure details for a hook result summary.
   *
   * Tries `GetHookResult` first, which includes annotations (Guard Hooks). Falls back
   * to the summary itself, whose `HookStatusReason` carries the details for other hooks.
   */
  private async _hookResultDetails(hook: HookResultSummary): Promise<string | undefined> {
    if (hook.HookResultId) {
      const details = await fetchHookResultDetails(this.cfn, hook.HookResultId, {
        ioHelper: this.props.ioHelper,
      });
      if (details) {
        return details;
      }
    }
    return formatHookResultDetails(hook);
  }

  private async enhanceErrors(errs: readonly ResourceError[]): Promise<TracedResourceError[]> {
    // We're not actually limiting this here. But we are making the assumption that the amount of resources
    // that will have errors are always pretty low in number.
    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    return Promise.all(errs.map((e) => this.enhanceError(e)));
  }

  private async enhanceError(err: ResourceError): Promise<TracedResourceError> {
    const sourceTracePromise = err.logicalId
      ? this.props.sourceTracer.traceResource(err.stackArn, err.parentStackLogicalIds, err.logicalId)
      : this.props.sourceTracer.traceStack(err.stackArn, err.parentStackLogicalIds);

    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    const [sourceTrace, additionalContext, hookContext] = await Promise.all([
      sourceTracePromise,
      this.investigateResourceBestEffort(err),
      this.hookFailureContext(err),
    ]);

    const allContext = [
      ...hookContext,
      ...explainKnownError(err),
      ...additionalContext,
      ...(err.warnings?.length ? [{ source: 'Warnings', messages: err.warnings }] : []),
    ];
    return {
      ...err,
      sourceTrace,
      topLevelStackHierarchicalId: this.props.topLevelStackHierarchicalId,
      ...(allContext.length > 0 ? { additionalContext: allContext } : {}),
    };
  }

  /**
   * Fetch the failure details of the hooks that caused the given resource error.
   *
   * The resource's own status reason only names the hooks that failed it (e.g.
   * "The following hook(s) failed: [X]"); the actual failure details live in the
   * hook results API. Falls back to the hook event's status reason if the fetch
   * fails or returns no details.
   *
   * Only active when `fetchHookFailureDetails` is set (i.e. for `cdk diagnose`);
   * during a deployment the activity stream already shows these details.
   */
  private async hookFailureContext(err: ResourceError): Promise<AdditionalDiagnosticContext[]> {
    if (!this.props.fetchHookFailureDetails) {
      return [];
    }
    const ret: AdditionalDiagnosticContext[] = [];
    for (const hook of err.hookFailures ?? []) {
      let details = hook.hookInvocationId
        ? await fetchHookResultDetails(this.cfn, hook.hookInvocationId, {
          ioHelper: this.props.ioHelper,
        })
        : undefined;
      details = details ?? (hook.hookStatusReason ? normalizeHookMessage(hook.hookStatusReason) : undefined);
      if (details) {
        ret.push({
          source: `CloudFormation Hook (${hook.hookType})`,
          messages: details.split('\n').map((line, i) => i === 0 ? `Hook '${hook.hookType}' failed: ${line}` : line),
        });
      }
    }
    return ret;
  }

  private async investigateResourceBestEffort(err: ResourceError) {
    const sdk = await this.additionalExplorationSdk();
    if (!sdk) {
      return [];
    }
    try {
      return await investigateResource(err, sdk, (msg) => this.props.ioHelper.defaults.debug(msg), {
        rollbackEnabled: this.rollbackEnabled,
      });
    } catch (e: any) {
      await this.props.ioHelper.defaults.debug(`Resource investigation failed: ${e.message}`);
      return [];
    }
  }

  /**
   * Build a generic stack error from the given change set information
   *
   * We can't point to a specific resource.
   *
   * @param warnings - Warnings to attach to the error (e.g. a note that hook detail couldn't
   * be fetched). Rendered after the main failure message, instead of appearing to precede or
   * replace it.
   */
  private async _nonSpecificChangeSetError(changeSet: ChangeSetSummary, detectedBy: StackProblemSource, warnings: string[] = []): Promise<Diagnosis> {
    return Diagnosis.problem(detectedBy, [
      await this.enhanceError({
        // It's about a stack
        logicalId: undefined,
        message: changeSet.StatusReason ?? '',
        parentStackLogicalIds: this.parentStackLogicalIds,
        stackArn: changeSet.StackId ?? '',
        physicalId: changeSet.StackId,
        resourceType: 'AWS::CloudFormation::Stack',
        warnings,
      }),
    ]);
  }

  /**
   * Look for nested change sets that have failed, and diagnose those.
   */
  private async _diagnoseNestedChangeSetFailure(changeSet: ChangeSetSummary): Promise<Diagnosis> {
    const nested = await this._findFailedNestedStack(changeSet);
    if (!nested) {
      // That's weird. Let's return the change set's status reason as a non-specific error
      return this._nonSpecificChangeSetError(changeSet, {
        type: 'change-set',
        changeSetName: changeSet.ChangeSetName ?? '',
        changeSetStatus: changeSet.Status ?? '',
        statusReason: changeSet.StatusReason ?? '',
      });
    }

    // Diagnosing only needs the status and which resources change, not property values.
    const nestedCs = await describeAllChangeSetPages(this.cfn, nested.stackArn, nested.changeSetArn, { includePropertyValues: false });

    const nestedDiag = new CloudFormationStackDiagnoser(this.props);
    nestedDiag.parentStackLogicalIds = [...this.parentStackLogicalIds, nested.logicalId];
    return nestedDiag._diagnoseChangeSetFailure(nestedCs);
  }

  private async _findFailedNestedStack(changeSet: ChangeSetSummary): Promise<{
    stackArn: string;
    changeSetArn: string;
    logicalId: string;
  } | undefined> {
    // The status reason only includes the change set ID, but we also need the stack name. The way to get this is
    // describe the current change set, then from the Changes find the stack whose ChangeSetId is mentioned in the
    // status reason, then look up that change set and recurse into a regular change set diagnosis.
    const resp = await describeAllChangeSetPages(this.cfn, changeSet.StackId!, changeSet.ChangeSetId!, { includePropertyValues: false });

    for (const change of resp.Changes ?? []) {
      if (change.Type === ChangeType.Resource && change.ResourceChange?.ResourceType === 'AWS::CloudFormation::Stack' && change.ResourceChange?.ChangeSetId && changeSet.StatusReason?.includes(change.ResourceChange?.ChangeSetId)) {
        return {
          changeSetArn: change.ResourceChange.ChangeSetId,
          stackArn: change.ResourceChange.PhysicalResourceId ?? '',
          logicalId: change.ResourceChange.LogicalResourceId ?? '',
        };
      }
    }

    return undefined;
  }

  /**
   * Try to parse failed auto-imports out from a change set status
   *
   * The pattern looks like this:
   *
   * ```
   * CloudFormation is attempting to import some resources because they already exist in your account. The resources must have the DeletionPolicy attribute set to 'Retain' or 'RetainExceptOnCreate' in the template for successful import. The affected resources are SomeBucketD5B70704 ({BucketName=zomaareenbucket})
   * ```
   *
   * Followed by
   *
   * ```
   * LogicalID ({Prop=Value,Prop=Value}), LogicalID ({Prop=Value}), ...
   * ```
   */
  private _tryDetectFailedAutoImport(changeSet: ChangeSetSummary): ResourceError[] | undefined {
    const message = changeSet.StatusReason;
    // Only enhance the specific CFN error about importing existing resources
    if (!message?.includes('CloudFormation is attempting to import some resources because they already exist in your account')) {
      return undefined;
    }

    const marker = 'The affected resources are ';
    const markerIndex = message.indexOf(marker);
    if (markerIndex === -1) {
      return undefined;
    }

    const ret: ResourceError[] = [];
    let remaining = message.slice(markerIndex + marker.length);
    while (remaining) {
      const endIx = remaining.indexOf('), ');
      const thisResource = endIx > -1 ? remaining.slice(0, endIx + 1) : remaining;
      remaining = remaining.slice(thisResource.length + 2);

      // thisResource = "LogicalId ({Prop=Value, Prop=Value})"
      const openParen = thisResource.indexOf('(');
      const logicalId = openParen > -1 ? thisResource.slice(0, openParen).trim() : undefined;

      ret.push({
        message: `Automatic import of existing resource ${thisResource} needs a DeletionPolicy of \'Retain\' or \'RetainExceptOnCreate\'. Set the removal policy to \'RemovalPolicy.RETAIN\' or \'RemovalPolicy.RETAIN_ON_UPDATE_OR_DELETE\' (See https://docs.aws.amazon.com/cdk/v2/guide/resources.html#resources-removal)`,
        parentStackLogicalIds: this.parentStackLogicalIds,
        stackArn: changeSet.StackId ?? '',
        errorCode: 'AutomaticImportNeedsRetain',
        logicalId,
      });
    }
    return ret;
  }

  /**
   * Return the additional exploration SDK, if available.
   */
  private additionalExplorationSdk(): Promise<SDK | undefined> {
    if (!this._additionalExplorationSdkPromise) {
      this._additionalExplorationSdkPromise = (async () => {
        try {
          return await this.props.additionalExplorationSdkProvider?.();
        } catch (e: any) {
          await this.props.ioHelper.defaults.debug(`Additional exploration SDK provider failed: ${e.message}`);
          return undefined;
        }
      })();
    }
    return this._additionalExplorationSdkPromise;
  }
}

/**
 * Return true if the given change set has no changes
 *
 * This must be determined from the status, not the 'Changes' array on the
 * object; the latter can be empty because no resources were changed, but if
 * there are changes to Outputs, the change set can still be executed.
 */
export function changeSetHasNoChanges(description: ChangeSetSummary) {
  const noChangeErrorPrefixes = [
    // Error message for a regular template
    "The submitted information didn't contain changes.",
    // Error message when a Transform is involved (see #10650)
    'No updates are to be performed.',
  ];

  return (
    description.Status === 'FAILED' && noChangeErrorPrefixes.some((p) => (description.StatusReason ?? '').startsWith(p))
  );
}

function resourceErrorFromEarlyValidationError(stackId: string, parentStackLogicalIds: string[], ev: ChangeSetResourceError): ResourceError {
  return {
    logicalId: ev.logicalId,
    physicalId: ev.physicalId,
    resourceType: ev.resourceType,
    message: `${ev.message} (at ${ev.documentPath})`,
    errorCode: `${ev.validationName}_${ev.eventType}`,
    parentStackLogicalIds,
    stackArn: stackId,
  };
}
