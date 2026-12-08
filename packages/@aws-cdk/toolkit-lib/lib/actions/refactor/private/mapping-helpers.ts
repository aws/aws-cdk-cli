import type * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { MappingGroup } from '..';
import type { SdkProvider } from '../../../api/aws-auth/sdk-provider';
import { groupStacks, RefactoringContext } from '../../../api/refactoring';
import { ToolkitError } from '../../../toolkit/toolkit-error';
import { isObject } from '../../../util';

export function parseMappingGroups(s: string) {
  const mappingGroups = doParse();

  // Validate that there are no duplicate destinations.
  // By construction, there are no duplicate sources, already.
  for (let group of mappingGroups) {
    const destinations = new Set<string>();

    for (const destination of Object.values(group.resources)) {
      if (destinations.has(destination)) {
        throw new ToolkitError(
          'DuplicateDestinationResource',
          `Duplicate destination resource '${destination}' in environment ${group.account}/${group.region}`,
        );
      }
      destinations.add(destination);
    }
  }

  return mappingGroups;

  function doParse(): MappingGroup[] {
    const content = JSON.parse(s);
    const environments = content?.environments;
    if (!Array.isArray(environments) || !environments.every((group) => isObject(group?.resources))) {
      throw new ToolkitError('MissingEnvironmentsArray', "Expected an 'environments' array whose entries each have a 'resources' object");
    }
    return environments;
  }
}

interface EnvironmentSpecificMappings {
  readonly environment: cxapi.Environment;
  readonly mappings: Record<string, string>;
}

export async function mappingsByEnvironment(
  stackArtifacts: cxapi.CloudFormationStackArtifact[],
  sdkProvider: SdkProvider,
  ignoreModifications?: boolean,
): Promise<EnvironmentSpecificMappings[]> {
  const groups = await groupStacks(sdkProvider, stackArtifacts, []);
  return groups.map((group) => {
    const context = new RefactoringContext({
      ...group,
      ignoreModifications,
    });
    return {
      environment: context.environment,
      mappings: Object.fromEntries(
        context.mappings.map((m) => [m.source.toLocationString(), m.destination.toLocationString()]),
      ),
    };
  });
}

