import type { CloudFormationStackArtifact } from '@aws-cdk/cloud-assembly-api';
import type { Export, ListExportsCommandOutput, StackResourceSummary } from '@aws-sdk/client-cloudformation';
import type { NestedStackTemplates } from './nested-stack-helpers';
import { getResourceProperties, type SharedLookups } from './shared-lookups';
import type { Template } from './stack-helpers';
import { ToolkitError } from '../../toolkit/toolkit-error';
import type { ICloudControlClient, ICloudFormationClient, SDK } from '../aws-auth/private';
import type { ResourceMetadata } from '../resource-metadata';
import { resourceMetadata } from '../resource-metadata';

export interface ListStackResources {
  listStackResources(): Promise<StackResourceSummary[]>;
}

export class LazyListStackResources implements ListStackResources {
  private stackResources: Promise<StackResourceSummary[]> | undefined;

  constructor(
    private readonly sdk: SDK,
    private readonly stackName: string,
  ) {
  }

  public async listStackResources(): Promise<StackResourceSummary[]> {
    if (this.stackResources === undefined) {
      this.stackResources = this.sdk.cloudFormation().listStackResources({
        StackName: this.stackName,
      });
    }
    return this.stackResources;
  }
}

export interface LookupExport {
  lookupExport(name: string): Promise<Export | undefined>;
}

export class LookupExportError extends Error {
}

export class LazyLookupExport implements LookupExport {
  private cachedExports: { [name: string]: Export } = {};

  constructor(private readonly sdk: SDK) {
  }

  async lookupExport(name: string): Promise<Export | undefined> {
    if (this.cachedExports[name]) {
      return this.cachedExports[name];
    }

    for await (const cfnExport of this.listExports()) {
      if (!cfnExport.Name) {
        continue; // ignore any result that omits a name
      }
      this.cachedExports[cfnExport.Name] = cfnExport;

      if (cfnExport.Name === name) {
        return cfnExport;
      }
    }

    return undefined; // export not found
  }

  // TODO: Paginate
  private async *listExports() {
    let nextToken: string | undefined = undefined;
    while (true) {
      const response: ListExportsCommandOutput = await this.sdk.cloudFormation().listExports({ NextToken: nextToken });
      for (const cfnExport of response.Exports ?? []) {
        yield cfnExport;
      }

      if (!response.NextToken) {
        return;
      }
      nextToken = response.NextToken;
    }
  }
}

export class CfnEvaluationException extends Error {
}

/**
 * The template uses an intrinsic function the evaluator does not support
 */
export class CfnUnsupportedFunctionException extends CfnEvaluationException {
  constructor(public readonly functionName: string) {
    super(`CloudFormation function ${functionName} is not supported`);
  }
}

/** Whether a looked-up value counts as found: like CloudFormation, an empty string (or `0`, `false`) is a value */
function isDefined<T>(value: T): value is NonNullable<T> {
  return value !== undefined && value !== null;
}

/**
 * The value a `Ref` to a parameter or pseudo parameter evaluates to
 */
type RefValue =
  | { readonly type: 'resolved'; readonly value: any }
  | { readonly type: 'unavailable' };

function assertEvaluatesToArray(intrinsic: string, value: any): asserts value is any[] {
  if (!Array.isArray(value)) {
    throw new CfnEvaluationException(`${intrinsic}: expected an array, got ${JSON.stringify(value)}`);
  }
}

/**
 * An evaluated value as an integer: a number, or a string of digits (a parameter's value is a string)
 */
function evaluatesToInteger(intrinsic: string, description: string, value: any): number {
  const i = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (!Number.isInteger(i)) {
    throw new CfnEvaluationException(`${intrinsic}: expected an integer ${description}, got ${JSON.stringify(value)}`);
  }
  return i;
}

function assertEvaluatesToString(intrinsic: string, value: any): asserts value is string {
  if (typeof value !== 'string') {
    throw new CfnEvaluationException(`${intrinsic}: expected a string, got ${JSON.stringify(value)}`);
  }
}

/**
 * The top-level CloudFormation property name of a `createOnlyProperties`
 * JSON pointer (e.g. `/properties/QueueName` maps to `QueueName`).
 *
 * A nested path maps to its top-level property, since patching anything
 * under it fails the same way. Returns `undefined` for malformed entries.
 */
function topLevelPropertyName(property: unknown): string | undefined {
  if (typeof property !== 'string' || !property.startsWith('/properties/')) {
    return undefined;
  }
  const [first] = property.slice('/properties/'.length).split('/');
  return first?.replace(/~1/g, '/').replace(/~0/g, '~') || undefined;
}

export interface ResourceDefinition {
  readonly LogicalId: string;
  readonly Type: string;
  readonly Properties: { [p: string]: any };
}

