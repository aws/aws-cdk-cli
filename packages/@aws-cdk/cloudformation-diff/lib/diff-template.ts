// The SDK is only used to reference `DescribeChangeSetOutput`, so the SDK is added as a devDependency.
// The SDK should not make network calls here
import type { DescribeChangeSetOutput as DescribeChangeSet } from '@aws-sdk/client-cloudformation';
import * as impl from './diff';
import { TemplateAndChangeSetDiffMerger } from './diff/template-and-changeset-diff-merger';
import * as types from './diff/types';
import { deepEqual, diffKeyedEntities, unionOf } from './diff/util';

export * from './diff/types';

export type DescribeChangeSetOutput = DescribeChangeSet;

type DiffHandler = (diff: types.ITemplateDiff, oldValue: any, newValue: any) => void;
type HandlerRegistry = { [section: string]: DiffHandler };

const DIFF_HANDLERS: HandlerRegistry = {
  AWSTemplateFormatVersion: (diff, oldValue, newValue) =>
    diff.awsTemplateFormatVersion = impl.diffAttribute(oldValue, newValue),
  Description: (diff, oldValue, newValue) =>
    diff.description = impl.diffAttribute(oldValue, newValue),
  Metadata: (diff, oldValue, newValue) =>
    diff.metadata = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffMetadata)),
  Parameters: (diff, oldValue, newValue) =>
    diff.parameters = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffParameter)),
  Mappings: (diff, oldValue, newValue) =>
    diff.mappings = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffMapping)),
  Conditions: (diff, oldValue, newValue) =>
    diff.conditions = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffCondition)),
  Transform: (diff, oldValue, newValue) =>
    diff.transform = impl.diffAttribute(oldValue, newValue),
  Resources: (diff, oldValue, newValue) =>
    diff.resources = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffResource)),
  Outputs: (diff, oldValue, newValue) =>
    diff.outputs = new types.DifferenceCollection(diffKeyedEntities(oldValue, newValue, impl.diffOutput)),
};

/**
 * The property differences between two templates that `fullDiff` would hide.
 *
 * `fullDiff` hides a property difference when the change set does not mention it and the value
 * contains a `Ref`, an `Fn::*` or a `{{resolve:...}}`, because such a value can resolve to the same
 * thing at deploy time. That relies on the change set listing every change. Described with
 * `IncludePropertyValues`, it does not always: CloudFormation can leave out a change to a string
 * that holds JSON, without a warning (https://github.com/aws/aws-cdk-cli/issues/2036).
 *
 * Call this before `fullDiff`, while the change set still exists. If it returns any, describe the
 * change set again without `IncludePropertyValues` and merge in what the first description left out.
 */
export function propertiesHiddenByChangeSet(
  currentTemplate: { [key: string]: any },
  newTemplate: { [key: string]: any },
  changeSet: DescribeChangeSetOutput,
): Array<{ resourceLogicalId: string; propertyName: string }> {
  const resources = diffNormalizedTemplates(currentTemplate, newTemplate, { directReferencesOnly: true }).resources;
  const merger = new TemplateAndChangeSetDiffMerger({ changeSet });
  return resources.logicalIds.flatMap((logicalId) =>
    merger.hiddenPropertyNames(logicalId, resources.get(logicalId)).map((propertyName) => ({ resourceLogicalId: logicalId, propertyName })),
  );
}

/**
 * Compare two CloudFormation templates and return semantic differences between them.
 *
 * @param currentTemplate - the current state of the stack.
 * @param newTemplate     - the target state of the stack.
 * @param changeSet       - the change set for this stack. A template difference that depends on
 *      deploy-time values is dropped if the change set does not mention it (see
 *      `propertiesHiddenByChangeSet`).
 *
 * @returns a +types.TemplateDiff+ object that represents the changes that will happen if
 *      a stack which current state is described by +currentTemplate+ is updated with
 *      the template +newTemplate+.
 */
