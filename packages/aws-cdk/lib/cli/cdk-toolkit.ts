import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import { format } from 'node:util';
import type { IManifestEntry } from '@aws-cdk/cdk-assets-lib';
import * as cxapi from '@aws-cdk/cloud-assembly-api';
import { RequireApproval } from '@aws-cdk/cloud-assembly-schema';
import type { AllowedChange, AllowedChanges, BootstrapDestroyOptions, ChangeCheckResults, ConfirmationRequest, DeploymentMethod, DestructiveChange, DiagnoseOptions, PublishAssetsOptions, RollbackConfiguration, StackDiff, StackSelector, SynthOptions as ToolkitSynthOptions, ToolkitAction, ToolkitOptions, UnstableFeature, ValidateOptions } from '@aws-cdk/toolkit-lib';
import { AnyChangeApprovalReason, BootstrapEnvironments, DiffMethod, PermissionChangeType, Toolkit, ToolkitError, AbortError } from '@aws-cdk/toolkit-lib';
import chalk from 'chalk';
import * as chokidar from 'chokidar';
import { type EventName, EVENTS } from 'chokidar/handler.js';
import * as fs from 'fs-extra';
import { CliIoHost, suppressMessages } from './io-host';
import type { Configuration } from './user-configuration';
import { PROJECT_CONFIG } from './user-configuration';
import type { ActionLessRequest, IMessageSpan, IoHelper } from '../../lib/api-private';
import { asIoHelper, cfnApi, createIgnoreMatcher, formatExpressStabilizationWarning, IO, tagsForStack, toCloudFormationRollbackConfiguration, watchDirectories } from '../../lib/api-private';
import type { AssetBuildNode, AssetPublishNode, ChangeCheck, Concurrency, MarkerNode, StackNode, Template, WorkGraph, WorkGraphActions } from '../api';
import {
  ChangeAllowance,
  CloudWatchLogEventMonitor,
  DEFAULT_TOOLKIT_STACK_NAME,
  DiffFormatter,
  findCloudWatchLogGroups,
  findDestructiveChanges,
  formatAllowedChange,
  formatDestructiveChange,
  GarbageCollector,
  parseAllowChange,
  removeNonImportResources,
  ResourceImporter,
  ResourceMigrator,
  StackSelectionStrategy,
  WorkGraphBuilder,
} from '../api';
import type { SdkProvider, UserAgentMetadata } from '../api/aws-auth';
import type { BootstrapEnvironmentOptions } from '../api/bootstrap';
import { Bootstrapper } from '../api/bootstrap';
import type { StackAssembly } from '../api/cloud-assembly';
import { ALL_STACKS, ExpandStackSelection, mustMatch, selectAllTopLevel, selectExact, selectWithUpstream, StackCollection } from '../api/cloud-assembly';
import { isChangeSetDeployment, isExecutingChangeSetDeployment, isNonExecutingChangeSetDeployment, toExecuteChangeSetDeployment } from '../api/deploy-private';
import type { Deployments, SuccessfulDeployStackResult } from '../api/deployments';
import { mappingsByEnvironment, parseMappingGroups } from '../api/refactor';
import { type Tag } from '../api/tags';
import { StackActivityProgress } from '../commands/deploy';
import { formatStackList } from '../commands/list-stacks';
import type { FromScan, GenerateTemplateOutput } from '../commands/migrate';
import {
  appendWarningsToReadme,
  buildCfnClient,
  buildGeneratedTemplateOutput,
  CfnTemplateGeneratorProvider,
  generateCdkApp,
  generateStack,
  generateTemplate,
  isThereAWarning,
  parseSourceOptions,
  readFromPath,
  readFromStack,
  setEnvironment,
  TemplateSourceOptions,
  writeMigrateJsonFile,
} from '../commands/migrate';
import type { CloudExecutable } from '../cxapp';
import { environmentsFromDescriptors, globEnvironmentsFromStacks, looksLikeGlob } from '../cxapp';
import {
  deserializeStructure,
  formatErrorMessage,
  formatTime,
  obscureTemplate,
  partition,
  serializeStructure,
  validateSnsTopicArn,
} from '../util';
import { canCollectTelemetry } from './telemetry/collect-telemetry';
import { cdkCliErrorName } from './telemetry/error';
import type { EventResult } from './telemetry/messages';
import { CLI_PRIVATE_SPAN } from './telemetry/messages';
import type { ErrorDetails } from './telemetry/schema';
import { FlagOperations } from '../commands/flags/operations';

// Must use a require() otherwise esbuild complains about calling a namespace
// eslint-disable-next-line @typescript-eslint/no-require-imports,@typescript-eslint/consistent-type-imports
const pLimit: typeof import('p-limit') = require('p-limit');

/**
 * File events that we care about from chokidar.
 * In chokidar v4, EventName includes additional events like 'error', 'raw', 'ready', 'all'
 * that we need to filter out in the 'all' handler.
 */
const FILE_EVENTS = [EVENTS.ADD, EVENTS.ADD_DIR, EVENTS.CHANGE, EVENTS.UNLINK, EVENTS.UNLINK_DIR] as const;
type FileEvent = typeof FILE_EVENTS[number];

/**
 * Type guard to check if an event is a file event we should process.
 */
function isFileEvent(event: EventName): event is FileEvent {
  return (FILE_EVENTS as readonly string[]).includes(event);
}

export interface CdkToolkitProps {
  /**
   * The Cloud Executable
   */
  cloudExecutable: CloudExecutable;

  /**
   * The provisioning engine used to apply changes to the cloud
   */
  deployments: Deployments;

  /**
   * The CliIoHost that's used for I/O operations
   */
  ioHost?: CliIoHost;

  /**
   * Name of the toolkit stack to use/deploy
   *
   * @default CDKToolkit
   */
  toolkitStackName?: string;

  /**
   * Whether to be verbose
   *
   * @default false
   */
  verbose?: boolean;

  /**
   * Don't stop on error metadata
   *
   * @default false
   */
  ignoreErrors?: boolean;

  /**
   * Treat warnings in metadata as errors
   *
   * @default false
   */
  strict?: boolean;

  /**
   * Application configuration (settings and context)
   */
  configuration: Configuration;

  /**
   * AWS object (used by synthesizer and contextprovider)
   */
  sdkProvider: SdkProvider;
}

/**
 * When to build assets
 */
export enum AssetBuildTime {
  /**
   * Build all assets before deploying the first stack
   *
   * This is intended for expensive Docker image builds; so that if the Docker image build
   * fails, no stacks are unnecessarily deployed (with the attendant wait time).
   */
  ALL_BEFORE_DEPLOY = 'all-before-deploy',

  /**
   * Build assets just-in-time, before publishing
   */
  JUST_IN_TIME = 'just-in-time',
}

/**
 * Custom implementation of the public Toolkit to integrate with the legacy CdkToolkit
 *
 * This overwrites how an sdkProvider is acquired
 * in favor of the one provided directly to CdkToolkit.
 */
class InternalToolkit extends Toolkit {
  private readonly _sdkProvider: SdkProvider;
  public constructor(sdkProvider: SdkProvider, options: Omit<ToolkitOptions, 'sdkConfig'>) {
    super(options);
    this._sdkProvider = sdkProvider;
  }

  /**
   * Access to the AWS SDK
   * @internal
   */
  protected async sdkProvider(_action: ToolkitAction): Promise<SdkProvider> {
    return this._sdkProvider;
  }
}

/**
 * Toolkit logic
 *
 * The toolkit runs the `cloudExecutable` to obtain a cloud assembly and
 * deploys applies them to `cloudFormation`.
 */
export class CdkToolkit {
  private ioHost: CliIoHost;
  private toolkitStackName: string;
  private toolkit: InternalToolkit;

  constructor(private readonly props: CdkToolkitProps) {
    this.ioHost = props.ioHost ?? CliIoHost.instance();
    this.toolkitStackName = props.toolkitStackName ?? DEFAULT_TOOLKIT_STACK_NAME;

    // We don't have the toolkit check unstable features. Instead, the error
    // messages the CLI give are slightly different, and so they need to be checked
    // separately. Instead, the Toolkit we use has all unstable features automatically
    // enabled.
    const iPromiseUnstablenessIsCheckedByTheCli: Record<UnstableFeature, true> = {
      'publish-assets': true,
      'diagnose': true,
      'flags': true,
      'orphan': true,
      'refactor': true,
      'validate': true,
    };

    this.toolkit = new InternalToolkit(props.sdkProvider, {
      assemblyFailureAt: this.validateMetadataFailAt(),
      color: true,
      emojis: true,
      ioHost: this.ioHost,
      toolkitStackName: this.toolkitStackName,
      unstableFeatures: Object.keys(iPromiseUnstablenessIsCheckedByTheCli) as UnstableFeature[],
    });
  }

  @suppressMessages(
    IO.CDK_TOOLKIT_I1001, // Starting Synthesis (trace)
    IO.CDK_TOOLKIT_I1000, // ✨ Synthesis time (info)
  )
  public async metadata(stackName: string, json: boolean) {
    using _formatter = this.ioHost.once(
      IO.CDK_TOOLKIT_I2901,
      (msg) => ({
        action: 'metadata',
        message: serializeStructure(msg.data.stacks[0]?.metadata ?? {}, json),
      }),
    );

    await this.toolkit.list(this.props.cloudExecutable, {
      stacks: {
        patterns: [stackName],
        strategy: StackSelectionStrategy.PATTERN_MUST_MATCH_SINGLE,
        expand: ExpandStackSelection.NONE,
      },
    });
  }

  public async acknowledge(noticeId: string) {
    const issueNumber = Number(noticeId);
    if (!Number.isInteger(issueNumber)) {
      throw new ToolkitError(
        'InvalidAcknowledgementId',
        `Invalid notice ID '${noticeId}': 'cdk acknowledge' only accepts numeric notice IDs (e.g. 'cdk acknowledge 12345'). ` +
        'Scoped construct warnings such as \'@aws-cdk/aws-ecs:minHealthyPercent\' are acknowledged in code with ' +
        'Annotations.of(scope).acknowledgeWarning(\'<id>\').',
      );
    }

    const acks = new Set(this.props.configuration.context.get('acknowledged-issue-numbers') ?? []);
    acks.add(issueNumber);
    this.props.configuration.context.set('acknowledged-issue-numbers', Array.from(acks));
    await this.props.configuration.saveContext();
  }

  public async cliTelemetryStatus(args: any) {
    const canCollect = canCollectTelemetry(args, this.props.configuration.context);
    if (canCollect) {
      await this.ioHost.asIoHelper().defaults.info('CLI Telemetry is enabled. See https://docs.aws.amazon.com/cdk/v2/guide/cli-telemetry.html for ways to disable.');
    } else {
      await this.ioHost.asIoHelper().defaults.info('CLI Telemetry is disabled. See https://docs.aws.amazon.com/cdk/v2/guide/cli-telemetry.html for ways to enable.');
    }
  }

  public async cliTelemetry(enable: boolean) {
    this.props.configuration.context.set('cli-telemetry', enable);
    await this.props.configuration.saveContext();
    await this.ioHost.asIoHelper().defaults.info(`Telemetry ${enable ? 'enabled' : 'disabled'}`);
  }

  public async diff(options: DiffOptions): Promise<number> {
    if (allowsChangesFor(options.allowChange, options.failOn)) {
      return this.diffAllowingChanges(options);
    }

    const assembly = await this.assembly();
    const stacks = await this.selectTopLevelOrMatchingStacks(assembly, options.stackNames, options.exclusively);
    await this.validateStacks(stacks);

    const strict = !!options.strict;
    const contextLines = options.contextLines || 3;
    const quiet = options.quiet || false;

    const failOn = options.failOn ?? RequireApproval.NEVER;
    let diffs = 0;
    let hasBroadeningChanges = false;
    const destructiveChanges: DestructiveChange[] = [];
    const parameterMap = buildParameterMap(options.parameters);

    if (options.templatePath !== undefined) {
      // Compare single stack against fixed template
      if (stacks.stackCount !== 1) {
        throw new ToolkitError(
          'SingleStackRequired',
          'Can only select one stack when comparing to fixed template. Use --exclusively to avoid selecting multiple stacks.',
        );
      }

      if (!(await fs.pathExists(options.templatePath))) {
        throw new ToolkitError('TemplateNotFound', `There is no file at ${options.templatePath}`);
      }

      if (options.importExistingResources) {
        throw new ToolkitError(
          'ImportWithTemplatePath',
          'Can only use --import-existing-resources flag when comparing against deployed stacks.',
        );
      }

      const template = deserializeStructure(await fs.readFile(options.templatePath, { encoding: 'utf-8' }));
      const formatter = new DiffFormatter({
        templateInfo: {
          oldTemplate: template,
          newTemplate: stacks.firstStack,
        },
      });

      if (options.securityOnly) {
        const securityDiff = formatter.formatSecurityDiff({ quiet });
        // Warn, count, and display the diff only if the reported changes are broadening permissions
        if (securityDiff.permissionChangeType === PermissionChangeType.BROADENING) {
          hasBroadeningChanges = true;
          await this.ioHost.asIoHelper().defaults.warn('This deployment will make potentially sensitive changes according to your current security approval level.\nPlease confirm you intend to make the following modifications:\n');
          await this.ioHost.asIoHelper().defaults.info(securityDiff.formattedDiff);
          diffs += securityDiff.numStacksWithChanges;
        }
      } else {
        const diff = formatter.formatStackDiff({
          strict,
          contextLines,
          quiet,
        });
        diffs = diff.numStacksWithChanges;
        await this.ioHost.asIoHelper().defaults.info(diff.formattedDiff);
        if (failOn === RequireApproval.BROADENING) {
          hasBroadeningChanges = formatter.formatSecurityDiff().permissionChangeType === PermissionChangeType.BROADENING;
        }
      }

      if (failOn === RequireApproval.DESTRUCTIVE) {
        destructiveChanges.push(...findDestructiveChanges(formatter.displayedDiffs, formatter.constructPaths));
      }
    } else {
      const allMappings = options.includeMoves
        ? await mappingsByEnvironment(stacks.stackArtifacts, this.props.sdkProvider, true)
        : [];

      // Compare N stacks against deployed templates
      for (const stack of stacks.stackArtifacts) {
        const templateWithNestedStacks = await this.props.deployments.readCurrentTemplateWithNestedStacks(
          stack,
          options.compareAgainstProcessedTemplate,
        );
        const currentTemplate = templateWithNestedStacks.deployedRootTemplate;
        const nestedStacks = templateWithNestedStacks.nestedStacks;

        const environment = await this.props.deployments.resolveEnvironment(stack);

        const migrator = new ResourceMigrator({
          deployments: this.props.deployments,
          ioHelper: asIoHelper(this.ioHost, 'diff'),
        });
        const resourcesToImport = await migrator.tryGetResources(environment);
        if (resourcesToImport) {
          removeNonImportResources(stack);
        }

        const changeSet = (options.method !== 'template')
          ? (await this.tryCreateDiffChangeSet(stack, options, parameterMap, resourcesToImport, quiet, currentTemplate))?.changeSet
          : undefined;

        const mappings = allMappings.find(m =>
          m.environment.region === stack.environment.region && m.environment.account === stack.environment.account,
        )?.mappings ?? {};

        const formatter = new DiffFormatter({
          templateInfo: {
            oldTemplate: currentTemplate,
            newTemplate: stack,
            changeSet,
            isImport: !!resourcesToImport,
            nestedStacks,
            mappings,
            environment,
            deployedStackProperties: templateWithNestedStacks.deployedStackProperties,
          },
        });

        if (options.securityOnly) {
          const securityDiff = formatter.formatSecurityDiff({ quiet });
          // Warn, count, and display the diff only if the reported changes are broadening permissions
          if (securityDiff.permissionChangeType === PermissionChangeType.BROADENING) {
            hasBroadeningChanges = true;
            await this.ioHost.asIoHelper().defaults.warn('This deployment will make potentially sensitive changes according to your current security approval level.\nPlease confirm you intend to make the following modifications:\n');
            await this.ioHost.asIoHelper().defaults.info(securityDiff.formattedDiff);
            diffs += securityDiff.numStacksWithChanges;
          }
        } else {
          const diff = formatter.formatStackDiff({
            strict,
            contextLines,
            quiet,
          });
          await this.ioHost.asIoHelper().defaults.info(diff.formattedDiff);
          diffs += diff.numStacksWithChanges;
          if (failOn === RequireApproval.BROADENING
            && formatter.formatSecurityDiff().permissionChangeType === PermissionChangeType.BROADENING) {
            hasBroadeningChanges = true;
          }
        }

        if (failOn === RequireApproval.DESTRUCTIVE) {
          destructiveChanges.push(...findDestructiveChanges(formatter.displayedDiffs, formatter.constructPaths));
        }
      }
    }

    await this.ioHost.asIoHelper().defaults.info(format('\n✨  Number of stacks with differences: %s\n', diffs));

    if (destructiveChanges.length > 0) {
      const lines = destructiveChanges.map(c => `  ${formatDestructiveChange(c)}`);
      await this.ioHost.asIoHelper().defaults.error(
        `❌  Found ${destructiveChanges.length} destructive change(s) (--fail-on=destructive):\n${lines.join('\n')}\n`,
      );
    }

    return diffFails(failOn, diffs, hasBroadeningChanges, destructiveChanges.length > 0) ? 1 : 0;
  }