export interface EvaluateCloudFormationTemplateProps {
  readonly stackArtifact: CloudFormationStackArtifact;
  readonly stackName?: string;
  readonly template?: Template;
  readonly parameters: { [parameterName: string]: string };
  readonly account: string;
  readonly region: string;
  readonly partition: string;
  readonly sdk: SDK;
  readonly nestedStacks?: {
    [nestedStackLogicalId: string]: NestedStackTemplates;
  };
  /**
   * Stack resource listings already created during this evaluation, by stack name.
   *
   * Nested evaluators receive their parent's map, so every stack is listed
   * at most once no matter how many references point at it.
   *
   * @default - a new, empty map
   */
  readonly stackResourcesByStackName?: Map<string, ListStackResources>;

  /**
   * Parameters whose values must not be used, e.g. NoEcho parameters, whose deployed values are masked.
   *
   * A `Ref` to one of them fails instead of falling back to the parameter's `Default`.
   *
   * @default - all parameters can be used
   */
  readonly unavailableParameters?: string[];

  /**
   * Read resources and nested stack outputs through these shared lookups: each resource is read once and the
   * number of these lookups in flight is limited across evaluators, and the outputs of nested stacks are the values
   * CloudFormation reports for the deployed nested stack, rather than evaluated from its template.
   *
   * @default - every lookup calls Cloud Control, and nested stack outputs are evaluated from their templates
   */
  readonly lookups?: SharedLookups;
}

export class EvaluateCloudFormationTemplate {
  public readonly stackArtifact: CloudFormationStackArtifact;
  private readonly stackName: string;
  private readonly template: Template;
  private readonly refValues: Map<string, RefValue>;
  private readonly account: string;
  private readonly region: string;
  private readonly partition: string;
  private readonly sdk: SDK;
  private readonly nestedStacks: {
    [nestedStackLogicalId: string]: NestedStackTemplates;
  };
  private readonly stackResources: ListStackResources;
  private readonly stackResourcesByStackName: Map<string, ListStackResources>;
  private readonly lookupExport: LookupExport;

  private cachedUrlSuffix: string | undefined;
  private _cloudControl: ICloudControlClient | undefined;
  private _cloudFormation: ICloudFormationClient | undefined;
  private readonly createOnlyPropertiesCache = new Map<string, Set<string>>();
  private readonly lookups: SharedLookups | undefined;
  /** The environment of this evaluator's lookups, so the same identifier in two environments isn't shared */
  private readonly lookupScope: string;

  constructor(props: EvaluateCloudFormationTemplateProps) {
    this.stackArtifact = props.stackArtifact;
    this.stackName = props.stackName ?? props.stackArtifact.stackName;
    this.template = props.template ?? props.stackArtifact.template;
    this.refValues = new Map<string, RefValue>([
      ['AWS::AccountId', { type: 'resolved', value: props.account }],
      ['AWS::Region', { type: 'resolved', value: props.region }],
      ['AWS::Partition', { type: 'resolved', value: props.partition }],
    ]);
    // hotswap passes no parameters for a nested stack without any
    for (const [name, value] of Object.entries(props.parameters ?? {})) {
      if (isDefined(value)) {
        this.refValues.set(name, { type: 'resolved', value });
      }
    }
    // after the parameters, so a value passed for an unavailable parameter isn't used either
    for (const name of props.unavailableParameters ?? []) {
      this.refValues.set(name, { type: 'unavailable' });
    }
    this.account = props.account;
    this.region = props.region;
    this.partition = props.partition;
    this.sdk = props.sdk;

    // We need names of nested stack so we can evaluate cross stack references
    this.nestedStacks = props.nestedStacks ?? {};

    // The current resources of the Stack.
    // We need them to figure out the physical name of a resource in case it wasn't specified by the user.
    // We fetch it lazily, to save a service call, in case all hotswapped resources have their physical names set.
    // The listing is shared with nested evaluators, so a stack that many references point at is only listed once.
    this.stackResourcesByStackName = props.stackResourcesByStackName ?? new Map();
    let stackResources = this.stackResourcesByStackName.get(this.stackName);
    if (!stackResources) {
      stackResources = new LazyListStackResources(this.sdk, this.stackName);
      this.stackResourcesByStackName.set(this.stackName, stackResources);
    }
    this.stackResources = stackResources;

    // CloudFormation Exports lookup to be able to resolve Fn::ImportValue intrinsics in template
    this.lookupExport = new LazyLookupExport(this.sdk);

    this.lookups = props.lookups;
    this.lookupScope = `${this.account}/${this.region}`;
  }

  private get cloudFormation(): ICloudFormationClient {
    if (!this._cloudFormation) {
      this._cloudFormation = this.sdk.cloudFormation();
    }
    return this._cloudFormation;
  }

  private get cloudControl(): ICloudControlClient {
    if (!this._cloudControl) {
      this._cloudControl = this.sdk.cloudControl();
    }
    return this._cloudControl;
  }

