import {
  INVESTIGATION_METADATA_KEY,
  PHYSICAL_ID_METADATA_KEY,
  RESOURCE_LOCATION_METADATA_KEY,
  RESOURCE_TYPE_METADATA_KEY,
  stripAnsi,
  UNSUPPRESSIBLE_RULE_METADATA_KEY,
} from '@aws-cdk/cloud-assembly-api';
import type { PluginReportJson, PolicyViolationJson, PolicyViolationSeverity } from '@aws-cdk/cloud-assembly-schema';
import { ChangeSetStatus } from '@aws-sdk/client-cloudformation';
import type { DiagnosedStack, StackDiagnosis, StackProblemSource, TracedResourceError } from '../../actions/diagnose';
import type { ActionLessMessage, IoMessageMaker } from '../io/private';
import { IO } from '../io/private';
import { formatValidationReports } from '../validate/validate-formatting';

/**
 * Turn the given stack diagnosis result into an IO message, with default message formatting
 *
 * The default message formatting is what the CLI will print when `cdk diagnose` is run.
 */
export function diagnoseHostMessageFromDiagnosis(stack: DiagnosedStack, projectRoot: string): ActionLessMessage<any> {
  const report = violationReportFromDiagnosedStack(stack);
  const formatted = formatDiagnosisReport(projectRoot, report);

  const messageTemplate = diagnosisMessageTemplate(stack.result);
  return messageTemplate.msg(formatted, stack);
}

/**
 * Format a report made from a diagnosis, for a message that is already about a CloudFormation stack
 *
 * The formatter starts the preamble with the plugin name, which in such a message is redundant.
 */
export function formatDiagnosisReport(fileRoot: string, report: PluginReportJson): string {
  const formatted = formatValidationReports(fileRoot, [report]).join('\n\n');
  // The plugin name may be wrapped in color codes, so check without them and cut after the first ': '
  return stripAnsi(formatted).startsWith(`${report.pluginName}: `)
    ? formatted.slice(formatted.indexOf(': ') + 2)
    : formatted;
}

/**
 * The type of message we will send out for this StackDiagnosis, in `cdk diagnose`.
 */
function diagnosisMessageTemplate(diagnosis: StackDiagnosis): IoMessageMaker<DiagnosedStack> {
  switch (diagnosis.type) {
    case 'no-problem': return IO.CDK_TOOLKIT_I9500;
    case 'problem': return IO.CDK_TOOLKIT_E9500;
    case 'error-diagnosing': return IO.CDK_TOOLKIT_W9501;
  }
}

/**
 * The preamble we will include for this stack in the policy violation report.
 *
 * Only used in the context of `cdk diagnose`.
 */
function formatDiagnosisCaption(stack: DiagnosedStack): string {
  switch (stack.result.type) {
    case 'no-problem':
      if (stack.result.warnings && stack.result.warnings.length > 0) {
        return `⚠️ Stack ${stack.stackName}: no errors, but found warnings.`;
      }
      return `✅ Stack ${stack.stackName}: no issues found.`;

    case 'problem':
      return `❌ Stack ${stack.stackName}: ${formatProblemSource(stack.result.detectedBy)}`;

    case 'error-diagnosing':
      return `⚠️ Could not diagnose stack ${stack.stackName}: ${stack.result.message}`;
  }
}

/**
 * Format the problem source as a human readable message
 */