  /**
   * Try to create a diff changeset for the given stack.
   * Returns undefined if the stack cannot be accessed and changeSetOnly is not set.
   */
  private async tryCreateDiffChangeSet(
    stack: cxapi.CloudFormationStackArtifact,
    options: DiffOptions,
    parameterMap: { [name: string]: { [name: string]: string | undefined } },
    resourcesToImport: Awaited<ReturnType<ResourceMigrator['tryGetResources']>>,
    quiet: boolean,
    deployedTemplate: Template,
  ) {
    try {
      // we don't actually need to know if the stack exists here
      // we just use this to flush our any permissions issues and drop the result
      void await this.props.deployments.stackExists({
        stack,
        deployName: stack.stackName,
        tryLookupRole: true,
      });
    } catch (e: any) {
      if (options.method === 'change-set') {
        throw ToolkitError.withCause('DescribeStacksFailed', `Could not access stack '${stack.stackName}'. Please check your permissions or use '--method=auto' to allow falling back to a template diff.`, e);
      }
      await this.ioHost.asIoHelper().defaults.debug(formatErrorMessage(e));
      if (!quiet) {
        await this.ioHost.asIoHelper().defaults.info(
          `Could not access stack '${stack.stackName}', falling back to template diff. Use '--method=change-set' to fail instead. Run with -v to see the reason.\n`,
        );
      }
      return undefined;
    }

    return cfnApi.createDiffChangeSet(asIoHelper(this.ioHost, 'diff'), {
      stack,
      uuid: randomUUID(),
      deployments: this.props.deployments,
      sdkProvider: this.props.sdkProvider,
      parameters: Object.assign({}, parameterMap['*'], parameterMap[stack.stackName]),
      resourcesToImport,
      importExistingResources: options.importExistingResources,
      changeSetName: options.changeSetName,
      failOnError: options.method === 'change-set',
      deployedTemplate,
    });
  }

  public async deploy(options: DeployOptions) {
    if (options.watch) {
      return this.watch(options);
    }

    // set progress from options, this includes user and app config
    if (options.progress) {
      this.ioHost.stackProgress = options.progress;
    }

    // the ioHost uses this internally to determine if a confirmation
    // is actually needed, so it needs the same value we determine here.
    const requireApproval = options.requireApproval ?? RequireApproval.BROADENING;
    this.ioHost.requireDeployApproval = requireApproval;

    // toolkit-lib emits the approval request (I5060) without mentioning
    // `--require-approval`. The CLI owns that flag, so it adds the framing here.
    // Both deploy paths resolve through this host, so one listener covers both.
    // Method-scoped (`using`): `deploy()` can run repeatedly (watch mode), and
    // each run must register a rewrite for its own `requireApproval` value.
    using _approvalFraming = this.ioHost.rewrite(IO.CDK_TOOLKIT_I5060, (msg) => {
      const updateTypeText = requireApproval === RequireApproval.DESTRUCTIVE
        ? 'destructive updates'
        : msg.data.permissionChangeType !== PermissionChangeType.NONE
          ? 'security-sensitive updates'
          : 'updates';
      // With `--method=execute-change-set`, toolkit-lib puts the diff in front of the question, so keep it
      const motivationIndex = msg.data.motivation ? msg.message.lastIndexOf(msg.data.motivation) : -1;
      const diff = motivationIndex > 0 ? msg.message.slice(0, motivationIndex) : '';
      return `${diff}Stack includes ${updateTypeText} and "--require-approval" is set to '${requireApproval}'.\nDo you wish to deploy these changes?`;
    });
    // List the changes that `--allow-change` leaves out of the approval, before the host decides whether to ask
    using _allowedChanges = this.ioHost.on(IO.CDK_TOOLKIT_I5060, async (msg) => {
      const report = msg.data.checks ? allowedChangesReport(msg.data.checks, requireApproval) : undefined;
      if (report) {
        await this.ioHost.asIoHelper().defaults.info(report);
      }
      // List the destructive changes that need approval, the same as without `--allow-change`
      const destructiveChanges = requireApproval === RequireApproval.DESTRUCTIVE ? msg.data.checks?.destructiveChanges ?? [] : [];
      if (destructiveChanges.length > 0) {
        const lines = destructiveChanges.map(c => `  ${formatDestructiveChange(c)}`);
        await this.ioHost.asIoHelper().defaults.warn(`Destructive changes:\n${lines.join('\n')}\n`);
      }
    });

    // execute-change-set is a new flow that we can just delegate to toolkit-lib
    if (options.deploymentMethod?.method === 'execute-change-set') {
      await this.toolkit.deploy(this.props.cloudExecutable, {
        deploymentMethod: options.deploymentMethod,
        stacks: {
          patterns: options.selector.patterns,
          strategy: StackSelectionStrategy.PATTERN_MUST_MATCH_SINGLE,
          expand: ExpandStackSelection.NONE,
        },
        roleArn: options.roleArn,
        forceDeployment: options.force,
        rollback: options.rollback,
        reuseAssets: options.reuseAssets,
        concurrency: options.concurrency,
        traceLogs: options.traceLogs,
        notificationArns: options.notificationArns,
        rollbackConfiguration: options.rollbackConfiguration,
        tags: options.tags,
        outputsFile: options.outputsFile,
        assetParallelism: options.assetParallelism,
        assetBuildConcurrency: options.assetBuildConcurrency,
        assetBuildTime: options.assetBuildTime,
        parameters: undefined, // parameters are only set during change set creation, so this is explicitly unset because change set already exists
        allowChange: allowsChangesFor(options.allowChange, requireApproval) ? options.allowChange : undefined,
      });
      return;
    }

    const startSynthTime = new Date().getTime();
    const assembly = await this.assembly(options.cacheCloudAssembly);
    const stackCollection = await assembly.selectStacks(options.selector);
    await this.validateStacks(stackCollection);
    const elapsedSynthTime = new Date().getTime() - startSynthTime;
    await this.ioHost.asIoHelper().defaults.info(`\n✨  Synthesis time: ${formatTime(elapsedSynthTime)}s\n`);

    if (stackCollection.stackCount === 0) {
      await this.ioHost.asIoHelper().defaults.error('This app contains no stacks');
      return;
    }

    const migrator = new ResourceMigrator({
      deployments: this.props.deployments,
      ioHelper: asIoHelper(this.ioHost, 'deploy'),
    });
    await migrator.tryMigrateResources(stackCollection, {
      toolkitStackName: this.toolkitStackName,
      ...options,
    });

    if (options.deploymentMethod?.method === 'hotswap') {
      await this.ioHost.asIoHelper().defaults.warn(
        '⚠️ The --hotswap and --hotswap-fallback flags deliberately introduce CloudFormation drift to speed up deployments',
      );
      await this.ioHost.asIoHelper().defaults.warn('⚠️ They should only be used for development - never use them for your production Stacks!\n');
    }

    const stacks = stackCollection.stackArtifacts;

    const assetBuildTime = options.assetBuildTime ?? AssetBuildTime.ALL_BEFORE_DEPLOY;
    const prebuildAssets = assetBuildTime === AssetBuildTime.ALL_BEFORE_DEPLOY;
    const concurrency = options.concurrency || 1;
    if (concurrency > 1) {
      // the "bar" progress output doesn't support concurrency, fall back to "events"
      if (this.ioHost.stackProgress === StackActivityProgress.BAR) {
        this.ioHost.stackProgress = StackActivityProgress.EVENTS;
      }

      // ...but only warn if the user explicitly requested "bar" progress
      if (options.progress === StackActivityProgress.BAR) {
        await this.ioHost.asIoHelper().defaults.warn('⚠️ The --concurrency flag does not support --progress "bar". Switching to "events".');
      }
    }

    const stacksAndTheirAssetManifests = stacks.flatMap((stack) => [
      stack,
      ...stack.dependencies.filter(x => cxapi.AssetManifestArtifact.isAssetManifestArtifact(x)),
    ]);
    const workGraph = new WorkGraphBuilder(
      asIoHelper(this.ioHost, 'deploy'),
      prebuildAssets,
    ).build(stacksAndTheirAssetManifests);

    // Unless we are running with '--force', skip already published assets
    if (!options.force) {
      await this.removePublishedAssets(workGraph, options);
    }

    const graphConcurrency: Concurrency = {
      'stack': concurrency,
      'asset-build': (options.assetParallelism ?? true) ? options.assetBuildConcurrency ?? 1 : 1, // This will be CPU-bound/memory bound, mostly matters for Docker builds
      'asset-publish': (options.assetParallelism ?? true) ? 8 : 1, // This will be I/O-bound, 8 in parallel seems reasonable
      'marker': 1,
    };

    const deploymentActions = new WorkGraphDeploymentActions(this.props.deployments, this.ioHost, this, {
      roleArn: options.roleArn,
      force: options.force,
      stackCount: stackCollection.stackCount,
      notificationArns: options.notificationArns,
      rollbackConfiguration: options.rollbackConfiguration,
      deploymentMethod: options.deploymentMethod,
      toolkitStackName: this.toolkitStackName,
      reuseAssets: options.reuseAssets,
      tags: options.tags,
      parameters: options.parameters,
      usePreviousParameters: options.usePreviousParameters,
      rollback: options.rollback,
      concurrency,
      requireApproval,
      allowChange: allowsChangesFor(options.allowChange, requireApproval) ? new ChangeAllowance(options.allowChange!) : undefined,
      assetParallelism: options.assetParallelism,
      userAgentMetadata: options.userAgentMetadata,
      cloudWatchLogMonitor: options.cloudWatchLogMonitor,
      sdkProvider: this.props.sdkProvider,
      express: options.express,
    });

    const startDeployTime = Date.now();

    await workGraph.doParallel(graphConcurrency, deploymentActions);

    if (options.outputsFile) {
      // If an outputs file has been specified, create the file path and write stack outputs to it once.
      // Outputs are written after all stacks have been deployed. If a stack deployment fails,
      // all of the outputs from successfully deployed stacks before the failure will still be written.
      await deploymentActions.writeOutputs(options.outputsFile);
    }

    // Add a timer on the COMMAND span for the full deployment wait time (not the same as the sum of all DEPLOY
    // spans because of parallelism).
    this.ioHost.telemetry?.commandSpan?.addTimer('totalDeployTime', Date.now() - startDeployTime);

    await this.ioHost.asIoHelper().defaults.info(`\n✨  Total time: ${formatTime(Date.now() - startSynthTime)}s\n`);
  }

