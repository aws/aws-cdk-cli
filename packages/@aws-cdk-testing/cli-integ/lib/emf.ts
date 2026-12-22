/**
 * Emit an EMF event with the versions of the CLI, library, toolkit-lib and cdk-assets that were used to run the tests.
 *
 * The version numbers are first scalarized so that they can be graphed, and the CodeBuild Project Name is used as
 * a dimension to keep different test runs in the same account separate.
 *
 * The way EMF works, if CloudWatch sees a log message like this it will
 * automatically emit metric data from these fields.
 */
export function emitVersionsEmf(versions: Versions) {
  // eslint-disable-next-line no-console
  console.log(JSON.stringify(createVersionsEmf(versions)));
}

export function createVersionsEmf(versions: Versions) {
  return createEmf({
    namespace: 'CDK/CLIInteg',
    dimensions: [['ProjectName']],
    properties: {
      ProjectName: process.env.CODEBUILD_BUILD_ID?.split(':')[0] ?? 'unknown',
    },
    metrics: [
      { name: 'CliVersion', value: scalarizeVersion(versions.cli) },
      { name: 'LibraryVersion', value: scalarizeVersion(versions.library) },
      { name: 'ToolkitLibVersion', value: scalarizeVersion(versions.toolkitLib) },
      { name: 'CdkAssetsVersion', value: scalarizeVersion(versions.cdkAssets) },
      { name: 'TestsVersion', value: scalarizeVersion(versions.tests) },
    ],
  }) as EmfLine & {
    readonly ProjectName: string;
    readonly CliVersion: number;
    readonly LibraryVersion: number;
    readonly ToolkitLibVersion: number;
    readonly CdkAssetsVersion: number;
    readonly TestsVersion: number;
  };

  function scalarizeVersion(version: string): number {
    const parts = version.match(/(\d+)\.(\d+)\.(\d+)/);
    if (!parts) {
      return 0;
    }

    const vs = parts.slice(1).map(p => parseInt(p, 10));

    // This gives 4 digits for the minor version (necessary for the CLI), and 1 digit for the patch version
    return vs[0] * 100000
      + (vs[1] % 10000) * 10
      + vs[2] % 10;
  }
}

export interface Versions {
  readonly cli: string;
  readonly library: string;
  readonly toolkitLib: string;
  readonly cdkAssets: string;
  readonly tests: string;
}

export interface EmfMetric {
  readonly name: string;
  /** A CloudWatch unit, e.g. 'Milliseconds' */
  readonly unit?: string;
  /** An array holds one value per observation, so CloudWatch can compute percentiles */
  readonly value: number | number[];
}

export interface EmfEvent {
  readonly namespace: string;
  /** Dimension sets: each one is a list of property names */
  readonly dimensions: string[][];
  /** Dimension values and any other string properties */
  readonly properties: Record<string, string>;
  readonly metrics: EmfMetric[];
  /** Milliseconds since the epoch; defaults to now */
  readonly timestamp?: number;
}

/**
 * An event in CloudWatch embedded metric format
 */
export interface EmfLine {
  readonly _aws: {
    readonly Timestamp: number;
    readonly CloudWatchMetrics: Array<{
      readonly Namespace: string;
      readonly Dimensions: string[][];
      readonly Metrics: Array<{ readonly Name: string; readonly Unit?: string }>;
    }>;
  };
  /** The properties and metric values, by name */
  readonly [name: string]: unknown;
}

/**
 * Build an event in CloudWatch embedded metric format. Logged as one JSON line,
 * CloudWatch turns it into metric data.
 */
export function createEmf(event: EmfEvent): EmfLine {
  return {
    _aws: {
      Timestamp: event.timestamp ?? Date.now(),
      CloudWatchMetrics: [{
        Namespace: event.namespace,
        Dimensions: event.dimensions,
        Metrics: event.metrics.map(m => (m.unit ? { Name: m.name, Unit: m.unit } : { Name: m.name })),
      }],
    },
    ...event.properties,
    ...Object.fromEntries(event.metrics.map(m => [m.name, m.value])),
  };
}
