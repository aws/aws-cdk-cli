// The SDK is only used to reference `DescribeChangeSetOutput`, so the SDK is added as a devDependency.
// The SDK should not make network calls here
import type { DescribeChangeSetOutput as DescribeChangeSet, ResourceChange as RC, ResourceChangeDetail as RCD } from '@aws-sdk/client-cloudformation';
import { diffResource } from '../diff';
import * as types from '../diff/types';

export type DescribeChangeSetOutput = DescribeChangeSet;
type ChangeSetResourceChangeDetail = RCD;
type ChangeSetResourceChange = RC;

interface TemplateAndChangeSetDiffMergerOptions {
  /*
   * Only specifiable for testing. Otherwise, this is the datastructure that the changeSet is converted into so
   * that we only pay attention to the subset of changeSet properties that are relevant for computing the diff.
   *
   * @default - the changeSet is converted into this datastructure.
  */
  readonly changeSetResources?: types.ChangeSetResources;
}

export interface TemplateAndChangeSetDiffMergerProps extends TemplateAndChangeSetDiffMergerOptions {
  /*
   * The changeset that will be read and merged into the template diff.
  */
  readonly changeSet: DescribeChangeSetOutput;
}

/**
 * The purpose of this class is to include differences from the ChangeSet to differences in the TemplateDiff.
 */
export class TemplateAndChangeSetDiffMerger {
  public static determineChangeSetReplacementMode(propertyChange: ChangeSetResourceChangeDetail): types.ReplacementModes {
    if (propertyChange.Target?.RequiresRecreation === undefined) {
      // We can't determine if the resource will be replaced or not. That's what conditionally means.
      return 'Conditionally';
    }

    if (propertyChange.Target.RequiresRecreation === 'Always') {
      switch (propertyChange.Evaluation) {
        case 'Static':
          return 'Always';
        case 'Dynamic':
          // If Evaluation is 'Dynamic', then this may cause replacement, or it may not.
          // see 'Replacement': https://docs.aws.amazon.com/AWSCloudFormation/latest/APIReference/API_ResourceChange.html
          return 'Conditionally';
      }
    }

    return propertyChange.Target.RequiresRecreation as types.ReplacementModes;
  }

  // If we somehow cannot find the resourceType, then we'll mark it as UNKNOWN, so that can be seen in the diff.
  private static UNKNOWN_RESOURCE_TYPE = 'UNKNOWN_RESOURCE_TYPE';

  public changeSet: DescribeChangeSetOutput | undefined;
  public changeSetResources: types.ChangeSetResources;

  constructor(props: TemplateAndChangeSetDiffMergerProps) {
    this.changeSet = props.changeSet;
    this.changeSetResources = props.changeSetResources ?? this.convertDescribeChangeSetOutputToChangeSetResources(this.changeSet);
  }

  /**
   * Read resources from the changeSet, extracting information into ChangeSetResources.
   */
  private convertDescribeChangeSetOutputToChangeSetResources(changeSet: DescribeChangeSetOutput): types.ChangeSetResources {
    const changeSetResources: types.ChangeSetResources = {};
    for (const resourceChange of changeSet.Changes ?? []) {
      if (resourceChange.ResourceChange?.LogicalResourceId === undefined) {
        continue; // Being defensive, here.
      }

      const propertyReplacementModes: types.PropertyReplacementModeMap = {};
      for (const propertyChange of resourceChange.ResourceChange.Details ?? []) { // Details is only included if resourceChange.Action === 'Modify'
        if (propertyChange.Target?.Attribute === 'Properties' && propertyChange.Target.Name) {
          propertyReplacementModes[propertyChange.Target.Name] = {
            replacementMode: TemplateAndChangeSetDiffMerger.determineChangeSetReplacementMode(propertyChange),
          };
        }
      }

      changeSetResources[resourceChange.ResourceChange.LogicalResourceId] = {
        resourceWasReplaced: resourceChange.ResourceChange.Replacement === 'True',
        resourceType: resourceChange.ResourceChange.ResourceType ?? TemplateAndChangeSetDiffMerger.UNKNOWN_RESOURCE_TYPE, // DescribeChangeSet doesn't promise to have the ResourceType...
        propertyReplacementModes: propertyReplacementModes,
      };
    }

    return changeSetResources;
  }

