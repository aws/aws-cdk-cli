import type { ITestCliSource } from '@aws-cdk-testing/cli-integ/lib/package-sources/source';
import { buildCommit, cdkBin } from '../lib/clis';

test('reads the build commit from the output of cdk --version', () => {
  expect(buildCommit('0.0.0 (build abc1234)')).toBe('abc1234');
  expect(buildCommit('2.1149.0 (build eace286)')).toBe('eace286');
  expect(buildCommit('2.1149.0')).toBeUndefined();
});

test('a CLI source without binDir() is rejected by name', () => {
  class OutsideSource implements ITestCliSource {
    public async makeCliAvailable() {
    }

    public requestedVersion() {
      return '2.1149.0';
    }
  }

  expect(() => cdkBin(new OutsideSource())).toThrow(/^OutsideSource does not implement binDir\(\)/);
});