  // clones current EvaluateCloudFormationTemplate object, but updates the stack name
  public async createNestedEvaluateCloudFormationTemplate(
    stackName: string,
    nestedTemplate: Template,
    nestedStackParameters: { [parameterName: string]: any },
  ) {
    const evaluatedParams = await this.evaluateCfnExpression(nestedStackParameters);
    return new EvaluateCloudFormationTemplate({
      stackArtifact: this.stackArtifact,
      stackName,
      template: nestedTemplate,
      parameters: evaluatedParams,
      account: this.account,
      region: this.region,
      partition: this.partition,
      sdk: this.sdk,
      nestedStacks: this.nestedStacks,
      stackResourcesByStackName: this.stackResourcesByStackName,
      // the parent's unavailable parameters can't reach the nested stack: evaluating its parameters above fails first
      lookups: this.lookups,
    });
  }

  public async establishResourcePhysicalName(
    logicalId: string,
    physicalNameInCfnTemplate: any,
  ): Promise<string | undefined> {
    if (physicalNameInCfnTemplate != null) {
      try {
        return await this.evaluateCfnExpression(physicalNameInCfnTemplate);
      } catch (e) {
        // If we can't evaluate the resource's name CloudFormation expression,
        // just look it up in the currently deployed Stack
        if (!(e instanceof CfnEvaluationException)) {
          throw e;
        }
      }
    }
    return this.findPhysicalNameFor(logicalId);
  }

  public async findPhysicalNameFor(logicalId: string): Promise<string | undefined> {
    const stackResources = await this.stackResources.listStackResources();
    return stackResources.find((sr) => sr.LogicalResourceId === logicalId)?.PhysicalResourceId;
  }

  public async findLogicalIdForPhysicalName(physicalName: string): Promise<string | undefined> {
    const stackResources = await this.stackResources.listStackResources();
    return stackResources.find((sr) => sr.PhysicalResourceId === physicalName)?.LogicalResourceId;
  }

  public findReferencesTo(logicalId: string): Array<ResourceDefinition> {
    const ret = new Array<ResourceDefinition>();
    for (const [resourceLogicalId, resourceDef] of Object.entries(this.template?.Resources ?? {})) {
      if (logicalId !== resourceLogicalId && this.references(logicalId, resourceDef)) {
        ret.push({
          ...(resourceDef as any),
          LogicalId: resourceLogicalId,
        });
      }
    }
    return ret;
  }

  public async evaluateCfnExpression(cfnExpression: any): Promise<any> {
    const self = this;
    /**
     * Evaluates CloudFormation intrinsic functions
     *
     * Note that supported intrinsic functions are documented in README.md -- please update
     * list of supported functions when adding new evaluations
     *
     * See: https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/intrinsic-function-reference.html
     */
    class CfnIntrinsics {
      public evaluateIntrinsic(intrinsic: Intrinsic): any {
        const intrinsicFunc = (this as any)[intrinsic.name];
        if (!intrinsicFunc) {
          throw new CfnUnsupportedFunctionException(intrinsic.name);
        }

        const argsAsArray = Array.isArray(intrinsic.args) ? intrinsic.args : [intrinsic.args];

        return intrinsicFunc.apply(this, argsAsArray);
      }

      async 'Fn::Join'(separator: string, args: any[]): Promise<string> {
        const evaluatedArgs = await self.evaluateCfnExpression(args);
        assertEvaluatesToArray('Fn::Join', evaluatedArgs);
        return evaluatedArgs.join(separator);
      }

      async 'Fn::Split'(separator: string, args: any): Promise<string[]> {
        const evaluatedArgs = await self.evaluateCfnExpression(args);
        assertEvaluatesToString('Fn::Split', evaluatedArgs);
        return evaluatedArgs.split(separator);
      }

      async 'Fn::Select'(index: any, args: any[]): Promise<string> {
        // the index can be an expression (Ref, Fn::FindInMap)
        const i = evaluatesToInteger('Fn::Select', 'index', await self.evaluateCfnExpression(index));
        const evaluatedArgs = await self.evaluateCfnExpression(args);
        assertEvaluatesToArray('Fn::Select', evaluatedArgs);
        if (i < 0 || i >= evaluatedArgs.length) {
          throw new CfnEvaluationException(`Fn::Select: index ${i} is out of range for a list of ${evaluatedArgs.length}`);
        }
        return evaluatedArgs[i];
      }

      async Ref(logicalId: string): Promise<string> {
        const refTarget = await self.findRefTarget(logicalId);
        if (isDefined(refTarget)) {
          return refTarget;
        } else {
          throw new CfnEvaluationException(`Parameter or resource '${logicalId}' could not be found for evaluation`);
        }
      }

      async 'Fn::GetAtt'(logicalIdOrShortForm: string, attributeName?: string): Promise<string> {
        let logicalId = logicalIdOrShortForm;
        if (attributeName === undefined) {
          // The short form is 'LogicalId.AttributeName'. The attribute name can itself contain
          // dots (e.g. 'Outputs.MyOutput' for nested stacks), so only split at the first dot.
          const match = /^([^.]+)\.(.+)$/s.exec(logicalIdOrShortForm);
          if (!match) {
            throw new CfnEvaluationException(
              `Fn::GetAtt: expected 'LogicalId.AttributeName' in the short form, got ${JSON.stringify(logicalIdOrShortForm)}`,
            );
          }
          logicalId = match[1];
          attributeName = match[2];
        }
        const attrValue = await self.findGetAttTarget(logicalId, attributeName);
        if (isDefined(attrValue)) {
          return attrValue;
        } else {
          throw new CfnEvaluationException(
            `Attribute '${attributeName}' of resource '${logicalId}' could not be found for evaluation`,
          );
        }
      }

      async 'Fn::Sub'(template: string, explicitPlaceholders?: { [variable: string]: string }): Promise<string> {
        const placeholders = explicitPlaceholders ? await self.evaluateCfnExpression(explicitPlaceholders) : {};

        return asyncGlobalReplace(template, /\${([^}]*)}/g, (key) => {
          if (key.startsWith('!')) {
            return `\${${key.slice(1)}}`; // ${!Literal} is the literal text ${Literal}
          }
          if (key in placeholders) {
            return placeholders[key];
          } else {
            const splitKey = key.split('.');
            return splitKey.length === 1 ? this.Ref(key) : this['Fn::GetAtt'](splitKey[0], splitKey.slice(1).join('.'));
          }
        });
      }

      async 'Fn::ImportValue'(nameExpression: any): Promise<string> {
        const name = await self.evaluateCfnExpression(nameExpression);
        assertEvaluatesToString('Fn::ImportValue', name);
        const exported = await self.lookupExport.lookupExport(name);
        if (!exported) {
          throw new CfnEvaluationException(`Export '${name}' could not be found for evaluation`);
        }
        if (!exported.Value) {
          throw new CfnEvaluationException(`Export '${name}' exists without a value`);
        }
        return exported.Value;
      }
    }