  /**
   * Diff with toolkit-lib, which leaves the changes that `--allow-change` allows out of the `--fail-on` check
   */
  @suppressMessages(
    IO.CDK_TOOLKIT_I1001, // Starting Synthesis (trace)
    IO.CDK_TOOLKIT_I1000, // ✨ Synthesis time (info)
  )
  private async diffAllowingChanges(options: DiffOptions): Promise<number> {
    const failOn = options.failOn ?? RequireApproval.NEVER;
    const check = changeCheckFor(failOn)!;
    const unsupported = [
      options.securityOnly && '--security-only',
      options.quiet && '--quiet',
      Object.keys(options.parameters ?? {}).some(name => name.includes(':')) && 'stack-specific --parameters',
    ].filter(Boolean);
    if (unsupported.length > 0 && (options.allowChangeFromCommandLine ?? []).length === 0) {
      // Values in cdk.json are mostly meant for other commands, so do not fail the diff because of them
      await this.ioHost.asIoHelper().defaults.warn(`"allowChange" in cdk.json is not applied to the diff with ${unsupported.join(' or ')} yet.`);
      return this.diff({ ...options, allowChange: undefined });
    }
    if (unsupported.length > 0) {
      throw new ToolkitError(
        'AllowChangeUnsupportedOption',
        `--allow-change cannot be used with ${unsupported.join(' or ')} yet: remove the values for the ${check} check from --allow-change (and "allowChange" in cdk.json), or do not use ${unsupported.join(' or ')}`,
      );
    }
    if (options.templatePath !== undefined && options.importExistingResources) {
      throw new ToolkitError(
        'ImportWithTemplatePath',
        'Can only use --import-existing-resources flag when comparing against deployed stacks.',
      );
    }

    // Select and validate the stacks the same way as without `--allow-change`: toolkit-lib does not validate them for diffs
    const assembly = await this.assembly();
    const stacks = await this.selectTopLevelOrMatchingStacks(assembly, options.stackNames, options.exclusively);
    await this.validateStacks(stacks);
    if (stacks.stackCount === 0) {
      await this.ioHost.asIoHelper().defaults.info(format('\n✨  Number of stacks with differences: %s\n', 0));
      return 0;
    }

    const stackDiffs: StackDiff[] = [];
    let unmatchedAllowChange: string[] = [];
    // The CLI prints the diff at the info level, so keep that for the output of toolkit-lib
    using _stackDiffs = this.ioHost.on(IO.CDK_TOOLKIT_I4002, (msg) => {
      stackDiffs.push(msg.data);
      // The message has its trailing whitespace trimmed, which the CLI keeps
      return { level: 'info', message: msg.data.formattedDiff.diff };
    });
    using _result = this.ioHost.on(IO.CDK_TOOLKIT_I4001, (msg) => {
      unmatchedAllowChange = msg.data.unmatchedAllowChange ?? [];
      return { level: 'info', message: format('\n✨  Number of stacks with differences: %s\n', msg.data.numStacksWithChanges) };
    });
    // The CLI only shows broadening security changes on their own with `--security-only`. They are also in the diff.
    using _broadeningWarning = this.ioHost.on(IO.CDK_TOOLKIT_W4003, () => ({ preventDefault: true }));
    using _broadeningSecurityDiff = this.ioHost.on(IO.CDK_TOOLKIT_I4004, () => ({ preventDefault: true }));

    const methodOptions = {
      compareAgainstProcessedTemplate: options.compareAgainstProcessedTemplate,
    };
    await this.toolkit.diff(this.props.cloudExecutable, {
      stacks: {
        strategy: StackSelectionStrategy.PATTERN_MUST_MATCH,
        patterns: stacks.stackArtifacts.map(stack => stack.hierarchicalId),
        expand: ExpandStackSelection.NONE,
      },
      method: options.templatePath !== undefined
        ? DiffMethod.LocalFile(options.templatePath)
        : options.method === 'template'
          ? DiffMethod.TemplateOnly(methodOptions)
          : DiffMethod.ChangeSet({
            ...methodOptions,
            fallbackToTemplate: options.method !== 'change-set',
            parameters: options.parameters,
            changeSetName: options.changeSetName,
            importExistingResources: options.importExistingResources,
          }),
      strict: options.strict,
      contextLines: options.contextLines,
      includeMoves: options.includeMoves,
      allowChange: options.allowChange,
    });

    const checks = stackDiffs.flatMap(stackDiff => stackDiff.checks ? [stackDiff.checks] : []);
    const allowed = checks.flatMap(c => allowedChangesFor(c.allowedChanges, check));
    if (allowed.length > 0) {
      await this.ioHost.asIoHelper().defaults.info(
        `${allowed.length} change(s) allowed by --allow-change (--fail-on=${failOn}):\n${formatAllowedChanges(allowed)}\n`,
      );
    }
    // Only warn about the values given on the command line: values in cdk.json can be meant for other stacks
    const fromCommandLine = new Set(options.allowChangeFromCommandLine ?? []);
    for (const value of unmatchedAllowChange.filter(v => fromCommandLine.has(v))) {
      const hint = parseAllowChange(value).matchesType ? '' : " Construct paths start with the stack, as in 'MyStack/MyBucket'.";
      await this.ioHost.asIoHelper().defaults.warn(`--allow-change '${value}' does not select any resource of the selected stacks.${hint}`);
    }

    const destructiveChanges = checks.flatMap(c => c.destructiveChanges);
    if (failOn === RequireApproval.DESTRUCTIVE && destructiveChanges.length > 0) {
      const lines = destructiveChanges.map(c => `  ${formatDestructiveChange(c)}`);
      await this.ioHost.asIoHelper().defaults.error(
        `❌  Found ${destructiveChanges.length} destructive change(s) (--fail-on=destructive):\n${lines.join('\n')}\n`,
      );
    }

    return diffFails(
      failOn,
      checks.filter(c => c.hasChanges).length,
      checks.some(c => c.permissionChanges === PermissionChangeType.BROADENING),
      destructiveChanges.length > 0,
    ) ? 1 : 0;
  }

  /**
   * Detect infrastructure drift for the given stack(s)
   */
  public async drift(options: DriftOptions): Promise<number> {
    const driftResults = await this.toolkit.drift(this.props.cloudExecutable, {
      stacks: options.selector,
    });

    const totalDrifts = Object.values(driftResults).reduce((total, current) => total + (current.numResourcesWithDrift ?? 0), 0);
    return totalDrifts > 0 && options.fail ? 1 : 0;
  }

  /**
   * Validate synthesized templates against policy rules
   */
  public async validate(options: CliValidateOptions): Promise<number | void> {
    // Implicitly switch 'debug' mode to true; more stack traces = more useful.
    this.props.cloudExecutable.switchOnDebugging();

    // `watch` is a CLI-only flag; strip it before crossing into toolkit-lib so
    // it does not leak into the library's validate action.
    const { watch, ...validateOptions } = options;

    if (watch) {
      return this.validateWatch(validateOptions);
    }

    const result = await this.toolkit.validate(this.props.cloudExecutable, validateOptions);
    return result.conclusion === 'failure' ? 1 : 0;
  }

  /**
   * Continuously validate the project, re-synthesizing and re-validating on
   * every file change. Never deploys.
   *
   * The files to observe are configured with the "watch" key of `cdk.json`,
   * exactly like `cdk deploy --watch`.
   */
  private async validateWatch(options: ValidateOptions): Promise<void> {
    const rootDir = path.dirname(path.resolve(PROJECT_CONFIG));

    const watchSettings: { include?: string | string[]; exclude?: string | string[] } | undefined =
      this.props.configuration.settings.get(['watch']);
    if (!watchSettings) {
      throw new ToolkitError(
        'WatchConfigMissing',
        "Cannot use '--watch' without specifying at least one directory to monitor. " +
        'Make sure to add a "watch" key to your cdk.json',
      );
    }

    const include = this.patternsArrayForWatch(watchSettings.include, {
      defaultPattern: '**',
      returnDefaultIfEmpty: true,
    });
    // Pass the user's excludes explicitly; toolkit-lib always appends the
    // outdir, dot-file, and node_modules excludes on top of these.
    const exclude = this.patternsArrayForWatch(watchSettings.exclude, {
      defaultPattern: '',
      returnDefaultIfEmpty: false,
    });

    const watcher = await this.toolkit.watchValidate(this.props.cloudExecutable.uncachedSource(), {
      ...options,
      watchDir: rootDir,
      include,
      exclude,
    });
    return watcher.waitForEnd();
  }

  /**
   * Diagnose errors
   */
  public async diagnose(options: DiagnoseOptions): Promise<number> {
    // Implicitly switch 'debug' mode to true; more stack traces = more useful.
    this.props.cloudExecutable.switchOnDebugging();

    const results = await this.toolkit.diagnose(this.props.cloudExecutable, options);

    if (results.stacks.some(s => s.result.type !== 'no-problem')) {
      return 1;
    }
    return 0;
  }

  /**
   * Roll back the given stack or stacks.
   */
  public async rollback(options: RollbackOptions) {
    const startSynthTime = new Date().getTime();
    const assembly = await this.assembly();
    const stackCollection = await assembly.selectStacks(options.selector);
    await this.validateStacks(stackCollection);
    const elapsedSynthTime = new Date().getTime() - startSynthTime;
    await this.ioHost.asIoHelper().defaults.info(`\n✨  Synthesis time: ${formatTime(elapsedSynthTime)}s\n`);

    if (stackCollection.stackCount === 0) {
      await this.ioHost.asIoHelper().defaults.error('No stacks selected');
      return;
    }

    let anyRollbackable = false;

    for (const stack of stackCollection.stackArtifacts) {
      await this.ioHost.asIoHelper().defaults.info('Rolling back %s', chalk.bold(stack.displayName));
      const startRollbackTime = new Date().getTime();
      try {
        const result = await this.props.deployments.rollbackStack({
          stack,
          roleArn: options.roleArn,
          toolkitStackName: options.toolkitStackName,
          orphanFailedResources: options.force,
          validateBootstrapStackVersion: options.validateBootstrapStackVersion,
          orphanLogicalIds: options.orphanLogicalIds,
        });
        if (!result.notInRollbackableState) {
          anyRollbackable = true;
        }
        const elapsedRollbackTime = new Date().getTime() - startRollbackTime;
        await this.ioHost.asIoHelper().defaults.info(`\n✨  Rollback time: ${formatTime(elapsedRollbackTime).toString()}s\n`);
      } catch (e: any) {
        await this.ioHost.asIoHelper().defaults.error('\n ❌  %s failed: %s', chalk.bold(stack.displayName), formatErrorMessage(e));
        throw new ToolkitError('RollbackFailed', 'Rollback failed (use --force to orphan failing resources)');
      }
    }
    if (!anyRollbackable) {
      throw new ToolkitError('NoRollbackableStacks', 'No stacks were in a state that could be rolled back');
    }
  }

  public async publishAssets(options: PublishAssetsOptions): Promise<void> {
    await this.toolkit.publishAssets(this.props.cloudExecutable, options);
  }

  public async watch(options: WatchOptions) {
    const rootDir = path.dirname(path.resolve(PROJECT_CONFIG));
    const ioHelper = asIoHelper(this.ioHost, 'watch');
    await this.ioHost.asIoHelper().defaults.debug("root directory used for 'watch' is: %s", rootDir);

    const watchSettings: { include?: string | string[]; exclude: string | string[] } | undefined =
      this.props.configuration.settings.get(['watch']);
    if (!watchSettings) {
      throw new ToolkitError(
        'WatchConfigMissing',
        "Cannot use the 'watch' command without specifying at least one directory to monitor. " +
        'Make sure to add a "watch" key to your cdk.json',
      );
    }

    // For the "include" subkey under the "watch" key, the behavior is:
    // 1. No "watch" setting? We error out.
    // 2. "watch" setting without an "include" key? We default to observing "./**".
    // 3. "watch" setting with an empty "include" key? We default to observing "./**".
    // 4. Non-empty "include" key? Just use the "include" key.
    // Note: We use '**' as the default pattern (not rootDir) because chokidar reports
    // file paths relative to cwd, and the ignored function uses picomatch which expects
    // glob patterns, not absolute paths.
    const watchIncludes = this.patternsArrayForWatch(watchSettings.include, {
      defaultPattern: '**',
      returnDefaultIfEmpty: true,
    });
    await this.ioHost.asIoHelper().defaults.debug("'include' patterns for 'watch': %s", watchIncludes);

    // For the "exclude" subkey under the "watch" key,
    // the behavior is to add some default excludes in addition to the ones specified by the user:
    // 1. The CDK output directory.
    // 2. Any file whose name starts with a dot.
    // 3. Any directory's content whose name starts with a dot.
    // 4. Any node_modules and its content (even if it's not a JS/TS project, you might be using a local aws-cli package)
    const outputDir = this.props.configuration.settings.get(['output']);
    const watchExcludes = this.patternsArrayForWatch(watchSettings.exclude, {
      defaultPattern: '',
      returnDefaultIfEmpty: false,
    }).concat(`${outputDir}/**`, '**/.*', '**/.*/**', '**/node_modules/**');
    await this.ioHost.asIoHelper().defaults.debug("'exclude' patterns for 'watch': %s", watchExcludes);

    // Since 'cdk deploy' is a relatively slow operation for a 'watch' process,
    // introduce a concurrency latch that tracks the state.
    // This way, if file change events arrive when a 'cdk deploy' is still executing,
    // we will batch them, and trigger another 'cdk deploy' after the current one finishes,
    // making sure 'cdk deploy's  always execute one at a time.
    // Here's a diagram showing the state transitions:
    // --------------                --------    file changed     --------------    file changed     --------------  file changed
    // |            |  ready event   |      | ------------------> |            | ------------------> |            | --------------|
    // | pre-ready  | -------------> | open |                     | deploying  |                     |   queued   |               |
    // |            |                |      | <------------------ |            | <------------------ |            | <-------------|
    // --------------                --------  'cdk deploy' done  --------------  'cdk deploy' done  --------------
    let latch: 'pre-ready' | 'open' | 'deploying' | 'queued' = 'pre-ready';

    const cloudWatchLogMonitor = options.traceLogs ? new CloudWatchLogEventMonitor({
      ioHelper,
    }) : undefined;
    const deployAndWatch = async () => {
      latch = 'deploying';
      await cloudWatchLogMonitor?.deactivate();

      await this.invokeDeployFromWatch(options, cloudWatchLogMonitor);

      // If latch is still 'deploying' after the 'await', that's fine,
      // but if it's 'queued', that means we need to deploy again
      while ((latch as 'deploying' | 'queued') === 'queued') {
        // TypeScript doesn't realize latch can change between 'awaits',
        // and thinks the above 'while' condition is always 'false' without the cast
        latch = 'deploying';
        await this.ioHost.asIoHelper().defaults.info("Detected file changes during deployment. Invoking 'cdk deploy' again");
        await this.invokeDeployFromWatch(options, cloudWatchLogMonitor);
      }
      latch = 'open';
      await cloudWatchLogMonitor?.activate();
    };

    // Create ignore matcher for chokidar v4 compatibility
    // Chokidar v4 removed glob pattern support, so we use picomatch to filter files
    // We pass rootDir because chokidar v4 passes absolute paths to the ignored callback
    const shouldIgnore = createIgnoreMatcher({
      include: watchIncludes,
      exclude: watchExcludes,
      rootDir,
    });
    const outputsFile = options.outputsFile ? path.resolve(options.outputsFile) : undefined;

    chokidar
      .watch(watchDirectories(watchIncludes), {
        ignored: (filePath, stats) =>
          path.resolve(rootDir, filePath) === outputsFile ||
          shouldIgnore(filePath, stats),
        cwd: rootDir,
      })
      .on('ready', async () => {
        latch = 'open';
        await this.ioHost.asIoHelper().defaults.debug("'watch' received the 'ready' event. From now on, all file changes will trigger a deployment");
        await this.ioHost.asIoHelper().defaults.info("Triggering initial 'cdk deploy'");
        await deployAndWatch();
      })
      .on('all', async (event: EventName, filePath?: string) => {
        if (!isFileEvent(event)) {
          return; // Ignore non-file events like 'error', 'raw', 'ready', 'all'
        }
        if (latch === 'pre-ready') {
          await this.ioHost.asIoHelper().defaults.info(`'watch' is observing ${event === 'addDir' ? 'directory' : 'the file'} '%s' for changes`, filePath);
        } else if (latch === 'open') {
          await this.ioHost.asIoHelper().defaults.info("Detected change to '%s' (type: %s). Triggering 'cdk deploy'", filePath, event);
          await deployAndWatch();
        } else {
          // this means latch is either 'deploying' or 'queued'
          latch = 'queued';
          await this.ioHost.asIoHelper().defaults.info(
            "Detected change to '%s' (type: %s) while 'cdk deploy' is still running. " +
            'Will queue for another deployment after this one finishes',
            filePath,
            event,
          );
        }
      });
  }

