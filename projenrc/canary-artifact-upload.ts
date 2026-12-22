import { Component, github } from 'projen';
import { JobPermission } from 'projen/lib/github/workflows-model';
import type { TypeScriptProject } from 'projen/lib/typescript';

export interface CanaryArtifactUploadProps {
  /**
   * The workspace directory of the `aws-cdk` CLI package, relative to the repo
   * root (e.g. `packages/aws-cdk`). The packed tarball is expected at
   * `<cliWorkspaceDirectory>/dist/js/*.tgz`.
   */
  readonly cliWorkspaceDirectory: string;

  /**
   * The nx package name of the CLI to build/pack (e.g. `aws-cdk`).
   */
  readonly cliPackageName: string;

  /**
   * The workspace directory of the `@aws-cdk-testing/cli-integ` package, relative
   * to the repo root (e.g. `packages/@aws-cdk-testing/cli-integ`). The packed
   * tarball is expected at `<integWorkspaceDirectory>/dist/js/*.tgz`.
   */
  readonly integWorkspaceDirectory: string;

  /**
   * The nx package name of the integ tests to build/pack (e.g. `@aws-cdk-testing/cli-integ`).
   */
  readonly integPackageName: string;

  /**
   * The name (or GitHub expression) of the shared S3 bucket in the cdk-ops /
   * canary account to upload the tarballs to.
   *
   * The bucket is owned by cdk-ops (its `CanaryArtifacts` bucket) and grants
   * the repo OIDC role write access to the `cli/*` and `cli-integ/*` prefixes.
   */
  readonly bucketName: string;

  /**
   * The role (or GitHub expression) to assume via OIDC for the upload. This is
   * the dedicated canary publishing role in the cdk-ops account. Its trust
   * policy must trust this repo's GitHub OIDC provider directly, and it must be
   * granted `s3:PutObject` on the bucket's `cli/*` and `cli-integ/*` prefixes.
   */
  readonly roleToAssume: string;

  /**
   * Only run the upload on these repositories. Prevents forks from attempting
   * to authenticate and upload.
   */
  readonly restrictToRepos: string[];

  /**
   * AWS region to authenticate against.
   *
   * @default 'us-east-1'
   */
  readonly awsRegion?: string;
}

/**
 * Emits the CLI and integ test artifacts consumed by the cdk-ops daily Windows canary.
 *
 * On every push to `main`, this builds + packs the `aws-cdk` CLI and the
 * `@aws-cdk-testing/cli-integ` tests, and uploads, to a shared S3 bucket in the
 * cdk-ops account:
 *
 *   - `cli/<sha>.tgz`       -- the packed npm tarball of the CLI for the built commit
 *   - `cli-integ/<sha>.tgz` -- the packed npm tarball of the integ tests for the same commit
 *   - `cli/latest.json`     -- `{ sha, cliVersion, builtAt }` pointer object
 *
 * The cdk-ops canary reads `cli/latest.json`, downloads both tarballs, installs
 * the integ tests from theirs, and runs `run-suite --cli-version=<tarball>
 * --framework-version=latest cli-integ-tests` on Windows. Taking the tests from
 * the same commit as the CLI means a change to the CLI output and the matching
 * change to its tests are always tested together. The tarballs MUST be the real
 * `npm pack` output (installable from a path), which is what the builds produce
 * at `<workspaceDirectory>/dist/js/*.tgz`.
 *
 * `cli/latest.json` is uploaded last, so it only ever points to a commit whose
 * tarballs are both in place.
 *
 * This is NOT a release gate -- it does not block anything and does not wait on
 * tests. It only emits the artifacts for continuous daily monitoring of `main`.
 *
 * The GitHub OIDC token directly assumes the dedicated canary publishing role
 *  in the cdk-ops account, which holds the `cli/*` and `cli-integ/*` write grants.
 */
export class CanaryArtifactUpload extends Component {
  public readonly workflow: github.GithubWorkflow;

