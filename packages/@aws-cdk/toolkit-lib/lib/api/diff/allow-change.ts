import type { DescribeChangeSetOutput, Difference, PropertyDifference } from '@aws-cdk/cloudformation-diff';
import { deepEqual, DifferenceCollection, ResourceDifference, ResourceImpact, resourceReferencePath, TemplateDiff } from '@aws-cdk/cloudformation-diff';
import picomatch from 'picomatch';
import type { AllowedChange } from '../../payloads/diff';
import { ToolkitError } from '../../toolkit/toolkit-error';
import type { Template } from '../cloudformation';

/**
 * A check that decides whether `cdk diff --fail-on` fails or `cdk deploy --require-approval` asks for approval
 */
export type ChangeCheck = 'any-change' | 'broadening' | 'destructive';

const CHANGE_CHECKS: readonly ChangeCheck[] = ['any-change', 'broadening', 'destructive'];

/**
 * Resource types that deploy a nested stack, whose contents the diff may not show
 */
const NESTED_STACK_TYPES = ['AWS::CloudFormation::Stack', 'AWS::Serverless::Application'];

const ASSET_PROPERTY_METADATA_KEY = 'aws:asset:property';

const PATH_METADATA_KEY = 'aws:cdk:path';

const DESTRUCTIVE_IMPACTS: ReadonlySet<ResourceImpact> = new Set([
  ResourceImpact.WILL_REPLACE,
  ResourceImpact.MAY_REPLACE,
  ResourceImpact.WILL_DESTROY,
  ResourceImpact.WILL_ORPHAN,
]);

const GLOB_OPTIONS: picomatch.PicomatchOptions = { dot: true, nonegate: true };

/**
 * A parsed `--allow-change` value: `[CHECKS=]RESOURCE[#PROPERTY]`
 */
export interface AllowChangeRule {
  /**
   * The value as given by the user
   */
  readonly text: string;

  /**
   * The checks the selected changes are allowed for
   */
  readonly checks: readonly ChangeCheck[];

  /**
   * Whether the rule matches the resource type, or else the construct path
   */
  readonly matchesType: boolean;

  /**
   * Glob for the resource type or the construct path
   */
  readonly resource: string;

  /**
   * Glob for the property path, with `.` between property names
   *
   * @default - all changes to the resource are allowed
   */
  readonly property?: string;
}

/**
 * Check that the `--allow-change` values are a list of valid rules
 *
 * The values come from user input, such as `cdk.json`, so their type is not guaranteed.
 * A number is turned into a string, because a command line parser may read a value like `123` as a number.
 *
 * @returns the values, or `undefined` if none are given
 */
export function validateAllowChange(values: unknown): string[] | undefined {
  if (values === undefined) {
    return undefined;
  }
  if (!Array.isArray(values)) {
    throw new ToolkitError(
      'InvalidAllowChange',
      `"allowChange" (--allow-change) must be a list of values, got ${JSON.stringify(values)}`,
    );
  }
  return values.map((value) => {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string') {
      throw new ToolkitError(
        'InvalidAllowChange',
        `each value of "allowChange" (--allow-change) must be a string, got ${JSON.stringify(value)}`,
      );
    }
    parseAllowChange(text);
    return text;
  });
}

/**
 * Parse an `--allow-change` value: `[CHECKS=]RESOURCE[#PROPERTY]`
 *
 * - `CHECKS` is a comma-separated list of checks. The text before the first `=` is only read as checks when it
 *   consists of lowercase words, so that a construct path containing `=` still works as a selector.
 * - `RESOURCE` is a glob for the resource type if it contains `::`, and for the construct path otherwise.
 * - `PROPERTY` is a glob for the property path, after the first `#`.
 */