    if (cfnExpression == null) {
      return cfnExpression;
    }

    if (Array.isArray(cfnExpression)) {
      // Small arrays in practice
      // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
      return Promise.all(cfnExpression.map((expr) => this.evaluateCfnExpression(expr)));
    }

    if (typeof cfnExpression === 'object') {
      const intrinsic = parseIntrinsic(cfnExpression);
      if (intrinsic) {
        return new CfnIntrinsics().evaluateIntrinsic(intrinsic);
      } else {
        const ret: { [key: string]: any } = {};
        for (const [key, val] of Object.entries(cfnExpression)) {
          ret[key] = await this.evaluateCfnExpression(val);
        }
        return ret;
      }
    }

    return cfnExpression;
  }

  /**
   * Best-effort attempt to construct the Cloud Control API primary identifier for a resource.
   *
   * Cloud Control compound identifiers are pipe-delimited, ordered by the `primaryIdentifier`
   * array in the resource type schema (e.g. `DatabaseName|TableName` for `AWS::Glue::Table`).
   *
   * CloudFormation's `PhysicalResourceId` (the `physicalId` parameter here) is the `Ref` return
   * value for the resource, which is resource-type-specific and may not correspond to the Cloud
   * Control Primary Identifier.
   *
   * For properties present in the template, we resolve them directly. For properties NOT in the
   * template (e.g. service-generated read-only values), we fall back to `physicalId`. This is
   * only correct when:
   *
   * - Exactly one property in the identifier is missing from the template, AND
   * - That property happens to be the one that `Ref` returns for this resource type.
   *
   * If multiple properties are missing, `physicalId` is reused for all of them.
   */
  public async evaluateCloudControlIdentifier(logicalId: string, resourceType: string, physicalId: string): Promise<string> {
    if (resourceType in RESOURCE_TYPE_PRIMARY_IDENTIFIERS) {
      const primaryProps = RESOURCE_TYPE_PRIMARY_IDENTIFIERS[resourceType];
      const parts: string[] = [];

      for (const propName of primaryProps) {
        const templateVal = this.getResourceProperty(logicalId, propName);
        if (isDefined(templateVal)) {
          parts.push(await this.evaluateCfnExpression(templateVal));
        } else {
          // Not in template — assume this is the Ref return value. See doc comment for caveats.
          parts.push(physicalId);
        }
      }
      return parts.join('|');
    }
    return physicalId;
  }

  /**
   * Best-effort lookup of the top-level property names the resource type
   * declares as create-only (e.g. `QueueName` for `AWS::SQS::Queue`).
   *
   * Read from the registry schema via `cloudformation:DescribeType` and
   * cached per resource type. Returns an empty set when the schema cannot be
   * retrieved, so callers keep their previous behavior instead of failing
   * on the lookup itself.
   */
  public async getCreateOnlyProperties(resourceType: string): Promise<Set<string>> {
    const cached = this.createOnlyPropertiesCache.get(resourceType);
    if (cached) {
      return cached;
    }
    const createOnly = await this.fetchCreateOnlyProperties(resourceType);
    this.createOnlyPropertiesCache.set(resourceType, createOnly);
    return createOnly;
  }

  private async fetchCreateOnlyProperties(resourceType: string): Promise<Set<string>> {
    try {
      const response = await this.cloudFormation.describeType({
        Type: 'RESOURCE',
        TypeName: resourceType,
      });
      if (!response.Schema) {
        return new Set();
      }
      const schema = JSON.parse(response.Schema) as { createOnlyProperties?: unknown };
      if (!Array.isArray(schema.createOnlyProperties)) {
        return new Set();
      }
      const names = new Set<string>();
      for (const property of schema.createOnlyProperties) {
        const topLevel = topLevelPropertyName(property);
        if (topLevel) {
          names.add(topLevel);
        }
      }
      return names;
    } catch {
      return new Set();
    }
  }

  public getResourceProperty(logicalId: string, propertyName: string): any {
    return this.template.Resources?.[logicalId]?.Properties?.[propertyName];
  }

  public metadataFor(logicalId: string): ResourceMetadata | undefined {
    return resourceMetadata(this.stackArtifact, logicalId);
  }

  private references(logicalId: string, templateElement: any): boolean {
    if (typeof templateElement === 'string') {
      return logicalId === templateElement;
    }

    if (templateElement == null) {
      return false;
    }

    if (Array.isArray(templateElement)) {
      return templateElement.some((el) => this.references(logicalId, el));
    }

    if (typeof templateElement === 'object') {
      const intrinsic = parseIntrinsic(templateElement);
      if (intrinsic?.name === 'Fn::GetAtt' && typeof intrinsic.args === 'string') {
        // The short form of Fn::GetAtt is a single 'LogicalId.AttributeName' string
        return intrinsic.args.startsWith(`${logicalId}.`);
      }
      return Object.values(templateElement).some((el) => this.references(logicalId, el));
    }

    return false;
  }

  private async findRefTarget(logicalId: string): Promise<string | undefined> {
    // first, check to see if the Ref is a Parameter who's value we have
    if (logicalId === 'AWS::URLSuffix') {
      if (!this.cachedUrlSuffix) {
        this.cachedUrlSuffix = await this.sdk.getUrlSuffix(this.region);
      }

      return this.cachedUrlSuffix;
    }

    // Try finding the ref in the passed in parameters and pseudo parameters
    const refValue = this.refValues.get(logicalId);
    if (refValue) {
      switch (refValue.type) {
        case 'resolved':
          return refValue.value;
        case 'unavailable':
          throw new CfnEvaluationException(`Parameter '${logicalId}' can't be used: its deployed value is not available`);
      }
    }

    // If not in the passed in parameters, see if there is a default value in the template parameter that was not passed in
    const defaultParameterValue = this.template.Parameters?.[logicalId]?.Default;
    if (isDefined(defaultParameterValue)) {
      return defaultParameterValue;
    }

    // if it's not a Parameter, we need to search in the current Stack resources
    return this.findGetAttTarget(logicalId);
  }

  private async findGetAttTarget(logicalId: string, attribute?: string): Promise<string | undefined> {
    // Handle case where the attribute is referencing a stack output (used in nested stacks to share parameters)
    // See https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/quickref-cloudformation.html#w2ab1c17c23c19b5
    if (logicalId === 'Outputs' && attribute) {
      return this.evaluateCfnExpression(this.template.Outputs?.[attribute]?.Value);
    }

    const stackResources = await this.stackResources.listStackResources();
    const foundResource = stackResources.find((sr) => sr.LogicalResourceId === logicalId);
    if (!foundResource) {
      return undefined;
    }

    if (foundResource.ResourceType == 'AWS::CloudFormation::Stack' && attribute?.startsWith('Outputs.')) {
      if (this.lookups) {
        if (!foundResource.PhysicalResourceId) {
          // the nested stack has not been created (yet)
          return undefined;
        }
        // the outputs of the deployed nested stack (CDK-managed or not), by its physical id (the stack's ARN)
        const outputs = await this.lookups.deployedStackOutputs(this.cloudFormation, this.lookupScope, foundResource.PhysicalResourceId);
        return outputs[attribute.slice('Outputs.'.length)];
      }
      const dependantStack = this.findNestedStack(logicalId, this.nestedStacks);
      if (!dependantStack || !dependantStack.physicalName) {
        // this is a newly created nested stack and cannot be hotswapped
        return undefined;
      }
      const evaluateCfnTemplate = await this.createNestedEvaluateCloudFormationTemplate(
        dependantStack.physicalName,
        dependantStack.generatedTemplate,
        this.template.Resources?.[logicalId]?.Properties?.Parameters ?? {},
      );

      // Split Outputs.<refName> into 'Outputs' and '<refName>' and recursively call evaluate
      return evaluateCfnTemplate.evaluateCfnExpression({
        'Fn::GetAtt': attribute.split(/\.(.*)/s),
      });
    }
    // now, we need to format the appropriate identifier depending on the resource type,
    // and the requested attribute name
    return this.formatResourceAttribute(foundResource, attribute);
  }

  private findNestedStack(
    logicalId: string,
    nestedStacks: {
      [nestedStackLogicalId: string]: NestedStackTemplates;
    },
  ): NestedStackTemplates | undefined {
    for (const nestedStackLogicalId of Object.keys(nestedStacks)) {
      if (nestedStackLogicalId === logicalId) {
        return nestedStacks[nestedStackLogicalId];
      }
      const checkInNestedChildStacks = this.findNestedStack(
        logicalId,
        nestedStacks[nestedStackLogicalId].nestedStackTemplates,
      );
      if (checkInNestedChildStacks) return checkInNestedChildStacks;
    }
    return undefined;
  }

  private async formatResourceAttribute(resource: StackResourceSummary, attribute: string | undefined): Promise<string | undefined> {
    const physicalId = resource.PhysicalResourceId;

    // no attribute means Ref expression, for which we use the physical ID directly
    if (!attribute) {
      return physicalId;
    }

    const resourceTypeFormats = RESOURCE_TYPE_ATTRIBUTES_FORMATS[resource.ResourceType!];
    if (resourceTypeFormats) {
      const attributeFormatFunc = resourceTypeFormats[attribute];
      if (attributeFormatFunc) {
        const service = this.getServiceOfResource(resource);
        const resourceTypeArnPart = this.getResourceTypeArnPartOfResource(resource);
        return attributeFormatFunc({
          partition: this.partition,
          service,
          region: this.region,
          account: this.account,
          resourceType: resourceTypeArnPart,
          resourceName: physicalId!,
        });
      }
    }

    try {
      const identifier = await this.evaluateCloudControlIdentifier(resource.LogicalResourceId!, resource.ResourceType!, physicalId!);

      const props = this.lookups
        ? await this.lookups.resourceProperties(this.cloudControl, this.lookupScope, resource.ResourceType!, identifier)
        : await getResourceProperties(this.cloudControl, resource.ResourceType!, identifier);
      if (attribute in props) {
        return props[attribute];
      }
    } catch (error: any) {
      // The identifier could not be evaluated: report that failure itself, rather than as a failed lookup
      if (error instanceof CfnEvaluationException) {
        throw error;
      }
      // Cloud Control lookup failed — fall through to the error below
      throw new CfnEvaluationException(`Could not find '${attribute}' attribute of the '${resource.ResourceType}' resource because ` +
        `an error occurred while attempting to retrieve the information: '${error.name}:${error.message}'`, { cause: error });
    }

    throw new CfnEvaluationException(
      `We don't support the '${attribute}' attribute of the '${resource.ResourceType}' resource. This is a CDK limitation. ` +
        'Please report it at https://github.com/aws/aws-cdk/issues/new/choose',
    );
  }

  private getServiceOfResource(resource: StackResourceSummary): string {
    return resource.ResourceType!.split('::')[1].toLowerCase();
  }

  private getResourceTypeArnPartOfResource(resource: StackResourceSummary): string {
    const resourceType = resource.ResourceType!;
    const specialCaseResourceType = RESOURCE_TYPE_SPECIAL_NAMES[resourceType]?.resourceType;
    return specialCaseResourceType
      ? specialCaseResourceType
      : // this is the default case
      resourceType.split('::')[2].toLowerCase();
  }
}

