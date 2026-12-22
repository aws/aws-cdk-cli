import { GENERATED_APP, isDefaultGeneratedContext } from '../generated';
import type { BenchRecord, CliRole, DurationName } from '../results';
import { CLI_ROLES, DURATION_NAMES, durationsMs, groupByCommand, isMeasured } from '../results';
import { round } from '../rows';
import { median, slope } from '../stats';

export interface Growth {
  readonly command: string;
  /** The benchmarks whose medians are fitted: the sizes every CLI in the run measured */
  readonly benchmarks: string[];
  /** ms per 1,000 resources, for each CLI, when there are at least two such sizes */
  readonly slopes: Partial<Record<CliRole, Record<DurationName, number>>>;
}

/**
 * Nightly only: per command, CLI and duration, the least-squares slope of the medians over the
 * resources in cdk.out, across the sizes of the default generated app
 */
export function growth(results: { run: { nightly: boolean; clis: Array<{ role: CliRole }> }; records: BenchRecord[] }): Growth[] {
  if (!results.run.nightly) {
    return [];
  }
  const roles = CLI_ROLES.filter(role => results.run.clis.some(cli => cli.role === role));
  const groups = groupByCommand(results.records.filter(isDefaultGeneratedApp)).map(g => ({
    ...g,
    measured: roles.map(role => g.records.filter(r => r.cli.role === role).filter(isMeasured).filter(r => typeof r.counters?.resources === 'number')),
  }));
  return [...new Set(groups.map(g => g.command))].flatMap(command => {
    // a size one CLI failed to measure would fit the CLIs over different points and fake a delta
    const sizes = groups.filter(g => g.command === command && g.measured.every(m => m.length > 0));
    const slopes: Growth['slopes'] = {};
    roles.forEach((role, i) => {
      const measured = sizes.map(g => g.measured[i]);
      const resources = measured.map(records => median(records.map(r => r.counters!.resources!)));
      const perRow = DURATION_NAMES.map(name => {
        const durations = measured.map(records => median(records.map(r => durationsMs(r)[name])));
        return [name, slope(resources.map((x, j) => [x, durations[j]] as const))] as const;
      });
      // the resources are the same for every row, so either all slopes exist or none
      if (perRow.every(([, s]) => s !== undefined)) {
        slopes[role] = Object.fromEntries(perRow.map(([name, s]) => [name, round(s! * 1000)])) as Record<DurationName, number>;
      }
    });
    return Object.keys(slopes).length > 0 ? [{ command, benchmarks: sizes.map(g => g.benchmark), slopes }] : [];
  });
}

/** Sizes of the default app differ only in the stacks count: no flags and no other context */
function isDefaultGeneratedApp(record: BenchRecord): boolean {
  return record.app === GENERATED_APP && record.configuration.flags.length === 0 && isDefaultGeneratedContext(record.configuration.context);
}