export function parseAllowChange(text: string): AllowChangeRule {
  const invalid = (reason: string) => new ToolkitError(
    'InvalidAllowChange',
    `invalid allowChange value ${JSON.stringify(text)}: ${reason}`,
  );

  if (text.trim() === '') {
    throw invalid('the value is empty');
  }
  if (text !== text.trim()) {
    throw invalid('it cannot start or end with whitespace');
  }

  if (/^[a-z-]+(?:\s*,\s*[a-z-]+)*\s*=\s*/.test(text) && /^[^=]*\s|^[^=]*=\s/.test(text)) {
    throw invalid('there cannot be whitespace around the checks before "="');
  }

  let checks: readonly ChangeCheck[] = CHANGE_CHECKS;
  let selector = text;
  const prefix = /^([a-z-]+(?:,[a-z-]+)*)=/.exec(text);
  if (prefix) {
    const names = prefix[1].split(',');
    const unknown = names.filter(name => !(CHANGE_CHECKS as readonly string[]).includes(name));
    if (unknown.length > 0) {
      throw invalid(`unknown check ${unknown.map(name => `'${name}'`).join(', ')}, expected one of ${CHANGE_CHECKS.join(', ')}`);
    }
    checks = Array.from(new Set(names)) as ChangeCheck[];
    selector = text.slice(prefix[0].length);
  }

  const hashIndex = selector.indexOf('#');
  const resource = (hashIndex === -1 ? selector : selector.slice(0, hashIndex)).replace(/^\/+|\/+$/g, '');
  const property = hashIndex === -1 ? undefined : selector.slice(hashIndex + 1);

  if (resource === '') {
    throw invalid('it must select a resource type or a construct path');
  }
  if (resource.startsWith('!')) {
    // As a glob, a leading `!` would negate the match and allow every other change
    throw invalid('negated selectors are not supported, select the changes to allow instead');
  }
  if (property !== undefined && (property === '' || property.startsWith('.') || property.endsWith('.') || property.startsWith('!'))) {
    throw invalid('the property after "#" must be a property name or a path of property names separated by "."');
  }

  return {
    text,
    checks,
    matchesType: resource.includes('::'),
    resource,
    ...(property !== undefined ? { property } : {}),
  };
}

/**
 * Leave the changes allowed for a check out of a template diff
 */
export class ChangeAllowance {
  private readonly rules: readonly AllowChangeRule[];
  private readonly rulesMatchingResources = new Set<AllowChangeRule>();

  constructor(values: readonly string[]) {
    this.rules = values.map(parseAllowChange);
  }

  /**
   * Whether there are any rules at all
   */
  public get isEmpty(): boolean {
    return this.rules.length === 0;
  }

  /**
   * Whether any rule allows changes for the given check
   */
  public appliesTo(check: ChangeCheck): boolean {
    return this.rules.some(r => r.checks.includes(check));
  }

  /**
   * The rules that do not select any of the resources seen so far, which are likely mistakes
   */
  public get unmatchedRules(): string[] {
    return this.rules.filter(r => !this.rulesMatchingResources.has(r)).map(r => r.text);
  }

  /**
   * Record the resources of a stack, to find the rules that do not select any resource
   *
   * @param templates - the templates of the stack, for example the deployed and the new one
   * @param constructPaths - construct paths of the resources, indexed by logical ID.
   *   Resources without an entry fall back to their `aws:cdk:path` metadata.
   */
  public recordResources(templates: Template[], constructPaths: Record<string, string>) {
    for (const template of templates) {
      for (const [logicalId, resource] of Object.entries((template.Resources ?? {}) as Record<string, any>)) {
        const type: string | undefined = resource?.Type;
        const constructPath: string | undefined = constructPaths[logicalId] ?? resource?.Metadata?.[PATH_METADATA_KEY];
        for (const rule of this.rules) {
          if (matchesResource(rule, [type], constructPath)) {
            this.rulesMatchingResources.add(rule);
          }
        }
      }
    }
  }

