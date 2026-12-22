import type { TypeScriptWorkspace } from 'cdklabs-projen-project-types/lib/yarn';
import { Component, github } from 'projen';
import { JobPermission } from 'projen/lib/github/workflows-model';
import type { TypeScriptProject } from 'projen/lib/typescript';
import { DEFAULT_TEST_NODE_VERSION, setupNodeStep } from './cdk-cli-integ-tests';

/**
 * Label that opts a pull request into the synth benchmark.
 */
const SYNTH_BENCHMARK_LABEL = 'pr/synth-benchmark';

/**
 * The PR carries the label and, on 'labeled', the label added is ours.
 */
const LABEL_REQUESTED_EXPR = [
  `contains(github.event.pull_request.labels.*.name, '${SYNTH_BENCHMARK_LABEL}')`,
  `(github.event.action != 'labeled' || github.event.label.name == '${SYNTH_BENCHMARK_LABEL}')`,
].join(' && ');

const BENCH_WORKFLOW = 'synth-benchmark';
const RESULTS_ARTIFACT = 'synth-benchmark-results';
const PR_ARTIFACT = 'synth-benchmark-pr';
const CLI_ARTIFACT_PREFIX = 'cli-';
const CLIS_DIR = 'clis';
const RESULTS_DIR = 'bench-results';
const PR_NUMBER_FILE = 'pr-number';
const SUMMARY_FILE = 'summary.md';
const RESULTS_FILE = 'results.json';
const COMMENT_ACTION = 'thollander/actions-comment-pull-request@24bffb9b452ba05a4f3f77933840a6a841d1b32b'; // 3.0.1

type CliRole = 'candidate' | 'baseline';

/**
 * The `--cli-source` argument for a CLI built by a build job, as a shell word.
 */
function cliTarball(role: CliRole): string {
  return `"$RUNNER_TEMP"/${CLIS_DIR}/${CLI_ARTIFACT_PREFIX}${role}/*.tgz`;
}

export interface SynthBenchmarkWorkflowProps {
  /**
   * Runner label for the build and benchmark jobs.
   */
  readonly runsOn: string;

  /**
   * The `aws-cdk` CLI package. Its packed tarball is expected at `<workspaceDirectory>/dist/js/*.tgz`.
   */
  readonly cliPackage: TypeScriptWorkspace;

  /**
   * The benchmark package, providing `bin/run-bench` and `lib/cli/render-summary.ts`.
   */
  readonly benchPackage: TypeScriptWorkspace;

  /**
   * Dependencies of the benchmark package whose `compile` needs their `pre-compile` first (generated sources).
   * nx's `compile` target runs no `pre-compile`, so the bench job runs these before it.
   */
  readonly preCompilePackages: TypeScriptWorkspace[];
}

/**
 * The synth benchmark, per PR and by hand.
 *
 * - `synth-benchmark` (`pull_request`, read-only token, no secrets) runs on PRs labeled `pr/synth-benchmark`:
 *   it builds the PR head and its merge-base, runs `run-bench` and uploads the results.
 * - `synth-benchmark-comment` (`workflow_run`) checks out the default branch, never the PR, and renders the comment
 *   from the run's results.json after checking it against the schema. Nothing else from the PR's artifact reaches
 *   the comment, which is one tagged PR comment (the summary, or a failure note). This also works for fork PRs,
 *   whose `pull_request` token cannot comment.
 * - `synth-benchmark-manual` (`workflow_dispatch`) measures any ref, optionally against a baseline, with the
 *   profiled iteration or the nightly suite; the results are its artifact and job summary.
 */
export class SynthBenchmarkWorkflow extends Component {
  public readonly workflow: github.GithubWorkflow;
  public readonly commentWorkflow: github.GithubWorkflow;
  public readonly manualWorkflow: github.GithubWorkflow;