export function formatProblemSource(detectedBy: StackProblemSource): string {
  switch (detectedBy.type) {
    case 'change-set': {
      return `Failed to create change set ${detectedBy.changeSetName}: ${detectedBy.statusReason}`;
    }

    case 'change-set-not-ready': {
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

    case 'early-validation': {
      return `Early validation failed for change set ${detectedBy.changeSetName}`;
    }

    case 'deployment': {
      return `Resource updates failed (${detectedBy.stackStatus}): ${detectedBy.statusReason}`;
    }
  }
}

/**
 * Turns a DiagnosedStack into a policy violation report
 *
 * This function is only used in the `cdk diagnose` command, and prints its caption slightly differently.
 *
 * Most of the work is deferred to `violationReportFromDiagnosis`.
 */
export function violationReportFromDiagnosedStack(
  stack: DiagnosedStack,
): PluginReportJson {
  return {
    ...violationReportFromDiagnosis(stack.result),
    preamble: formatDiagnosisCaption(stack),
  };
}

/**
 * Turns a StackDiagnosis into a policy violation report
 *
 * Only adds a preamble for where the information adds value: we have nothing else to
 * report because we couldn't do the diagnosis.
 *
 * In all other cases, all information is already in the report we don't need to summarize it.
 */
export function violationReportFromDiagnosis(
  diagnosis: StackDiagnosis,
): PluginReportJson {
  return {
    pluginName: 'CloudFormation',
    conclusion: diagnosis.type === 'problem' ? 'failure' : 'success',
    // Only report the "couldn't diagnose" condition in the preamble.
    preamble: diagnosis.type === 'error-diagnosing' ? `error diagnosing: ${diagnosis.message}` : '',
    violations: [
      ...diagnosis.type === 'problem' ? diagnosis.problems.map((p) => toViolation(p, 'fatal')) : [],
      ...(diagnosis.warnings ?? []).map((w) => toViolation(w, 'warning')),
    ],
  };

  function toViolation(finding: TracedResourceError, severity: PolicyViolationSeverity): PolicyViolationJson {
    return {
      ruleName: finding.errorCode?.replace(/::/g, '_') ?? 'CloudFormationValidation',
      description: finding.message.replace(/\s*\(at\s+\/Resources\/[^)]+\)\s*$/, ''),
      severity,
      // Diagnosis findings cannot be acknowledged
      ruleMetadata: { [UNSUPPRESSIBLE_RULE_METADATA_KEY]: 'true' },
      violatingConstructs: [{
        constructPath: finding.sourceTrace?.constructPath ?? '',
        cloudFormationResource: finding.logicalId && finding.sourceTrace?.assemblyRelativeTemplateFile ? {
          templatePath: finding.sourceTrace.assemblyRelativeTemplateFile,
          logicalId: finding.logicalId,
        } : undefined,
        stackTraces: [
          ...finding.sourceTrace?.creationStackTrace ? [finding.sourceTrace.creationStackTrace.join('\n')] : [],
          ...(finding.sourceTrace?.mutationStackTraces ?? []).map(x => x.join('\n')),
        ],
        violationMetadata: noEmpty({
          [INVESTIGATION_METADATA_KEY]: renderAdditionalContext(finding).join('\n'),
          [RESOURCE_LOCATION_METADATA_KEY]: finding.sourceTrace?.constructPath ? undefined : locateResourceError(finding),
          [PHYSICAL_ID_METADATA_KEY]: finding.physicalId,
          [RESOURCE_TYPE_METADATA_KEY]: finding.resourceType,
        }),
      }],
    };
  }
}

function renderAdditionalContext(err: TracedResourceError): string[] {
  const lines = [];
  for (const ctx of err.additionalContext ?? []) {
    // A blank line between contexts, then the source as a header
    if (lines.length > 0) {
      lines.push('');
    }
    lines.push(`${ctx.source}:`);
    lines.push(...ctx.messages);
    if (ctx.link) {
      const leader = ctx.linkLabel ? `${ctx.linkLabel}: ` : '';
      lines.push(`${leader}${ctx.link}`);
    }
  }
  return lines;
}

/**
 * Build a /-separated location for an error we could not trace to a construct path, as close to one as we can
 *
 * The root will be the "app".
 */
function locateResourceError(e: TracedResourceError): string {
  const nestedStackParts = e.parentStackLogicalIds.map((l) => `Nested stack ${l}`);
  if (e.logicalId) {
    return [e.topLevelStackHierarchicalId, ...nestedStackParts, e.logicalId].join('/');
  }
  // No logical ID means we are targeting the stack itself
  return [e.topLevelStackHierarchicalId, ...nestedStackParts].join('/');
}

/**
 * Drop the empty values, and return `undefined` if nothing is left
 */
function noEmpty(obj: Record<string, string | undefined>): Record<string, string> | undefined {
  const ret = Object.fromEntries(Object.entries(obj).filter((kv): kv is [string, string] => !!kv[1]));
  return Object.keys(ret).length > 0 ? ret : undefined;
}