  public async orphan(options: OrphanOptions) {
    await this.toolkit.orphan(this.props.cloudExecutable, {
      constructPaths: options.constructPath,
      roleArn: options.roleArn,
      toolkitStackName: options.toolkitStackName,
    });
  }

  public async import(options: ImportOptions) {
    const assembly = await this.assembly();
    const stacks = await assembly.selectStacks(options.selector);
    await this.validateStacks(stacks);

    // set progress from options, this includes user and app config
    if (options.progress) {
      this.ioHost.stackProgress = options.progress;
    }

    if (stacks.stackCount > 1) {
      throw new ToolkitError(
        'AmbiguousStackSelection',
        `Stack selection is ambiguous, please choose a specific stack for import [${stacks.stackArtifacts.map((x) => x.id).join(', ')}]`,
      );
    }

    if (!process.stdout.isTTY && !options.resourceMappingFile && !options.resourceMappingInline) {
      throw new ToolkitError('ResourceMappingRequired', '--resource-mapping or --resource-mapping-inline is required when input is not a terminal');
    }

    const stack = stacks.stackArtifacts[0];

    await this.ioHost.asIoHelper().defaults.info(chalk.bold(stack.displayName));

    const resourceImporter = new ResourceImporter(stack, {
      deployments: this.props.deployments,
      ioHelper: asIoHelper(this.ioHost, 'import'),
    });
    const { additions, hasNonAdditions, diffFormatter } = await resourceImporter.discoverImportableResources(options.force);

    // If there are non-addition changes (e.g. after orphan, hardcoded refs differ from Fn::GetAtt),
    // warn the user and ask for confirmation unless --force was given.
    if (hasNonAdditions && !options.force) {
      const ioHelper = this.ioHost.asIoHelper();
      await ioHelper.defaults.info(
        `The following resources have pending updates that will be reconciled with a ${chalk.blueBright('cdk deploy')} after import:`,
      );
      const { formattedDiff } = diffFormatter.formatStackDiff();
      await ioHelper.defaults.info(formattedDiff);
      const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I7010.req('Perform import?', { motivation: 'Confirm import with pending drift' }));
      if (!confirmed) {
        throw new AbortError('ImportAborted', 'Import cancelled');
      }
    }

    if (additions.length === 0) {
      await this.ioHost.asIoHelper().defaults.warn(
        '%s: no new resources compared to the currently deployed stack, skipping import.',
        chalk.bold(stack.displayName),
      );
      return;
    }

    // Prepare a mapping of physical resources to CDK constructs
    let actualImport: Awaited<ReturnType<typeof resourceImporter.askForResourceIdentifiers>>;
    if (options.resourceMappingInline) {
      actualImport = await resourceImporter.loadResourceIdentifiers(additions, options.resourceMappingInline);
    } else if (options.resourceMappingFile) {
      actualImport = await resourceImporter.loadResourceIdentifiersFromFile(additions, options.resourceMappingFile);
    } else {
      actualImport = await resourceImporter.askForResourceIdentifiers(additions);
    }

    if (actualImport.importResources.length === 0) {
      await this.ioHost.asIoHelper().defaults.warn('No resources selected for import.');
      return;
    }

    // If "--create-resource-mapping" option was passed, write the resource mapping to the given file and exit
    if (options.recordResourceMapping) {
      const outputFile = options.recordResourceMapping;
      fs.ensureFileSync(outputFile);
      await fs.writeJson(outputFile, actualImport.resourceMap, {
        spaces: 2,
        encoding: 'utf8',
      });
      await this.ioHost.asIoHelper().defaults.info('%s: mapping file written.', outputFile);
      return;
    }

    // Following are the same semantics we apply with respect to Notification ARNs (dictated by the SDK)
    //
    //  - undefined  =>  cdk ignores it, as if it wasn't supported (allows external management).
    //  - []:        =>  cdk manages it, and the user wants to wipe it out.
    //  - ['arn-1']  =>  cdk manages it, and the user wants to set it to ['arn-1'].
    const notificationArns = (!!options.notificationArns || !!stack.notificationArns)
      ? (options.notificationArns ?? []).concat(stack.notificationArns ?? [])
      : undefined;

    for (const notificationArn of notificationArns ?? []) {
      if (!validateSnsTopicArn(notificationArn)) {
        throw new ToolkitError('InvalidSnsTopicArn', `Notification arn ${notificationArn} is not a valid arn for an SNS topic`);
      }
    }

    // Import the resources according to the given mapping
    await this.ioHost.asIoHelper().defaults.info('%s: importing resources into stack...', chalk.bold(stack.displayName));
    await resourceImporter.importResourcesFromMap(actualImport, {
      roleArn: options.roleArn,
      deploymentMethod: options.deploymentMethod,
      usePreviousParameters: true,
      rollback: options.rollback,
      notificationArns,
    });