  /**
   * This is writing over the "ChangeImpact" that was computed from the template difference, and instead using the ChangeImpact that is included from the ChangeSet.
   * Using the ChangeSet ChangeImpact is more accurate. The ChangeImpact tells us what the consequence is of changing the field. If changing the field causes resource
   * replacement (e.g., changing the name of an IAM role requires deleting and replacing the role), then ChangeImpact is "Always".
   */
  public overrideDiffResourceChangeImpactWithChangeSetChangeImpact(logicalId: string, change: types.ResourceDifference) {
    if (!this.canUseChangeSetProperties(change)) {
      return;
    }
    change.forEachDifference((type: 'Property' | 'Other', name: string, value: types.Difference<any> | types.PropertyDifference<any>) => {
      if (type === 'Property') {
        if (this.hidesPropertyDifference(logicalId, name, value)) {
          (value as types.PropertyDifference<any>).changeImpact = types.ResourceImpact.NO_CHANGE;
          (value as types.PropertyDifference<any>).isDifferent = false;
          return;
        }
        if (!this.changeSetResources[logicalId]) {
          // A static difference is a real change even if the changeset failed to detect it
          // (e.g. WAFv2 empty-object actions, https://github.com/aws/aws-cdk-cli/issues/1922).
          return;
        }

        const changingPropertyCausesResourceReplacement = (this.changeSetResources[logicalId].propertyReplacementModes ?? {})[name]?.replacementMode;
        switch (changingPropertyCausesResourceReplacement) {
          case 'Always':
            (value as types.PropertyDifference<any>).changeImpact = types.ResourceImpact.WILL_REPLACE;
            break;
          case 'Never':
            (value as types.PropertyDifference<any>).changeImpact = types.ResourceImpact.WILL_UPDATE;
            break;
          case 'Conditionally':
            (value as types.PropertyDifference<any>).changeImpact = types.ResourceImpact.MAY_REPLACE;
            break;
          case undefined:
            // Same as above: keep static differences the changeset failed to detect.
            break;
          // otherwise, defer to the changeImpact from the template diff
        }
      } else if (type === 'Other') {
        switch (name) {
          case 'Metadata':
            // We want to ignore metadata changes in the diff.
            value.isDifferent = false;
            break;
        }
      }
    });
  }

  /**
   * The names of this resource's changed properties that the change set would hide.
   *
   * @see hidesPropertyDifference
   */
  public hiddenPropertyNames(logicalId: string, change: types.ResourceDifference): string[] {
    if (!this.canUseChangeSetProperties(change)) {
      return [];
    }
    return Object.entries(change.propertyUpdates)
      .filter(([name, difference]) => this.hidesPropertyDifference(logicalId, name, difference))
      .map(([name]) => name);
  }

  /**
   * Whether the change set hides this property difference from the template diff.
   *
   * A difference the change set does not mention (the resource is missing from it, or listed without
   * this property) is treated as unchanged when its value contains something only resolved at deploy
   * time, because such a textual difference may resolve to what is already deployed. A static
   * difference is kept: the change set cannot know better than the template.
   *
   * This relies on the change set listing every change. A description requested with
   * `IncludePropertyValues` does not always do that (https://github.com/aws/aws-cdk-cli/issues/2036).
   */
  private hidesPropertyDifference(logicalId: string, propertyName: string, difference: types.Difference<any>): boolean {
    const replacementMode = this.changeSetResources[logicalId]?.propertyReplacementModes?.[propertyName]?.replacementMode;
    return replacementMode === undefined && propertyIsResolvedAtDeployTime(difference);
  }

  /**
   * Whether the change set's property information can be used for this resource.
   *
   * Not when the resource type changed: the properties of two different types cannot be compared.
   * Not for SAM resources: CloudFormation applies the SAM transform before creating the change set,
   * so the change set describes the resources the transform produced instead.
   */
  private canUseChangeSetProperties(change: types.ResourceDifference): boolean {
    return change.resourceTypeChanged !== true && !change.resourceType?.includes('AWS::Serverless');
  }

