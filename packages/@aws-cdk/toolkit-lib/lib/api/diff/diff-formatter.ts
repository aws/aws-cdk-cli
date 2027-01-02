import { format } from 'node:util';
import * as cxapi from '@aws-cdk/cloud-assembly-api';
import {
  Difference,
  formatDifferences,
  formatSecurityChanges,
  fullDiff,
  mangleLikeCloudFormation,
  type DescribeChangeSetOutput,
  type IDifference,
  type ResourceDifference,
  type TemplateDiff,
} from '@aws-cdk/cloudformation-diff';
import chalk from 'chalk';
import type { ChangeAllowance, ChangeCheck } from './allow-change';
import { findDestructiveChanges } from './destructive-changes';
import { AnyChangeApprovalReason, PermissionChangeType } from '../../payloads';
import type { AllowedChange, ChangeCheckResults } from '../../payloads/diff';
import { ToolkitError } from '../../toolkit/toolkit-error';
import type { CloudFormationStackProperties, NestedStackTemplates, Template } from '../cloudformation';
import { buildLogicalToPathMap } from '../cloudformation/logical-id-map';
import { StringWriteStream } from '../streams';

/**
 * The number of context lines to show in a diff, 3 if not given
 */
export function resolveContextLines(contextLines: number = 3): number {
  if (!Number.isInteger(contextLines) || contextLines < 0) {
    throw new ToolkitError('InvalidContextLines', `The number of context lines must be 0 or a positive integer, got: ${contextLines}`);
  }
  return contextLines;
}

/**
 * Output of formatSecurityDiff
 */
interface FormatSecurityDiffOutput {
  /**
   * Complete formatted security diff
   */
  readonly formattedDiff: string;

  /**
   * The type of permission changes in the security diff.
   * The IoHost will use this to decide whether or not to print.
   */
  readonly permissionChangeType: PermissionChangeType;

  /**
   * Number of stacks with security changes
   */
  readonly numStacksWithChanges: number;

  /**
   * Like `permissionChangeType`, without the changes that `allowChange` allows for the `broadening` check
   */
  readonly checkedPermissionChangeType: PermissionChangeType;
}

/**
 * Output of formatStackDiff
 */
interface FormatStackDiffOutput {
  /**
   * Number of stacks with diff changes
   */
  readonly numStacksWithChanges: number;

  /**
   * Number of stacks with diff changes that are not allowed for the any-change check by `allowChange`
   *
   * The same as `numStacksWithChanges` if no changes are allowed.
   */
  readonly numStacksWithCheckedChanges: number;

  /**
   * Complete formatted diff
   */
  readonly formattedDiff: string;

  /**
   * The change in termination protection of the root stack
   *
   * @default undefined - termination protection does not change, or was not compared
   */
  readonly terminationProtectionChange?: IDifference<boolean>;
}

/**
 * Props for the Diff Formatter
 */
interface DiffFormatterProps {
  /**
   * The relevant information for the Template that is being diffed.
   * Includes the old/current state of the stack as well as the new state.
   */
  readonly templateInfo: TemplateInfo;

  /**
   * Changes to leave out of the checks: `numStacksWithCheckedChanges` of `formatStackDiff()` (any-change),
   * `checkedPermissionChangeType` of `formatSecurityDiff()` (broadening) and `diffsForCheck('destructive')`
   *
   * The same instance can be shared between formatters, to find the rules that do not match any change.
   *
   * @default - no changes are allowed
   */
  readonly allowChange?: ChangeAllowance;
}

/**
 * Properties specific to formatting the stack diff
 */
interface FormatStackDiffOptions {
  /**
   * do not filter out AWS::CDK::Metadata or Rules
   *
   * @default false
   */
  readonly strict?: boolean;

  /**
   * lines of context to use in arbitrary JSON diff
   *
   * @default 3
   */
  readonly contextLines?: number;

  /**
   * silences \'There were no differences\' messages
   *
   * @default false
   */
  readonly quiet?: boolean;
}

interface ReusableStackDiffOptions extends FormatStackDiffOptions {
}

/**
 * Properties specific to formatting the security diff
 */
interface FormatSecurityDiffOptions {
  /**
   * silences stack names and 'no changes' messages for stacks without security changes
   *
   * @default false
   */
  readonly quiet?: boolean;
}

