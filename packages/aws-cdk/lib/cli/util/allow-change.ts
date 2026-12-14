import { ToolkitError } from '@aws-cdk/toolkit-lib';
import { parseAllowChange } from '../../api';

/**
 * Check that the `--allow-change` values are a list of valid rules
 *
 * The values come from user input, such as `cdk.json`, so their type is not guaranteed.
 * A number is turned into a string, because a command line parser may read a value like `123` as a number.
 *
 * @returns the values, or `undefined` if none are given
 */
export function validateAllowChange(values: unknown): string[] | undefined {
  if (values === undefined) {
    return undefined;
  }
  if (!Array.isArray(values)) {
    throw new ToolkitError(
      'InvalidAllowChange',
      `"allowChange" (--allow-change) must be a list of values, got ${JSON.stringify(values)}`,
    );
  }
  return values.map((value) => {
    const text = typeof value === 'number' ? String(value) : value;
    if (typeof text !== 'string') {
      throw new ToolkitError(
        'InvalidAllowChange',
        `each value of "allowChange" (--allow-change) must be a string, got ${JSON.stringify(value)}`,
      );
    }
    parseAllowChange(text);
    return text;
  });
}