  /**
   * Adds property changes that the change set reports for a resource that the template diff already
   * surfaced, but that the template diff did not pick up on its own.
   *
   * Without this, a resource that has an ordinary (textual) change to one property would hide a
   * second change to a *different* property that is only resolved at deploy time (e.g. a property
   * whose value comes from an SSM parameter or a CloudFormation dynamic reference). That hidden
   * change might even be a replacement, so silently dropping it is exactly the class of bug that
   * issue #641 is about - just on a resource that happens to also have a visible change.
   *
   * This complements `addChangeSetResourcesNotInTemplateDiff`, which handles resources that are
   * entirely absent from the template diff.
   *
   * @param logicalId - the logical ID of the resource (already present in the template diff)
   * @param change - the resource difference to augment (mutated in place)
   */
  public addChangeSetPropertiesNotInTemplateDiff(logicalId: string, change: types.ResourceDifference) {
    const resourceChange = this.findResourceChange(logicalId);
    this.addMissingPropertyChanges(logicalId, resourceChange, change);
    if (this.canUseChangeSetProperties(change) && this.changeSetResources[logicalId]?.propertyReplacementModes) {
      this.addStackTagChanges(resourceChange, change);
    }
  }

  private addMissingPropertyChanges(
    logicalId: string,
    resourceChange: ChangeSetResourceChange | undefined,
    change: types.ResourceDifference,
    replacementsOnly = false,
  ) {
    if (!this.canUseChangeSetProperties(change)) {
      return;
    }

    const propertyReplacementModes = this.changeSetResources[logicalId]?.propertyReplacementModes;
    if (!propertyReplacementModes) {
      return;
    }

    for (const [propertyName, { replacementMode }] of Object.entries(propertyReplacementModes)) {
      // Properties the template diff already flagged are owned by the impact-refinement path.
      if (propertyName in change.propertyUpdates) {
        continue;
      }

      const changeImpact = changeImpactForReplacementMode(replacementMode);
      if (changeImpact === undefined || (replacementsOnly && changeImpact === types.ResourceImpact.WILL_UPDATE)) {
        // The change set does not actually consider this a (meaningful) change.
        continue;
      }

      const { oldValue, newValue } = this.changeSetPropertyValues(resourceChange, propertyName);
      const propertyDiff = new types.PropertyDifference<any>(oldValue, newValue, { changeImpact });
      propertyDiff.isDifferent = true;
      change.setPropertyChange(propertyName, propertyDiff);
    }
  }

  /**
   * Adds resources to the template diff that the change set reports as changing, but that the
   * template diff did not surface on its own.
   *
   * This happens when the local template is byte-for-byte identical between the current and
   * target state, yet a value that is only resolved at deploy time changes - for example an
   * SSM parameter referenced through `AWS::SSM::Parameter::Value<...>` or a CloudFormation
   * dynamic reference (`{{resolve:ssm:...}}`). CloudFormation detects these in the change set
   * even though a pure template diff cannot, so we synthesize a `ResourceDifference` from the
   * change set's before/after data.
   *
   * @param resourceDiffs - the resource differences to add to (mutated in place)
   * @param resourcesInTemplateDiff - the logical IDs that the template diff already reported as
   *   changed, captured *before* any change-set overrides were applied. Those resources are
   *   owned by the override path and are skipped here so we never clobber more accurate
   *   template-derived information with change-set-only data.
   */
  public addChangeSetResourcesNotInTemplateDiff(
    resourceDiffs: types.DifferenceCollection<types.Resource, types.ResourceDifference>,
    resourcesInTemplateDiff: Set<string>,
  ) {
    for (const resourceChange of this.changeSet?.Changes ?? []) {
      const rc = resourceChange.ResourceChange;
      const logicalId = rc?.LogicalResourceId;
      if (!rc || !logicalId) {
        continue;
      }

      // Additions, removals and imports are already reflected in the template diff (a new or
      // deleted resource shows up textually), or are handled by the dedicated import path. We
      // only need to synthesize changes for modifications that are invisible to a textual diff.
      if (rc.Action !== 'Modify') {
        continue;
      }

      // The template diff already produced a difference for this resource, so the override path
      // is responsible for it. Don't replace it with change-set-only data.
      if (resourcesInTemplateDiff.has(logicalId)) {
        continue;
      }

      // CFN applies the SAM transform before creating the changeset, so changeset entries for
      // SAM resources describe the transformed (e.g. Lambda) resource and won't line up with the
      // SAM resource in the template. Skip them to avoid rendering a bogus diff.
      if (rc.ResourceType?.includes('AWS::Serverless')) {
        continue;
      }

      const resourceDiff = this.resourceDifferenceFromChangeSetResource(rc);
      if (resourceDiff?.isDifferent) {
        resourceDiffs.set(logicalId, resourceDiff);
      }
    }
  }

