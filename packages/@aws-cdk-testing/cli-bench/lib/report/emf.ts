import type { EmfMetric } from '@aws-cdk-testing/cli-integ/lib/emf';
import { createEmf } from '@aws-cdk-testing/cli-integ/lib/emf';
import { growth } from './growth';
import { GENERATED_APP } from '../generated';
import type { ResultsFile } from '../results';
import { CLI_ROLES, DURATION_NAMES, durationsMs, groupByCommand, isMeasured } from '../results';
import { MEMORY_NAMES } from '../rows';

/**
 * CloudWatch EMF lines, one per benchmark, command, CLI and row, holding the values of the measured iterations;
 * nightly also one per command, CLI and row with the growth slope
 */
export function renderEmf(results: ResultsFile): string[] {
  const timestamp = Date.parse(results.run.finishedAt);
  const lines: string[] = [];
  const emit = (properties: Record<string, string>, metric: EmfMetric) => lines.push(JSON.stringify(createEmf({
    namespace: 'CdkCliBenchmark',
    timestamp,
    dimensions: [['command', 'fixture', 'row', 'cliVersion'], ['command', 'fixture', 'row', 'cli']],
    properties,
    metrics: [metric],
  })));

  for (const group of groupByCommand(results.records)) {
    for (const role of CLI_ROLES) {
      const measured = group.records.filter(r => r.cli.role === role).filter(isMeasured);
      if (measured.length === 0) {
        continue;
      }
      const dimensions = (row: string) => ({ command: group.command, fixture: group.benchmark, row, cliVersion: measured[0].cli.version, cli: role });

      for (const name of DURATION_NAMES) {
        emit(dimensions(name), { name: 'Duration', unit: 'Milliseconds', value: measured.map(r => durationsMs(r)[name]) });
      }
      const memory = measured.flatMap(r => (r.memoryMb ? [r.memoryMb] : []));
      if (memory.length > 0) {
        for (const name of MEMORY_NAMES) {
          emit(dimensions(name), { name: 'Memory', unit: 'Megabytes', value: memory.map(m => m[name]) });
        }
      }
    }
  }

  for (const g of growth(results)) {
    for (const cli of results.run.clis) {
      const slopes = g.slopes[cli.role];
      if (!slopes) {
        continue;
      }
      for (const name of DURATION_NAMES) {
        emit({ command: g.command, fixture: GENERATED_APP, row: name, cliVersion: cli.version, cli: cli.role },
          { name: 'SlopeMsPer1000Resources', unit: 'Milliseconds', value: slopes[name] });
      }
    }
  }

  return lines;
}