interface ArnParts {
  readonly partition: string;
  readonly service: string;
  readonly region: string;
  readonly account: string;
  readonly resourceType: string;
  readonly resourceName: string;
}

/**
 * Resources where the CloudFormation physical resource ID ({ Ref }) disagrees
 * with the Cloud Control API primary identifier.
 *
 * Maps resource type to the CC primary identifier property names.
 * For resources NOT in this map, the physical resource ID can be used
 * directly as the CC primary identifier.
 */
export const RESOURCE_TYPE_PRIMARY_IDENTIFIERS: { [type: string]: string[] } = {
  'AWS::ApiGateway::Authorizer': ['RestApiId', 'AuthorizerId'],
  'AWS::ApiGateway::Deployment': ['DeploymentId', 'RestApiId'],
  'AWS::ApiGateway::Model': ['RestApiId', 'Name'],
  'AWS::ApiGateway::RequestValidator': ['RestApiId', 'RequestValidatorId'],
  'AWS::ApiGateway::DocumentationPart': ['DocumentationPartId', 'RestApiId'],
  'AWS::ApiGateway::Resource': ['RestApiId', 'ResourceId'],
  'AWS::ApiGateway::Stage': ['RestApiId', 'StageName'],
  'AWS::ApiGatewayV2::ApiMapping': ['ApiMappingId', 'DomainName'],
  'AWS::ApiGatewayV2::Authorizer': ['AuthorizerId', 'ApiId'],
  'AWS::ApiGatewayV2::Deployment': ['ApiId', 'DeploymentId'],
  'AWS::ApiGatewayV2::Integration': ['ApiId', 'IntegrationId'],
  'AWS::ApiGatewayV2::IntegrationResponse': ['ApiId', 'IntegrationId', 'IntegrationResponseId'],
  'AWS::ApiGatewayV2::Model': ['ApiId', 'ModelId'],
  'AWS::ApiGatewayV2::Route': ['ApiId', 'RouteId'],
  'AWS::ApiGatewayV2::RouteResponse': ['ApiId', 'RouteId', 'RouteResponseId'],
  'AWS::ApiGatewayV2::Stage': ['Id'],
  'AWS::AppConfig::ConfigurationProfile': ['ApplicationId', 'ConfigurationProfileId'],
  'AWS::AppConfig::Environment': ['ApplicationId', 'EnvironmentId'],
  'AWS::AppConfig::HostedConfigurationVersion': ['ApplicationId', 'ConfigurationProfileId', 'VersionNumber'],
  'AWS::AppMesh::GatewayRoute': ['Id'],
  'AWS::AppMesh::Mesh': ['Id'],
  'AWS::AppMesh::Route': ['Id'],
  'AWS::AppMesh::VirtualGateway': ['Id'],
  'AWS::AppMesh::VirtualNode': ['Id'],
  'AWS::AppMesh::VirtualRouter': ['Id'],
  'AWS::AppMesh::VirtualService': ['Id'],
  'AWS::AppSync::ApiKey': ['ApiKeyId'],
  'AWS::AppSync::GraphQLApi': ['ApiId'],
  'AWS::Batch::JobDefinition': ['JobDefinitionName'],
  'AWS::CloudWatch::InsightRule': ['Id'],
  'AWS::CodeBuild::Project': ['Id'],
  'AWS::CodeBuild::ReportGroup': ['Id'],
  'AWS::CodeDeploy::DeploymentGroup': ['ApplicationName', 'DeploymentGroupName'],
  'AWS::CodePipeline::Webhook': ['Id'],
  'AWS::Cognito::UserPoolClient': ['UserPoolId', 'ClientId'],
  'AWS::Cognito::UserPoolDomain': ['UserPoolId', 'Domain'],
  'AWS::Cognito::UserPoolGroup': ['UserPoolId', 'GroupName'],
  'AWS::Cognito::UserPoolIdentityProvider': ['UserPoolId', 'ProviderName'],
  'AWS::Cognito::UserPoolResourceServer': ['UserPoolId', 'Identifier'],
  'AWS::Cognito::UserPoolUser': ['UserPoolId', 'Username'],
  'AWS::DAX::Cluster': ['Id'],
  'AWS::DAX::ParameterGroup': ['Id'],
  'AWS::DAX::SubnetGroup': ['Id'],
  'AWS::DMS::EventSubscription': ['Id'],
  'AWS::EC2::EIP': ['PublicIp', 'AllocationId'],
  'AWS::ECS::Service': ['ServiceArn', 'Cluster'],
  'AWS::ElastiCache::CacheCluster': ['Id'],
  'AWS::ElasticLoadBalancing::LoadBalancer': ['Id'],
  'AWS::ElastiCache::User': ['UserId'],
  'AWS::Elasticsearch::Domain': ['Id'],
  'AWS::Events::Rule': ['Arn'],
  'AWS::EventSchemas::RegistryPolicy': ['Id'],
  'AWS::Glue::DevEndpoint': ['Id'],
  'AWS::Glue::Workflow': ['Id'],
  'AWS::IoT::Policy': ['Id'],
  'AWS::Logs::LogStream': ['LogGroupName', 'LogStreamName'],
  'AWS::Logs::SubscriptionFilter': ['FilterName', 'LogGroupName'],
  'AWS::MediaConvert::JobTemplate': ['Id'],
  'AWS::MediaConvert::Preset': ['Id'],
  'AWS::MediaConvert::Queue': ['Id'],
  'AWS::Route53::RecordSet': ['Id'],
  'AWS::SageMaker::Device': ['Device/DeviceName'],
  'AWS::SecretsManager::ResourcePolicy': ['Id'],
  'AWS::SecretsManager::SecretTargetAttachment': ['Id'],
  'AWS::SES::ReceiptRuleSet': ['Id'],
  'AWS::SSM::MaintenanceWindowTarget': ['WindowId', 'WindowTargetId'],
  'AWS::SSM::MaintenanceWindowTask': ['WindowId', 'WindowTaskId'],
};