  /**
   * Build a `ResourceDifference` purely from a change set's `ResourceChange`.
   *
   * Prefers the rich `BeforeContext`/`AfterContext` (the full resource definition before and
   * after the change, included when the change set is described with `IncludePropertyValues`),
   * and falls back to the per-property `BeforeValue`/`AfterValue` carried in the change details.
   *
   * @returns the synthesized difference, or `undefined` if there is not enough information to
   *   build a meaningful before/after comparison.
   */
  private resourceDifferenceFromChangeSetResource(rc: ChangeSetResourceChange): types.ResourceDifference | undefined {
    const resourceType = rc.ResourceType;

    let oldResource: types.Resource | undefined;
    let newResource: types.Resource | undefined;

    const oldFromContext = this.parseResourceContext(rc.BeforeContext, resourceType);
    const newFromContext = this.parseResourceContext(rc.AfterContext, resourceType);
    if (oldFromContext !== undefined && newFromContext !== undefined) {
      oldResource = oldFromContext;
      newResource = newFromContext;
    } else {
      // The full before/after context was not requested/returned; reconstruct the resource
      // from the individual property changes instead.
      const fromDetails = this.resourcesFromChangeDetails(rc, resourceType);
      oldResource = fromDetails.oldResource;
      newResource = fromDetails.newResource;
    }

    const missingResourceValues = oldResource === undefined || newResource === undefined;
    if (oldResource === undefined || newResource === undefined) {
      if (!rc.Details?.some(detail => isStackTagTarget(detail.Target))) {
        return undefined;
      }
      const unchangedResource = { Type: resourceType ?? TemplateAndChangeSetDiffMerger.UNKNOWN_RESOURCE_TYPE };
      oldResource = unchangedResource;
      newResource = unchangedResource;
    }

    // The SAM transform resolves an `AWS::Serverless::Application` into an `AWS::CloudFormation::Stack`
    // by asking the Serverless Application Repository for a template. That returns a pre-signed
    // `TemplateURL` with a new file name and signature on every changeset, even when nothing has
    // changed. The application and version are in the rest of the URL, so only compare that part.
    if (resourceType === 'AWS::CloudFormation::Stack') {
      oldResource = withSarTemplateUrlLocation(oldResource);
      newResource = withSarTemplateUrlLocation(newResource);
    }

    const resourceDiff = diffResource(oldResource, newResource, rc.LogicalResourceId);

    // Refine the change impact (replacement vs. update) using the change set, exactly like we do
    // for resources that originate from the template diff.
    this.overrideDiffResourceChangeImpactWithChangeSetChangeImpact(rc.LogicalResourceId!, resourceDiff);
    if (missingResourceValues) {
      this.addMissingPropertyChanges(rc.LogicalResourceId!, rc, resourceDiff, true);
    }
    this.addStackTagChanges(rc, resourceDiff);

    return resourceDiff;
  }