  constructor(repo: TypeScriptProject, props: CanaryArtifactUploadProps) {
    super(repo);

    if (!repo.github) {
      throw new Error('Given repository does not have a GitHub component');
    }

    const awsRegion = props.awsRegion ?? 'us-east-1';
    const roleSessionName = 'cli-canary-upload@aws-cdk-cli';

    this.workflow = repo.github.addWorkflow('cli-canary-artifact');
    this.workflow.on({
      push: { branches: ['main'] },
      // Allow manual re-emission of the artifacts for the current main.
      workflowDispatch: {},
    });

    this.workflow.addJob('upload', {
      name: 'Build and upload CLI and integ test tarballs for the Windows canary',
      runsOn: ['ubuntu-latest'],
      permissions: {
        contents: JobPermission.READ,
        idToken: JobPermission.WRITE,
      },
      if: props.restrictToRepos.map(r => `github.repository == '${r}'`).join(' || '),
      steps: [
        github.WorkflowSteps.checkout(),
        ...repo.renderWorkflowSetup(),
        {
          name: 'Build and pack the CLI',
          run: `yarn nx run ${props.cliPackageName}:build`,
        },
        {
          name: 'Build and pack the integ tests',
          run: `yarn nx run ${props.integPackageName}:build`,
        },
        {
          name: 'Resolve the packed CLI tarball',
          id: 'tarball',
          run: [
            ...resolveTarball(props.cliWorkspaceDirectory, 'CLI'),
            `echo "version=$(node -p "require('./${props.cliWorkspaceDirectory}/package.json').version")" >> "$GITHUB_OUTPUT"`,
          ].join('\n'),
        },
        {
          name: 'Resolve the packed integ tests tarball',
          id: 'integ_tarball',
          run: resolveTarball(props.integWorkspaceDirectory, 'integ tests').join('\n'),
        },
        {
          name: 'Mask role ARN in logs',
          env: {
            ROLE_TO_ASSUME: props.roleToAssume,
          },
          run: 'echo "::add-mask::$ROLE_TO_ASSUME"',
        },
        {
          name: 'Authenticate Via OIDC Role',
          id: 'creds',
          uses: github.ActionRefs.AWS_ACTIONS_CONFIGURE_AWS_CREDENTIALS,
          with: {
            'aws-region': awsRegion,
            'role-to-assume': props.roleToAssume,
            'role-session-name': roleSessionName,
            'mask-aws-account-id': true,
          },
        },
        {
          name: 'Upload CLI and integ test tarballs and latest pointer',
          env: {
            BUCKET_NAME: props.bucketName,
            TARBALL_PATH: '${{ steps.tarball.outputs.path }}',
            INTEG_TARBALL_PATH: '${{ steps.integ_tarball.outputs.path }}',
            CLI_VERSION: '${{ steps.tarball.outputs.version }}',
          },
          run: [
            'echo "::add-mask::$BUCKET_NAME"',
            // Full commit SHA of the merged main state being built.
            'SHA="$GITHUB_SHA"',
            'BUILT_AT="$(date +%s)"',
            '',
            'echo "Uploading CLI tarball to s3://$BUCKET_NAME/cli/$SHA.tgz"',
            'aws s3 cp "$TARBALL_PATH" "s3://$BUCKET_NAME/cli/$SHA.tgz"',
            '',
            'echo "Uploading integ tests tarball to s3://$BUCKET_NAME/cli-integ/$SHA.tgz"',
            'aws s3 cp "$INTEG_TARBALL_PATH" "s3://$BUCKET_NAME/cli-integ/$SHA.tgz"',
            '',
            // Build the pointer object the canary reads to find the tarballs.
            // Uploaded last, so it never points to a commit with a missing tarball.
            'printf \'{"sha":"%s","cliVersion":"%s","builtAt":%s}\\n\' \\',
            '  "$SHA" "$CLI_VERSION" "$BUILT_AT" > latest.json',
            'echo "latest.json contents:"',
            'cat latest.json',
            'aws s3 cp latest.json "s3://$BUCKET_NAME/cli/latest.json" --content-type application/json',
          ].join('\n'),
        },
      ],
    });
  }
}

/**
 * Shell lines that find the single packed tarball in `<workspaceDirectory>/dist/js`
 * and write its path to the step's `path` output.
 */
function resolveTarball(workspaceDirectory: string, description: string): string[] {
  return [
    `TARBALL="$(ls ${workspaceDirectory}/dist/js/*.tgz)"`,
    'COUNT="$(echo "$TARBALL" | wc -l | tr -d " ")"',
    'if [ "$COUNT" != "1" ] || [ -z "$TARBALL" ]; then',
    `  echo "::error::Expected exactly one ${description} tarball, found: $TARBALL"`,
    '  exit 1',
    'fi',
    'echo "path=$TARBALL" >> "$GITHUB_OUTPUT"',
  ];
}
