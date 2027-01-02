import chalk from 'chalk';
import { formatDifferences, Formatter, fullDiff } from '../lib';

const formatter = new Formatter(process.stdout, {});

test('format value can handle partial json strings', () => {
  const output = formatter.formatValue({ nice: 'great', partialJson: '{"wow": "great' }, chalk.red);
  expect(output).toEqual(chalk.red('{\"nice\":\"great\",\"partialJson\":\"{\\\"wow\\\": \\\"great\"}'));
});

describe('changed property values', () => {
  test.each([
    [false, true, ['├─ [-] false', '└─ [+] true']],
    [true, false, ['├─ [-] true', '└─ [+] false']],
    [null, { Key: 'value' }, ['[-] null', '[+]   "Key": "value"']],
    [{ Key: 'value' }, null, ['[-]   "Key": "value"', '[+] null']],
    [{ Key: 'value' }, ['value'], ['[-]   "Key": "value"', '[+]   "value"']],
  ])('show the old and the new value when %j becomes %j', (oldValue, newValue, expected) => {
    // as a property of the resource
    expectToContainAll(formatPropertyChange(oldValue, newValue), expected);
    // as a nested property
    expectToContainAll(formatPropertyChange({ Nested: oldValue }, { Nested: newValue }), expected);
  });
});

function expectToContainAll(output: string, expected: string[]) {
  for (const line of expected) {
    expect(output).toContain(line);
  }
}

function formatPropertyChange(oldValue: any, newValue: any): string {
  const chunks: string[] = [];
  const stream = { write: (chunk: string) => chunks.push(chunk) } as unknown as NodeJS.WritableStream;
  const template = (value: any) => ({ Resources: { Resource: { Type: 'AWS::Test::Resource', Properties: { Property: value } } } });

  formatDifferences(stream, fullDiff(template(oldValue), template(newValue)));

  return chunks.join('').replace(/\x1B\[[0-?]*[ -/]*[@-~]/g, '');
}