    // Notify user of next steps
    if (actualImport.importResources.length < additions.length) {
      await this.ioHost.asIoHelper().defaults.warn(
        `Some resources were skipped. Run another ${chalk.blueBright('cdk import')} or a ${chalk.blueBright('cdk deploy')} to bring the stack up-to-date with your CDK app definition.`,
      );
    } else if (hasNonAdditions) {
      // After orphan→import, the deployed template still has hardcoded values that differ from
      // the synth'd template's Fn::GetAtt/Ref intrinsics. A deploy updates the template to match the CDK app.
      if (options.force) {
        await this.ioHost.asIoHelper().defaults.info(
          `Import complete. Run ${chalk.blueBright('cdk deploy')} to update the stack to match your CDK app.`,
        );
      } else {
        const deployNow = await this.ioHost.asIoHelper().requestResponse(
          IO.CDK_TOOLKIT_I7010.req(`Finish with a ${chalk.blueBright('cdk deploy')} now?`, { motivation: 'Update stack to match CDK app after import' }),
        );
        if (deployNow) {
          await this.deploy({
            // The import selector is exact (no expansion); the follow-up deploy
            // historically expands to upstream dependencies like a plain deploy.
            selector: { ...options.selector, expand: ExpandStackSelection.UPSTREAM },
            toolkitStackName: options.toolkitStackName,
            roleArn: options.roleArn,
            deploymentMethod: options.deploymentMethod,
          });
        } else {
          await this.ioHost.asIoHelper().defaults.info(
            `Import complete. Remember to run ${chalk.blueBright('cdk deploy')} to update the stack to match your CDK app.`,
          );
        }
      }
    } else {
      await this.ioHost.asIoHelper().defaults.info(
        `Import operation complete. We recommend you run a ${chalk.blueBright('drift detection')} operation ` +
        'to confirm your CDK app resource definitions are up-to-date. Read more here: ' +
        chalk.underline.blueBright(
          'https://docs.aws.amazon.com/AWSCloudFormation/latest/UserGuide/detect-drift-stack.html',
        ),
      );
    }
  }

  // The destroy action runs through toolkit-lib.
  // Suppress its new status messages to keep the output as it was before.
  @suppressMessages(
    IO.CDK_TOOLKIT_I1001, // Starting Synthesis (trace)
    IO.CDK_TOOLKIT_I1000, // ✨ Synthesis time (info)
    IO.CDK_TOOLKIT_I7101, // Starting Destroy (trace)
    IO.CDK_TOOLKIT_I7001, // per-stack Destroy time (trace)
    IO.CDK_TOOLKIT_I7000, // ✨ Destroy time (info)
  )
  public async destroy(options: DestroyOptions) {
    // Keep the "deployed" wording when a destroy runs as part of a deploy.
    const action = options.fromDeploy ? 'deploy' : 'destroy';

    if ((options.concurrency || 1) > 1 && this.ioHost.stackProgress === StackActivityProgress.BAR) {
      this.ioHost.stackProgress = StackActivityProgress.EVENTS;
    }

    // The success line was `info` in the historical `cdk destroy`, not `result`.
    using _successLevel = this.ioHost.on(IO.CDK_TOOLKIT_I7900, () => ({ level: 'info' })); // ✅ <stack>: destroyed

    // toolkit-lib logs a declined confirmation (E7010) and returns gracefully.
    // The CLI surfaces a decline as a non-zero, soft exit instead: throwing from
    // the listener both suppresses the log and aborts the command (the top-level
    // renders `AbortError` as "Deletion cancelled").
    using _declineAborts = this.ioHost.on(IO.CDK_TOOLKIT_E7010, () => {
      throw new AbortError('DestroyAborted', 'Deletion cancelled');
    });

    using _forceConfirms = options.force ? this.ioHost.respondOnce(IO.CDK_TOOLKIT_I7010, true) : undefined;

    // eslint-disable-next-line @typescript-eslint/ban-ts-comment
    // @ts-ignore - `_destroyWithAction` is private; the CLI sets the action label.
    await this.toolkit._destroyWithAction(this.props.cloudExecutable, action, {
      stacks: options.selector,
      roleArn: options.roleArn,
      concurrency: options.concurrency,
      express: options.express,
    });
  }

  // cdk ls stdout is the stack listing only. Suppress the info status lines synthesis emits next
  // to it: the synth-time line (I1000) and the dependency-expansion note (I1002).
  @suppressMessages(IO.CDK_TOOLKIT_I1000, IO.CDK_TOOLKIT_I1002)
  public async list(
    selectors: string[],
    options: { long?: boolean; json?: boolean; showDeps?: boolean } = {},
  ): Promise<number> {
    // One-shot: disposes itself when the listing (I2901) is emitted; the
    // `using` covers the case where `list` throws before that happens.
    using _formatter = this.ioHost.rewriteOnce(IO.CDK_TOOLKIT_I2901, (msg) => formatStackList(msg.data.stacks, options));

    await this.toolkit.list(this.props.cloudExecutable, {
      stacks: selectors.length > 0 ? selectWithUpstream(...selectors) : undefined,
    });

    return 0; // exit-code
  }

  /**
   * Synthesize the given set of stacks (called when the user runs 'cdk synth')
   *
   * INPUT: Stack names can be supplied using a glob filter. If no stacks are
   * given, all stacks from the application are implicitly selected.
   *
   * OUTPUT: If more than one stack ends up being selected, an output directory
   * should be supplied, where the templates will be written.
   */
  public async synth(options: SynthOptions): Promise<any> {
    const stackNames = options.stackNames;
    const exclusively = options.exclusively ?? false;
    const quiet = options.quiet ?? false;
    const autoValidate = options.autoValidate ?? false;
    const json = options.json ?? false;

    const assembly = await this.assembly();
    const stacks = await this.selectTopLevelOrMatchingStacks(assembly, stackNames, exclusively);

    const autoValidateStacks = autoValidate
      ? assembly.selectStacksForValidation()
      : new StackCollection(assembly, []);

    await this.validateStacks(stacks.concat(autoValidateStacks));

    // if we have a single stack, print it to STDOUT
    if (stacks.stackCount === 1) {
      if (!quiet) {
        await printSerializedObject(this.ioHost.asIoHelper(), obscureTemplate(stacks.firstStack.template), json);
      }

      // In CI mode, non-error messages go to stdout. When we just printed the
      // template to stdout, skip the flags message to preserve the contract that
      // `cdk synth` output is valid YAML. When quiet (no template printed) or
      // non-CI (flags go to stderr), it's safe to show.
      if (quiet || !this.ioHost.isCI) {
        await displayFlagsMessage(this.ioHost.asIoHelper(), this.toolkit, this.props.cloudExecutable);
      }
      return undefined;
    }

    // not outputting template to stdout, let's explain things to the user a little bit...
    await this.ioHost.asIoHelper().defaults.info(chalk.green(`Successfully synthesized to ${chalk.blue(path.resolve(stacks.assembly.directory))}`));
    await this.ioHost.asIoHelper().defaults.info(
      `Supply a stack id (${stacks.stackArtifacts.map((s) => chalk.green(s.hierarchicalId)).join(', ')}) to display its template.`,
    );

    await displayFlagsMessage(this.ioHost.asIoHelper(), this.toolkit, this.props.cloudExecutable);
    return undefined;
  }

  /**
   * Continuously synthesize the project, re-synthesizing on every file change.
   * Never deploys, and never prints templates to stdout.
   *
   * The files to observe are configured with the "watch" key of `cdk.json`,
   * exactly like `cdk deploy --watch`.
   */
  public async synthWatch(options: ToolkitSynthOptions): Promise<void> {
    const rootDir = path.dirname(path.resolve(PROJECT_CONFIG));

    const watchSettings: { include?: string | string[]; exclude?: string | string[] } | undefined =
      this.props.configuration.settings.get(['watch']);
    if (!watchSettings) {
      throw new ToolkitError(
        'WatchConfigMissing',
        "Cannot use '--watch' without specifying at least one directory to monitor. " +
        'Make sure to add a "watch" key to your cdk.json',
      );
    }

    const include = this.patternsArrayForWatch(watchSettings.include, {
      defaultPattern: '**',
      returnDefaultIfEmpty: true,
    });
    // Pass the user's excludes explicitly; toolkit-lib always appends the
    // outdir, dot-file, and node_modules excludes on top of these.
    const exclude = this.patternsArrayForWatch(watchSettings.exclude, {
      defaultPattern: '',
      returnDefaultIfEmpty: false,
    });

    const watcher = await this.toolkit.watchSynth(this.props.cloudExecutable.uncachedSource(), {
      ...options,
      watchDir: rootDir,
      include,
      exclude,
    });
    return watcher.waitForEnd();
  }

  /**
   * Bootstrap the CDK Toolkit stack in the accounts used by the specified stack(s).
   *
   * @param userEnvironmentSpecs - environment names that need to have toolkit support
   *             provisioned, as a glob filter. If none is provided, all stacks are implicitly selected.
   * @param options - The name, role ARN, bootstrapping parameters, etc. to be used for the CDK Toolkit stack.
   */
  public async bootstrap(
    userEnvironmentSpecs: string[],
    options: BootstrapEnvironmentOptions,
  ): Promise<void> {
    const bootstrapper = new Bootstrapper(options.source, asIoHelper(this.ioHost, 'bootstrap'));
    // If there is an '--app' argument and an environment looks like a glob, we
    // select the environments from the app. Otherwise, use what the user said.

    const environments = await this.defineEnvironments(userEnvironmentSpecs);

    const limit = pLimit(20);

    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    await Promise.all(environments.map((environment) => limit(async () => {
      await this.ioHost.asIoHelper().defaults.info(chalk.green(' ⏳  Bootstrapping environment %s...'), chalk.blue(environment.name));
      try {
        const result = await bootstrapper.bootstrapEnvironment(environment, this.props.sdkProvider, options);
        const message = result.noOp
          ? '✅  Environment %s bootstrapped (no changes).'
          : '✅  Environment %s bootstrapped.';
        await this.ioHost.asIoHelper().defaults.info(chalk.green(message), chalk.blue(environment.name));

        if (options.express) {
          const warning = formatExpressStabilizationWarning(result.stabilizingResources, 'bootstrap');
          if (warning) {
            await this.ioHost.asIoHelper().notify(IO.CDK_TOOLKIT_W9902.msg(warning));
          }
        }
      } catch (e) {
        await this.ioHost.asIoHelper().defaults.error(' ❌  Environment %s failed bootstrapping: %s', chalk.blue(environment.name), e);
        throw e;
      }
    })));
  }

  /**
   * Destroy the bootstrap stack in the given environments
   *
   * @param userEnvironmentSpecs - environment names whose bootstrap stack to destroy, as a glob filter.
   *             If none is provided, the environments of all stacks are selected.
   * @param options - Options for the bootstrap destroy action
   */
  public async bootstrapDestroy(userEnvironmentSpecs: string[], options: BootstrapDestroyOptions): Promise<void> {
    const environments = await this.defineEnvironments(userEnvironmentSpecs);
    await this.toolkit.bootstrapDestroy(BootstrapEnvironments.fromList(environments.map((environment) => environment.name)), options);
  }

  /**
   * Garbage collects assets from a CDK app's environment
   * @param options - Options for Garbage Collection
   */
  public async garbageCollect(userEnvironmentSpecs: string[], options: GarbageCollectionOptions) {
    const environments = await this.defineEnvironments(userEnvironmentSpecs);

    for (const environment of environments) {
      await this.ioHost.asIoHelper().defaults.info(chalk.green(' ⏳  Garbage Collecting environment %s...'), chalk.blue(environment.name));
      const gc = new GarbageCollector({
        sdkProvider: this.props.sdkProvider,
        ioHelper: asIoHelper(this.ioHost, 'gc'),
        resolvedEnvironment: environment,
        bootstrapStackName: options.bootstrapStackName,
        rollbackBufferDays: options.rollbackBufferDays,
        createdBufferDays: options.createdBufferDays,
        action: options.action ?? 'full',
        type: options.type ?? 'all',
        confirm: options.confirm ?? true,
      });
      await gc.garbageCollect();
    }
  }

  private async defineEnvironments(userEnvironmentSpecs: string[]): Promise<cxapi.Environment[]> {
    // By default, glob for everything
    const environmentSpecs = userEnvironmentSpecs.length > 0 ? [...userEnvironmentSpecs] : ['**'];

    // Partition into globs and non-globs (this will mutate environmentSpecs).
    const globSpecs = partition(environmentSpecs, looksLikeGlob);
    if (globSpecs.length > 0 && !this.props.cloudExecutable.hasApp) {
      if (userEnvironmentSpecs.length > 0) {
        // User did request this glob
        throw new ToolkitError(
          'InvalidEnvironmentGlob',
          `'${globSpecs}' is not an environment name. Specify an environment name like 'aws://123456789012/us-east-1', or run in a directory with 'cdk.json' to use wildcards.`,
        );
      } else {
        // User did not request anything
        throw new ToolkitError(
          'EnvironmentRequired',
          "Specify an environment name like 'aws://123456789012/us-east-1', or run in a directory with 'cdk.json'.",
        );
      }
    }

    const environments: cxapi.Environment[] = [...environmentsFromDescriptors(environmentSpecs)];

    // If there is an '--app' argument, select the environments from the app.
    if (this.props.cloudExecutable.hasApp) {
      const assembly = await this.assembly();
      const allStacks = await assembly.selectStacks(ALL_STACKS);
      environments.push(
        ...(await globEnvironmentsFromStacks(allStacks, globSpecs, this.props.sdkProvider)),
      );
    }

    return environments;
  }

  /**
   * Migrates a CloudFormation stack/template to a CDK app
   * @param options - Options for CDK app creation
   */
  public async migrate(options: MigrateOptions): Promise<void> {
    await this.ioHost.asIoHelper().defaults.warn('This command is an experimental feature.');
    const language = options.language?.toLowerCase() ?? 'typescript';
    const environment = setEnvironment(options.account, options.region);
    let generateTemplateOutput: GenerateTemplateOutput | undefined;
    let cfn: CfnTemplateGeneratorProvider | undefined;
    let templateToDelete: string | undefined;

    try {
      // if neither fromPath nor fromStack is provided, generate a template using cloudformation
      const scanType = parseSourceOptions(options.fromPath, options.fromStack, options.stackName).source;
      if (options.filter?.length && scanType !== TemplateSourceOptions.SCAN) {
        const sourceOption = scanType === TemplateSourceOptions.STACK ? '--from-stack' : '--from-path';
        throw new ToolkitError(
          'MigrateFilterRequiresScan',
          `--filter cannot be used with ${sourceOption}; remove --filter to migrate this source`,
        );
      }
      if (scanType == TemplateSourceOptions.SCAN) {
        generateTemplateOutput = await generateTemplate({
          stackName: options.stackName,
          filters: options.filter,
          fromScan: options.fromScan,
          sdkProvider: this.props.sdkProvider,
          environment: environment,
          ioHelper: this.ioHost.asIoHelper(),
        });
        templateToDelete = generateTemplateOutput.templateId;
      } else if (scanType == TemplateSourceOptions.PATH) {
        const templateBody = readFromPath(options.fromPath!);

        const parsedTemplate = deserializeStructure(templateBody);
        const templateId = parsedTemplate.Metadata?.AWSToolsMetrics?.IaC_Generator?.toString();
        if (templateId) {
          // if we have a template id, we can call describe generated template to get the resource identifiers
          // resource metadata, and template source to generate the template
          cfn = new CfnTemplateGeneratorProvider(await buildCfnClient(this.props.sdkProvider, environment), this.ioHost.asIoHelper());
          const generatedTemplateSummary = await cfn.describeGeneratedTemplate(templateId);
          generateTemplateOutput = buildGeneratedTemplateOutput(
            generatedTemplateSummary,
            templateBody,
            generatedTemplateSummary.GeneratedTemplateId!,
          );
        } else {
          generateTemplateOutput = {
            migrateJson: {
              templateBody: templateBody,
              source: 'localfile',
            },
          };
        }
      } else if (scanType == TemplateSourceOptions.STACK) {
        const template = await readFromStack(options.stackName, this.props.sdkProvider, environment);
        if (!template) {
          throw new ToolkitError('StackTemplateNotFound', `No template found for stack-name: ${options.stackName}`);
        }
        generateTemplateOutput = {
          migrateJson: {
            templateBody: template,
            source: options.stackName,
          },
        };
      } else {
        // We shouldn't ever get here, but just in case.
        throw new ToolkitError('InvalidSourceOption', `Invalid source option provided: ${scanType}`);
      }
      const stack = generateStack(generateTemplateOutput.migrateJson.templateBody, options.stackName, language);
      await this.ioHost.asIoHelper().defaults.info(chalk.green(' ⏳  Generating CDK app for %s...'), chalk.blue(options.stackName));
      const generatedCodePath = await generateCdkApp(
        this.ioHost.asIoHelper(),
        options.stackName,
        stack!,
        language,
        options.outputPath,
        options.compress,
      );
      if (generateTemplateOutput) {
        writeMigrateJsonFile(options.outputPath, options.stackName, generateTemplateOutput.migrateJson);
      }
      if (isThereAWarning(generateTemplateOutput)) {
        await this.ioHost.asIoHelper().defaults.warn(
          ' ⚠️  Some resources could not be migrated completely. Please review the README.md file for more information.',
        );
        appendWarningsToReadme(
          `${path.join(options.outputPath ?? process.cwd(), options.stackName)}/README.md`,
          generateTemplateOutput.resources!,
        );
      }
      await this.ioHost.asIoHelper().defaults.warn(
        ` ⚠️  The generated CDK code is based on the CloudFormation template or AWS resources you migrated. Review %s before running ${chalk.blueBright('cdk synth')} or ${chalk.blueBright('cdk deploy')}.`,
        generatedCodePath,
      );
    } catch (e) {
      await this.ioHost.asIoHelper().defaults.error(' ❌  Migrate failed for `%s`: %s', options.stackName, (e as Error).message);
      throw e;
    } finally {
      if (templateToDelete) {
        if (!cfn) {
          cfn = new CfnTemplateGeneratorProvider(await buildCfnClient(this.props.sdkProvider, environment), this.ioHost.asIoHelper());
        }
        if (!process.env.MIGRATE_INTEG_TEST) {
          await cfn.deleteGeneratedTemplate(templateToDelete);
        }
      }
    }
  }

  public async refactor(options: RefactorOptions): Promise<number> {
    if (options.revert && !options.overrideFile) {
      throw new ToolkitError('RevertRequiresOverrideFile', 'The --revert option can only be used with the --override-file option.');
    }

    try {
      await this.toolkit.refactor(this.props.cloudExecutable, {
        dryRun: options.dryRun,
        stacks: options.stacks ?? ALL_STACKS,
        force: options.force,
        additionalStackNames: options.additionalStackNames,
        overrides: readOverrides(options.overrideFile, options.revert),
        roleArn: options.roleArn,
      });
    } catch (e) {
      await this.ioHost.asIoHelper().defaults.error((e as Error).message);
      throw e;
    }

    return 0;

    function readOverrides(filePath: string | undefined, revert: boolean = false) {
      if (filePath == null) {
        return [];
      }
      if (!fs.pathExistsSync(filePath)) {
        throw new ToolkitError('MappingFileNotFound', `The mapping file ${filePath} does not exist`);
      }
      const groups = parseMappingGroups(fs.readFileSync(filePath).toString('utf-8'));

      return revert
        ? groups.map((group) => ({
          ...group,
          resources: Object.fromEntries(Object.entries(group.resources ?? {}).map(([src, dst]) => [dst, src])),
        }))
        : groups;
    }
  }

  /**
   * Select the stacks that `synth` and `diff` operate on
   *
   * With patterns: match them (failing if nothing matches), expanding to
   * upstream dependencies unless `exclusively` is set. Without patterns: all
   * top-level stacks, exactly — the historic default selection never expands
   * to dependencies, regardless of `exclusively`. A stage-only app has no
   * top-level stacks, which selects nothing and is not an error — but an app
   * without any stacks at all still is. No single selection strategy covers
   * this combination: `MAIN_ASSEMBLY` rejects stage-only apps (as
   * `deploy --all` must keep doing) and `ALL_STACKS` would wrongly include
   * the stacks inside stages.
   */
  private async selectTopLevelOrMatchingStacks(
    assembly: StackAssembly,
    patterns: string[],
    exclusively?: boolean,
  ): Promise<StackCollection> {
    if (patterns.length > 0) {
      return assembly.selectStacks(
        mustMatch(exclusively ? selectExact(...patterns) : selectWithUpstream(...patterns)),
      );
    }

    if (assembly.cloudAssembly.stacks.length > 0) {
      return assembly.selectStacks(selectAllTopLevel(ExpandStackSelection.NONE));
    }

    // Stage-only app: nothing to select, which is not an error. An app
    // without any stacks at all still is: this selection throws
    // 'This app contains no stacks' in that case.
    await assembly.selectStacks(ALL_STACKS);
    return new StackCollection(assembly, []);
  }

  /**
   * Validate the stacks for errors and warnings according to the CLI's current settings
   */
  private async validateStacks(stacks: StackCollection) {
    const failAt = this.validateMetadataFailAt();
    await stacks.reportValidationFailuresAndThrow(failAt, this.ioHost.asIoHelper(), process.cwd());
  }

  private validateMetadataFailAt(): 'warn' | 'error' | 'none' {
    let failAt: 'warn' | 'error' | 'none' = 'error';
    if (this.props.ignoreErrors) {
      failAt = 'none';
    }
    if (this.props.strict) {
      failAt = 'warn';
    }

    return failAt;
  }

  /**
   * Converts the toolkit's `CloudExecutable` into `StackAssembly`.
   *
   * @param cacheCloudAssembly - to cache the assembly, defaults to `true`
   * @returns the converted `StackAssembly`
   */
  public assembly(cacheCloudAssembly: boolean = true): Promise<StackAssembly> {
    return this.props.cloudExecutable.synthesize(cacheCloudAssembly);
  }

  private patternsArrayForWatch(
    patterns: string | string[] | undefined,
    options: { defaultPattern: string; returnDefaultIfEmpty: boolean },
  ): string[] {
    const patternsArray: string[] = patterns !== undefined ? (Array.isArray(patterns) ? patterns : [patterns]) : [];
    return patternsArray.length > 0 ? patternsArray : options.returnDefaultIfEmpty ? [options.defaultPattern] : [];
  }

  private async invokeDeployFromWatch(
    options: WatchOptions,
    cloudWatchLogMonitor?: CloudWatchLogEventMonitor,
  ): Promise<void> {
    const deployOptions: DeployOptions = {
      ...options,
      requireApproval: RequireApproval.NEVER,
      // if 'watch' is called by invoking 'cdk deploy --watch',
      // we need to make sure to not call 'deploy' with 'watch' again,
      // as that would lead to a cycle
      watch: false,
      cloudWatchLogMonitor,
      cacheCloudAssembly: false,
      userAgentMetadata: [{ key: 'watch', value: `hotswap-${options.deploymentMethod?.method === 'hotswap' ? 'on' : 'off'}` }],
      concurrency: options.concurrency,
    };

    try {
      await this.deploy(deployOptions);
    } catch (e) {
      await this.ioHost.asIoHelper().defaults.error(formatErrorMessage(e));
    }
  }

  /**
   * Remove the asset publishing and building from the work graph for assets that are already in place
   */
  private async removePublishedAssets(graph: WorkGraph, options: DeployOptions) {
    await graph.removeUnnecessaryAssets(assetNode => this.props.deployments.isSingleAssetPublished(assetNode.assetManifest, assetNode.asset, {
      stack: assetNode.parentStack,
      roleArn: options.roleArn,
      stackName: assetNode.parentStack.stackName,
    }));
  }
}

