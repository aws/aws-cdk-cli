import type { CloudFormationResource, CloudFormationStack } from './cloudformation';
import { ToolkitError } from '../../toolkit/toolkit-error';

/**
 * An immutable directed graph of resources from multiple CloudFormation stacks.
 */
export class ResourceGraph {
  public static fromStacks(stacks: Omit<CloudFormationStack, 'environment'>[]): ResourceGraph {
    const exports: { [p: string]: { stackName: string; value: any } } = Object.fromEntries(
      stacks.flatMap((s) =>
        Object.values(s.template.Outputs ?? {})
          .filter((o) => o.Export != null && typeof o.Export.Name === 'string')
          .map(
            (o) =>
              [o.Export.Name, { stackName: s.stackName, value: o.Value }] as [
                string,
                {
                  stackName: string;
                  value: any;
                },
              ],
          ),
      ),
    );

    const resources = Object.fromEntries(
      stacks.flatMap((s) =>
        Object.entries(s.template.Resources ?? {}).map(
          ([id, res]) => [`${s.stackName}.${id}`, res] as [string, CloudFormationResource],
        ),
      ),
    );

    // 1. Build adjacency lists
    const edges: Record<string, Set<string>> = {};
    const reverseEdges: Record<string, Set<string>> = {};
    const propertyEdges: Record<string, Set<string>> = {};
    const dependsOnEdges: Record<string, Set<string>> = {};
    for (const id of Object.keys(resources)) {
      edges[id] = new Set();
      reverseEdges[id] = new Set();
      propertyEdges[id] = new Set();
      dependsOnEdges[id] = new Set();
    }

    // 2. Detect dependencies by searching for Ref/Fn::GetAtt/Fn::ImportValue in sorted property key order
    const findDependencies = (stackName: string, value: any): string[] => {
      if (!value || typeof value !== 'object') return [];
      if (Array.isArray(value)) {
        return value.flatMap((res) => findDependencies(stackName, res));
      }
      if ('Ref' in value) {
        return [`${stackName}.${value.Ref}`];
      }
      if ('Fn::GetAtt' in value) {
        const refTarget = Array.isArray(value['Fn::GetAtt'])
          ? value['Fn::GetAtt'][0]
          : value['Fn::GetAtt'].split('.')[0];
        return [`${stackName}.${refTarget}`];
      }
      if ('Fn::ImportValue' in value) {
        const exp = exports[value['Fn::ImportValue']];
        if (exp != null) {
          const v = exp.value;
          if (v != null && typeof v === 'object') {
            if ('Fn::GetAtt' in v) {
              const id = Array.isArray(v['Fn::GetAtt']) ? v['Fn::GetAtt'][0] : v['Fn::GetAtt'].split('.')[0];
              return [`${exp.stackName}.${id}`];
            }
            if ('Ref' in v) {
              return [`${exp.stackName}.${v.Ref}`];
            }
          }
          return [`${exp.stackName}.${v}`];
        }
      }
      return Object.keys(value)
        .sort()
        .flatMap((k) => findDependencies(stackName, value[k]));
    };

    const findDependsOnDependencies = (stackName: string, value: any): string[] => {
      if (!value || typeof value !== 'object' || !('DependsOn' in value)) {
        return [];
      }
      if (Array.isArray(value.DependsOn)) {
        return value.DependsOn.map((r: string) => `${stackName}.${r}`);
      }
      return typeof value.DependsOn === 'string' ? [`${stackName}.${value.DependsOn}`] : [];
    };

    for (const [id, res] of Object.entries(resources)) {
      const stackName = id.split('.')[0];
      // Exclude only top-level Resource.DependsOn; nested Properties.DependsOn stays a property dependency
      const { DependsOn: _dependsOn, ...resourceWithoutTopDependsOn } = res || {};
      const propDeps = findDependencies(stackName, resourceWithoutTopDependsOn);
      for (const dep of propDeps) {
        if (dep in resources && dep !== id) {
          edges[id].add(dep);
          reverseEdges[dep].add(id);
          propertyEdges[id].add(dep);
        }
      }
      const dependsOnDeps = findDependsOnDependencies(stackName, res || {});
      for (const dep of dependsOnDeps) {
        if (dep in resources && dep !== id) {
          edges[id].add(dep);
          reverseEdges[dep].add(id);
          dependsOnEdges[id].add(dep);
        }
      }
    }

    return new ResourceGraph(edges, reverseEdges, propertyEdges, dependsOnEdges);
  }

