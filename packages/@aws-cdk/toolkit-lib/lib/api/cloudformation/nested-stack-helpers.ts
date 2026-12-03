import * as path from 'path';
import type { CloudFormationStackArtifact } from '@aws-cdk/cloud-assembly-api';
import type { DescribeChangeSetCommandOutput } from '@aws-sdk/client-cloudformation';
import * as fs from 'fs-extra';
import { LazyListStackResources, type ListStackResources } from './evaluate-cloudformation-template';
import { CloudFormationStack, type Template } from './stack-helpers';
import { formatErrorMessage } from '../../util';
import type { SDK } from '../aws-auth/private';

export interface RootTemplateWithNestedStacks {
  readonly deployedRootTemplate: Template;
  readonly nestedStacks: {
    [nestedStackLogicalId: string]: NestedStackTemplates;
  };

  /**
   * Properties of the deployed root stack that are not part of its template
   *
   * @default undefined - the stack does not exist, or the properties were not read
   */
  readonly deployedStackProperties?: CloudFormationStackProperties;
}

/**
 * Properties of a deployed CloudFormation stack that are not part of its template
 */
export interface CloudFormationStackProperties {
  /**
   * Whether termination protection is enabled on the stack
   */
  readonly terminationProtection: boolean;
}

/**
 * Reads the currently deployed template and all of its nested stack templates from CloudFormation.
 */
export async function loadCurrentTemplateWithNestedStacks(
  rootStackArtifact: CloudFormationStackArtifact,
  sdk: SDK,
  retrieveProcessedTemplate: boolean = false,
): Promise<RootTemplateWithNestedStacks> {
  const rootStack = await CloudFormationStack.lookup(sdk.cloudFormation(), rootStackArtifact.stackName, retrieveProcessedTemplate);
  const deployedRootTemplate = await rootStack.template();
  const nestedStacks = await loadNestedStacks(rootStackArtifact, sdk, {
    generatedTemplate: rootStackArtifact.template,
    deployedTemplate: deployedRootTemplate,
    deployedStackName: rootStackArtifact.stackName,
  });

  return {
    deployedRootTemplate,
    nestedStacks,
    deployedStackProperties: hasBeenDeployed(rootStack) ? { terminationProtection: !!rootStack.terminationProtection } : undefined,
  };
}

/**
 * Whether the stack exists and is not just a placeholder for a change set that was never executed
 */
function hasBeenDeployed(stack: CloudFormationStack): boolean {
  return stack.exists && !stack.stackStatus.isReviewInProgress;
}

/**
 * Returns the currently deployed template from CloudFormation that corresponds to `stackArtifact`.
 */
export async function loadCurrentTemplate(
  stackArtifact: CloudFormationStackArtifact,
  sdk: SDK,
  retrieveProcessedTemplate: boolean = false,
): Promise<Template> {
  return loadCurrentStackTemplate(stackArtifact.stackName, sdk, retrieveProcessedTemplate);
}

async function loadCurrentStackTemplate(
  stackName: string,
  sdk: SDK,
  retrieveProcessedTemplate: boolean = false,
): Promise<Template> {
  const cfn = sdk.cloudFormation();
  const stack = await CloudFormationStack.lookup(cfn, stackName, retrieveProcessedTemplate);
  return stack.template();
}

async function loadNestedStacks(
  rootStackArtifact: CloudFormationStackArtifact,
  sdk: SDK,
  parentTemplates: StackTemplates,
): Promise<{ [nestedStackLogicalId: string]: NestedStackTemplates }> {
  const listStackResources = parentTemplates.deployedStackName
    ? new LazyListStackResources(sdk, parentTemplates.deployedStackName)
    : undefined;
  const nestedStacks: { [nestedStackLogicalId: string]: NestedStackTemplates } = {};
  for (const [nestedStackLogicalId, generatedNestedStackResource] of Object.entries(
    parentTemplates.generatedTemplate.Resources ?? {},
  )) {
    if (!isCdkManagedNestedStack(generatedNestedStackResource)) {
      continue;
    }

    const assetPath = generatedNestedStackResource.Metadata['aws:asset:path'];
    const nestedStackTemplates = await getNestedStackTemplates(
      rootStackArtifact,
      assetPath,
      nestedStackLogicalId,
      listStackResources,
      sdk,
    );

    nestedStacks[nestedStackLogicalId] = {
      deployedTemplate: nestedStackTemplates.deployedTemplate,
      generatedTemplate: nestedStackTemplates.generatedTemplate,
      physicalName: nestedStackTemplates.deployedStackName,
      nestedStackTemplates: await loadNestedStacks(rootStackArtifact, sdk, nestedStackTemplates),
    };
  }

  return nestedStacks;
}

async function getNestedStackTemplates(
  rootStackArtifact: CloudFormationStackArtifact,
  nestedTemplateAssetPath: string,
  nestedStackLogicalId: string,
  listStackResources: ListStackResources | undefined,
  sdk: SDK,
): Promise<StackTemplates> {
  const nestedTemplatePath = path.join(rootStackArtifact.assembly.directory, nestedTemplateAssetPath);

  // CFN generates the nested stack name in the form `ParentStackName-NestedStackLogicalID-SomeHashWeCan'tCompute,
  // the arn is of the form: arn:aws:cloudformation:region:123456789012:stack/NestedStackName/AnotherHashWeDon'tNeed
  // so we get the ARN and manually extract the name.
  const nestedStackArn = await getNestedStackArn(nestedStackLogicalId, listStackResources);
  const deployedStackName = nestedStackArn?.slice(nestedStackArn.indexOf('/') + 1, nestedStackArn.lastIndexOf('/'));

  return {
    generatedTemplate: JSON.parse(fs.readFileSync(nestedTemplatePath, 'utf-8')),
    deployedTemplate: deployedStackName ? await loadCurrentStackTemplate(deployedStackName, sdk) : {},
    deployedStackName,
  };
}

async function getNestedStackArn(
  nestedStackLogicalId: string,
  listStackResources?: ListStackResources,
): Promise<string | undefined> {
  try {
    const stackResources = await listStackResources?.listStackResources();
    return stackResources?.find((sr) => sr.LogicalResourceId === nestedStackLogicalId)?.PhysicalResourceId;
  } catch (e: any) {
    if (formatErrorMessage(e).startsWith('Stack with id ') && formatErrorMessage(e).endsWith(' does not exist')) {
      return;
    }
    throw e;
  }
}

function isCdkManagedNestedStack(stackResource: any): stackResource is NestedStackResource {
  return (
    stackResource.Type === 'AWS::CloudFormation::Stack' &&
    stackResource.Metadata &&
    stackResource.Metadata['aws:asset:path']
  );
}

export interface NestedStackTemplates {
  readonly physicalName: string | undefined;
  readonly deployedTemplate: Template;
  readonly generatedTemplate: Template;
  readonly nestedStackTemplates: {
    [nestedStackLogicalId: string]: NestedStackTemplates;
  };
  /**
   * The changeset for this nested stack, if available.
   * Populated when the root changeset was created with `IncludeNestedStacks`.
   */
  readonly changeSet?: DescribeChangeSetCommandOutput;
}

interface StackTemplates {
  readonly generatedTemplate: any;
  readonly deployedTemplate: any;
  readonly deployedStackName: string | undefined;
}

interface NestedStackResource {
  readonly Metadata: { 'aws:asset:path': string };
  readonly Properties: any;
}
