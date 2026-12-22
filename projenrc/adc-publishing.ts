import type { Monorepo } from 'cdklabs-projen-project-types/lib/yarn';
import { Component, github } from 'projen';
import { JobPermission } from 'projen/lib/github/workflows-model';
import { runAfterPublish } from './util';

export class AdcPublishing extends Component {
  constructor(private readonly project_: Monorepo) {
    super(project_);
  }

  public preSynthesize() {
    for (const taskName of ['build', 'release']) {
      this.project.tasks.tryFind(taskName)?.exec('tsx projenrc/build-standalone-zip.task.ts');
    }

    const publishToAdcTask = this.project_.tasks.tryFind('publish-to-adc') ?? this.project_.addTask('publish-to-adc', {
      exec: 'tsx projenrc/publish-to-adc.task.ts',
    });

    const releaseWf = this.project_.github?.tryFindWorkflow('release');
    if (!releaseWf) {
      throw new Error('Could not find release workflow');
    }

    (releaseWf.getJob('release') as github.workflows.Job).steps.push({
      ...github.WorkflowSteps.uploadArtifact({
        with: {
          name: 'standalone_build-artifact',
          path: 'dist/standalone',
          overwrite: true,
        },
      }),
      name: 'standalone: Upload artifact',
      if: '${{ steps.git_remote.outputs.latest_commit == github.sha }}',
    });

    releaseWf.addJob('standalone_release_adc', {
      name: 'standalone: publish to ADC',
      environment: 'releasing', // <-- this has the configuration
      needs: ['release', 'aws-cdk_release_npm'],
      runsOn: ['ubuntu-latest'],
      permissions: {
        contents: JobPermission.WRITE,
        idToken: JobPermission.WRITE,
      },
      if: runAfterPublish('aws-cdk_release_npm'),
      steps: [
        github.WorkflowSteps.checkout(),
        ...this.project_.renderWorkflowSetup(),
        github.WorkflowSteps.downloadArtifact({
          with: {
            name: 'standalone_build-artifact',
            path: 'dist/standalone',
          },
        }),
        {
          name: 'Authenticate Via OIDC Role',
          id: 'creds',
          uses: github.ActionRefs.AWS_ACTIONS_CONFIGURE_AWS_CREDENTIALS,
          with: {
            'aws-region': 'us-east-1',
            'role-to-assume': '${{ vars.AWS_ROLE_TO_ASSUME_FOR_ACCOUNT }}',
            'role-session-name': 'standalone-release@aws-cdk-cli',
            'output-credentials': true,
            'mask-aws-account-id': true,
          },
        },
        {
          name: 'Publish artifacts',
          env: {
            PUBLISHING_ROLE_ARN: '${{ vars.PUBLISHING_ROLE_ARN }}',
            TARGET_BUCKETS: '${{ vars.TARGET_BUCKETS }}',
            TARGET_BUCKETS_SIGNING_KEY_ARN: '${{ vars.TARGET_BUCKETS_SIGNING_KEY_ARN }}',
            SIGNED_TARGET_BUCKET: '${{ vars.SIGNED_TARGET_BUCKET }}',
            SIGNING_KEY_ARN: '${{ vars.SIGNING_KEY_ARN }}',
            DESTINATION_PARTITIONS: '${{ vars.DESTINATION_PARTITIONS }}',
          },
          run: this.project_.runTaskCommand(publishToAdcTask),
        },
      ],
    });
  }
}