/**
 * Information on a template's old/new state
 * that is used for diff.
 */
export interface TemplateInfo {
  /**
   * The old/existing template
   */
  readonly oldTemplate: Template;

  /**
   * The new template
   */
  readonly newTemplate: cxapi.CloudFormationStackArtifact;

  /**
   * A CloudFormation ChangeSet to help the diff operation.
   * Probably created via `createDiffChangeSet`.
   *
   * @default undefined
   */
  readonly changeSet?: DescribeChangeSetOutput;

  /**
   * Whether or not there are any imported resources
   *
   * @default false
   */
  readonly isImport?: boolean;

  /**
   * Any nested stacks included in the template
   *
   * @default {}
   */
  readonly nestedStacks?: {
    [nestedStackLogicalId: string]: NestedStackTemplates;
  };

  /**
   * Mappings of old locations to new locations. If these are provided,
   * for all resources that were moved, their corresponding addition
   * and removal lines will be augmented with the location they were
   * moved fom and to, respectively.
   */
  readonly mappings?: Record<string, string>;

  /**
   * The resolved environment the stack will be deployed to, shown in the stack header.
   * Must be resolved (as by `Deployments.resolveEnvironment()`), not `newTemplate.environment`,
   * which is `unknown-account`/`unknown-region` for environment-agnostic stacks.
   *
   * @default undefined - no environment is shown
   */
  readonly environment?: cxapi.Environment;

  /**
   * Properties of the deployed stack that are not part of its template.
   *
   * Any that differ from the properties of `newTemplate` are shown as stack property changes.
   * Only set this when comparing against a deployed stack.
   *
   * @default undefined - stack properties are not compared
   */
  readonly deployedStackProperties?: CloudFormationStackProperties;
}

/**
 * A diff without the changes allowed for a check, and the collections of the diff it was made from
 */
interface CheckedDiff {
  readonly from: ReadonlyArray<TemplateDiff['resources'] | TemplateDiff['unknown']>;
  readonly diff: TemplateDiff;
}

/**
 * Class for formatting the diff output
 */
export class DiffFormatter {
  private readonly templateInfo: TemplateInfo;
  private readonly stackName: string;
  private readonly isImport: boolean;
  private readonly mappings: Record<string, string>;
  private readonly environmentString?: string;

  /**
   * Cache of computed TemplateDiffs, indexed by stack name.
   */
  private readonly cache = new Map<string, TemplateDiff>();

  /**
   * Diffs that differ from the cached diff in what is shown to the user, indexed by stack name.
   *
   * This happens when changes that are likely mangled non-ASCII characters are omitted from the output.
   */
  private readonly displayed = new Map<string, TemplateDiff>();

  /**
   * Construct paths of the resources in each formatted stack, indexed by stack name and then by logical ID.
   */
  private readonly paths = new Map<string, Record<string, string>>();

  /**
   * The change sets that the diffs were made with, indexed by stack name.
   */
  private readonly changeSets = new Map<string, DescribeChangeSetOutput>();

  private readonly allowChange?: ChangeAllowance;

  /**
   * Diffs without the changes allowed for a check, indexed by the diff they were made from and by check.
   *
   * `formatStackDiff()` leaves CDK metadata out of a diff by replacing its collections, so the collections
   * a result was made from are kept, to make it again when they changed.
   */
  private readonly checked = new WeakMap<TemplateDiff, Map<ChangeCheck, CheckedDiff>>();

  /**
   * The checks and stacks whose allowed changes were reported, so that each change is only reported once.
   */
  private readonly reported = new Set<string>();

  /**
   * Changes that were left out of each check.
   */
  private readonly allowed = new Map<ChangeCheck, AllowedChange[]>();

  constructor(props: DiffFormatterProps) {
    this.templateInfo = props.templateInfo;
    this.allowChange = props.allowChange;
    this.stackName = props.templateInfo.newTemplate.displayName ?? props.templateInfo.newTemplate.stackName;
    this.isImport = props.templateInfo.isImport ?? false;
    this.mappings = props.templateInfo.mappings ?? {};
    const environment = props.templateInfo.environment;
    this.environmentString = environment && cxapi.EnvironmentUtils.format(environment.account, environment.region);
  }

