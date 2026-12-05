import * as crypto from 'node:crypto';
import type { CloudFormationResource, CloudFormationStack } from './cloudformation';
import { ResourceGraph } from './graph';

export type GraphDirection =
  'direct' // Edge A -> B mean that A depends on B
  | 'opposite'; // Edge A -> B mean that B depends on A

/**
 * Computes the digest for each resource in the template.
 *
 * Conceptually, the digest is computed as:
 *
 *     digest(resource) = hash(type + properties + dependencies.map(d))
 *
 * where `hash` is a cryptographic hash function. In other words, the digest of a
 * resource is computed from its type, its own properties (that is, excluding
 * properties that refer to other resources), and the digests of each of its
 * dependencies.
 *
 * The digest of a resource, defined recursively this way, remains stable even if
 * one or more of its dependencies gets renamed. Since the resources in a
 * CloudFormation template form a directed acyclic graph, this function is
 * well-defined.
 */
/**
 * Caches the part of a resource's digest that does not depend on the direction
 * of the resource graph: the hash of its own (reference-stripped) properties.
 *
 * A single refactor operation computes digests four times — for the deployed
 * and the local stacks, in both graph directions — and that property hash is
 * the same in all of them. Pass the same cache to each call to compute it once
 * per resource. Keys are the resource objects themselves, so a cache must not
 * outlive the templates it was built from.
 */
export type PropertyHashCache = Map<CloudFormationResource, string>;

export function computeResourceDigests(
  stacks: CloudFormationStack[],
  direction: GraphDirection = 'direct',
  propertyHashes: PropertyHashCache = new Map(),
): Record<string, string> {
  const exports: { [p: string]: { stackName: string; value: any } } = Object.fromEntries(
    stacks.flatMap((s) =>
      Object.values(s.template.Outputs ?? {})
        .filter((o) => o.Export != null && typeof o.Export.Name === 'string')
        .map(
          (o) =>
            [o.Export.Name, { stackName: s.stackName, value: o.Value }] as [string, { stackName: string; value: any }],
        ),
    ),
  );

  const resources = Object.fromEntries(
    stacks.flatMap((s) => {
      return Object.entries(s.template.Resources ?? {})
        .filter(([_, res]) => res.Type !== 'AWS::CDK::Metadata')
        .map(([id, res]) => [`${s.stackName}.${id}`, res] as [string, CloudFormationResource]);
    }),
  );

  const graph = direction == 'direct'
    ? ResourceGraph.fromStacks(stacks)
    : ResourceGraph.fromStacks(stacks).opposite();

  return computeDigestsInTopologicalOrder(graph, resources, exports, propertyHashes, direction);
}

function computeDigestsInTopologicalOrder(
  graph: ResourceGraph,
  resources: Record<string, CloudFormationResource>,
  exports: Record<string, { stackName: string; value: any }>,
  propertyHashes: PropertyHashCache,
  direction: GraphDirection): Record<string, string> {
  const nodes = graph.sortedNodes.filter(n => resources[n] != null);
  const result: Record<string, string> = {};
  for (const id of nodes) {
    const resource = resources[id];
    let depDigests: string[];
    if (direction === 'opposite') {
      // Opposite edges represent incoming dependers with no property slots; sorting keeps cross-stack digests order-invariant
      depDigests = Array.from(graph.outNeighbors(id)).map((d) => result[d]).sort();
    } else {
      const propNeighbors = graph.propertyNeighbors(id);
      const propSet = new Set(propNeighbors);
      const propDigests = propNeighbors.map((d) => result[d]);
      // Sort extra DependsOn digests rather than logical IDs so renames and array reordering both produce the same digest
      const extraDependsOnDigests = graph.dependsOnNeighbors(id)
        .filter((d) => !propSet.has(d))
        .map((d) => result[d])
        .sort();
      depDigests = [...propDigests, ...extraDependsOnDigests];
    }
    let propertiesHash = propertyHashes.get(resource);
    if (propertiesHash == null) {
      propertiesHash = hashObject(stripReferences(stripConstructPath(resource), exports));
      propertyHashes.set(resource, propertiesHash);
    }
    const toHash = resource.Type + propertiesHash + depDigests.join('');
    result[id] = crypto.createHash('sha256').update(toHash).digest('hex');
  }

  return result;
}

export function hashObject(obj: any): string {
  const hash = crypto.createHash('sha256');

  function addToHash(value: any) {
    if (value == null) {
      addToHash('null');
    } else if (typeof value === 'object') {
      if (Array.isArray(value)) {
        value.forEach(addToHash);
      } else {
        Object.keys(value)
          .sort()
          .forEach((key) => {
            hash.update(key);
            addToHash(value[key]);
          });
      }
    } else {
      hash.update(typeof value + value.toString());
    }
  }

  addToHash(obj);
  return hash.digest('hex');
}

/**
 * Removes sub-properties containing Ref or Fn::GetAtt to avoid hashing
 * references themselves but keeps the property structure. `DependsOn`
 * keys are also excluded from hashing: they only contain logical IDs of
 * dependencies, which are rename-sensitive and already accounted for via
 * the digests of the dependencies themselves.
 */
function stripReferences(value: any, exports: { [p: string]: { stackName: string; value: any } }): any {
  if (!value || typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map(x => stripReferences(x, exports));
  }
  if ('Ref' in value) {
    return { __cloud_ref__: 'Ref' };
  }
  if ('Fn::GetAtt' in value) {
    return { __cloud_ref__: 'Fn::GetAtt' };
  }
  if ('Fn::ImportValue' in value) {
    const exp = exports[value['Fn::ImportValue']];
    if (exp != null) {
      const v = exp.value;
      if (v != null && typeof v === 'object') {
        // Treat Fn::ImportValue as if it were a reference with the same stack
        if ('Ref' in v) {
          return { __cloud_ref__: 'Ref' };
        } else if ('Fn::GetAtt' in v) {
          return { __cloud_ref__: 'Fn::GetAtt' };
        }
      } else {
        // If the export value is a primitive, we can just use it directly
        return v;
      }
    }
  }
  const result: any = {};
  for (const [k, v] of Object.entries(value)) {
    if (k === 'DependsOn') {
      continue;
    }
    result[k] = stripReferences(v, exports);
  }
  return result;
}

function stripConstructPath(resource: any): any {
  if (resource?.Metadata?.['aws:cdk:path'] == null) {
    return resource;
  }

  // A shallow copy is enough: the only thing being removed is one key of
  // `Metadata`, and the caller only reads the result.
  const { 'aws:cdk:path': _, ...metadata } = resource.Metadata;
  return { ...resource, Metadata: metadata };
}