  constructor(repo: TypeScriptProject, props: SynthBenchmarkWorkflowProps) {
    super(repo);

    if (!repo.github) {
      throw new Error('Given repository does not have a GitHub component');
    }

    const buildJob = (role: CliRole, options: {
      checkout: github.workflows.JobStep[];
      needs?: string[];
      if?: string;
    }): github.workflows.Job => ({
      needs: options.needs,
      runsOn: [props.runsOn],
      permissions: { contents: JobPermission.READ },
      timeoutMinutes: 30,
      if: options.if,
      steps: [
        ...options.checkout,
        ...repo.renderWorkflowSetup(),
        {
          name: 'Build the CLI tarball',
          // A cached nx build does not restore the tarball
          run: `yarn nx run ${props.cliPackage.name}:build --skip-nx-cache`,
          env: { NO_UNIT_TESTS: '1' },
        },
        github.WorkflowSteps.uploadArtifact({
          name: 'Upload the CLI tarball',
          with: {
            name: `${CLI_ARTIFACT_PREFIX}${role}`,
            path: `${props.cliPackage.workspaceDirectory}/dist/js/*.tgz`,
            retentionDays: 1,
          },
        }),
      ],
    });

    const benchJob = (options: {
      needs: string[];
      if?: string;
      timeoutMinutes?: number;
      env?: Record<string, string>;
      args: string[];
      /** The CLIs built by a build job, with the condition for downloading each */
      clis: Array<{ role: CliRole; if?: string }>;
    }): github.workflows.Job => ({
      needs: options.needs,
      if: options.if,
      runsOn: [props.runsOn],
      permissions: { contents: JobPermission.READ },
      timeoutMinutes: options.timeoutMinutes ?? 60,
      steps: [
        { ...github.WorkflowSteps.checkout(), with: { 'persist-credentials': false } },
        ...repo.renderWorkflowSetup(),
        {
          // compile, not build: build runs the unit tests of the package and its dependencies
          name: 'Build the benchmark package',
          run: [
            `yarn nx run-many -t pre-compile -p ${props.preCompilePackages.map(p => p.name).join(',')}`,
            `yarn nx run ${props.benchPackage.name}:compile --skip-nx-cache`,
          ].join('\n'),
        },
        // One download per CLI: with a pattern, download-artifact puts a single matching artifact directly in `path`
        ...options.clis.map(cli => github.WorkflowSteps.downloadArtifact({
          name: `Download the ${cli.role} CLI tarball`,
          if: cli.if,
          with: { name: `${CLI_ARTIFACT_PREFIX}${cli.role}`, path: `\${{ runner.temp }}/${CLIS_DIR}/${CLI_ARTIFACT_PREFIX}${cli.role}` },
        })),
        // Measured runs use the Node version the integ tests pin
        setupNodeStep(DEFAULT_TEST_NODE_VERSION),
        {
          name: 'Run the benchmark',
          env: options.env,
          run: [
            `node ${props.benchPackage.workspaceDirectory}/bin/run-bench`,
            ...options.args,
            `--output-dir ${RESULTS_DIR}`,
          ].join(' '),
        },
        // always(): a job that hits timeoutMinutes is cancelled, and its partial results show which benchmark ran long
        {
          name: 'Write the job summary',
          if: `always() && hashFiles('${RESULTS_DIR}/${SUMMARY_FILE}') != ''`,
          run: `cat ${RESULTS_DIR}/${SUMMARY_FILE} >> "$GITHUB_STEP_SUMMARY"`,
        },
        github.WorkflowSteps.uploadArtifact({
          name: 'Upload the results',
          if: 'always()',
          with: { name: RESULTS_ARTIFACT, path: RESULTS_DIR },
        }),
      ],
    });

    this.workflow = new github.GithubWorkflow(repo.github, BENCH_WORKFLOW, {
      limitConcurrency: true,
      concurrencyOptions: {
        // One run per PR, a new push cancels the old one. Other PR events skip every job: give them their own group
        group: `${BENCH_WORKFLOW}-\${{ (${LABEL_REQUESTED_EXPR}) && format('pr-{0}', github.event.pull_request.number) || github.run_id }}`,
        cancelInProgress: true,
      },
    });
    this.workflow.on({
      pullRequest: { types: ['labeled', 'synchronize', 'opened', 'reopened'] },
    });

    // Its own job, so the comment workflow can report a failed build too
    this.workflow.addJob('pr-number', {
      runsOn: ['ubuntu-latest'],
      permissions: {},
      timeoutMinutes: 5,
      if: LABEL_REQUESTED_EXPR,
      steps: [
        {
          name: 'Record the PR number for the comment workflow',
          env: { PR_NUMBER: '${{ github.event.pull_request.number }}' },
          run: `echo "$PR_NUMBER" > ${PR_NUMBER_FILE}`,
        },
        github.WorkflowSteps.uploadArtifact({
          name: 'Upload the PR number',
          with: { name: PR_ARTIFACT, path: PR_NUMBER_FILE, retentionDays: 1 },
        }),
      ],
    });

    this.workflow.addJob('build-candidate', buildJob('candidate', {
      if: LABEL_REQUESTED_EXPR,
      checkout: [{ ...github.WorkflowSteps.checkout(), with: { 'ref': '${{ github.event.pull_request.head.sha }}', 'persist-credentials': false } }],
    }));

    this.workflow.addJob('build-baseline', buildJob('baseline', {
      if: LABEL_REQUESTED_EXPR,
      checkout: [
        { ...github.WorkflowSteps.checkout(), with: { 'ref': '${{ github.event.pull_request.head.sha }}', 'fetch-depth': 0, 'persist-credentials': false } },
        {
          name: 'Checkout the merge-base',
          env: {
            BASE_SHA: '${{ github.event.pull_request.base.sha }}',
            HEAD_SHA: '${{ github.event.pull_request.head.sha }}',
          },
          run: 'git checkout --detach "$(git merge-base "$BASE_SHA" "$HEAD_SHA")"',
        },
      ],
    }));

    // The merge ref: the benchmark package matches the default branch's renderer, the measured CLIs come from the build jobs
    this.workflow.addJob('bench', benchJob({
      needs: ['build-candidate', 'build-baseline'],
      clis: [{ role: 'candidate' }, { role: 'baseline' }],
      args: [`--cli-source ${cliTarball('candidate')}`, `--baseline-cli-source ${cliTarball('baseline')}`],
    }));

    this.commentWorkflow = repo.github.addWorkflow(`${BENCH_WORKFLOW}-comment`);
    this.commentWorkflow.on({
      workflowRun: { workflows: [BENCH_WORKFLOW], types: ['completed'] },
    });

    const downloadDir = '${{ runner.temp }}/results';
    const benchSucceeded = "github.event.workflow_run.conclusion == 'success'";
    const renderable = `steps.pr.outcome == 'success' && steps.pr.outputs.number != '' && ${benchSucceeded}`;
    const commentFile = '${{ runner.temp }}/comment.md';
    const downloadStep = (name: string, condition: string): github.workflows.JobStep => github.WorkflowSteps.downloadArtifact({
      name: `Download ${name}`,
      if: condition,
      with: { name, path: downloadDir, token: '${{ github.token }}', runId: '${{ github.event.workflow_run.id }}' },
    });
    const commentStep = (name: string, condition: string, input: Record<string, string>): github.workflows.JobStep => ({
      name,
      if: `steps.pr.outcome == 'success' && steps.pr.outputs.number != '' && ${condition}`,
      uses: COMMENT_ACTION,
      with: {
        'comment-tag': BENCH_WORKFLOW,
        'pr-number': '${{ steps.pr.outputs.number }}',
        ...input,
      },
    });
    this.commentWorkflow.addJob('comment', {
      runsOn: ['ubuntu-latest'],
      permissions: {
        actions: JobPermission.READ,
        contents: JobPermission.READ,
        pullRequests: JobPermission.WRITE,
      },
      timeoutMinutes: 10,
      // A skipped run is a PR event without the label. Cancelled runs are not skipped: a bench job that hits its
      // timeout concludes 'cancelled' too. A run superseded by a newer push fails the head check below instead.
      if: [
        "github.event.workflow_run.event == 'pull_request'",
        "github.event.workflow_run.conclusion != 'skipped'",
      ].join(' && '),
      env: { RUN_ID: '${{ github.event.workflow_run.id }}' },
      steps: [
        {
          // Unlabeled PRs also trigger the benchmark workflow (with every job skipped)
          name: 'Find the PR number artifact',
          id: 'find',
          env: { GH_TOKEN: '${{ github.token }}' },
          // Assigned first: bash -e ignores a failing gh inside another command, and an API error would read as no artifact
          run: [
            `FOUND="$(gh api "repos/$GITHUB_REPOSITORY/actions/runs/$RUN_ID/artifacts?name=${PR_ARTIFACT}" --jq '.total_count > 0')"`,
            'echo "found=$FOUND" >> "$GITHUB_OUTPUT"',
          ].join('\n'),
        },
        downloadStep(PR_ARTIFACT, "steps.find.outputs.found == 'true'"),
        {
          // The artifact and the benchmark workflow's label gate come from PR code: only accept a PR number whose
          // head is the benchmarked commit and that still has the label
          name: 'Read the PR number',
          id: 'pr',
          if: "steps.find.outputs.found == 'true'",
          env: {
            GH_TOKEN: '${{ github.token }}',
            HEAD_SHA: '${{ github.event.workflow_run.head_sha }}',
            LABEL: SYNTH_BENCHMARK_LABEL,
          },
          run: [
            `PR_NUMBER="$(cat ${downloadDir}/${PR_NUMBER_FILE})"`,
            'if ! [[ "$PR_NUMBER" =~ ^[0-9]+$ ]]; then',
            // Never echo the value: it comes from PR code, and a line of it could be read as a workflow command
            '  echo "::error::The PR number artifact does not hold a PR number"',
            '  exit 1',
            'fi',
            'PR_JSON="$(gh api "repos/$GITHUB_REPOSITORY/pulls/$PR_NUMBER")"',
            'if [ "$(jq -r .head.sha <<<"$PR_JSON")" != "$HEAD_SHA" ]; then',
            '  echo "PR #$PR_NUMBER head is no longer $HEAD_SHA, not commenting"',
            '  exit 0',
            'fi',
            'LABELED="$(jq --arg name "$LABEL" \'any(.labels[]; .name == $name)\' <<<"$PR_JSON")"',
            'if [ "$LABELED" != true ]; then',
            '  echo "PR #$PR_NUMBER does not have the $LABEL label, not commenting"',
            '  exit 0',
            'fi',
            'echo "number=$PR_NUMBER" >> "$GITHUB_OUTPUT"',
          ].join('\n'),
        },
        // No ref: under workflow_run this is the default branch, so the code that renders the comment is trusted
        { ...github.WorkflowSteps.checkout(), if: renderable, with: { 'persist-credentials': false } },
        ...repo.renderWorkflowSetup().map(step => ({ ...step, if: renderable })),
        // After the install, and outside the workspace, so no file from the PR's artifact can affect yarn or tsx
        downloadStep(RESULTS_ARTIFACT, renderable),
        {
          name: 'Render the summary from results.json',
          id: 'render',
          if: renderable,
          run: `yarn tsx ${props.benchPackage.workspaceDirectory}/lib/cli/render-summary.ts "${downloadDir}/${RESULTS_FILE}" > "${commentFile}"`,
        },
        commentStep('Post the benchmark summary', "steps.render.outcome == 'success'", { 'file-path': commentFile }),
        // Also when the install, the download or the render failed
        commentStep('Post the failure', "!cancelled() && steps.render.outcome != 'success'", {
          message: 'The synth benchmark failed, did not finish, or wrote results the default branch could not read; see '
            + '[the benchmark run](${{ github.event.workflow_run.html_url }}) and '
            + '[the comment run](${{ github.server_url }}/${{ github.repository }}/actions/runs/${{ github.run_id }}).',
        }),
      ],
    });

    this.manualWorkflow = repo.github.addWorkflow(`${BENCH_WORKFLOW}-manual`);
    this.manualWorkflow.on({
      workflowDispatch: {
        inputs: {
          ref: { description: 'Full commit SHA, branch or tag whose CLI to measure', required: true, type: 'string' },
          baseline_ref: { description: 'Baseline: a full commit SHA, branch or tag to build', required: false, type: 'string' },
          baseline_version: { description: 'Baseline: a released CLI version or dist-tag (e.g. latest), instead of baseline_ref', required: false, type: 'string' },
          benchmark: { description: 'Run only this benchmark (exact name, e.g. "synth simple-app")', required: false, type: 'string' },
          profiled_iteration: { description: 'Add one untimed iteration per benchmark and CLI with --cpu-prof; the profiles are in the results artifact', required: false, type: 'boolean' },
          nightly: { description: 'Run the nightly suite: adds the nightly-only benchmarks and implies profiled_iteration', required: false, type: 'boolean' },
        },
      },
    });

    // Before the builds: run-bench would only reject both baselines after them
    this.manualWorkflow.addJob('validate', {
      runsOn: ['ubuntu-latest'],
      permissions: {},
      timeoutMinutes: 5,
      steps: [{
        name: 'Check the inputs',
        if: "inputs.baseline_ref != '' && inputs.baseline_version != ''",
        run: "echo '::error::Set baseline_ref or baseline_version, not both'; exit 1",
      }],
    });

    this.manualWorkflow.addJob('build-candidate', buildJob('candidate', {
      needs: ['validate'],
      checkout: [{ ...github.WorkflowSteps.checkout(), with: { 'ref': '${{ inputs.ref }}', 'persist-credentials': false } }],
    }));

    this.manualWorkflow.addJob('build-baseline', buildJob('baseline', {
      needs: ['validate'],
      if: "inputs.baseline_ref != ''",
      checkout: [{ ...github.WorkflowSteps.checkout(), with: { 'ref': '${{ inputs.baseline_ref }}', 'persist-credentials': false } }],
    }));

    // The benchmark package comes from the dispatched branch, the measured ref may predate it
    this.manualWorkflow.addJob('bench', benchJob({
      needs: ['build-candidate', 'build-baseline'],
      // build-baseline is skipped without a baseline_ref
      if: "!cancelled() && needs.build-candidate.result == 'success' && needs.build-baseline.result != 'failure'",
      // Longer than the PR job's: the nightly suite adds the two 1000-stack benchmarks
      timeoutMinutes: 120,
      env: {
        BASELINE_REF: '${{ inputs.baseline_ref }}',
        BASELINE_VERSION: '${{ inputs.baseline_version }}',
        BENCHMARK: '${{ inputs.benchmark }}',
        // Empty unless checked: the shell tests below take the string 'false' as set
        PROFILED_ITERATION: "${{ inputs.profiled_iteration && 'true' || '' }}",
        NIGHTLY: "${{ inputs.nightly && 'true' || '' }}",
      },
      clis: [{ role: 'candidate' }, { role: 'baseline', if: "needs.build-baseline.result == 'success'" }],
      args: [
        `--cli-source ${cliTarball('candidate')}`,
        `\${BASELINE_REF:+--baseline-cli-source ${cliTarball('baseline')}}`,
        '${BASELINE_VERSION:+--baseline-cli-version "$BASELINE_VERSION"}',
        '${BENCHMARK:+--benchmark "$BENCHMARK"}',
        '${PROFILED_ITERATION:+--profiled-iteration}',
        '${NIGHTLY:+--nightly}',
      ],
    }));
  }
}