  public get diffs() {
    return Object.fromEntries(this.cache);
  }

  /**
   * The diffs as shown to the user by `formatStackDiff()`, indexed by stack name.
   *
   * Like `diffs`, but without the changes that were omitted from the output because
   * they are likely mangled non-ASCII characters.
   */
  public get displayedDiffs(): Record<string, TemplateDiff> {
    return Object.fromEntries([...this.cache, ...this.displayed]);
  }

  /**
   * The construct paths that `formatStackDiff()` shows for the resources, indexed by stack name and then by logical ID.
   *
   * Paths come from the `aws:cdk:path` metadata in the deployed and new templates and, for the root stack,
   * from the cloud assembly.
   */
  public get constructPaths(): Record<string, Record<string, string>> {
    return Object.fromEntries(this.paths);
  }

  /**
   * The diffs as shown to the user by `formatStackDiff()`, without the changes that are allowed for the given check.
   *
   * Call `formatStackDiff()` first, which decides what is shown.
   */
  public diffsForCheck(check: ChangeCheck): Record<string, TemplateDiff> {
    return Object.fromEntries(Object.entries(this.displayedDiffs).map(([stackName, diff]) =>
      [stackName, this.checkedDiff(diff, stackName, this.paths.get(stackName) ?? {}, check)]));
  }

  /**
   * The changes that were left out of the given check because of `allowChange`, in the order they were found.
   */
  public allowedChanges(check: ChangeCheck): AllowedChange[] {
    return this.allowed.get(check) ?? [];
  }

  /**
   * What the checks find after the changes that `allowChange` allows for each check are left out
   *
   * Call `formatStackDiff()` first, which decides what is shown, and pass its output.
   */
  public checkResults(stackDiff: FormatStackDiffOutput): ChangeCheckResults {
    const permissionChanges = this.formatSecurityDiff().checkedPermissionChangeType;
    const destructiveChanges = findDestructiveChanges(this.diffsForCheck('destructive'), this.constructPaths);
    return {
      hasChanges: stackDiff.numStacksWithCheckedChanges > 0,
      permissionChanges,
      destructiveChanges,
      allowedChanges: {
        anyChange: this.allowedChanges('any-change'),
        broadening: this.allowedChanges('broadening'),
        destructive: this.allowedChanges('destructive'),
      },
    };
  }

  /**
   * What the checks find for a deployment of the stack, after the changes that `allowChange` allows are left out
   *
   * Any update needs approval for the `any-change` check, even one that the diff does not show, such as a new parameter
   * value. So with values for that check, the deployment only has no changes when it has a change set and every change
   * in it is allowed, and the diff has nothing else (such as changed outputs). Nested stacks have their own change sets,
   * which are not read, so a stack with nested stacks (or whose nested stacks were not read) always has changes.
   *
   * Call `formatStackDiff()` first, which decides what is shown, and pass its output.
   */
  public checkDeployResults(stackDiff: FormatStackDiffOutput): ChangeCheckResults {
    const results = this.checkResults(stackDiff);
    if (!this.allowChange?.appliesTo('any-change')) {
      return { ...results, hasChanges: true };
    }
    const hasChangesReason = this.anyChangeApprovalReason(results.hasChanges);
    return { ...results, hasChanges: hasChangesReason !== undefined, hasChangesReason };
  }

  /**
   * Why a deployment needs approval for the `any-change` check, although some changes are allowed, if it does
   */
  private anyChangeApprovalReason(diffHasChanges: boolean): AnyChangeApprovalReason | undefined {
    const changeSet = this.templateInfo.changeSet;
    const nestedStacks = this.templateInfo.nestedStacks;
    if (!changeSet) {
      return AnyChangeApprovalReason.NO_CHANGE_SET;
    }
    // Nested stacks whose templates are not available (such as a `CfnStack`) are not in `nestedStacks`
    const hasNestedStackResources = [this.templateInfo.oldTemplate, this.templateInfo.newTemplate.template]
      .some(template => Object.values(template?.Resources ?? {})
        .some((r: any) => r?.Type === 'AWS::CloudFormation::Stack' || r?.Type === 'AWS::Serverless::Application'));
    if (!nestedStacks || Object.keys(nestedStacks).length > 0 || hasNestedStackResources) {
      return AnyChangeApprovalReason.NESTED_STACKS;
    }
    if (diffHasChanges) {
      return AnyChangeApprovalReason.OTHER_CHANGES;
    }
    const assetProperties = Object.fromEntries(Object.entries(this.templateInfo.newTemplate.template?.Resources ?? {})
      .flatMap(([logicalId, resource]: [string, any]) => {
        const assetProperty = resource?.Metadata?.['aws:asset:property'];
        return typeof assetProperty === 'string' ? [[logicalId, assetProperty]] : [];
      }));
    if (!this.allowChange!.isChangeSetAllowed(changeSet, 'any-change', this.paths.get(this.stackName) ?? {}, assetProperties)) {
      return AnyChangeApprovalReason.CHANGE_SET_CHANGES;
    }
    return undefined;
  }