/**
 * Print a serialized object (YAML or JSON) to stdout.
 */
async function printSerializedObject(ioHelper: IoHelper, obj: any, json: boolean) {
  await ioHelper.defaults.result(serializeStructure(obj, json));
}

/**
 * Options for the synth command
 */
export interface SynthOptions {
  /**
   * Stack names to synthesize
   */
  readonly stackNames: string[];

  /**
   * Only select the given stacks, without expanding to their upstream dependencies
   *
   * @default false
   */
  readonly exclusively?: boolean;

  /**
   * Do not print the template to stdout
   *
   * @default false
   */
  readonly quiet?: boolean;

  /**
   * Additionally validate stacks that have the `validateOnSynth` flag set
   *
   * @default false
   */
  readonly autoValidate?: boolean;

  /**
   * Print the template as JSON instead of YAML
   *
   * @default false
   */
  readonly json?: boolean;
}

/**
 * Options for the diff command
 */
export interface DiffOptions {
  /**
   * Stack names to diff
   */
  readonly stackNames: string[];

  /**
   * Name of the toolkit stack, if not the default name
   *
   * @default 'CDKToolkit'
   */
  readonly toolkitStackName?: string;

  /**
   * Only select the given stack
   *
   * @default false
   */
  readonly exclusively?: boolean;

  /**
   * Used a template from disk instead of from the server
   *
   * @default Use from the server
   */
  readonly templatePath?: string;

  /**
   * Strict diff mode
   *
   * @default false
   */
  readonly strict?: boolean;

  /**
   * How many lines of context to show in the diff
   *
   * @default 3
   */
  readonly contextLines?: number;

  /**
   * Which kind of change makes the diff fail with exit code 1
   *
   * - `any-change`: any difference
   * - `broadening`: a change that broadens security permissions
   * - `destructive`: a change that replaces, deletes or orphans an existing resource
   * - `never`: the diff never fails
   *
   * @default RequireApproval.NEVER
   */
  readonly failOn?: RequireApproval;

  /**
   * Changes to leave out of the `--fail-on` check, as `[CHECKS=]RESOURCE[#PROPERTY]` values
   *
   * @default - no changes are allowed
   */
  readonly allowChange?: string[];

  /**
   * The values of `allowChange` that were given on the command line, to warn about if they do not select any resource
   *
   * @default - no warnings
   */
  readonly allowChangeFromCommandLine?: string[];

  /**
   * Only run diff on broadened security changes
   *
   * @default false
   */
  readonly securityOnly?: boolean;

  /**
   * Whether to run the diff against the template after the CloudFormation Transforms inside it have been executed
   * (as opposed to the original template, the default, which contains the unprocessed Transforms).
   *
   * @default false
   */
  readonly compareAgainstProcessedTemplate?: boolean;

  /*
   * Run diff in quiet mode without printing the diff statuses
   *
   * @default false
   */
  readonly quiet?: boolean;

  /**
   * Additional parameters for CloudFormation at diff time, used to create a change set
   * @default {}
   */
  readonly parameters?: { [name: string]: string | undefined };

  /**
   * How to compute the diff.
   * - 'change-set': always use a changeset, fail if it cannot be created
   * - 'template': skip changeset, compare templates directly
   * - 'auto': try changeset, fall back to template on failure
   *
   * @default 'auto'
   */
  readonly method?: 'auto' | 'change-set' | 'template';

  /**
   * Name of the CloudFormation change set to create when computing the diff
   *
   * Only used if the method is not 'template'.
   *
   * @default 'cdk-diff-change-set-<uuid>'
   */
  readonly changeSetName?: string;

  /**
   * Whether or not the change set imports resources that already exist.
   *
   * @default false
   */
  readonly importExistingResources?: boolean;

  /**
   * Whether to include resource moves in the diff
   *
   * @default false
   */
  readonly includeMoves?: boolean;
}

interface CfnDeployOptions {
  /**
   * Criteria for selecting stacks to deploy
   */
  selector: StackSelector;

  /**
   * Name of the toolkit stack to use/deploy
   *
   * @default CDKToolkit
   */
  toolkitStackName?: string;

  /**
   * Role to pass to CloudFormation for deployment
   */
  roleArn?: string;

  /**
   * Deployment method
   */
  readonly deploymentMethod?: DeploymentMethod;

  /**
   * Display mode for stack deployment progress.
   *
   * @default - StackActivityProgress.Bar - stack events will be displayed for
   *   the resource currently being deployed.
   */
  progress?: StackActivityProgress;

  /**
   * Rollback failed deployments
   *
   * @default true
   */
  readonly rollback?: boolean;
}

/**
 * Options for the validate command
 */
export interface CliValidateOptions extends ValidateOptions {
  /**
   * Continuously observe the project files, and re-validate automatically when changes are detected
   *
   * @default false
   */
  readonly watch?: boolean;
}

interface WatchOptions extends Omit<CfnDeployOptions, 'execute'> {
  /**
   * Path to file where stack outputs will be written after a successful deploy as JSON
   * @default - Outputs are not written to any file
   */
  outputsFile?: string;

  /**
   * Reuse the assets with the given asset IDs
   */
  reuseAssets?: string[];

  /**
   * Always deploy, even if templates are identical.
   * @default false
   */
  force?: boolean;

  /**
   * Additional User-Agent tokens to send when performing AWS SDK calls.
   *
   * @default - no additional tokens
   */
  readonly userAgentMetadata?: UserAgentMetadata[];

  /**
   * Whether to show CloudWatch logs for hotswapped resources
   * locally in the users terminal
   *
   * @default - false
   */
  readonly traceLogs?: boolean;

  /**
   * Maximum number of simultaneous deployments (dependency permitting) to execute.
   * The default is '1', which executes all deployments serially.
   *
   * @default 1
   */
  readonly concurrency?: number;
}

export interface DeployOptions extends CfnDeployOptions, WatchOptions {
  /**
   * ARNs of SNS topics that CloudFormation will notify with stack related events
   */
  notificationArns?: string[];

  /**
   * CloudFormation rollback triggers to monitor during the deployment
   *
   * @default - Rollback configuration is not managed by CDK
   */
  rollbackConfiguration?: RollbackConfiguration;

  /**
   * What kind of security changes require approval
   *
   * @default RequireApproval.Broadening
   */
  requireApproval?: RequireApproval;

  /**
   * Changes to leave out of the `--require-approval` check, as `[CHECKS=]RESOURCE[#PROPERTY]` values
   *
   * @default - no changes are allowed
   */
  readonly allowChange?: string[];

  /**
   * Tags to pass to CloudFormation for deployment
   */
  tags?: Tag[];

  /**
   * Additional parameters for CloudFormation at deploy time
   * @default {}
   */
  parameters?: { [name: string]: string | undefined };

  /**
   * Use previous values for unspecified parameters
   *
   * If not set, all parameters must be specified for every deployment.
   *
   * @default true
   */
  usePreviousParameters?: boolean;

  /**
   * Whether we are on a CI system
   *
   * @default false
   */
  readonly ci?: boolean;

  /**
   * Whether this 'deploy' command should actually delegate to the 'watch' command.
   *
   * @default false
   */
  readonly watch?: boolean;

  /**
   * Whether we should cache the Cloud Assembly after the first time it has been synthesized.
   * The default is 'true', we only don't want to do it in case the deployment is triggered by
   * 'cdk watch'.
   *
   * @default true
   */
  readonly cacheCloudAssembly?: boolean;

  /**
   * Allows adding CloudWatch log groups to the log monitor via
   * cloudWatchLogMonitor.setLogGroups();
   *
   * @default - not monitoring CloudWatch logs
   */
  readonly cloudWatchLogMonitor?: CloudWatchLogEventMonitor;

  /**
   * Maximum number of simultaneous deployments (dependency permitting) to execute.
   * The default is '1', which executes all deployments serially.
   *
   * @default 1
   */
  readonly concurrency?: number;

  /**
   * Build/publish assets for a single stack in parallel
   *
   * Independent of whether stacks are being done in parallel or no.
   *
   * @default true
   */
  readonly assetParallelism?: boolean;

  /**
   * Maximum number of asset builds to run in parallel
   *
   * This setting only has an effect if `assetParallelism` is set to `true`.
   *
   * @default 1
   */
  readonly assetBuildConcurrency?: number;

  /**
   * When to build assets
   *
   * The default is the Docker-friendly default.
   *
   * @default AssetBuildTime.ALL_BEFORE_DEPLOY
   */
  readonly assetBuildTime?: AssetBuildTime;

  /**
   * Whether to use CloudFormation express mode for the current deployment
   */
  readonly express?: boolean;
}

export interface RollbackOptions {
  /**
   * Criteria for selecting stacks to deploy
   */
  readonly selector: StackSelector;

  /**
   * Name of the toolkit stack to use/deploy
   *
   * @default CDKToolkit
   */
  readonly toolkitStackName?: string;

  /**
   * Role to pass to CloudFormation for deployment
   *
   * @default - Default stack role
   */
  readonly roleArn?: string;

  /**
   * Whether to force the rollback or not
   *
   * @default false
   */
  readonly force?: boolean;

  /**
   * Logical IDs of resources to orphan
   *
   * @default - No orphaning
   */
  readonly orphanLogicalIds?: string[];

  /**
   * Whether to validate the version of the bootstrap stack permissions
   *
   * @default true
   */
  readonly validateBootstrapStackVersion?: boolean;
}

export interface OrphanOptions {
  readonly constructPath: string[];
  readonly roleArn?: string;
  readonly toolkitStackName?: string;
}

export interface ImportOptions extends CfnDeployOptions {
  /**
   * ARNs of SNS topics that CloudFormation will notify with stack related events.
   *
   * The following semantics apply (dictated by the SDK):
   *
   *  - undefined  =>  cdk ignores it, as if it wasn't supported (allows external management).
   *  - []:        =>  cdk manages it, and the user wants to wipe it out.
   *  - ['arn-1']  =>  cdk manages it, and the user wants to set it to ['arn-1'].
   *
   * @default - No notifications
   */
  readonly notificationArns?: string[];

  /**
   * Build a physical resource mapping and write it to the given file, without performing the actual import operation
   *
   * @default - No file
   */

  readonly recordResourceMapping?: string;

  /**
   * Path to a file with the physical resource mapping to CDK constructs in JSON format
   *
   * @default - No mapping file
   */
  readonly resourceMappingFile?: string;

  /**
   * Inline JSON string with the physical resource mapping
   *
   * @default - No inline mapping
   */
  readonly resourceMappingInline?: string;

  /**
   * Allow non-addition changes to the template
   *
   * @default false
   */
  readonly force?: boolean;
}

export interface DestroyOptions {
  /**
   * Criteria for selecting stacks to deploy
   */
  selector: StackSelector;

  /**
   * Whether to skip prompting for confirmation
   */
  force: boolean;

  /**
   * The arn of the IAM role to use
   */
  roleArn?: string;

  /**
   * Whether the destroy request came from a deploy.
   */
  fromDeploy?: boolean;

  /**
   * Maximum number of simultaneous destroys (dependency permitting) to execute.
   */
  concurrency?: number;

  /**
   * Whether to use CloudFormation express mode to delete the stack(s)
   */
  express?: boolean;
}

/**
 * Options for the garbage collection
 */
export interface GarbageCollectionOptions {
  /**
   * The action to perform.
   *
   * @default 'full'
   */
  readonly action: 'print' | 'tag' | 'delete-tagged' | 'full';

  /**
   * The type of the assets to be garbage collected.
   *
   * @default 'all'
   */
  readonly type: 's3' | 'ecr' | 'all';

  /**
   * Elapsed time between an asset being marked as isolated and actually deleted.
   *
   * @default 0
   */
  readonly rollbackBufferDays: number;

  /**
   * Refuse deletion of any assets younger than this number of days.
   */
  readonly createdBufferDays: number;

  /**
   * The stack name of the bootstrap stack.
   *
   * @default DEFAULT_TOOLKIT_STACK_NAME
   */
  readonly bootstrapStackName?: string;

  /**
   * Skips the prompt before actual deletion begins
   *
   * @default false
   */
  readonly confirm?: boolean;
}
export interface MigrateOptions {
  /**
   * The name assigned to the generated stack. This is also used to get
   * the stack from the user's account if `--from-stack` is used.
   */
  readonly stackName: string;

  /**
   * The target language for the generated the CDK app.
   *
   * @default typescript
   */
  readonly language?: string;

  /**
   * The local path of the template used to generate the CDK app.
   *
   * @default - Local path is not used for the template source.
   */
  readonly fromPath?: string;

