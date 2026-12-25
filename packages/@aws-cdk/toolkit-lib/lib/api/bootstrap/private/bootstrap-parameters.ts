/**
 * Split an array-like CloudFormation parameter on ,
 *
 * An empty string is the empty array (instead of `['']`).
 */
export function splitCfnArray(xs: string | undefined): string[] {
  if (xs === '' || xs === undefined) {
    return [];
  }
  return xs.split(',');
}