  /**
   * Leave the changes that are allowed for a check out of a stack diff. Results are cached by diff and check.
   *
   * The same stack can be checked with different diffs, for example the security diff uses the diff before changes
   * that are likely mangled characters are left out. The allowed changes of a stack are only reported once per check.
   */
  private checkedDiff(diff: TemplateDiff, stackName: string, constructPaths: Record<string, string>, check: ChangeCheck): TemplateDiff {
    if (!this.allowChange || this.allowChange.isEmpty) {
      return diff;
    }
    const cache = this.checked.get(diff) ?? new Map<ChangeCheck, CheckedDiff>();
    this.checked.set(diff, cache);
    const from: CheckedDiff['from'] = [diff.resources, diff.unknown];
    const cached = cache.get(check);
    if (cached && cached.from.every((collection, i) => collection === from[i])) {
      return cached.diff;
    }

    const result = this.allowChange.apply(diff, stackName, constructPaths, check, this.changeSets.get(stackName));
    cache.set(check, { from, diff: result.diff });
    const key = `${check}\0${stackName}`;
    if (!this.reported.has(key)) {
      this.reported.add(key);
      this.allowed.set(check, [...this.allowedChanges(check), ...result.allowed]);
    }
    return result.diff;
  }

  /**
   * Compute the diff for a single stack. Results are cached by stack name.
   *
   * @param stackName - The name to cache the diff under
   * @param oldTemplate - The deployed template
   * @param newTemplate - The new/generated template (read from the artifact)
   * @param changeSet - The CloudFormation changeset for this specific stack, if available
   * @param mappings - Resource move mappings
   */
  private computeDiff(
    stackName: string,
    oldTemplate: Template,
    newTemplate: Template,
    changeSet: DescribeChangeSetOutput | undefined,
    mappings: Record<string, string>,
  ): TemplateDiff {
    if (!this.cache.has(stackName)) {
      const templateDiff = fullDiff(oldTemplate, newTemplate, changeSet, this.isImport);
      if (changeSet) {
        this.changeSets.set(stackName, changeSet);
      }
      annotateMoves(templateDiff, stackName, mappings);
      this.cache.set(stackName, templateDiff);
    }
    return this.cache.get(stackName)!;
  }

  /**
   * Record and return the construct paths of the resources in a stack, the same way the stack diff shows them
   */
  private recordPaths(stackName: string, oldTemplate: Template, newTemplate: Template, logicalIdMap: Record<string, string>) {
    const pathMap = {
      ...logicalIdMapFromTemplate(oldTemplate),
      ...logicalIdMapFromTemplate(newTemplate),
      ...logicalIdMap,
    };
    this.paths.set(stackName, pathMap);
    this.allowChange?.recordResources([oldTemplate, newTemplate], pathMap);
    return pathMap;
  }

  /**
   * Format the stack diff, including all nested stacks.
   */
  public formatStackDiff(options: FormatStackDiffOptions = {}): FormatStackDiffOutput {
    return this.formatStackDiffHelper({
      oldTemplate: this.templateInfo.oldTemplate,
      newTemplate: this.templateInfo.newTemplate.template,
      stackName: this.stackName,
      nestedStacks: this.templateInfo.nestedStacks,
      changeSet: this.templateInfo.changeSet,
      mappings: this.mappings,
      logicalIdMap: buildLogicalToPathMap(this.templateInfo.newTemplate).toPath,
      environmentString: this.environmentString,
      terminationProtectionChange: this.terminationProtectionChange(),
    }, options);
  }

