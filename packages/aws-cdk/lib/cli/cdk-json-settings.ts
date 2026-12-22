// eslint-disable-next-line import/no-extraneous-dependencies
import type { CdkJsonSettings } from '@aws-cdk/user-input-gen';

/**
 * The settings of `cdk.json`, and where each one gets its schema from.
 *
 * `cdk.json` is merged into the same settings object as the command line
 * arguments (see `commandLineArgumentsToSettings` in `user-configuration.ts`).
 * A key belongs here if setting it in `cdk.json` changes what the CLI does.
 * Options the CLI only reads from `argv` have no effect in `cdk.json` and are
 * left out, and so are settings that the default of their command line option
 * always overrides. `test/cli/cdk-json-settings.test.ts` checks both.
 *
 * `schema/cdk-config.schema.json` is generated from this table and `cli-config.ts`.
 */
export const CDK_JSON_SETTINGS: CdkJsonSettings = {
  app: {
    schema: {
      type: ['string', 'array'],
      items: { type: 'string' },
      description: 'The command that executes the CDK app, or a cloud assembly directory (e.g. "node bin/my-app.js")',
    },
  },
  allowChange: { command: 'deploy', option: 'allow-change' },
  assetMetadata: { option: 'asset-metadata' },
  assetParallelism: { command: 'deploy', option: 'asset-parallelism' },
  build: { option: 'build' },
  caBundlePath: { option: 'ca-bundle-path' },
  context: {
    schema: {
      type: 'object',
      description: 'Context values for the CDK app. This is also the place for your own values.',
      additionalProperties: true,
    },
  },
  debug: { option: 'debug' },
  hotswap: {
    description: 'Settings for hotswap deployments',
    properties: {
      ecs: {
        description: 'Settings for hotswapping ECS services',
        properties: {
          minimumHealthyPercent: { command: 'deploy', option: 'hotswap-ecs-minimum-healthy-percent' },
          maximumHealthyPercent: { command: 'deploy', option: 'hotswap-ecs-maximum-healthy-percent' },
          stabilizationTimeoutSeconds: { command: 'deploy', option: 'hotswap-ecs-stabilization-timeout-seconds' },
        },
      },
    },
  },
  language: {
    command: 'init',
    option: 'language',
    description: 'The language to be used for new projects',
  },
  notices: {
    // The CLI reads the string "false" as false, see `cli.ts`
    schema: {
      type: ['boolean', 'string'],
      description: 'Show relevant notices. The string "false" also turns them off',
    },
  },
  output: { option: 'output' },
  outputsFile: { command: 'deploy', option: 'outputs-file' },
  pathMetadata: { option: 'path-metadata' },
  plugin: {
    option: 'plugin',
    description: 'Names or paths of node packages that extend the CDK features',
  },
  profile: { option: 'profile' },
  progress: { command: 'deploy', option: 'progress' },
  proxy: { option: 'proxy' },
  quiet: { command: 'synth', option: 'quiet' },
  region: { option: 'region' },
  requireApproval: { command: 'deploy', option: 'require-approval' },
  rollback: {
    command: 'deploy',
    option: 'rollback',
    description: 'Rollback stack to stable state on failure',
  },
  tags: {
    schema: {
      type: 'array',
      description: 'Tags to add to the stacks, overrides tags from the cloud assembly',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['Key', 'Value'],
        properties: {
          Key: { type: 'string' },
          Value: { type: 'string' },
        },
      },
    },
  },
  toolkitBucket: {
    description: 'Settings for the CDK toolkit bucket that "cdk bootstrap" creates',
    properties: {
      bucketName: { command: 'bootstrap', option: 'bootstrap-bucket-name' },
      kmsKeyId: { command: 'bootstrap', option: 'bootstrap-kms-key-id' },
    },
  },
  toolkitStackName: {
    command: 'bootstrap',
    option: 'toolkit-stack-name',
    description: 'The name of the CDK toolkit stack',
  },
  validation: { command: 'synth', option: 'validation' },
  versionReporting: {
    option: 'version-reporting',
    description: 'Include the "AWS::CDK::Metadata" resource in synthesized templates (enabled by default)',
  },
  watch: {
    description: 'The files "cdk watch" monitors for changes',
    properties: {
      include: {
        schema: {
          type: ['string', 'array'],
          items: { type: 'string' },
          description: 'Glob patterns of the files to watch, relative to the directory of cdk.json (default: all files)',
        },
      },
      exclude: {
        schema: {
          type: ['string', 'array'],
          items: { type: 'string' },
          description: 'Glob patterns of the files to ignore, relative to the directory of cdk.json',
        },
      },
    },
  },
};