/**
 * Usually, we deduce the names of the service and the resource type used to format the ARN from the CloudFormation resource type.
 * For a CFN type like AWS::Service::ResourceType, the second segment becomes the service name, and the third the resource type
 * (after converting both of them to lowercase).
 * However, some resource types break this simple convention, and we need to special-case them.
 * This map is for storing those cases.
 */
const RESOURCE_TYPE_SPECIAL_NAMES: {
  [type: string]: { resourceType: string };
} = {
  'AWS::Events::EventBus': {
    resourceType: 'event-bus',
  },
};

const RESOURCE_TYPE_ATTRIBUTES_FORMATS: {
  [type: string]: { [attribute: string]: (parts: ArnParts) => string };
} = {
  'AWS::IAM::Role': { Arn: iamArnFmt },
  'AWS::IAM::User': { Arn: iamArnFmt },
  'AWS::IAM::Group': { Arn: iamArnFmt },
  'AWS::S3::Bucket': { Arn: s3ArnFmt },
  'AWS::Lambda::Function': { Arn: stdColonResourceArnFmt },
  'AWS::Events::EventBus': {
    Arn: stdSlashResourceArnFmt,
    // the name attribute of the EventBus is the same as the Ref
    Name: (parts) => parts.resourceName,
  },
  'AWS::DynamoDB::Table': { Arn: stdSlashResourceArnFmt },
  'AWS::AppSync::GraphQLApi': { ApiId: appsyncGraphQlApiApiIdFmt },
  'AWS::AppSync::FunctionConfiguration': {
    FunctionId: appsyncGraphQlFunctionIDFmt,
  },
  'AWS::AppSync::DataSource': { Name: appsyncGraphQlDataSourceNameFmt },
  'AWS::KMS::Key': { Arn: stdSlashResourceArnFmt },
};

