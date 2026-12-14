import { validateAllowChange } from '../../../lib/cli/util/allow-change';

describe('validateAllowChange', () => {
  test('undefined means no values', () => {
    expect(validateAllowChange(undefined)).toBeUndefined();
  });

  test('numbers are turned into strings', () => {
    expect(validateAllowChange(['AWS::S3::Bucket', 123])).toEqual(['AWS::S3::Bucket', '123']);
  });

  test.each([
    ['AWS::S3::Bucket', 'must be a list of values'],
    [[{}], 'must be a string'],
    [['destrucitve=AWS::S3::Bucket'], "unknown check 'destrucitve'"],
  ])('rejects %j', (values, message) => {
    expect(() => validateAllowChange(values)).toThrow(message);
  });
});