  /**
   * Whether every change of a change set is allowed for a check
   *
   * The template diff does not show every change of a change set, for example a property value that CloudFormation
   * only finds when it resolves a parameter. So this looks at the change set itself: every change must be to a
   * resource that is allowed as a whole, or every detail of the change must be at a property path that is allowed.
   * Anything else, such as a change to a nested stack's contents, is not allowed.
   *
   * @param changeSet - the change set of a single stack, without the change sets of its nested stacks
   * @param check - the check to look at the rules for
   * @param constructPaths - construct paths of the resources of the stack, indexed by logical ID
   * @param assetProperties - the property that uses an asset (the `aws:asset:property` metadata), indexed by logical ID
   */
  public isChangeSetAllowed(
    changeSet: DescribeChangeSetOutput,
    check: ChangeCheck,
    constructPaths: Record<string, string>,
    assetProperties: Record<string, string> = {},
  ): boolean {
    const rules = this.rules.filter(r => r.checks.includes(check));
    const changes = changeSet.Changes ?? [];
    return changes.length > 0 && changes.every((change) => {
      const resourceChange = change.ResourceChange;
      const logicalId = resourceChange?.LogicalResourceId;
      if (change.Type !== 'Resource' || !logicalId) {
        return false;
      }
      if (resourceChange.ResourceType === 'AWS::CDK::Metadata') {
        // Left out of the diff and of the any-change check, as it only records how the stack was made
        return true;
      }
      if (NESTED_STACK_TYPES.includes(resourceChange.ResourceType ?? '')) {
        // Its contents change in a separate change set, which is not checked
        return false;
      }

      const matching = rules.filter(r => matchesResource(r, [resourceChange.ResourceType], constructPaths[logicalId]));
      if (matching.some(r => r.property === undefined)) {
        return true;
      }
      const details = resourceChange.Details ?? [];
      if (resourceChange.Action !== 'Modify' || details.length === 0) {
        return false;
      }
      return details.every((detail) => {
        if (isAssetMetadataPath(detail.Target?.Path)) {
          return allowsAsset(matching, assetProperties[logicalId]);
        }
        const path = detailPath(detail.Target);
        return path !== undefined && matching.some(r => matchesProperty(r.property!, path));
      });
    });
  }

  /**
   * Return the diff without the changes that are allowed for the given check
   *
   * The original diff is not modified. If a property change is allowed, the new template value of that property is
   * reset to the old one in the returned diff, so that security changes are computed without it.
   *
   * @param diff - the diff of a single stack
   * @param stackName - the name of the stack, to report allowed changes with
   * @param constructPaths - construct paths of the resources, indexed by logical ID.
   *   Resources without an entry fall back to their `aws:cdk:path` metadata.
   * @param check - the check to leave allowed changes out for
   * @param changeSet - the change set the diff was made with, if any. The paths of its changes are checked too,
   *   because the diff does not show every change of a change set, such as a property value that comes from a parameter.
   */
  public apply(
    diff: TemplateDiff,
    stackName: string,
    constructPaths: Record<string, string>,
    check: ChangeCheck,
    changeSet?: DescribeChangeSetOutput,
  ): { diff: TemplateDiff; allowed: AllowedChange[] } {
    const rules = this.rules.filter(r => r.checks.includes(check));
    if (rules.length === 0) {
      return { diff, allowed: [] };
    }

    const allowed: AllowedChange[] = [];
    const resources: Record<string, ResourceDifference> = {};
    let changed = false;

    for (const [logicalId, change] of Object.entries(diff.resources.changes)) {
      const resourceType = change.oldResourceType ?? change.newResourceType;
      const constructPath = constructPaths[logicalId]
        ?? change.newValue?.Metadata?.[PATH_METADATA_KEY]
        ?? change.oldValue?.Metadata?.[PATH_METADATA_KEY];
      const report = (rule: AllowChangeRule, property?: string): AllowedChange => {
        return {
          stackName,
          logicalId,
          ...(resourceType ? { resourceType } : {}),
          ...(constructPath ? { constructPath } : {}),
          ...(property ? { property } : {}),
          rule: rule.text,
        };
      };

      // A change to a nested stack resource can stand for changes to its contents, which the diff may not show
      // (for example when the nested template is not available), so it always counts for the any-change check
      const isNestedStack = [change.oldResourceType, change.newResourceType].some(type => NESTED_STACK_TYPES.includes(type ?? ''));
      const matching = check === 'any-change' && isNestedStack
        ? []
        : rules.filter(r => matchesResource(r, [change.oldResourceType, change.newResourceType], constructPath));

      const resourceRule = matching.find(r => r.property === undefined);
      if (resourceRule) {
        if (isRelevant(check, change, undefined)) {
          allowed.push(report(resourceRule));
        }
        changed = true;
        continue;
      }

      const propertyRules = matching.filter(r => r.property !== undefined);
      const filtered = propertyRules.length > 0 && change.isUpdate && !change.resourceTypeChanged
        ? withoutAllowedProperties(change, propertyRules, changeSetPaths(changeSet, logicalId))
        : undefined;
      if (filtered) {
        for (const { property, rule } of filtered.allowed) {
          if (isRelevant(check, change, filtered.change)) {
            allowed.push(report(rule, property));
          }
        }
        resources[logicalId] = filtered.change;
        changed = true;
      } else {
        resources[logicalId] = change;
      }
    }

    if (!changed) {
      return { diff, allowed };
    }

    return {
      diff: new TemplateDiff({
        awsTemplateFormatVersion: diff.awsTemplateFormatVersion,
        description: diff.description,
        transform: diff.transform,
        conditions: diff.conditions,
        mappings: diff.mappings,
        metadata: diff.metadata,
        outputs: diff.outputs,
        parameters: diff.parameters,
        resources: new DifferenceCollection(resources),
        unknown: diff.unknown,
      }),
      allowed,
    };
  }
}