  private addStackTagChanges(resourceChange: ChangeSetResourceChange | undefined, change: types.ResourceDifference) {
    if (resourceChange?.Action !== 'Modify') {
      return;
    }

    // CloudFormation reports propagated stack tags separately from the resource's Properties.Tags.
    // Each detail can describe a different tag or just one value within a tag.
    const tagDetails = (resourceChange.Details ?? []).flatMap(detail =>
      isStackTagTarget(detail.Target) ? [{ detail, target: detail.Target }] : [],
    );
    if (tagDetails.length === 0) {
      return;
    }

    // Prefer details with a confirmed stack-tag path to ambiguous details without a path.
    const stackTagDetails = tagDetails.filter(({ target }) => target.Path !== undefined);
    const selectedDetails = stackTagDetails.length > 0 ? stackTagDetails : tagDetails;
    const resourceReplacement = resourceChange.Replacement;
    const resourceMode = resourceReplacement === 'True'
      ? 'Always' : resourceReplacement === 'Conditional' ? 'Conditionally' : 'Never';
    const explainsReplacement = (impact?: types.ResourceImpact) =>
      impact === types.ResourceImpact.WILL_REPLACE
      || (resourceMode === 'Conditionally' && impact === types.ResourceImpact.MAY_REPLACE);
    // A change-set property may explain the replacement even when its values are unavailable.
    const propertyExplainsReplacement = Object.values(change.propertyUpdates).some(property => explainsReplacement(property.changeImpact))
      || (resourceChange.Details ?? []).some(detail =>
        detail.Target?.Attribute === 'Properties' && detail.Target.RequiresRecreation !== undefined
        && explainsReplacement(changeImpactForReplacementMode(TemplateAndChangeSetDiffMerger.determineChangeSetReplacementMode(detail))),
      );
    const resourceImpact = changeImpactForReplacementMode(resourceMode);
    if (propertyExplainsReplacement && resourceImpact !== undefined) {
      change.addResourceImpact(resourceImpact);
    }
    const fallbackMode = propertyExplainsReplacement ? 'Never' : resourceMode;
    const replacementModes = selectedDetails.map(({ detail, target }) =>
      target.RequiresRecreation === undefined
        ? fallbackMode
        : TemplateAndChangeSetDiffMerger.determineChangeSetReplacementMode(detail),
    );

    // A static replacement takes precedence over a conditional one.
    const replacementMode: types.ReplacementModes = replacementModes.includes('Always')
      ? 'Always' : replacementModes.includes('Conditionally') ? 'Conditionally' : 'Never';
    const before: Record<string, unknown> = {};
    const after: Record<string, unknown> = {};
    for (const { target } of selectedDetails) {
      const path = target.Path ?? '/Tags';
      const isField = path.endsWith('/Key') || path.endsWith('/Value');
      if (target.BeforeValue !== undefined) {
        before[path] = isField ? target.BeforeValue : tryJsonParse(target.BeforeValue);
      }
      if (target.AfterValue !== undefined) {
        after[path] = isField ? target.AfterValue : tryJsonParse(target.AfterValue);
      }
    }

    const oldValue = Object.keys(before).length > 0 ? before : undefined;
    const newValue = Object.keys(after).length > 0 ? after : undefined;
    const tagDiff = new types.PropertyDifference<unknown>(
      oldValue,
      oldValue === undefined && newValue === undefined ? '(values unavailable)' : newValue,
      { changeImpact: changeImpactForReplacementMode(replacementMode) },
    );
    tagDiff.isDifferent = true;
    change.setOtherChange(stackTagDetails.length > 0 ? 'Stack tags' : 'Tag changes', tagDiff);
  }

  /**
   * Parse a change set `BeforeContext`/`AfterContext` into a resource object.
   *
   * The context is the resource's definition (Properties, Metadata, etc.) but does *not* include
   * the resource `Type`, so we splice it back in (using the change set's reported type) to allow
   * the diff machinery to compare like-for-like and look up replacement information.
   */
  private parseResourceContext(context: string | object | undefined, resourceType: string | undefined): types.Resource | undefined {
    if (context === undefined || context === null) {
      return undefined;
    }

    let parsed: any;
    if (typeof context === 'string') {
      try {
        parsed = JSON.parse(context);
      } catch {
        return undefined;
      }
    } else {
      parsed = context;
    }

    if (typeof parsed !== 'object' || parsed === null) {
      return undefined;
    }

    return {
      Type: resourceType ?? TemplateAndChangeSetDiffMerger.UNKNOWN_RESOURCE_TYPE,
      ...parsed,
    };
  }

