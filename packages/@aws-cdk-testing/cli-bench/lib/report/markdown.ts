import type { BenchRecord, CliInfo, CliRole, MeasuredRecord, ResultsFile } from '../results';
import { CLI_ROLES, DURATION_NAMES, durationsMs, groupByCommand, isMeasured } from '../results';
import { MEMORY_NAMES } from '../rows';
import { deltaPct, median, spread } from '../stats';
import { growth } from './growth';

const LABELS: Record<CliRole, string> = { baseline: 'base', candidate: 'head' };

/** The PR comment posts the summary as-is, and GitHub rejects a comment body over 65,536 characters */
const MAX_SUMMARY_CHARS = 60_000;

/** Characters kept from the end of each example error */
const MAX_ERROR_CHARS = 300;

/**
 * Markdown summary of a run: CLI time per benchmark and command, then wall time, the rows and memory
 *
 * At most MAX_SUMMARY_CHARS long.
 */
export function renderSummary(results: ResultsFile): string {
  const roles: CliRole[] = CLI_ROLES.filter(role => results.run.clis.some(c => c.role === role));
  const valueHeaders = roles.length === 2 ? [...roles.map(r => LABELS[r]), 'delta'] : ['time'];
  const groups = groupByCommand(results.records);
  const failed = results.records.filter(r => !isMeasured(r));

  const lines = [
    '## CDK CLI synth benchmark',
    '',
    describeRun(results, roles),
    '',
    '### CLI time',
    '',
    tableHeader(['benchmark', 'command', ...valueHeaders, 'n'], 2),
    ...groups.map(g => row([code(g.benchmark), code(g.command), ...compare(g.records, roles, r => durationsMs(r).cliTime, formatMs)])),
  ];

  for (const g of groups) {
    lines.push(
      '',
      `### ${code(g.benchmark)}: ${code(g.command)}`,
      '',
      tableHeader(['', ...valueHeaders, 'n'], 1),
      ...DURATION_NAMES.filter(name => name !== 'cliTime').map(name => row([name, ...compare(g.records, roles, r => durationsMs(r)[name], formatMs)])),
      ...MEMORY_NAMES.map(name => row([name, ...compare(g.records, roles, r => r.memoryMb?.[name], formatMb)])),
    );
  }

  for (const g of growth(results)) {
    const slopes = roles.map(role => g.slopes[role]);
    lines.push(
      '',
      `### Growth: ${code(g.command)}`,
      '',
      `ms per 1,000 resources: least-squares slope of the medians over the resources in cdk.out, across ${g.benchmarks.map(code).join(', ')}.`,
      '',
      tableHeader(['', ...valueHeaders], 1),
      ...DURATION_NAMES.map(name => {
        const values = slopes.map(s => s?.[name]);
        const cells = values.map(v => (v === undefined ? '-' : formatMs(v)));
        if (roles.length === 2) {
          const [base, head] = values;
          cells.push(base === undefined || head === undefined ? '-' : formatSigned(head - base));
        }
        return row([name, ...cells]);
      }),
    );
  }

  if (failed.length > 0) {
    lines.push(
      '',
      `### Failed iterations (${failed.length})`,
      '',
      'One example error per benchmark, command and CLI; results.json has every error.',
      '',
      tableHeader(['benchmark', 'command', 'cli', 'failed', 'exit codes', 'example error'], 6),
      ...groupByCommand(failed)
        .flatMap(g => CLI_ROLES.map(role => g.records.filter(r => r.cli.role === role)).filter(rs => rs.length > 0))
        .map(g => row([
          code(g[0].benchmark),
          code(g[0].command),
          LABELS[g[0].cli.role],
          g.length,
          [...new Set(g.map(r => r.exitCode))].sort((a, b) => a - b).join(', '),
          code(lastChars(g[0].error ?? '', MAX_ERROR_CHARS)),
        ])),
    );
  }

  return capLength(lines.join('\n') + '\n');
}

