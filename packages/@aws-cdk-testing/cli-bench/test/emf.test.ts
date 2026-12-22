import { benchRecord, growthResults, resultsFile, ROWS_MS } from './results-fixture';
import { renderEmf } from '../lib/report/emf';
import type { BenchRecord, CliRole } from '../lib/results';

function rec(role: CliRole, iteration: number, overrides: Partial<BenchRecord> = {}): BenchRecord {
  return benchRecord(role, iteration, {
    wallMs: 2000 + iteration,
    rowsMs: { ...ROWS_MS, cliCommand: 100 + iteration },
    memoryMb: { cliPeakRss: 245, appPeakRss: 489 + iteration, appPeakHeap: 52 },
    ...overrides,
  });
}

const failed = rec('candidate', 3, { exitCode: 1, rowsMs: undefined, memoryMb: undefined });
const lines = renderEmf(resultsFile([rec('baseline', 1), rec('baseline', 2), rec('candidate', 1), rec('candidate', 2), failed])).map(l => JSON.parse(l));

function line(cli: CliRole, row: string) {
  return lines.find(l => l.cli === cli && l.row === row);
}

test('one line per benchmark, command, CLI and row: wall, CLI time, the rows and memory', () => {
  expect(lines.filter(l => l.cli === 'baseline').map(l => l.row)).toEqual([
    'wall', 'cliTime', 'cliModuleLoad', 'cliCommand', 'appModuleLoad', 'construction', 'synthesis', 'validation', 'processOverhead',
    'cliPeakRss', 'appPeakRss', 'appPeakHeap',
  ]);
  expect(lines).toHaveLength(24);
});

test('durations carry both dimension sets and the measured iteration values', () => {
  expect(line('baseline', 'cliTime')).toEqual({
    _aws: {
      Timestamp: Date.parse('2026-11-24T10:05:00.000Z'),
      CloudWatchMetrics: [{
        Namespace: 'CdkCliBenchmark',
        Dimensions: [['command', 'fixture', 'row', 'cliVersion'], ['command', 'fixture', 'row', 'cli']],
        Metrics: [{ Name: 'Duration', Unit: 'Milliseconds' }],
      }],
    },
    command: 'synth',
    fixture: 'synth simple app',
    row: 'cliTime',
    cliVersion: '2.1148.1',
    cli: 'baseline',
    Duration: [701, 702],
  });
});

test('memory is a Megabytes metric and failed iterations are left out', () => {
  const appPeakRss = line('candidate', 'appPeakRss');

  expect(appPeakRss._aws.CloudWatchMetrics[0].Metrics).toEqual([{ Name: 'Memory', Unit: 'Megabytes' }]);
  expect(appPeakRss.Memory).toEqual([490, 491]);
  expect(line('candidate', 'wall').Duration).toEqual([2001, 2002]);
});

test('a CLI without measured iterations emits no lines', () => {
  expect(renderEmf(resultsFile([rec('baseline', 1), failed])).map(l => JSON.parse(l).cli)).not.toContain('candidate');
});

test('nightly: one SlopeMsPer1000Resources line per command, CLI and row, with fixture generated', () => {
  const slopes = renderEmf(growthResults()).map(l => JSON.parse(l)).filter(l => 'SlopeMsPer1000Resources' in l);

  expect(slopes).toHaveLength(18);
  expect(slopes.find(l => l.cli === 'candidate' && l.row === 'wall')).toEqual({
    _aws: {
      Timestamp: Date.parse('2026-11-24T10:05:00.000Z'),
      CloudWatchMetrics: [{
        Namespace: 'CdkCliBenchmark',
        Dimensions: [['command', 'fixture', 'row', 'cliVersion'], ['command', 'fixture', 'row', 'cli']],
        Metrics: [{ Name: 'SlopeMsPer1000Resources', Unit: 'Milliseconds' }],
      }],
    },
    command: 'synth',
    fixture: 'generated',
    row: 'wall',
    cliVersion: '0.0.0',
    cli: 'candidate',
    SlopeMsPer1000Resources: 600,
  });
});