  /**
   * The change in termination protection of the root stack, if there is one
   */
  private terminationProtectionChange(): IDifference<boolean> | undefined {
    const oldValue = this.templateInfo.deployedStackProperties?.terminationProtection;
    const newValue = this.templateInfo.newTemplate.terminationProtection ?? false;
    if (oldValue === undefined || oldValue === newValue) {
      return undefined;
    }
    return new Difference(oldValue, newValue);
  }

  private formatStackDiffHelper(params: {
    oldTemplate: Template;
    newTemplate: Template;
    stackName: string;
    nestedStacks: { [nestedStackLogicalId: string]: NestedStackTemplates } | undefined;
    changeSet: DescribeChangeSetOutput | undefined;
    mappings: Record<string, string>;
    logicalIdMap: Record<string, string>;
    // Only set for the root stack; nested stacks share their parent's environment.
    environmentString?: string;
    // Only set for the root stack; termination protection is a property of the root stack.
    terminationProtectionChange?: IDifference<boolean>;
  }, options: ReusableStackDiffOptions = {}): FormatStackDiffOutput {
    const {
      oldTemplate, newTemplate, stackName, nestedStacks, changeSet, mappings, logicalIdMap, environmentString, terminationProtectionChange,
    } = params;

    const diff = this.computeDiff(stackName, oldTemplate, newTemplate, changeSet, mappings);
    const pathMap = this.recordPaths(stackName, oldTemplate, newTemplate, logicalIdMap);

    const stream = new StringWriteStream();
    let numStacksWithChanges = 0;
    let numStacksWithCheckedChanges = 0;
    let formattedDiff = '';
    let filteredChangesCount = 0;

    try {
      // must output the stack name if there are differences, even if quiet
      if (stackName && (!options.quiet || !diff.isEmpty || terminationProtectionChange)) {
        stream.write(format(`Stack ${chalk.bold(stackName)}${formatEnvironment(environmentString)}\n`));
      }

      if (!options.quiet && this.isImport) {
        stream.write('Parameters and rules created during migration do not affect resource configuration.\n');
      }

      // detect and filter out mangled characters from the diff
      let activeDiff = diff;
      if (diff.differenceCount && !options.strict) {
        const mangledNewTemplate = JSON.parse(mangleLikeCloudFormation(JSON.stringify(newTemplate)));
        const mangledDiff = fullDiff(oldTemplate, mangledNewTemplate, changeSet);
        filteredChangesCount = Math.max(0, diff.differenceCount - mangledDiff.differenceCount);
        if (filteredChangesCount > 0) {
          annotateMoves(mangledDiff, stackName, mappings);
          activeDiff = mangledDiff;
          this.displayed.set(stackName, mangledDiff);
        }
      }

      // filter out 'AWS::CDK::Metadata' resources from the template
      // filter out 'CheckBootstrapVersion' rules from the template
      const diffWasNonEmpty = !activeDiff.isEmpty;
      if (!options.strict) {
        obscureDiff(activeDiff);
      }
      const metadataWasFiltered = diffWasNonEmpty && activeDiff.isEmpty;

      if (terminationProtectionChange) {
        stream.write(formatTerminationProtectionChange(terminationProtectionChange));
      }

      if (!activeDiff.isEmpty || terminationProtectionChange) {
        numStacksWithChanges++;
      }

      // `allowChange` only matches template changes, so a termination protection change is always checked
      const hasCheckedChanges = !activeDiff.isEmpty && !this.checkedDiff(activeDiff, stackName, pathMap, 'any-change').isEmpty;
      if (hasCheckedChanges || terminationProtectionChange) {
        numStacksWithCheckedChanges++;
      }

      if (!activeDiff.isEmpty) {
        formatDifferences(stream, activeDiff, pathMap, options.contextLines);
      } else if (!options.quiet) {
        const hint = 'CDK metadata changes were hidden, run cdk diff --strict to show';
        if (!terminationProtectionChange) {
          stream.write(`${chalk.green('There were no differences')}${metadataWasFiltered ? chalk.grey(` (${hint})`) : ''}\n`);
        } else if (metadataWasFiltered) {
          stream.write(chalk.grey(`(${hint})\n`));
        }
      }

      if (filteredChangesCount > 0) {
        stream.write(chalk.yellow(`Omitted ${filteredChangesCount} changes because they are likely mangled non-ASCII characters. Use --strict to print them.\n`));
      }
    } finally {
      formattedDiff = stream.toString();
      stream.end();
    }

    // Recurse into nested stacks
    for (const [logicalId, nestedStack] of Object.entries(nestedStacks ?? {})) {
      const nextDiff = this.formatStackDiffHelper({
        oldTemplate: nestedStack.deployedTemplate,
        newTemplate: nestedStack.generatedTemplate,
        stackName: nestedStack.physicalName ?? logicalId,
        nestedStacks: nestedStack.nestedStackTemplates,
        changeSet: nestedStack.changeSet,
        mappings,
        logicalIdMap: {},
      }, options);
      numStacksWithChanges += nextDiff.numStacksWithChanges;
      numStacksWithCheckedChanges += nextDiff.numStacksWithCheckedChanges;
      formattedDiff += nextDiff.formattedDiff;
    }

    return { numStacksWithChanges, numStacksWithCheckedChanges, formattedDiff, terminationProtectionChange };
  }