function iamArnFmt(parts: ArnParts): string {
  // we skip region for IAM resources
  return `arn:${parts.partition}:${parts.service}::${parts.account}:${parts.resourceType}/${parts.resourceName}`;
}

function s3ArnFmt(parts: ArnParts): string {
  // we skip account, region and resourceType for S3 resources
  return `arn:${parts.partition}:${parts.service}:::${parts.resourceName}`;
}

function stdColonResourceArnFmt(parts: ArnParts): string {
  // this is a standard format for ARNs like: arn:aws:service:region:account:resourceType:resourceName
  return `arn:${parts.partition}:${parts.service}:${parts.region}:${parts.account}:${parts.resourceType}:${parts.resourceName}`;
}

function stdSlashResourceArnFmt(parts: ArnParts): string {
  // this is a standard format for ARNs like: arn:aws:service:region:account:resourceType/resourceName
  return `arn:${parts.partition}:${parts.service}:${parts.region}:${parts.account}:${parts.resourceType}/${parts.resourceName}`;
}

function appsyncGraphQlApiApiIdFmt(parts: ArnParts): string {
  // arn:aws:appsync:us-east-1:111111111111:apis/<apiId>
  return parts.resourceName.split('/')[1];
}

function appsyncGraphQlFunctionIDFmt(parts: ArnParts): string {
  // arn:aws:appsync:us-east-1:111111111111:apis/<apiId>/functions/<functionId>
  return parts.resourceName.split('/')[3];
}