  /**
   * Reconstruct (partial) before/after resource definitions from the per-property change details.
   *
   * This is the fallback used when `BeforeContext`/`AfterContext` are not available (for example
   * when the change set was described without `IncludePropertyValues`). Only properties that
   * carry a before or after value contribute to the reconstructed resources.
   */
  private resourcesFromChangeDetails(
    rc: ChangeSetResourceChange,
    resourceType: string | undefined,
  ): { oldResource: types.Resource | undefined; newResource: types.Resource | undefined } {
    const oldProperties: types.PropertyMap = {};
    const newProperties: types.PropertyMap = {};
    let hasData = false;

    for (const detail of rc.Details ?? []) {
      const target = detail.Target;
      if (target?.Attribute !== 'Properties' || !target.Name) {
        continue;
      }
      if (target.BeforeValue !== undefined) {
        oldProperties[target.Name] = tryJsonParse(target.BeforeValue);
        hasData = true;
      }
      if (target.AfterValue !== undefined) {
        newProperties[target.Name] = tryJsonParse(target.AfterValue);
        hasData = true;
      }
    }

    if (!hasData) {
      return { oldResource: undefined, newResource: undefined };
    }

    const type = resourceType ?? TemplateAndChangeSetDiffMerger.UNKNOWN_RESOURCE_TYPE;
    return {
      oldResource: { Type: type, Properties: oldProperties },
      newResource: { Type: type, Properties: newProperties },
    };
  }

  /**
   * Find the raw `ResourceChange` for a given logical ID in the change set.
   */
  private findResourceChange(logicalId: string): ChangeSetResourceChange | undefined {
    for (const resourceChange of this.changeSet?.Changes ?? []) {
      if (resourceChange.ResourceChange?.LogicalResourceId === logicalId) {
        return resourceChange.ResourceChange;
      }
    }
    return undefined;
  }

  /**
   * Determine the before/after value of a single property from the change set.
   *
   * Prefers the per-property `BeforeValue`/`AfterValue` carried in the change details, then the
   * `BeforeContext`/`AfterContext` resource snapshots, and finally falls back to empty-object
   * placeholders so the property still renders as a change (with the impact derived from the
   * change set) even when no concrete values were returned.
   */
  private changeSetPropertyValues(
    resourceChange: ChangeSetResourceChange | undefined,
    propertyName: string,
  ): { oldValue: any; newValue: any } {
    let oldValue: any;
    let newValue: any;

    for (const detail of resourceChange?.Details ?? []) {
      const target = detail.Target;
      if (target?.Attribute === 'Properties' && target.Name === propertyName) {
        if (target.BeforeValue !== undefined) {
          oldValue = tryJsonParse(target.BeforeValue);
        }
        if (target.AfterValue !== undefined) {
          newValue = tryJsonParse(target.AfterValue);
        }
      }
    }

    if (oldValue === undefined) {
      oldValue = contextProperties(resourceChange?.BeforeContext)?.[propertyName];
    }
    if (newValue === undefined) {
      newValue = contextProperties(resourceChange?.AfterContext)?.[propertyName];
    }

    // PropertyDifference requires at least one defined side; use a placeholder otherwise.
    return {
      oldValue: oldValue !== undefined ? oldValue : {},
      newValue: newValue !== undefined ? newValue : {},
    };
  }

  public addImportInformationFromChangeset(resourceDiffs: types.DifferenceCollection<types.Resource, types.ResourceDifference>) {
    const imports = this.findResourceImports();
    resourceDiffs.forEachDifference((logicalId: string, change: types.ResourceDifference) => {
      if (imports.includes(logicalId)) {
        change.isImport = true;
      }
    });
  }

  public findResourceImports(): (string | undefined)[] {
    const importedResourceLogicalIds = [];
    for (const resourceChange of this.changeSet?.Changes ?? []) {
      if (resourceChange.ResourceChange?.Action === 'Import') {
        importedResourceLogicalIds.push(resourceChange.ResourceChange.LogicalResourceId);
      }
    }

    return importedResourceLogicalIds;
  }
}

