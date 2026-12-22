import { chooseAwsCdkLib, maxSupportedSchema } from '../lib/aws-cdk-lib';

const BASELINE = { role: 'baseline', version: '2.1149.0', source: 'npm' } as const;
const CANDIDATE = { role: 'candidate', version: '2.1141.0', source: 'npm' } as const;

const LIBS = [
  { version: '2.272.0', schema: 54 },
  { version: '2.273.0', schema: 54 },
  { version: '2.274.0', schema: 55 },
  { version: '2.278.0', schema: 55 },
  { version: '2.279.0', schema: 56 },
];

test('reads the maximum schema version from the error of a CLI that refuses the assembly', () => {
  const output = 'This CDK CLI is not compatible with the CDK library used by your application. Please upgrade the CLI to the latest version.\n'
    + '(Cloud assembly schema version mismatch: Maximum schema version supported is 54.x.x, but found 55.0.0. You need at least CLI version 2.1149.0 to read this manifest.)';

  expect(maxSupportedSchema(output)).toBe(54);
  expect(maxSupportedSchema('Error: the STACK_NAME_PREFIX environment variable is required')).toBeUndefined();
});

test('picks the newest aws-cdk-lib up to the requested one that every CLI supports, and says why', () => {
  const choice = chooseAwsCdkLib('2.278.0', [{ cli: BASELINE }, { cli: CANDIDATE, maxSchema: 54 }], LIBS);

  expect(choice.version).toBe('2.273.0');
  expect(choice.note).toBe('instead of 2.278.0: the candidate CLI 2.1141.0 supports cloud assembly schema up to 54, aws-cdk-lib 2.278.0 writes 55');
});

test('stops with a message that names both CLIs, their schema versions and the requested aws-cdk-lib', () => {
  expect(() => chooseAwsCdkLib('2.278.0', [{ cli: BASELINE, maxSchema: 53 }, { cli: CANDIDATE, maxSchema: 54 }], LIBS))
    .toThrow('No aws-cdk-lib up to 2.278.0 works with both CLIs: the baseline CLI 2.1149.0 supports cloud assembly schema up to 53, '
      + 'the candidate CLI 2.1141.0 supports cloud assembly schema up to 54');
});