export function fullDiff(
  currentTemplate: { [key: string]: any },
  newTemplate: { [key: string]: any },
  changeSet?: DescribeChangeSetOutput,
  isImport?: boolean,
): types.TemplateDiff {
  // A change set lists the resources that are replaced because of a reference in a function like
  // `Fn::Join`, and knows their new values.
  const theDiff = diffNormalizedTemplates(currentTemplate, newTemplate, { directReferencesOnly: changeSet !== undefined });
  if (changeSet) {
    // These methods mutate the state of theDiff, using the changeSet.
    const changeSetDiff = new TemplateAndChangeSetDiffMerger({ changeSet });

    // Capture the resources the template diff knows about *before* we start
    // mutating their change impacts. Resources that are already part of the
    // template diff are handled by the override path below; resources that are
    // only known to the change set (e.g. a property that resolves to a different
    // value at deploy time, such as an SSM parameter or a CloudFormation dynamic
    // reference) are added afterwards.
    const resourcesInTemplateDiff = new Set(theDiff.resources.logicalIds);

    theDiff.resources.forEachDifference((logicalId: string, change: types.ResourceDifference) => {
      changeSetDiff.overrideDiffResourceChangeImpactWithChangeSetChangeImpact(logicalId, change);
      // For resources the template diff already found, also surface any *additional* property
      // changes that only the change set knows about (e.g. a deploy-time-resolved property).
      changeSetDiff.addChangeSetPropertiesNotInTemplateDiff(logicalId, change);
    });
    changeSetDiff.addChangeSetResourcesNotInTemplateDiff(theDiff.resources, resourcesInTemplateDiff);
    changeSetDiff.addImportInformationFromChangeset(theDiff.resources);
  } else if (isImport) {
    makeAllResourceChangesImports(theDiff);
  }

  return theDiff;
}

export function diffTemplate(
  currentTemplate: { [key: string]: any },
  newTemplate: { [key: string]: any },
): types.TemplateDiff {
  return diffTemplateWithOptions(currentTemplate, newTemplate, {});
}

interface PropagateReplacementsOptions {
  /**
   * Only follow a `Ref` or `Fn::GetAtt` that is not an argument of another function.
   *
   * @default false
   */
  readonly directReferencesOnly?: boolean;
}

function diffTemplateWithOptions(
  currentTemplate: { [key: string]: any },
  newTemplate: { [key: string]: any },
  options: PropagateReplacementsOptions,
): types.TemplateDiff {
  // Base diff
  const theDiff = calculateTemplateDiff(currentTemplate, newTemplate);

  // We're going to modify this in-place
  const newTemplateCopy = deepCopy(newTemplate);

  let didPropagateReferenceChanges;
  let diffWithReplacements;
  do {
    diffWithReplacements = calculateTemplateDiff(currentTemplate, newTemplateCopy);

    // Propagate replacements for replaced resources
    const replacedIds = new Set<string>();
    diffWithReplacements.resources.forEachDifference((logicalId, change) => {
      if (change.changeImpact === types.ResourceImpact.WILL_REPLACE) {
        replacedIds.add(logicalId);
      }
    });
    didPropagateReferenceChanges = propagateReplacedReferences(newTemplateCopy, replacedIds, options);
  } while (didPropagateReferenceChanges);

  // Copy "replaced" states from `diffWithReplacements` to `theDiff`.
  diffWithReplacements.resources
    .filter(r => isReplacement(r!.changeImpact))
    .forEachDifference((logicalId, downstreamReplacement) => {
      const resource = theDiff.resources.get(logicalId);

      if (resource.changeImpact !== downstreamReplacement.changeImpact) {
        propagatePropertyReplacement(downstreamReplacement, resource);
      }
    });

  return theDiff;
}

function isReplacement(impact: types.ResourceImpact) {
  return impact === types.ResourceImpact.MAY_REPLACE || impact === types.ResourceImpact.WILL_REPLACE;
}

/**
 * For all properties in 'source' that have a "replacement" impact, propagate that impact to "dest"
 */
function propagatePropertyReplacement(source: types.ResourceDifference, dest: types.ResourceDifference) {
  for (const [propertyName, diff] of Object.entries(source.propertyUpdates)) {
    if (diff.changeImpact && isReplacement(diff.changeImpact)) {
      // Use the propertydiff of source in target. The result of this happens to be clear enough.
      dest.setPropertyChange(propertyName, diff);
    }
  }
}

function calculateTemplateDiff(currentTemplate: { [key: string]: any }, newTemplate: { [key: string]: any }): types.TemplateDiff {
  const differences: types.ITemplateDiff = {};
  const unknown: { [key: string]: types.Difference<any> } = {};
  for (const key of unionOf(Object.keys(currentTemplate), Object.keys(newTemplate)).sort()) {
    const oldValue = currentTemplate[key];
    const newValue = newTemplate[key];
    if (deepEqual(oldValue, newValue)) {
      continue;
    }
    const handler: DiffHandler = DIFF_HANDLERS[key]
                  || ((_diff, oldV, newV) => unknown[key] = impl.diffUnknown(oldV, newV));
    handler(differences, oldValue, newValue);
  }
  if (Object.keys(unknown).length > 0) {
    differences.unknown = new types.DifferenceCollection(unknown);
  }

  return new types.TemplateDiff(differences);
}

