// CI detection
//
// "Are we in CI" is two different questions, and they have different answers
// when `CI=false` is set on a CI system:
//
// - `isCI()`: should we behave as in CI? This is a setting, and an explicit
//   `CI` variable has the last word. It decides how we behave, like where
//   output is written.
// - `isCiForReporting()`: are we running in CI? For reporting only. This is a
//   fact about the environment, and `CI=false` does not switch it off on a CI
//   system that we detect. It is what we report in telemetry and the user
//   agent, and it never changes how we behave.

interface CiSystem {
  /**
   * What's the name?
   */
  readonly name: string;

  /**
   * Short name of the CI system
   */
  readonly shortName: string;

  /**
   * What environment variable indicates that we are running on this system?
   */
  readonly detectEnvVar: string;

  /**
   * Whether or not this CI system can be configured to fail on messages written to stderr
   *
   * With "can be configured", what we mean is that a checkbox or configuration
   * flag to enable this behavior comes out of the box with the CI system and (judgement
   * call), this flag is "commonly" used.
   *
   * Of course every CI system can be scripted to have this behavior, but that's
   * not what we mean.
   */
  readonly canBeConfiguredToFailOnStdErr: boolean;
}

const CI_SYSTEMS: CiSystem[] = [
  {
    name: 'Azure DevOps',
    shortName: 'azure-devops',
    // https://learn.microsoft.com/en-us/azure/devops/pipelines/build/variables?view=azure-devops&tabs=yaml
    detectEnvVar: 'TF_BUILD',
    canBeConfiguredToFailOnStdErr: true,
  },
  {
    name: 'TeamCity',
    shortName: 'teamcity',
    // https://www.jetbrains.com/help/teamcity/predefined-build-parameters.html
    detectEnvVar: 'TEAMCITY_VERSION',
    // Can be configured to fail on stderr, when using a PowerShell task
    canBeConfiguredToFailOnStdErr: true,
  },
  {
    name: 'GitHub Actions',
    shortName: 'github-actions',
    // https://docs.github.com/en/actions/writing-workflows/choosing-what-your-workflow-does/store-information-in-variables#default-environment-variables
    detectEnvVar: 'GITHUB_ACTION',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    name: 'CodeBuild',
    shortName: 'codebuild',
    // https://docs.aws.amazon.com/codebuild/latest/userguide/build-env-ref-env-vars.html
    detectEnvVar: 'CODEBUILD_BUILD_ID',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    name: 'CircleCI',
    shortName: 'circleci',
    // https://circleci.com/docs/variables/#built-in-environment-variables
    detectEnvVar: 'CIRCLECI',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    name: 'Jenkins',
    shortName: 'jenkins',
    // https://www.jenkins.io/doc/book/pipeline/jenkinsfile/#using-environment-variables
    detectEnvVar: 'EXECUTOR_NUMBER',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    // https://github.com/nrwl/nx/pull/26699/files
    name: 'Atlassian Bamboo',
    shortName: 'bamboo',
    detectEnvVar: 'bamboo_buildKey',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    // https://buildkite.com/docs/pipelines/configure/environment-variables
    name: 'BuildKite',
    shortName: 'buildkite',
    detectEnvVar: 'BUILDKITE',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    name: 'Travis CI',
    shortName: 'travis',
    // https://docs.travis-ci.com/user/environment-variables/
    detectEnvVar: 'TRAVIS',
    canBeConfiguredToFailOnStdErr: false,
  },
  {
    name: 'Heroku CI',
    shortName: 'heroku',
    // https://devcenter.heroku.com/articles/heroku-ci
    detectEnvVar: 'HEROKU_TEST_RUN_ID',
    canBeConfiguredToFailOnStdErr: false,
  },
];

/**
 * Detect the current CI system based on environment variables, if possible.
 *
 * Returns `undefined` if the CI system cannot be detected.
 */
export function detectCiSystem(): CiSystem | undefined {
  for (const ciSystem of CI_SYSTEMS) {
    if (process.env[ciSystem.detectEnvVar]) {
      return ciSystem;
    }
  }
  return undefined;
}

/**
 * Return whether the CI system we're detecting is safe to write to stderr on
 *
 * Returns `undefined` if the current CI system cannot be recognized.
 */
export function ciSystemIsStdErrSafe(): boolean | undefined {
  const x = detectCiSystem()?.canBeConfiguredToFailOnStdErr;
  return x === undefined ? undefined : !x;
}

/**
 * Whether we should behave as in CI
 *
 * This is a setting. An explicit `CI` environment variable wins, also over a
 * CI system that we detect: `CI=false` on CodeBuild returns `false`. Without
 * it, we behave as in CI if we detect a CI system.
 *
 * Use this to decide how to behave: the default of the `--ci` flag, the stream
 * that output goes to, whether to print notices.
 *
 * Do not use this to report where we are running: use `isCiForReporting()`.
 */
export function isCI(): boolean {
  return ciVariable() ?? (detectCiSystem() !== undefined);
}

/**
 * Whether to report the current process as running in a CI environment
 *
 * For reporting only: telemetry and the user agent say where we are running.
 * Do not use this to decide how to behave: use `isCI()`.
 *
 * This is a fact about the environment. `CI=false` does not switch it off on
 * a CI system that we detect: `CI=false` on CodeBuild is still CodeBuild, and
 * returns `true`. A truthy `CI` variable also counts, because that is how CI
 * systems that we don't detect announce themselves.
 */
export function isCiForReporting(): boolean {
  return detectCiSystem() !== undefined || ciVariable() === true;
}

/**
 * The value of the `CI` environment variable, or `undefined` if it is not set
 *
 * Every value except `false` and `0` counts as true.
 */
function ciVariable(): boolean | undefined {
  const ci = process.env.CI;
  if (ci === undefined) {
    return undefined;
  }
  return ci !== 'false' && ci !== '0';
}