  /**
   * Format the security diff, including all nested stacks.
   */
  public formatSecurityDiff(options: FormatSecurityDiffOptions = {}): FormatSecurityDiffOutput {
    return this.formatSecurityDiffHelper({
      oldTemplate: this.templateInfo.oldTemplate,
      newTemplate: this.templateInfo.newTemplate.template,
      stackName: this.stackName,
      nestedStacks: this.templateInfo.nestedStacks,
      changeSet: this.templateInfo.changeSet,
      logicalIdMap: buildLogicalToPathMap(this.templateInfo.newTemplate).toPath,
      environmentString: this.environmentString,
    }, options);
  }

  private formatSecurityDiffHelper(params: {
    oldTemplate: Template;
    newTemplate: Template;
    stackName: string;
    nestedStacks: { [nestedStackLogicalId: string]: NestedStackTemplates } | undefined;
    changeSet: DescribeChangeSetOutput | undefined;
    logicalIdMap?: Record<string, string>;
    // Only set for the root stack; nested stacks share their parent's environment.
    environmentString?: string;
  }, options: FormatSecurityDiffOptions = {}): FormatSecurityDiffOutput {
    const { oldTemplate, newTemplate, stackName, nestedStacks, changeSet, logicalIdMap, environmentString } = params;

    const pathMap = this.recordPaths(stackName, oldTemplate, newTemplate, logicalIdMap ?? {});
    const diff = this.computeDiff(stackName, oldTemplate, newTemplate, changeSet, this.mappings);
    const permissionChangeType = permissionTypeFromDiff(diff);
    const checkedPermissionChangeType = permissionTypeFromDiff(this.checkedDiff(diff, stackName, pathMap, 'broadening'));

    const stream = new StringWriteStream();
    if (!options.quiet || permissionChangeType !== PermissionChangeType.NONE) {
      stream.write(format(`Stack ${chalk.bold(stackName)}${formatEnvironment(environmentString)}\n`));
    }

    try {
      // The paths of both templates, so that removed resources are shown by their path too
      formatSecurityChanges(stream, diff, pathMap);
    } finally {
      stream.end();
    }

    let formattedDiff = stream.toString();
    if (!options.quiet && permissionChangeType === PermissionChangeType.NONE) {
      formattedDiff += chalk.green('There were no security-related changes (limitations: https://github.com/aws/aws-cdk/issues/1299)\n');
    }
    let numStacksWithChanges = permissionChangeType !== PermissionChangeType.NONE ? 1 : 0;
    let escalatedPermissionType = permissionChangeType;
    let escalatedCheckedPermissionType = checkedPermissionChangeType;

    // Recurse into nested stacks
    for (const [logicalId, nestedStack] of Object.entries(nestedStacks ?? {})) {
      const nestedResult = this.formatSecurityDiffHelper({
        oldTemplate: nestedStack.deployedTemplate,
        newTemplate: nestedStack.generatedTemplate,
        stackName: nestedStack.physicalName ?? logicalId,
        nestedStacks: nestedStack.nestedStackTemplates,
        changeSet: nestedStack.changeSet,
      }, options);
      formattedDiff += nestedResult.formattedDiff ? '\n' + nestedResult.formattedDiff : '';
      numStacksWithChanges += nestedResult.numStacksWithChanges;
      // Escalate: if any nested stack broadens permissions, the whole thing broadens
      escalatedPermissionType = escalatePermissionType(escalatedPermissionType, nestedResult.permissionChangeType);
      escalatedCheckedPermissionType = escalatePermissionType(escalatedCheckedPermissionType, nestedResult.checkedPermissionChangeType);
    }

    return {
      formattedDiff,
      permissionChangeType: escalatedPermissionType,
      numStacksWithChanges,
      checkedPermissionChangeType: escalatedCheckedPermissionType,
    };
  }
}

