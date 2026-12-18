import type * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { PolicyViolationJson, PolicyViolationSeverity } from '@aws-cdk/cloud-assembly-schema';
import { ChangeSetStatus } from '@aws-sdk/client-cloudformation';
import { sideBySide, wrapText } from './format-utils';
import type { DiagnosedStack, StackDiagnosis, StackProblemSource, TracedResourceError } from '../../actions/diagnose';
import { sortByKey } from '../../util';
import type { ActionLessMessage } from '../io/private';
import { IO } from '../io/private';

/**
 * Turn the given stack diagnosis result into an IO message, with default message formatting
 *
 * The default message formatting is what the CLI will print.
 */
export function hostMessageFromDiagnosis(stack: DiagnosedStack): ActionLessMessage<any> {
  const diagnosis = stack.result;

  switch (diagnosis.type) {
    case 'no-problem':
      return IO.CDK_TOOLKIT_I9500.msg(formatNoProblemStack(stack, diagnosis), stack);

    case 'problem':
      return IO.CDK_TOOLKIT_E9500.msg(formatProblemStack(stack, diagnosis), stack);

    case 'error-diagnosing':
      return IO.CDK_TOOLKIT_W9501.msg(formatDiagnosisErrorStack(stack, diagnosis), stack);
  }
}

export interface ProblemDiagnosisOptions {
  /**
   * Whether details of the failure are being reported separately
   * By default they will be reported as a part of the error
   */
  detailsReportedSeparately?: boolean;
}

/**
 * Render the problem diagnosis as a human readable message
 */
export function formatProblemDiagnosis(diag: Extract<StackDiagnosis, { type: 'problem' }>, options?: ProblemDiagnosisOptions): string {
  switch (diag.detectedBy.type) {
    case 'change-set':
      return formatChangeSetProblems(diag.problems, diag.detectedBy);

    case 'change-set-not-ready':
      return formatChangeSetNotReady(diag.detectedBy);

    case 'early-validation':
      if (options && options.detailsReportedSeparately) {
        return earlyValidationCaption(diag.detectedBy);
      }
      return formatEarlyValidationProblems(diag.problems, diag.detectedBy);

    case 'deployment':
      return formatDeploymentProblems(diag.problems, diag.detectedBy);
  }
}

interface EarlyValidationOptions {
  onlineWarnings?: boolean;
  fromDeploy?: boolean;
}

export function policyViolationFromEarlyValidation(
  diagnosis: StackDiagnosis,
  stack: cxapi.CloudFormationStackArtifact,
  options: EarlyValidationOptions): PolicyViolationJson[] {
  const violations: PolicyViolationJson[] = [];
  const violation = (finding: TracedResourceError, severity: PolicyViolationSeverity): PolicyViolationJson => ({
    ruleName: finding.errorCode?.replace(/::/g, '_') ?? 'CloudFormationValidation',
    description: finding.message.replace(/\s*\(at\s+\/Resources\/[^)]+\)\s*$/, ''),
    severity,
    violatingConstructs: [{
      constructPath: finding.sourceTrace?.constructPath ?? (finding.logicalId ? `${stack.hierarchicalId}/${finding.logicalId}` : `${stack.hierarchicalId}`),
      cloudFormationResource: finding.logicalId ? {
        templatePath: `${stack.stackName}.template.json`,
        logicalId: finding.logicalId,
      } : undefined,
      stackTraces: finding.sourceTrace?.creationStackTrace ? [finding.sourceTrace.creationStackTrace.join('\n')] : undefined,
    }],
    ruleMetadata: options.fromDeploy ? { ['cdk:fromDeploy']: 'true' } : undefined,
  });

  if (diagnosis.type === 'problem') {
    violations.push(...diagnosis.problems.map((p) => violation(p, 'fatal')));
  }
  if (diagnosis.warnings && (options.onlineWarnings == undefined || options.onlineWarnings)) {
    violations.push(...diagnosis.warnings.map((w) => violation(w, 'warning')));
  }
  return violations;
}

function formatChangeSetProblems(problems: TracedResourceError[], detectedBy: Extract<StackProblemSource, { type: 'change-set' }>): string {
  const caption = `Failed to create change set ${detectedBy.changeSetName}`;

  if (problems.length > 0) {
    return `${caption}:\n${formatResourceErrors(problems)}`;
  } else {
    return `${caption}: ${detectedBy.statusReason}`;
  }
}

function formatChangeSetNotReady(detectedBy: Extract<StackProblemSource, { type: 'change-set-not-ready' }>): string {
  const pending: string[] = [ChangeSetStatus.CREATE_PENDING, ChangeSetStatus.CREATE_IN_PROGRESS];
  if (pending.includes(detectedBy.changeSetStatus)) {
    return `Change set ${detectedBy.changeSetName} is still being created (${detectedBy.changeSetStatus}). Try again when it's finished.`;
  }

  const caption = `Change set ${detectedBy.changeSetName} cannot be executed (${detectedBy.changeSetStatus})`;
  if (detectedBy.statusReason) {
    return `${caption}: ${detectedBy.statusReason}`;
  } else {
    return caption;
  }
}