/**
 * Replace all references to the given logicalIDs on the given template, in-place
 *
 * Returns true if any references were replaced.
 */
function propagateReplacedReferences(template: object, logicalIds: Set<string>, options: PropagateReplacementsOptions): boolean {
  let ret = false;

  function recurse(obj: any) {
    if (typeof obj !== 'object' || obj === null) {
      return;
    }

    const isFunction = replaceReference(obj);
    if (!isFunction || !options.directReferencesOnly) {
      Object.values(obj).forEach(recurse);
    }
  }

  function replaceReference(obj: any) {
    const keys = Object.keys(obj);
    if (keys.length !== 1) {
      return false;
    }
    const key = keys[0];
    const args = obj[key];

    if (key === 'Ref') {
      if (logicalIds.has(args)) {
        obj.Ref = args + ' (replaced)';
        ret = true;
      }
      return true;
    }

    if (key === 'Fn::GetAtt') {
      if (Array.isArray(args) && logicalIds.has(args[0])) {
        args[0] = args[0] + '(replaced)';
        ret = true;
      }
      return true;
    }

    if (key === 'Fn::Sub' && !options.directReferencesOnly) {
      if (typeof args === 'string') {
        obj[key] = replacePlaceholders(args, []);
      } else if (Array.isArray(args) && typeof args[0] === 'string') {
        args[0] = replacePlaceholders(args[0], Object.keys(args[1] ?? {}));
      }
      return true;
    }

    return key.startsWith('Fn::');
  }

  /**
   * Replace `${LogicalId}` and `${LogicalId.Attribute}`, unless a variable of the `Fn::Sub` has this name
   */
  function replacePlaceholders(text: string, variables: string[]) {
    return text.replace(/\$\{([^}]*)\}/g, (placeholder, name) => {
      const [id, ...attribute] = name.split('.');
      if (!logicalIds.has(id) || variables.includes(name)) {
        return placeholder;
      }
      ret = true;
      return '${' + [id + ' (replaced)', ...attribute].join('.') + '}';
    });
  }

  recurse(template);
  return ret;
}

/**
 * Diff normalized copies of two templates.
 */
function diffNormalizedTemplates(
  currentTemplate: { [key: string]: any },
  newTemplate: { [key: string]: any },
  options: PropagateReplacementsOptions,
): types.TemplateDiff {
  // `normalize` mutates the templates it is given (it sorts `DependsOn` arrays and rewrites
  // `Fn::GetAtt` short form, among other things). We must not mutate the caller's objects,
  // because they may be reused for other purposes (e.g. `cdk import` reuses the deployed
  // template as the base for the IMPORT change set, and a reordered `DependsOn` there is
  // rejected by CloudFormation as a "modification" to a non-imported resource).
  // So we normalize copies and diff those.
  const currentTemplateCopy = deepCopy(currentTemplate);
  const newTemplateCopy = deepCopy(newTemplate);
  normalize(currentTemplateCopy);
  normalize(newTemplateCopy);
  return diffTemplateWithOptions(currentTemplateCopy, newTemplateCopy, options);
}

function deepCopy(x: any): any {
  if (Array.isArray(x)) {
    return x.map(deepCopy);
  }

  if (typeof x === 'object' && x !== null) {
    const ret: any = {};
    for (const key of Object.keys(x)) {
      ret[key] = deepCopy(x[key]);
    }
    return ret;
  }

  return x;
}

function makeAllResourceChangesImports(diff: types.TemplateDiff) {
  diff.resources.forEachDifference((_logicalId: string, change: types.ResourceDifference) => {
    change.isImport = true;
  });
}

function normalize(template: any) {
  if (typeof template === 'object') {
    for (const key of (Object.keys(template ?? {}))) {
      if (key === 'Fn::GetAtt' && typeof template[key] === 'string') {
        template[key] = template[key].split('.');
        continue;
      } else if (key === 'DependsOn') {
        if (typeof template[key] === 'string') {
          template[key] = [template[key]];
        } else if (Array.isArray(template[key])) {
          template[key] = template[key].sort();
        }
        continue;
      }

      if (Array.isArray(template[key])) {
        for (const element of (template[key])) {
          normalize(element);
        }
      } else {
        normalize(template[key]);
      }
    }
  }
}