/** The end of the text, where CLI output has its error */
function lastChars(text: string, max: number): string {
  return text.length > max ? `…${text.slice(-max)}` : text;
}

/** Cut at the last whole line that leaves room for a note saying so */
function capLength(summary: string): string {
  if (summary.length <= MAX_SUMMARY_CHARS) {
    return summary;
  }
  const note = `\n_Cut at ${MAX_SUMMARY_CHARS.toLocaleString('en-US')} characters to fit a PR comment; results.json has every record._\n`;
  const kept = summary.slice(0, MAX_SUMMARY_CHARS - note.length);
  return `${kept.slice(0, kept.lastIndexOf('\n')).trimEnd()}\n${note}`;
}

function describeRun(results: ResultsFile, roles: CliRole[]): string {
  const { run } = results;
  const clis = roles
    .map(role => run.clis.find(c => c.role === role))
    .filter((c): c is CliInfo => c !== undefined)
    .map(c => `${roles.length === 2 ? `${LABELS[c.role]} ` : ''}CLI ${code(c.version)} (${[c.source, ...c.commit ? [`build ${code(c.commit)}`] : []].join(', ')})`);
  return [
    `${clis.join(', ')}; aws-cdk-lib ${code(run.awsCdkLibVersion)}, Node ${code(run.nodeVersion)}, cli-bench ${code(run.benchVersion)}, ${code(run.platform.os)} ${code(run.platform.arch)} ${run.platform.cpus} CPUs.`,
    ...run.awsCdkLibNote ? [`${code(run.awsCdkLibNote)}.`] : [],
    `${run.iterations} iterations after ${run.warmupIterations} warmup. Median ± (p90 - p10) / median. CLI time = cliModuleLoad + cliCommand.`,
  ].join(' ');
}

/** The value cells and the n cell for one measurement */
function compare(
  records: BenchRecord[],
  roles: CliRole[],
  value: (r: MeasuredRecord) => number | undefined,
  format: (v: number) => string,
): string[] {
  const values = roles.map(role => records.filter(r => r.cli.role === role).filter(isMeasured)
    .map(value).filter((v): v is number => v !== undefined));
  const cells = values.map(v => {
    if (v.length === 0) {
      return '-';
    }
    // Spread and delta are relative to the median, so there are none when it is 0
    const m = median(v);
    return `${format(m)} ± ${m === 0 ? '-' : `${Math.round(spread(v) * 100)}%`}`;
  });
  if (roles.length === 2) {
    const [base, head] = values;
    cells.push(base.length > 0 && head.length > 0 && median(base) !== 0 ? formatPct(deltaPct(median(base), median(head))) : '-');
  }
  const counts = values.map(v => v.length);
  return [...cells, counts.every(c => c === counts[0]) ? `${counts[0]}` : counts.join(' / ')];
}

function formatMs(ms: number): string {
  return Math.abs(ms) >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`;
}

function formatMb(mb: number): string {
  return `${Math.round(mb)}MB`;
}

function formatSigned(ms: number): string {
  return `${ms >= 0 ? '+' : ''}${formatMs(ms)}`;
}

function formatPct(pct: number): string {
  return `${pct >= 0 ? '+' : ''}${pct.toFixed(1)}%`;
}

/** The first `textColumns` columns are left aligned, the rest are numbers */
function tableHeader(headers: string[], textColumns: number): string {
  return [row(headers), row(headers.map((_, i) => (i < textColumns ? '---' : '---:')))].join('\n');
}

function row(cells: Array<string | number>): string {
  return `| ${cells.join(' | ')} |`;
}

/**
 * Text from results.json as an inline code span, inert in a GitHub comment: on one line, unable to close its
 * span or split a table cell, and with no markdown, HTML, link or @mention inside a span. `|` becomes `¦`:
 * escaping it as `\|` leaves `\\|` after a value ending in `\`, which a table may still split on.
 */
function code(text: string): string {
  const inert = text.replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ').replace(/`/g, "'").replace(/\|/g, '¦');
  return inert ? `\`${inert}\`` : '';
}