function isStackTagTarget(target: ChangeSetResourceChangeDetail['Target']): target is NonNullable<ChangeSetResourceChangeDetail['Target']> {
  // Resource-local tags can also have Attribute: Tags, with a path under /Properties.
  return target?.Attribute === 'Tags'
    && (target.Path === undefined || target.Path === '/Tags' || target.Path.startsWith('/Tags/'));
}

/**
 * Parse a change set property value as JSON, falling back to the raw value.
 *
 * Change set property values (e.g. `BeforeValue`/`AfterValue`) are always strings. Some of them
 * are serialized JSON (such as an IAM `PolicyDocument`), while others are plain scalars. Parsing
 * lets us compare structured values structurally; if parsing fails we keep the original string.
 */
function tryJsonParse(value: string): any {
  try {
    return JSON.parse(value);
  } catch {
    return value;
  }
}

/**
 * If the resource's `TemplateURL` points into a Serverless Application Repository changeset bucket,
 * replace it with the location it points into.
 *
 * SAR's URLs look like `https://awsserverlessrepo-changesets-<id>.s3.<region>.<suffix>/<account>/<application>-versions-<version>/<uuid>.yaml?<signature>`.
 * The location is the URL up to and including the last `/` of the path, without the file name and the query string.
 */
function withSarTemplateUrlLocation(resource: types.Resource): types.Resource {
  const templateUrl = resource.Properties?.TemplateURL;
  if (typeof templateUrl !== 'string') {
    return resource;
  }
  let url: URL;
  try {
    url = new URL(templateUrl);
  } catch {
    return resource;
  }
  if (!url.hostname.startsWith('awsserverlessrepo-changesets')) {
    return resource;
  }
  const location = `${url.origin}${url.pathname.slice(0, url.pathname.lastIndexOf('/') + 1)}`;
  return { ...resource, Properties: { ...resource.Properties, TemplateURL: location } };
}

/**
 * Map a change set replacement mode to the corresponding diff `ResourceImpact`.
 *
 * Returns `undefined` when the change set does not consider the property a (meaningful) change.
 */
function changeImpactForReplacementMode(replacementMode: types.ReplacementModes | undefined): types.ResourceImpact | undefined {
  switch (replacementMode) {
    case 'Always':
      return types.ResourceImpact.WILL_REPLACE;
    case 'Never':
      return types.ResourceImpact.WILL_UPDATE;
    case 'Conditionally':
      return types.ResourceImpact.MAY_REPLACE;
    default:
      return undefined;
  }
}

/**
 * Parse the `Properties` block out of a change set `BeforeContext`/`AfterContext` snapshot.
 */
function contextProperties(context: string | object | undefined): { [name: string]: any } | undefined {
  if (context === undefined || context === null) {
    return undefined;
  }
  let parsed: any;
  if (typeof context === 'string') {
    try {
      parsed = JSON.parse(context);
    } catch {
      return undefined;
    }
  } else {
    parsed = context;
  }
  return parsed && typeof parsed === 'object' ? parsed.Properties : undefined;
}

/**
 * Whether either side of a property difference contains a value only resolved at deploy time:
 * a `Ref`, an `Fn::*` intrinsic, or a dynamic reference (`{{resolve:...}}`).
 *
 * Only for such properties may the changeset legitimately report "no change" despite a
 * textual difference in the template.
 */
function propertyIsResolvedAtDeployTime(difference: types.Difference<any>): boolean {
  return containsDeployTimeValue(difference.oldValue) || containsDeployTimeValue(difference.newValue);
}

function containsDeployTimeValue(value: any): boolean {
  if (typeof value === 'string') {
    return value.includes('{{resolve:');
  }
  if (Array.isArray(value)) {
    return value.some(containsDeployTimeValue);
  }
  if (typeof value === 'object' && value !== null) {
    for (const [key, nested] of Object.entries(value)) {
      if (key === 'Ref' || key.startsWith('Fn::')) {
        return true;
      }
      if (containsDeployTimeValue(nested)) {
        return true;
      }
    }
  }
  return false;
}
