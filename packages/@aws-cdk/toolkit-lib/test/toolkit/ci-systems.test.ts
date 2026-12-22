import { isCI, isCiForReporting } from '../../lib/toolkit/ci-systems';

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
  [{}, { behaveAsCi: false, reportAsCi: false }],
  [{ CI: 'false' }, { behaveAsCi: false, reportAsCi: false }],
  [{ CI: '0' }, { behaveAsCi: false, reportAsCi: false }],

  // Only the CI variable: a CI system that we don't know
  [{ CI: 'true' }, { behaveAsCi: true, reportAsCi: true }],
  [{ CI: '1' }, { behaveAsCi: true, reportAsCi: true }],

  // Only a CI system that we know
  [{ CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: true, reportAsCi: true }],
  [{ GITHUB_ACTION: 'run' }, { behaveAsCi: true, reportAsCi: true }],

  // Every value of the CI variable except 'false' and '0' counts as true, also an empty one
  [{ CI: '' }, { behaveAsCi: true, reportAsCi: true }],
  [{ CI: '', CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: true, reportAsCi: true }],

  // Both agree
  [{ CI: 'true', GITHUB_ACTION: 'run' }, { behaveAsCi: true, reportAsCi: true }],

  // The user switches CI behavior off on a CI system: this is where the two differ
  [{ CI: 'false', CODEBUILD_BUILD_ID: 'build-1' }, { behaveAsCi: false, reportAsCi: true }],
  [{ CI: '0', GITHUB_ACTION: 'run' }, { behaveAsCi: false, reportAsCi: true }],
])('with %p: %p', (env, expected) => {
  Object.assign(process.env, env);

  expect({ behaveAsCi: isCI(), reportAsCi: isCiForReporting() }).toEqual(expected);
});