function appsyncGraphQlDataSourceNameFmt(parts: ArnParts): string {
  // arn:aws:appsync:us-east-1:111111111111:apis/<apiId>/datasources/<name>
  return parts.resourceName.split('/')[3];
}

export interface Intrinsic {
  readonly name: string;
  readonly args: any;
}

/**
 * The intrinsic function an object is, if it is one: `{ "Ref": ... }` or `{ "Fn::<Name>": ... }`
 */
export function parseIntrinsic(x: any): Intrinsic | undefined {
  const keys = Object.keys(x);
  if (keys.length === 1 && (keys[0].startsWith('Fn::') || keys[0] === 'Ref')) {
    return {
      name: keys[0],
      args: x[keys[0]],
    };
  }
  return undefined;
}

async function asyncGlobalReplace(str: string, regex: RegExp, cb: (x: string) => Promise<string>): Promise<string> {
  if (!regex.global) {
    throw new ToolkitError('RegexMissingGlobalFlag', 'Regex must be created with /g flag');
  }

  const ret = new Array<string>();
  let start = 0;
  while (true) {
    const match = regex.exec(str);
    if (!match) {
      break;
    }

    ret.push(str.substring(start, match.index));
    ret.push(await cb(match[1]));

    start = regex.lastIndex;
  }
  ret.push(str.slice(start));

  return ret.join('');
}