function earlyValidationCaption(detectedBy: Extract<StackProblemSource, { type: 'early-validation' }>): string {
  return `Early validation failed for change set ${detectedBy.changeSetName}`;
}

function formatEarlyValidationProblems(problems: TracedResourceError[], detectedBy: Extract<StackProblemSource, { type: 'early-validation' }>): string {
  const caption = earlyValidationCaption(detectedBy);
  if (problems.length > 0) {
    return `${caption}:\n${formatResourceErrors(problems)}`;
  } else {
    return caption;
  }
}

function formatDeploymentProblems(problems: TracedResourceError[], detectedBy: Extract<StackProblemSource, { type: 'deployment' }>): string {
  const caption = 'Resource updates failed';

  if (problems.length > 0) {
    return `${caption}:\n${formatResourceErrors(problems)}`;
  } else {
    return `${caption} (${detectedBy.stackStatus}): ${detectedBy.statusReason}`;
  }
}

function formatNoProblemStack(stack: DiagnosedStack, _m: Extract<StackDiagnosis, { type: 'no-problem' }>) {
  // TODO: print stack by construct path, not name
  return `✅ Stack ${stack.stackName}: no issues found.`;
}

function formatProblemStack(stack: DiagnosedStack, m: Extract<StackDiagnosis, { type: 'problem' }>) {
  // TODO: print stack by construct path, not name
  return `❌ Stack ${stack.stackName}:\n${formatProblemDiagnosis(m)}`;
}

function formatDiagnosisErrorStack(stack: DiagnosedStack, m: Extract<StackDiagnosis, { type: 'error-diagnosing' }>) {
  // TODO: print stack by construct path, not name
  return `⚠️ Could not diagnose stack ${stack.stackName}: ${m.message}`;
}

/**
 * Render the resource errors as a flat list of labeled blocks (one per failed resource),
 * in the same style as policy validation reporting.
 *
 * Each block is the resource location header, the error message, an optional source
 * location, and any additional diagnostic context (e.g. ECS stopped-task reasons,
 * CloudWatch logs) rendered as indented sub-sections. Blocks are separated by a blank
 * line.
 */
function formatResourceErrors(es: TracedResourceError[]): string {
  sortByKey(es, (e) => [locateResourceError(e)]);

  // Group by resource location so multiple errors for the same resource render as a single
  // block.
  const byLocation = new Map<string, TracedResourceError[]>();
  for (const e of es) {
    const key = locateResourceError(e);
    (byLocation.get(key) ?? byLocation.set(key, []).get(key)!).push(e);
  }

  const blocks = [...byLocation.values()].map((group) => formatResourceErrorBlock(group));
  return blocks.join('\n\n');
}

const CONTEXT_INDENT = '   ';

/**
 * Render one resource's worth of errors as a labeled block: a single location header, an
 * indented line per error message, an optional source location, and any additional
 * diagnostic context (e.g. ECS stopped-task reasons, CloudWatch logs) as indented lines.
 *
 * The context messages are self-describing
 * (e.g. "Task stopped: ..."). Links are prefixed with a short leader word
 * (e.g. "Tasks:", "Logs:") to distinguish them when more than one is present.
 */
function formatResourceErrorBlock(group: TracedResourceError[]): string {
  const first = group[0];
  const lines: string[] = [];

  lines.push(`${locateResourceError(first)}  ${addendum(' ', first.resourceType, first.logicalId)}`.trim());

  for (const e of group) {
    lines.push(...sideBySide(['  '], '', wrapText(120, e.message)));
  }

  const sourceTrace = group.find((e) => e.sourceTrace?.creationStackTrace)?.sourceTrace;
  if (sourceTrace?.creationStackTrace) {
    lines.push(...sideBySide(['Source Location:'], ' ', sourceTrace.creationStackTrace));
  }

  for (const e of group) {
    for (const ctx of e.additionalContext ?? []) {
      lines.push('');
      for (const msg of ctx.messages) {
        lines.push(`${CONTEXT_INDENT}${msg}`);
      }
      if (ctx.link) {
        const leader = ctx.linkLabel ? `${ctx.linkLabel}: ` : '';
        lines.push(`${CONTEXT_INDENT}${leader}${ctx.link}`);
      }
    }
  }

  return lines.join('\n');
}

/**
 * Return a /-separated construct path for the given error, or try to build as close a represention as possible if we don't have a construct path
 *
 * The root will be the "app"
 */
function locateResourceError(e: TracedResourceError): string {
  if (e.sourceTrace?.constructPath) {
    return e.sourceTrace?.constructPath;
  }

  const nestedStackParts = e.parentStackLogicalIds.map((l) => `Nested stack ${l}`);
  if (e.logicalId) {
    return [e.topLevelStackHierarchicalId, ...nestedStackParts, e.logicalId].join('/');
  }
  // No logical ID means we are targeting the stack itself
  return [e.topLevelStackHierarchicalId, nestedStackParts].join('/');
}

function addendum(sep: string, ...xs: Array<string | undefined>): string {
  xs = xs.filter(x => x && typeof x === 'string');
  if (xs.length > 0) {
    return `(${xs.join(sep)})`;
  } else {
    return '';
  }
}