/**
 * Whether a rule selects the given resource, by type or by construct path
 *
 * A resource whose type changes is only selected by type when the rule matches both types, so that a rule for the
 * old type does not allow whatever replaces it.
 */
function matchesResource(rule: AllowChangeRule, types: Array<string | undefined>, constructPath: string | undefined): boolean {
  if (rule.matchesType) {
    const knownTypes = types.filter((type): type is string => type !== undefined);
    return knownTypes.length > 0 && knownTypes.every(type => picomatch.isMatch(type, rule.resource, GLOB_OPTIONS));
  }
  if (!constructPath) {
    return false;
  }
  const fullPath = constructPath.replace(/^\//, '');
  return [fullPath, resourceReferencePath(fullPath)].some(p => picomatch.isMatch(p, rule.resource, GLOB_OPTIONS));
}

/**
 * Whether an allowed change made a difference to the check, so that it is worth reporting
 *
 * @param original - the change before allowing anything
 * @param remaining - the change that is left after allowing some of its properties, if any
 */
function isRelevant(check: ChangeCheck, original: ResourceDifference, remaining: ResourceDifference | undefined): boolean {
  switch (check) {
    case 'any-change':
      return true;
    case 'destructive':
      return DESTRUCTIVE_IMPACTS.has(original.changeImpact)
        && (remaining === undefined || !DESTRUCTIVE_IMPACTS.has(remaining.changeImpact));
    case 'broadening': {
      const before = securityChanges(original);
      return before !== undefined && (remaining === undefined || before !== securityChanges(remaining));
    }
  }
}

/**
 * A summary of the security changes of a resource change, or `undefined` if it has none
 */
function securityChanges(change: ResourceDifference): string | undefined {
  const diff = new TemplateDiff({ resources: new DifferenceCollection({ resource: change }) });
  if (!diff.permissionsAnyChanges) {
    return undefined;
  }
  return JSON.stringify([
    diff.iamChanges.summarizeStatements(),
    diff.iamChanges.summarizeManagedPolicies(),
    diff.securityGroupChanges.summarize(),
  ]);
}

/**
 * Remove the property changes that are allowed by one of the rules from a resource change
 *
 * A top-level property change is only removed when all of its differences are allowed. For example, a rule for
 * `Code.S3Key` removes the change to `Code` if only `S3Key` changed, but keeps it if `S3Bucket` changed too.
 *
 * @returns the resource change without the allowed property changes, or `undefined` if no property change is allowed
 */
function withoutAllowedProperties(
  change: ResourceDifference,
  rules: AllowChangeRule[],
  pathsFromChangeSet: string[][],
): { change: ResourceDifference; allowed: Array<{ property: string; rule: AllowChangeRule }> } | undefined {
  const oldProperties = change.oldProperties ?? {};
  const newProperties: Record<string, any> = { ...(change.newProperties ?? {}) };
  const propertyDiffs: { [key: string]: PropertyDifference<any> } = {};
  const otherDiffs: { [key: string]: Difference<any> } = {};
  const allowed: Array<{ property: string; rule: AllowChangeRule }> = [];

  // A change set can report changes to properties that the diff does not have, such as tags that the stack
  // propagates, or the properties of a resource that CloudFormation transforms. Unless they are allowed too,
  // nothing of the resource is allowed.
  const propertyNames = new Set(Object.keys(change.propertyUpdates));
  if (pathsFromChangeSet.some(path => !propertyNames.has(path[0]) && !rules.some(rule => matchesProperty(rule.property!, path)))) {
    return undefined;
  }

  change.forEachDifference((type, name, value) => {
    if (type === 'Other') {
      // The asset metadata changes with the asset, so it goes with the property that uses the asset
      if (name !== 'Metadata' || !isAllowedAssetMetadataChange(change.oldValue?.Metadata, change.newValue?.Metadata, rules)) {
        otherDiffs[name] = value;
      }
      return;
    }
    const templateDifferences = differingPaths(oldProperties[name], newProperties[name], [name]);
    const differences = [
      // A change set can report a property change that the templates do not show, such as a resolved parameter.
      // Then it is only known that the property changed, not where.
      ...(templateDifferences.length > 0 ? templateDifferences : [[name]]),
      ...pathsFromChangeSet.filter(path => path[0] === name),
    ];
    const rulesForDifferences = differences.map(path => rules.find(rule => matchesProperty(rule.property!, path)));
    if (rulesForDifferences.every(rule => rule !== undefined)) {
      allowed.push({ property: name, rule: rulesForDifferences[0]! });
      if (name in oldProperties) {
        newProperties[name] = oldProperties[name];
      } else {
        delete newProperties[name];
      }
    } else {
      propertyDiffs[name] = value as PropertyDifference<any>;
    }
  });

  if (allowed.length === 0) {
    return undefined;
  }

  const remaining = new ResourceDifference(
    change.oldValue,
    { ...change.newValue!, Properties: newProperties },
    {
      resourceType: { oldType: change.oldResourceType, newType: change.newResourceType },
      propertyDiffs,
      otherDiffs,
    },
  );
  remaining.isImport = change.isImport;
  remaining.move = change.move;
  return { change: remaining, allowed };
}

/**
 * Whether a property glob selects a property path or one of its parents
 */
function matchesProperty(glob: string, path: string[]): boolean {
  const pattern = glob.split('.').join('/');
  return path.some((_, i) => picomatch.isMatch(path.slice(0, i + 1).join('/'), pattern, GLOB_OPTIONS));
}

/**
 * Whether a change set detail is about the `aws:asset:*` metadata, as in `/Metadata/aws:asset:path`
 */
function isAssetMetadataPath(path: string | undefined): boolean {
  return path?.startsWith('/Metadata/aws:asset:') ?? false;
}

/**
 * Whether a metadata change only changes the `aws:asset:*` keys of a resource whose asset is allowed to change
 *
 * CDK records where the asset of a resource comes from in these keys, for example the directory of a Lambda
 * function's code. They change whenever the asset changes, but do not change the resource.
 */
function isAllowedAssetMetadataChange(oldMetadata: any, newMetadata: any, rules: AllowChangeRule[]): boolean {
  const paths = differingPaths(oldMetadata ?? {}, newMetadata ?? {}, []);
  const assetProperty = newMetadata?.[ASSET_PROPERTY_METADATA_KEY] ?? oldMetadata?.[ASSET_PROPERTY_METADATA_KEY];
  return paths.length > 0 && paths.every(path => path[0]?.startsWith('aws:asset:')) && allowsAsset(rules, assetProperty);
}

/**
 * Whether a property rule allows changes to the property that uses the asset of a resource
 *
 * The asset property can be nested, as `Code.ImageUri` for a Docker image, so the rule and the asset property match
 * when one is at or below the other, as `Code` and `Code.ImageUri`.
 */
function allowsAsset(rules: AllowChangeRule[], assetProperty: string | undefined): boolean {
  if (typeof assetProperty !== 'string') {
    return false;
  }
  const assetPath = assetProperty.split('.');
  return rules.some((rule) => {
    const rulePath = rule.property?.split('.') ?? [];
    return rulePath.length > 0 && rulePath.slice(0, assetPath.length).every((part, i) => picomatch.isMatch(assetPath[i], part, GLOB_OPTIONS));
  });
}

/**
 * The paths at which two property values differ, as precisely as their structure allows
 */
function differingPaths(oldValue: any, newValue: any, path: string[]): string[][] {
  if (deepEqual(oldValue, newValue)) {
    return [];
  }
  if (isPlainObject(oldValue) && isPlainObject(newValue)) {
    const keys = new Set([...Object.keys(oldValue), ...Object.keys(newValue)]);
    return [...keys].flatMap(key => differingPaths(oldValue[key], newValue[key], [...path, key]));
  }
  if (Array.isArray(oldValue) && Array.isArray(newValue) && oldValue.length === newValue.length) {
    return oldValue.flatMap((value, i) => differingPaths(value, newValue[i], [...path, String(i)]));
  }
  return [path];
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Format an allowed change as a single line for the user
 *
 * The change is shown as a selector that `--allow-change` accepts: the construct path, without a trailing
 * `Resource` or `Default`, followed by the property if only a property change was allowed.
 */
export function formatAllowedChange(change: AllowedChange): string {
  const resource = change.constructPath
    ? resourceReferencePath(change.constructPath)
    : `${change.stackName}: ${change.resourceType ? `${change.resourceType} ` : ''}${change.logicalId}`;
  const property = change.property ? `#${change.property}` : '';
  return `${resource}${property} (allowed by '${change.rule}')`;
}

/**
 * The property path that a change set detail changes, or `undefined` if it does not change a property
 */
function detailPath(target: { Attribute?: string; Name?: string; Path?: string } | undefined): string[] | undefined {
  if (target?.Attribute === 'Tags') {
    return ['Tags'];
  }
  if (target?.Attribute !== 'Properties') {
    return undefined;
  }
  // `Path` is only set when the change set was described with property values, as in `/Properties/Code/S3Key`
  // The path is a JSON pointer, so `~1` stands for `/` and `~0` for `~` in a property name
  const path = target.Path?.split('/').filter(Boolean).map(part => part.replace(/~1/g, '/').replace(/~0/g, '~'));
  if (path && path[0] === 'Properties' && path.length > 1) {
    return path.slice(1);
  }
  return target.Name ? [target.Name] : undefined;
}

/**
 * The property paths that a change set changes for a resource
 *
 * A detail that does not change a property, such as a change to the metadata, gives no path.
 */
function changeSetPaths(changeSet: DescribeChangeSetOutput | undefined, logicalId: string): string[][] {
  return (changeSet?.Changes ?? [])
    .filter(change => change.ResourceChange?.LogicalResourceId === logicalId)
    .flatMap(change => change.ResourceChange?.Details ?? [])
    .map(detail => detailPath(detail.Target))
    .filter((path): path is string[] => path !== undefined);
}
