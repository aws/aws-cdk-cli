import { isCI, runsInCiEnvironment } from '../../lib/toolkit/ci-systems';

// Replace the environment wholesale, so tests are unaffected by the
// CI system (if any) running this test suite
let originalEnv: NodeJS.ProcessEnv;

beforeEach(() => {
  originalEnv = process.env;
  process.env = { PATH: originalEnv.PATH };
});

afterEach(() => {
  process.env = originalEnv;
});

test.each([
  // Not in CI
  [{}, { behaveAsCi: false, runsInCi: false }],
  [{ CI: 'false' }, { behaveAsCi: false, runsInCi: false }],
  [{ CI: '0' }, { behaveAsCi: false, runsInCi: false }],

  // Only the CI variable: a CI system that we don't know
  [{ CI: 'true' }, { behaveAsCi: true, runsInCi: true }],
  [{ CI: '1' }, { behaveAsCi: true, runsInCi: true }],

  // Only a CI system that we know
  [{ CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: true, runsInCi: true }],
  [{ GITHUB_ACTION: 'run' }, { behaveAsCi: true, runsInCi: true }],

  // Every value of the CI variable except 'false' and '0' counts as true, also an empty one
  [{ CI: '' }, { behaveAsCi: true, runsInCi: true }],
  [{ CI: '', CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: true, runsInCi: true }],

  // Both agree
  [{ CI: 'true', GITHUB_ACTION: 'run' }, { behaveAsCi: true, runsInCi: true }],

  // The user switches CI behavior off on a CI system: this is where the two differ
  [{ CI: 'false', CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: false, runsInCi: true }],
  [{ CI: '0', GITHUB_ACTION: 'run' }, { behaveAsCi: false, runsInCi: true }],
])('with %p: %p', (env, expected) => {
  Object.assign(process.env, env);

  expect({ behaveAsCi: isCI(), runsInCi: runsInCiEnvironment() }).toEqual(expected);
});