  /**
   * Whether to get the template from an existing CloudFormation stack.
   *
   * @default false
   */
  readonly fromStack?: boolean;

  /**
   * The output path at which to create the CDK app.
   *
   * @default - The current directory
   */
  readonly outputPath?: string;

  /**
   * The account from which to retrieve the template of the CloudFormation stack.
   *
   * @default - Uses the account for the credentials in use by the user.
   */
  readonly account?: string;

  /**
   * The region from which to retrieve the template of the CloudFormation stack.
   *
   * @default - Uses the default region for the credentials in use by the user.
   */
  readonly region?: string;

  /**
   * Filtering criteria used to select the resources to be included in the generated CDK app.
   *
   * @default - Include all resources
   */
  readonly filter?: string[];

  /**
   * Whether to initiate a new account scan for generating the CDK app.
   *
   * @default false
   */
  readonly fromScan?: FromScan;

  /**
   * Whether to zip the generated cdk app folder.
   *
   * @default false
   */
  readonly compress?: boolean;
}

export interface RefactorOptions {
  /**
   * Whether to only show the proposed refactor, without applying it
   */
  readonly dryRun: boolean;

  /**
   * The absolute path to a file that contains overrides to the mappings
   * computed by the CLI. This file should contain a JSON object with
   * the following format:
   *
   *     {
   *       "environments": [
   *         {
   *           "account": "123456789012",
   *           "region": "us-east-1",
   *           "resources": {
   *             "Foo.OldName": "Bar.NewName",
   *           }
   *         },
   *       ]
   *     }
   *
   * where mappings are grouped by environment. The `resources` object contains
   * a mapping where each key is the source location and the value is the
   * destination location. Locations must be in the format `StackName.LogicalId`.
   * The source must refer to a location where there is a resource currently
   * deployed, while the destination must refer to a location that is not already
   * occupied by any resource.
   */
  overrideFile?: string;

  /**
   * Modifies the behavior of the `overrideFile` option by swapping source and
   * destination locations. This is useful when you want to undo a refactor
   * that was previously applied.
   */
  revert?: boolean;

  /**
   * Whether to do the refactor without prompting the user for confirmation.
   */
  force?: boolean;

  /**
   * Criteria for selecting stacks to compare with the deployed stacks in the
   * target environment.
   */
  stacks?: StackSelector;

  /**
   * A list of names of additional deployed stacks to be included in the comparison.
   */
  additionalStackNames?: string[];

  /**
   * Role to assume in the target environment before performing the refactor.
   */
  roleArn?: string;
}

/**
 * Options for the drift command
 */
export interface DriftOptions {
  /**
   * Criteria for selecting stacks to detect drift on
   */
  readonly selector: StackSelector;

  /**
   * Whether to fail with exit code 1 if drift is detected
   *
   * @default false
   */
  readonly fail?: boolean;
}

function buildParameterMap(
  parameters:
    | {
      [name: string]: string | undefined;
    }
    | undefined,
): { [name: string]: { [name: string]: string | undefined } } {
  const parameterMap: {
    [name: string]: { [name: string]: string | undefined };
  } = { '*': {} };
  for (const key in parameters) {
    if (parameters.hasOwnProperty(key)) {
      const [stack, parameter] = key.split(':', 2);
      if (!parameter) {
        parameterMap['*'][stack] = parameters[key];
      } else {
        if (!parameterMap[stack]) {
          parameterMap[stack] = {};
        }
        parameterMap[stack][parameter] = parameters[key];
      }
    }
  }

  return parameterMap;
}

/**
 * Ask the user for a yes/no confirmation
 *
 * Automatically fail the confirmation in case we're in a situation where the confirmation
 * cannot be interactively obtained from a human at the keyboard.
 */
async function askUserConfirmation(
  ioHost: CliIoHost,
  req: ActionLessRequest<ConfirmationRequest, boolean>,
  abortErrorCode: string,
  abortMessage: string,
) {
  await ioHost.withCorkedLogging(async () => {
    // The IoHost returns the answer rather than aborting; abort here on decline.
    const confirmed = await ioHost.asIoHelper().requestResponse(req);
    if (!confirmed) {
      throw new AbortError(abortErrorCode, abortMessage);
    }
  });
}

/**
 * Display a warning if there are flags that are different from the recommended value
 *
 * This happens if both of the following are true:
 *
 * - The user didn't configure the value
 * - The default value for the flag (unconfiguredBehavesLike) is different from the recommended value
 */
export async function displayFlagsMessage(ioHost: IoHelper, toolkit: InternalToolkit, cloudExecutable: CloudExecutable): Promise<void> {
  const flags = await toolkit.flags(cloudExecutable);

  // The "unconfiguredBehavesLike" information got added later. If none of the flags have this information,
  // we don't have enough information to reliably display this information without scaring users, so don't do anything.
  if (flags.every(flag => flag.unconfiguredBehavesLike === undefined)) {
    return;
  }

  const unconfiguredFlags = FlagOperations.filterNeedsAttention(flags);
  const numUnconfigured = unconfiguredFlags.length;

  if (numUnconfigured > 0) {
    await ioHost.defaults.warn(`${numUnconfigured} feature flags are not configured. Run 'cdk flags --unstable=flags' to learn more.`);
  }
}

interface WorkGraphDeploymentActionsOptions {
  readonly roleArn?: string;
  readonly force?: boolean;
  readonly stackCount?: number;
  readonly notificationArns?: string[];
  readonly rollbackConfiguration?: RollbackConfiguration;
  readonly deploymentMethod?: DeploymentMethod;
  readonly toolkitStackName?: string;
  readonly reuseAssets?: string[];
  readonly tags?: Tag[];
  readonly parameters?: { [name: string]: string | undefined };
  readonly usePreviousParameters?: boolean;
  readonly rollback?: boolean;
  readonly userAgentMetadata?: UserAgentMetadata[];
  readonly assetParallelism?: boolean;
  readonly requireApproval: RequireApproval;
  /**
   * The `--allow-change` values, when they apply to the check of `requireApproval`
   */
  readonly allowChange?: ChangeAllowance;
  readonly concurrency: number;
  readonly cloudWatchLogMonitor?: CloudWatchLogEventMonitor;
  readonly sdkProvider: SdkProvider;
  readonly express?: boolean;
}

/**
 * This class implements the callbacks for the parallel work graph executions.
 *
 * All this code used to be inlined into CdkToolkit#deploy(), but it was getting
 * too much to live in there.
 */
class WorkGraphDeploymentActions implements WorkGraphActions {
  private readonly stackOutputs: { [key: string]: any } = {};
  private readonly assetSpans: Record<string, IMessageSpan<EventResult>> = {};
  private stackCounter = 1;

  constructor(
    private readonly deployments: Deployments,
    private readonly ioHost: CliIoHost,
    private readonly stackOperations: Pick<CdkToolkit, 'destroy' | 'rollback'>,
    private readonly options: WorkGraphDeploymentActionsOptions,
  ) {
  }

  public async marker(markerNode: MarkerNode) {
    // For assets, emit IoHost messages that have been defined to start and end asset spans, which will lead to events in telemetry.
    switch (markerNode.marker.type) {
      case 'start-asset': {
        const assetSpan = await this.obtainSpan(markerNode.marker.asset);

        // Count the asset type, both on the asset-specific span and on the global COMMAND span.
        if (markerNode.marker.asset.type === 'file') {
          this.ioHost.telemetry?.commandSpan?.incCounter('fileAsset');
          assetSpan.incCounter('fileAsset');
        } else if (markerNode.marker.asset.type === 'docker') {
          this.ioHost.telemetry?.commandSpan?.incCounter('dockerAsset');
          assetSpan.incCounter('dockerAsset');
        }

        break;
      }
      case 'end-asset': {
        const assetSpan = await this.obtainSpan(markerNode.marker.asset);
        await assetSpan.end({});
        break;
      }
    }
  }

  private async obtainSpan(assetEntry: IManifestEntry): Promise<IMessageSpan<EventResult>> {
    const span = this.assetSpans[assetEntry.id.assetId];
    if (span) {
      return span;
    }
    const assetSpan = await this.ioHost.asIoHelper().span(CLI_PRIVATE_SPAN.ASSET).begin({});
    this.assetSpans[assetEntry.id.assetId] = assetSpan;
    return assetSpan;
  }

  public async buildAsset(assetNode: AssetBuildNode) {
    // Measure asset build time. Both on the global COMMAND span as well as on the asset-specific span.
    // (parallelism may cause SUM(buildAssetST) >= totalDeployTime) on the COMMAND span, indicate with [S]ub[T]ask suffix).
    using _invokeTimer = this.ioHost.telemetry?.commandSpan?.startTimer('buildAssetST');
    using _assetTimer = (await this.obtainSpan(assetNode.asset)).startTimer('buildAsset');

    await this.deployments.buildSingleAsset(
      assetNode.assetManifestArtifact,
      assetNode.assetManifest,
      assetNode.asset,
      {
        stack: assetNode.parentStack,
        roleArn: this.options.roleArn,
        stackName: assetNode.parentStack.stackName,
      },
    );
  }

  public async publishAsset(assetNode: AssetPublishNode) {
    // Measure asset publish time. Both on the global COMMAND span as well as on the asset-specific span.
    // (parallelism may cause SUM(publishAssetST) >= totalDeployTime) on the COMMAND span, indicate with [S]ub[T]ask suffix).
    using _invokeTimer = this.ioHost.telemetry?.commandSpan?.startTimer('publishAssetST');
    using _assetTimer = (await this.obtainSpan(assetNode.asset)).startTimer('publishAsset');

    await this.deployments.publishSingleAsset(assetNode.assetManifest, assetNode.asset, {
      stack: assetNode.parentStack,
      roleArn: this.options.roleArn,
      stackName: assetNode.parentStack.stackName,
      forcePublish: this.options.force,
    });
  }