  private readonly edges: Record<string, Set<string>> = {};
  private readonly reverseEdges: Record<string, Set<string>> = {};
  private readonly propertyEdges: Record<string, Set<string>> = {};
  private readonly dependsOnEdges: Record<string, Set<string>> = {};
  public readonly direction: 'direct' | 'opposite';

  private constructor(
    edges: Record<string, Set<string>>,
    reverseEdges: Record<string, Set<string>>,
    propertyEdges: Record<string, Set<string>> = {},
    dependsOnEdges: Record<string, Set<string>> = {},
    direction: 'direct' | 'opposite' = 'direct',
  ) {
    this.edges = edges;
    this.reverseEdges = reverseEdges;
    this.propertyEdges = propertyEdges;
    this.dependsOnEdges = dependsOnEdges;
    this.direction = direction;
  }

  /**
   * Returns the sorted nodes in topological order.
   */
  get sortedNodes(): string[] {
    const result: string[] = [];
    const outDegree = Object.keys(this.edges).reduce((acc, k) => {
      acc[k] = this.edges[k].size;
      return acc;
    }, {} as Record<string, number>);

    const queue = Object.keys(outDegree).filter((k) => outDegree[k] === 0);

    while (queue.length > 0) {
      const node = queue.shift()!;
      result.push(node);
      for (const nxt of this.reverseEdges[node]) {
        outDegree[nxt]--;
        if (outDegree[nxt] === 0) {
          queue.push(nxt);
        }
      }
    }
    return result;
  }

  public inNeighbors(node: string): string[] {
    if (!(node in this.edges)) {
      throw new ToolkitError('RefactorGraphNodeNotFound', `Node ${node} not found in the graph`);
    }
    return Array.from(this.reverseEdges[node] || []);
  }

  public outNeighbors(node: string): string[] {
    if (!(node in this.edges)) {
      throw new ToolkitError('RefactorGraphNodeNotFound', `Node ${node} not found in the graph`);
    }
    return Array.from(this.edges[node] || []);
  }

  /**
   * Returns dependency targets referenced via resource properties in deterministic key order.
   */
  public propertyNeighbors(node: string): string[] {
    if (this.direction === 'opposite') {
      throw new ToolkitError('RefactorGraphOppositeDirection', 'Property neighbors are only available on direct resource graphs');
    }
    if (!(node in this.edges)) {
      throw new ToolkitError('RefactorGraphNodeNotFound', `Node ${node} not found in the graph`);
    }
    return Array.from(this.propertyEdges[node] || []);
  }

  /**
   * Returns dependency targets declared via `DependsOn`.
   */
  public dependsOnNeighbors(node: string): string[] {
    if (this.direction === 'opposite') {
      throw new ToolkitError('RefactorGraphOppositeDirection', 'DependsOn neighbors are only available on direct resource graphs');
    }
    if (!(node in this.edges)) {
      throw new ToolkitError('RefactorGraphNodeNotFound', `Node ${node} not found in the graph`);
    }
    return Array.from(this.dependsOnEdges[node] || []);
  }

  /**
   * Returns another graph with the same nodes, but with the edges inverted
   */
  public opposite(): ResourceGraph {
    return new ResourceGraph(
      this.reverseEdges,
      this.edges,
      this.propertyEdges,
      this.dependsOnEdges,
      this.direction === 'direct' ? 'opposite' : 'direct',
    );
  }
}