function formatEnvironment(environment?: string): string {
  return environment ? chalk.grey(` (${environment})`) : '';
}

/**
 * The more severe of two permission change types
 */
function escalatePermissionType(current: PermissionChangeType, other: PermissionChangeType): PermissionChangeType {
  if (other === PermissionChangeType.BROADENING) {
    return PermissionChangeType.BROADENING;
  }
  if (other === PermissionChangeType.NON_BROADENING && current === PermissionChangeType.NONE) {
    return PermissionChangeType.NON_BROADENING;
  }
  return current;
}

function permissionTypeFromDiff(diff: TemplateDiff): PermissionChangeType {
  if (diff.permissionsBroadened) {
    return PermissionChangeType.BROADENING;
  } else if (diff.permissionsAnyChanges) {
    return PermissionChangeType.NON_BROADENING;
  }
  return PermissionChangeType.NONE;
}

function logicalIdMapFromTemplate(template: Template) {
  const ret: Record<string, string> = {};

  for (const [logicalId, resource] of Object.entries((template.Resources ?? {}) as Record<string, any>)) {
    const path = resource?.Metadata?.['aws:cdk:path'];
    if (path) {
      ret[logicalId] = path;
    }
  }
  return ret;
}

/**
 * Remove any template elements that we don't want to show users.
 * This is currently:
 * - AWS::CDK::Metadata resource
 * - CheckBootstrapVersion Rule
 */
function obscureDiff(diff: TemplateDiff) {
  if (diff.unknown) {
    // see https://github.com/aws/aws-cdk/issues/17942
    diff.unknown = diff.unknown.filter(change => {
      if (!change) {
        return true;
      }
      if (change.newValue?.CheckBootstrapVersion) {
        return false;
      }
      if (change.oldValue?.CheckBootstrapVersion) {
        return false;
      }
      return true;
    });
  }

  if (diff.resources) {
    diff.resources = diff.resources.filter(change => {
      if (!change) {
        return true;
      }
      if (change.newResourceType === 'AWS::CDK::Metadata') {
        return false;
      }
      if (change.oldResourceType === 'AWS::CDK::Metadata') {
        return false;
      }
      return true;
    });
  }
}

/**
 * Mark the resource changes that are part of a move between stacks, according to the given mappings
 */
function annotateMoves(templateDiff: TemplateDiff, stackName: string, mappings: Record<string, string>) {
  const setMove = (change: ResourceDifference, direction: 'from' | 'to', location?: string) => {
    if (location != null) {
      const [sourceStackName, sourceLogicalId] = location.split('.');
      change.move = {
        direction,
        stackName: sourceStackName,
        resourceLogicalId: sourceLogicalId,
      };
    }
  };

  templateDiff.resources.forEachDifference((id, change) => {
    const location = `${stackName}.${id}`;
    if (change.isAddition && Object.values(mappings).includes(location)) {
      setMove(change, 'from', Object.keys(mappings).find(k => mappings[k] === location));
    } else if (change.isRemoval && Object.keys(mappings).includes(location)) {
      setMove(change, 'to', mappings[location]);
    }
  });
}

function formatTerminationProtectionChange(change: IDifference<boolean>): string {
  const describe = (enabled?: boolean) => enabled ? 'enabled' : 'disabled';
  return [
    chalk.underline(chalk.bold('Stack Properties')),
    `${chalk.yellow('[~]')} TerminationProtection: ${describe(change.oldValue)} to ${describe(change.newValue)}`,
    '',
    '',
  ].join('\n');
}