  public async deployStack(stackNode: StackNode) {
    // Counter for totalDeployedStacks, to match 'totalDeployTime' timer on the COMMAND span.
    this.ioHost.telemetry?.commandSpan?.incCounter('totalDeployedStacks');

    const stack = stackNode.stack;
    if (this.options.stackCount !== 1) {
      await this.ioHost.asIoHelper().defaults.info(chalk.bold(stack.displayName));
    }

    if (!stack.environment) {
      // eslint-disable-next-line @stylistic/max-len
      throw new ToolkitError(
        'MissingEnvironment',
        `Stack ${stack.displayName} does not define an environment, and AWS credentials could not be obtained from standard locations or no region was configured.`,
      );
    }

    const resourceCount = Object.keys(stack.template.Resources || {}).length;
    if (resourceCount === 0) {
      // The generated stack has no resources
      if (!(await this.deployments.stackExists({ stack }))) {
        await this.ioHost.asIoHelper().defaults.warn('%s: stack has no resources, skipping deployment.', chalk.bold(stack.displayName));
      } else {
        await this.ioHost.asIoHelper().defaults.warn('%s: stack has no resources, deleting existing stack.', chalk.bold(stack.displayName));
        await this.stackOperations.destroy({
          selector: selectExact(stack.hierarchicalId),
          force: true,
          roleArn: this.options.roleArn,
          fromDeploy: true,
        });
      }
      return;
    }

    // Following are the same semantics we apply with respect to Notification ARNs (dictated by the SDK)
    //
    //  - undefined  =>  cdk ignores it, as if it wasn't supported (allows external management).
    //  - []:        =>  cdk manages it, and the user wants to wipe it out.
    //  - ['arn-1']  =>  cdk manages it, and the user wants to set it to ['arn-1'].
    const notificationArns = (!!this.options.notificationArns || !!stack.notificationArns)
      ? (this.options.notificationArns ?? []).concat(stack.notificationArns ?? [])
      : undefined;

    for (const notificationArn of notificationArns ?? []) {
      if (!validateSnsTopicArn(notificationArn)) {
        throw new ToolkitError('InvalidSnsTopicArn', `Notification arn ${notificationArn} is not a valid arn for an SNS topic`);
      }
    }

    // Validate and convert the rollback configuration to the shape CloudFormation expects.
    // Undefined leaves any existing rollback triggers on the stack untouched.
    const rollbackConfiguration = toCloudFormationRollbackConfiguration(this.options.rollbackConfiguration);

    const parameterMap = buildParameterMap(this.options.parameters);

    // Deploy options that are shared between change set creation and execution
    const sharedDeployOptions = {
      stack,
      deployName: stack.stackName,
      roleArn: this.options.roleArn,
      toolkitStackName: this.options.toolkitStackName,
      reuseAssets: this.options.reuseAssets,
      tags: (this.options.tags?.length ? this.options.tags : tagsForStack(stack)),
      forceDeployment: this.options.force,
      parameters: Object.assign({}, parameterMap['*'], parameterMap[stack.stackName]),
      usePreviousParameters: this.options.usePreviousParameters,
      rollback: this.options.rollback,
      notificationArns,
      rollbackConfiguration,
      userAgentMetadata: this.options.userAgentMetadata,
      assetParallelism: this.options.assetParallelism,
      express: this.options.express,
    };

    // When using change-set method, always create the change set upfront.
    // This gives us an accurate diff for approval and avoids creating it twice.
    // For non-executing deployments (prepare-change-set), this is the final result.
    const prepareResult = isChangeSetDeployment(this.options.deploymentMethod)
      ? await this.deployments.prepareStack({
        ...sharedDeployOptions,
        deploymentMethod: this.options.deploymentMethod,
        willExecuteChangeSet: isExecutingChangeSetDeployment(this.options.deploymentMethod),
      })
      : undefined;

    // Also skip the approval flow when the prepared change set is a no-op —
    // there is nothing for the user to approve. Outputs, stack ARN, and
    // timings are still emitted via the normal no-op deploy path below.
    if (this.options.requireApproval !== RequireApproval.NEVER && !prepareResult?.noOp) {
      const isDestructiveApproval = this.options.requireApproval === RequireApproval.DESTRUCTIVE;
      const allowChange = this.options.allowChange;
      // Destructive changes can be in nested stacks too, so read their templates when they decide the approval.
      // With `--allow-change` for any-change, a stack with nested stacks needs approval, so read them to find out.
      const readNestedStacks = isDestructiveApproval || this.options.requireApproval === RequireApproval.ANYCHANGE && allowChange !== undefined;
      const { deployedRootTemplate, nestedStacks } = readNestedStacks
        ? await this.deployments.readCurrentTemplateWithNestedStacks(stack)
        : { deployedRootTemplate: await this.deployments.readCurrentTemplate(stack), nestedStacks: undefined };
      const formatter = new DiffFormatter({
        templateInfo: {
          oldTemplate: deployedRootTemplate,
          newTemplate: stack,
          changeSet: prepareResult?.changeSet,
          nestedStacks,
        },
        allowChange,
      });
      const securityDiff = formatter.formatSecurityDiff();
      // Formatting the stack diff leaves out changes that are likely mangled non-ASCII characters,
      // so do that before looking for destructive changes when they decide the approval
      const stackDiff = isDestructiveApproval || allowChange ? formatter.formatStackDiff() : undefined;
      // toolkit-lib leaves the changes allowed by `--allow-change` out of the checks
      const checks = allowChange ? formatter.checkDeployResults(stackDiff!) : undefined;
      const destructiveChanges = findDestructiveChanges(formatter.displayedDiffs, formatter.constructPaths);
      const needsApproval = requiresApproval(
        this.options.requireApproval,
        checks?.permissionChanges ?? securityDiff.permissionChangeType,
        (checks?.destructiveChanges ?? destructiveChanges).length > 0,
        checks?.hasChanges ?? true,
      );
      // When approval is needed, the I5060 listener registered in `deploy()` lists the allowed changes from the request
      const report = checks && !needsApproval ? allowedChangesReport(checks, this.options.requireApproval) : undefined;
      if (report) {
        await this.ioHost.asIoHelper().defaults.info(`${chalk.bold(stack.displayName)}: ${report}`);
      }
      if (needsApproval) {
        const hasSecurityChanges = securityDiff.permissionChangeType !== PermissionChangeType.NONE;
        // Bare-fact motivation. The I5060 listener registered in `deploy()` adds
        // the `--require-approval` framing for terminal users.
        const motivation = isDestructiveApproval
          ? 'Stack includes destructive updates'
          : hasSecurityChanges
            ? 'Stack includes security-sensitive updates'
            : 'Stack includes updates';
        const diffOutput = hasSecurityChanges && !isDestructiveApproval
          ? securityDiff.formattedDiff
          : (stackDiff ?? formatter.formatStackDiff()).formattedDiff;
        await this.ioHost.asIoHelper().defaults.info(diffOutput);
        // With `--allow-change`, the I5060 listener lists the destructive changes that are not allowed
        if (isDestructiveApproval && !checks) {
          const lines = destructiveChanges.map(c => `  ${formatDestructiveChange(c)}`);
          await this.ioHost.asIoHelper().defaults.warn(`Destructive changes:\n${lines.join('\n')}\n`);
        }

        try {
          await askUserConfirmation(
            this.ioHost,
            IO.CDK_TOOLKIT_I5060.req(`${motivation}. Do you wish to deploy these changes?`, {
              motivation,
              concurrency: this.options.concurrency,
              permissionChangeType: securityDiff.permissionChangeType,
              templateDiffs: formatter.diffs,
              destructiveChanges,
              checks,
            }),
            'DeployAborted',
            'Deployment cancelled',
          );
        } catch (e) {
          if (prepareResult?.changeSet?.ChangeSetName) {
            await this.deployments.cleanupChangeSet(stack, prepareResult.changeSet.ChangeSetName);
          }
          throw e;
        }
      }
    }

    const stackIndex = this.stackCounter++;
    await this.ioHost.asIoHelper().defaults.info(`${chalk.bold(stack.displayName)}: deploying... [${stackIndex}/${this.options.stackCount}]`);
    const startDeployTime = new Date().getTime();

    // There is already a startDeployTime constant, but that does not work with telemetry.
    // We should integrate the two in the future
    const deploySpan = await this.ioHost.asIoHelper().span(CLI_PRIVATE_SPAN.DEPLOY).begin({});
    deploySpan.incCounter('resources', resourceCount);
    this.ioHost.telemetry?.commandSpan?.incCounter('totalDeployedResources', resourceCount);
    let error: ErrorDetails | undefined;
    let elapsedDeployTime = 0;
    try {
      // The prepare result is final if the change set was empty (noOp) or
      // the deployment method is non-executing (prepare-change-set).
      const prepareIsFinal = prepareResult && (prepareResult.noOp || isNonExecutingChangeSetDeployment(this.options.deploymentMethod));
      let deployResult: SuccessfulDeployStackResult | undefined = prepareIsFinal ? prepareResult : undefined;

      // Start with user config for rollback,
      // but it might change if we encounter a failed state.
      let rollback = this.options.rollback;

      // We limit the loop to 2 iterations max as defensive programming.
      // Should not be possible to happen.
      let iteration = 0;
      while (!deployResult) {
        if (++iteration > 2) {
          throw new ToolkitError('DeployLoopUnstable', 'This loop should have stabilized in 2 iterations, but didn\'t. If you are seeing this error, please report it at https://github.com/aws/aws-cdk/issues/new/choose');
        }

        const r = await this.deployments.deployStack({
          ...sharedDeployOptions,
          // On the first iteration, execute the prepared change set.
          // On retries (after rollback), create a new change set since the old one is gone.
          deploymentMethod: iteration === 1 && isExecutingChangeSetDeployment(this.options.deploymentMethod)
            ? toExecuteChangeSetDeployment(this.options.deploymentMethod)
            : this.options.deploymentMethod,
          rollback,
        });

        switch (r.type) {
          case 'did-deploy-stack':
            deployResult = r;
            break;

          case 'failpaused-need-rollback-first': {
            const motivation = r.reason === 'replacement'
              ? `Stack is in a paused fail state (${r.status}) and change includes a replacement which cannot be deployed with "--no-rollback"`
              : `Stack is in a paused fail state (${r.status}) and command line arguments do not include "--no-rollback"`;

            if (this.options.force) {
              await this.ioHost.asIoHelper().defaults.warn(`${motivation}. Rolling back first (--force).`);
            } else {
              await askUserConfirmation(
                this.ioHost,
                IO.CDK_TOOLKIT_I5050.req(`${motivation}. Roll back first and then proceed with deployment`, {
                  motivation,
                  concurrency: this.options.concurrency,
                }),
                'RollbackAborted',
                'Rollback cancelled',
              );
            }

            // Perform a rollback
            await this.stackOperations.rollback({
              selector: selectExact(stack.hierarchicalId),
              toolkitStackName: this.options.toolkitStackName,
              force: this.options.force,
            });

            // Go around through the 'while' loop again but switch rollback to true.
            rollback = true;
            break;
          }

          case 'replacement-requires-rollback': {
            const motivation = 'Change includes a replacement which cannot be deployed while rollback is disabled';

            if (this.options.force) {
              await this.ioHost.asIoHelper().defaults.warn(`${motivation}. Proceeding with deployment with rollback enabled (--force).`);
            } else {
              await askUserConfirmation(
                this.ioHost,
                IO.CDK_TOOLKIT_I5050.req(`${motivation}. Perform a deployment with rollback enabled`, {
                  concurrency: this.options.concurrency,
                  motivation,
                }),
                'ReplacementRollbackAborted',
                'Rollback cancelled',
              );
            }

            // Go around through the 'while' loop again but switch rollback to true.
            rollback = true;
            break;
          }

          default:
            throw new ToolkitError('UnexpectedDeployResult', `Unexpected result type from deployStack: ${JSON.stringify(r)}. If you are seeing this error, please report it at https://github.com/aws/aws-cdk/issues/new/choose`);
        }
      }

      const message = deployResult.noOp
        ? '✅  %s (no changes)'
        : '✅  %s';

      await this.ioHost.asIoHelper().defaults.info(chalk.green('\n' + message), stack.displayName);
      elapsedDeployTime = new Date().getTime() - startDeployTime;
      await this.ioHost.asIoHelper().defaults.info(`\n✨  Deployment time: ${formatTime(elapsedDeployTime)}s\n`);

      if (this.options.express) {
        const warning = formatExpressStabilizationWarning(deployResult.stabilizingResources, 'deploy');
        if (warning) {
          await this.ioHost.asIoHelper().notify(IO.CDK_TOOLKIT_W5902.msg(warning));
        }
      }

      if (Object.keys(deployResult.outputs).length > 0) {
        await this.ioHost.asIoHelper().defaults.info('Outputs:');

        this.stackOutputs[stack.stackName] = deployResult.outputs;
      }

      for (const name of Object.keys(deployResult.outputs).sort()) {
        const value = deployResult.outputs[name];
        await this.ioHost.asIoHelper().defaults.info(`${chalk.cyan(stack.id)}.${chalk.cyan(name)} = ${chalk.underline(chalk.cyan(value))}`);
      }

      await this.ioHost.asIoHelper().defaults.info('Stack ARN:');

      await this.ioHost.asIoHelper().defaults.result(deployResult.stackArn);
    } catch (e: any) {
      // It has to be exactly this string because an integration test tests for
      // "bold(stackname) failed: ResourceNotReady: <error>"
      const code = ToolkitError.isToolkitError(e) ? e.name : 'DeployStackFailed'; // Formerly 'DeployFailed'
      const newMessage = `❌  ${chalk.bold(stack.stackName)} failed to deploy`;
      const wrappedError = ToolkitError.withCause(code, newMessage, e);

      error = {
        name: cdkCliErrorName(wrappedError),
      };

      throw wrappedError;
    } finally {
      await deploySpan.end({ error });

      if (this.options.cloudWatchLogMonitor) {
        const foundLogGroupsResult = await findCloudWatchLogGroups(this.options.sdkProvider, asIoHelper(this.ioHost, 'deploy'), stack);
        this.options.cloudWatchLogMonitor.addLogGroups(
          foundLogGroupsResult.env,
          foundLogGroupsResult.sdk,
          foundLogGroupsResult.logGroupNames,
        );
      }
    }
  }

  public async writeOutputs(outputsFile: string) {
    fs.ensureFileSync(outputsFile);
    await fs.writeJson(outputsFile, this.stackOutputs, {
      spaces: 2,
      encoding: 'utf8',
    });
  }
}

/**
 * Whether a diff with the given changes fails, according to `--fail-on`
 */
function diffFails(failOn: RequireApproval, numStacksWithChanges: number, hasBroadeningChanges: boolean, hasDestructiveChanges: boolean): boolean {
  switch (failOn) {
    case RequireApproval.ANYCHANGE:
      return numStacksWithChanges > 0;
    case RequireApproval.BROADENING:
      return hasBroadeningChanges;
    case RequireApproval.DESTRUCTIVE:
      return hasDestructiveChanges;
    case RequireApproval.NEVER:
      return false;
  }
}

/**
 * Whether `--allow-change` values apply to the check that a `--fail-on` or `--require-approval` value runs
 *
 * Only then do the changes have to be checked by toolkit-lib.
 */
function allowsChangesFor(allowChange: string[] | undefined, requireApproval: RequireApproval | undefined): boolean {
  const check = changeCheckFor(requireApproval ?? RequireApproval.NEVER);
  return check !== undefined && (allowChange ?? []).length > 0 && new ChangeAllowance(allowChange!).appliesTo(check);
}

/**
 * The check of `--allow-change` that a `--fail-on` or `--require-approval` value runs
 */
function changeCheckFor(requireApproval: RequireApproval): ChangeCheck | undefined {
  switch (requireApproval) {
    case RequireApproval.ANYCHANGE:
      return 'any-change';
    case RequireApproval.BROADENING:
      return 'broadening';
    case RequireApproval.DESTRUCTIVE:
      return 'destructive';
    case RequireApproval.NEVER:
      return undefined;
  }
}

/**
 * The changes that are left out of a check
 */
function allowedChangesFor(allowedChanges: AllowedChanges, check: ChangeCheck): AllowedChange[] {
  switch (check) {
    case 'any-change':
      return allowedChanges.anyChange;
    case 'broadening':
      return allowedChanges.broadening;
    case 'destructive':
      return allowedChanges.destructive;
  }
}

function formatAllowedChanges(allowed: AllowedChange[]): string {
  return allowed.map(c => `  ${formatAllowedChange(c)}`).join('\n');
}

function describeAnyChangeApprovalReason(reason: AnyChangeApprovalReason): string {
  switch (reason) {
    case AnyChangeApprovalReason.NO_CHANGE_SET:
      return 'the deployment does not use a change set, which is needed to check every change';
    case AnyChangeApprovalReason.NESTED_STACKS:
      return 'the stack has nested stacks, whose change sets are not checked';
    case AnyChangeApprovalReason.OTHER_CHANGES:
      return 'the stack has other changes that are not allowed';
    case AnyChangeApprovalReason.CHANGE_SET_CHANGES:
      return 'the change set has changes that are not allowed';
  }
}

/**
 * The changes that `--allow-change` left out of the `--require-approval` check, and why approval is still required
 * if it is, for the user
 */
function allowedChangesReport(checks: ChangeCheckResults, requireApproval: RequireApproval): string | undefined {
  const check = changeCheckFor(requireApproval);
  const allowed = check ? allowedChangesFor(checks.allowedChanges, check) : [];
  if (allowed.length === 0) {
    return undefined;
  }
  const reason = check === 'any-change' && checks.hasChangesReason
    ? `Approval is still required because ${describeAnyChangeApprovalReason(checks.hasChangesReason)}.\n`
    : '';
  return `${allowed.length} change(s) allowed by --allow-change (--require-approval=${requireApproval}):\n${formatAllowedChanges(allowed)}\n${reason}`;
}

/**
 * Determine if manual approval is required or not. Requires approval for
 * - RequireApproval.ANYCHANGE, unless `--allow-change` allows every change
 * - RequireApproval.BROADENING and the changes are indeed broadening permissions
 * - RequireApproval.DESTRUCTIVE and the changes replace, delete or orphan an existing resource
 */
function requiresApproval(
  requireApproval: RequireApproval,
  permissionChangeType: PermissionChangeType,
  hasDestructiveChanges: boolean,
  hasChanges: boolean,
) {
  return requireApproval === RequireApproval.ANYCHANGE && hasChanges ||
    requireApproval === RequireApproval.BROADENING && permissionChangeType === PermissionChangeType.BROADENING ||
    requireApproval === RequireApproval.DESTRUCTIVE && hasDestructiveChanges;
}

