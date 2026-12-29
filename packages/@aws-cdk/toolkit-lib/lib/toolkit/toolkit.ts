import '../private/dispose-polyfill';
import { randomUUID } from 'node:crypto';
import * as path from 'node:path';
import * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { FeatureFlagReportProperties, PluginReportJson } from '@aws-cdk/cloud-assembly-schema';
import { ArtifactType } from '@aws-cdk/cloud-assembly-schema';
import type { TemplateDiff } from '@aws-cdk/cloudformation-diff';
import chalk from 'chalk';
import * as chokidar from 'chokidar';
import { type EventName, EVENTS } from 'chokidar/handler.js';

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
import * as fs from 'fs-extra';
import { NonInteractiveIoHost } from './non-interactive-io-host';
import type { ToolkitServices } from './private';
import { assemblyFromSource } from './private';
import { ToolkitError, AbortError } from './toolkit-error';
import type { DeployResult, DestroyResult, FeatureFlag, MinimumSeverity, RollbackResult } from './types';
import type {
  BootstrapDestroyOptions,
  BootstrapEnvironments,
  BootstrapOptions,
  BootstrapResult,
  EnvironmentBootstrapResult,
} from '../actions/bootstrap';
import { BootstrapSource } from '../actions/bootstrap';
import { AssetBuildTime, type DeployOptions } from '../actions/deploy';
import {
  buildParameterMap,
  isChangeSetDeployment,
  isExecuteChangeSetDeployment,
  isExecutingChangeSetDeployment,
  isNonExecutingChangeSetDeployment,
  type PrivateDeployOptions,
  removePublishedAssetsFromWorkGraph,
  toExecuteChangeSetDeployment,
} from '../actions/deploy/private';
import { type DestroyOptions } from '../actions/destroy';
import type { DiagnosedStack, DiagnoseOptions, DiagnoseResult } from '../actions/diagnose';
import type { DiffOptions } from '../actions/diff';
import { appendObject, prepareDiff } from '../actions/diff/private';
import type { DriftOptions, DriftResult } from '../actions/drift';
import { type ListOptions } from '../actions/list';
import type { OrphanOptions } from '../actions/orphan';
import type { PublishAssetsOptions, PublishAssetsResult } from '../actions/publish-assets';
import type { RefactorOptions } from '../actions/refactor';
import { type RollbackOptions } from '../actions/rollback';
import { type SynthOptions } from '../actions/synth';
import type { ValidateOptions, ValidateResult } from '../actions/validate';
import type { IWatcher, WatchFileOptions, WatchOptions, WatchSynthOptions, WatchValidateOptions } from '../actions/watch';
import { countAssemblyResults } from './private/count-assembly-results';
import { WATCH_EXCLUDE_DEFAULTS } from '../actions/watch/private';
import { EnvironmentAccess } from '../api';
import {
  BaseCredentials,
  type IBaseCredentialsProvider,
  type SdkBaseClientConfig,
  type SdkConfig,
} from '../api/aws-auth';
import { sdkRequestHandler } from '../api/aws-auth/awscli-compatible';
import { IoHostSdkLogger, SdkProvider, validateMaxAttempts, validateMode } from '../api/aws-auth/private';
import { Bootstrapper, destroyBootstrap } from '../api/bootstrap';
import { createAndPrintValidationReport } from '../api/change-sets';
import type { ICloudAssemblySource, StackSelector } from '../api/cloud-assembly';
import { CachedCloudAssembly, StackSelectionStrategy } from '../api/cloud-assembly';
import type { StackAssembly } from '../api/cloud-assembly/private';
import { ALL_STACKS } from '../api/cloud-assembly/private';
import { AsyncDisposableBox } from '../api/cloud-assembly/private/disposable-box';
import { CloudAssemblySourceBuilder } from '../api/cloud-assembly/source-builder';
import { combineConclusions, type StackCollection } from '../api/cloud-assembly/stack-collection';
import { Deployments } from '../api/deployments';
import { createValidationChangeSet } from '../api/deployments/cfn-api';
import { diagnoseHostMessageFromDiagnosis, violationReportFromDiagnosis } from '../api/diagnosing/diagnosis-formatting';
import { CloudFormationStackDiagnoser } from '../api/diagnosing/stack-diagnoser';
import { ChangeAllowance, DiffFormatter, findDestructiveChanges, parseAllowChange } from '../api/diff';
import { detectStackDrift } from '../api/drift';
import { DriftFormatter } from '../api/drift/drift-formatter';
import type { IIoHost, ToolkitAction } from '../api/io';
import type { ElapsedTime, IoHelper } from '../api/io/private';
import { asIoHelper, IO, SPAN, withoutColor, withoutEmojis, withTrimmedWhitespace } from '../api/io/private';
import { CloudWatchLogEventMonitor, findCloudWatchLogGroups } from '../api/logs-monitor';
import { ResourceOrphaner } from '../api/orphan/orphaner';
import { resolveStackAndConstructPaths } from '../api/orphan/private/helpers';
import { PluginHost } from '../api/plugin';
import {
  formatAmbiguousMappings,
  formatEnvironmentSectionHeader,
  formatTypedMappings,
  groupStacks,
} from '../api/refactoring';
import type { CloudFormationStack } from '../api/refactoring/cloudformation';
import { ResourceMapping, ResourceLocation } from '../api/refactoring/cloudformation';
import { RefactoringContext } from '../api/refactoring/context';
import { generateStackDefinitions } from '../api/refactoring/stack-definitions';
import { ResourceMigrator } from '../api/resource-import';
import { StackArtifactSourceTracer } from '../api/source-tracing/private/stack-source-tracing';
import { tagsForStack } from '../api/tags/private';
import { DEFAULT_TOOLKIT_STACK_NAME } from '../api/toolkit-info';
import { formatValidateResult } from '../api/validate/validate-formatting';
import type { AssetBuildNode, AssetPublishNode, Concurrency, StackNode } from '../api/work-graph';
import { WorkGraph, WorkGraphBuilder, buildDestroyWorkGraph } from '../api/work-graph';
import type { AssemblyData, RefactorResult, StackDetails, SuccessfulDeployStackResult } from '../payloads';
import { PermissionChangeType } from '../payloads';
import { formatErrorMessage, formatExpressStabilizationWarning, formatTime, obscureTemplate, serializeStructure, toCloudFormationRollbackConfiguration, validateSnsTopicArn } from '../util';
import { pLimit } from '../util/concurrency';
import { createIgnoreMatcher, watchDirectories } from '../util/glob-matcher';
import { promiseWithResolvers } from '../util/promises';

export interface ToolkitOptions {
  /**
   * The IoHost implementation, handling the inline interactions between the Toolkit and an integration.
   */
  readonly ioHost?: IIoHost;

  /**
   * Allow emojis in messages sent to the IoHost.
   *
   * @default true
   */
  readonly emojis?: boolean;

  /**
   * Whether to allow ANSI colors and formatting in IoHost messages.
   * Setting this value to `false` enforces that no color or style shows up
   * in messages sent to the IoHost.
   * Setting this value to true is a no-op; it is equivalent to the default.
   *
   * @default - Detects color from the TTY status of the IoHost
   */
  readonly color?: boolean;

  /**
   * Configuration options for the SDK.
   */
  readonly sdkConfig?: SdkConfig;

  /**
   * Name of the toolkit stack to be used.
   *
   * @default "CDKToolkit"
   */
  readonly toolkitStackName?: string;

  /**
   * Fail Cloud Assembly operations with an error if there are validation errors in the assembly with at least the indicated severity.
   *
   * @default "error"
   */
  readonly assemblyFailureAt?: MinimumSeverity;

  /**
   * The plugin host to use for loading and querying plugins
   *
   * By default, a unique instance of a plugin managing class will be used.
   *
   * Use `toolkit.pluginHost.load()` to load plugins into the plugin host from disk.
   *
   * @default - A fresh plugin host
   */
  readonly pluginHost?: PluginHost;

  /**
   * Set of unstable features to opt into. If you are using an unstable feature,
   * you must explicitly acknowledge that you are aware of the risks of using it,
   * by passing it in this set.
   */
  readonly unstableFeatures?: Array<UnstableFeature>;
}

/**
 * Names of toolkit features that are still under development, and may change in
 * the future.
 */
export type UnstableFeature = 'refactor' | 'orphan' | 'flags' | 'publish-assets' | 'diagnose' | 'validate';

/**
 * The AWS CDK Programmatic Toolkit
 */
export class Toolkit extends CloudAssemblySourceBuilder {
  /**
   * The toolkit stack name used for bootstrapping resources.
   */
  public readonly toolkitStackName: string;

  /**
   * The IoHost of this Toolkit
   */
  public readonly ioHost: IIoHost;

  /**
   * The plugin host for loading and managing plugins
   */
  public readonly pluginHost: PluginHost;

  /**
   * Cache of the internal SDK Provider instance
   */
  private sdkProviderCache?: SdkProvider;

  private baseCredentials: IBaseCredentialsProvider;

  private readonly unstableFeatures: Array<UnstableFeature>;

  private readonly assemblyFailureAt: MinimumSeverity;

  public constructor(private readonly props: ToolkitOptions = {}) {
    super();
    this.toolkitStackName = props.toolkitStackName ?? DEFAULT_TOOLKIT_STACK_NAME;
    this.assemblyFailureAt = props.assemblyFailureAt ?? 'error';

    this.pluginHost = props.pluginHost ?? new PluginHost();

    let ioHost = props.ioHost ?? new NonInteractiveIoHost();
    if (props.emojis === false) {
      ioHost = withoutEmojis(ioHost);
    }
    if (props.color === false) {
      ioHost = withoutColor(ioHost);
    }
    // After removing emojis and color, we might end up with floating whitespace at either end of the message
    // This also removes newlines that we currently emit for CLI backwards compatibility.
    this.ioHost = withTrimmedWhitespace(ioHost);

    this.baseCredentials = props.sdkConfig?.baseCredentials ?? BaseCredentials.awsCliCompatible();
    validateMaxAttempts(props.sdkConfig?.retry?.maxAttempts);
    validateMode(props.sdkConfig?.retry?.mode);
    this.unstableFeatures = props.unstableFeatures ?? [];
  }

  /**
   * Access to the AWS SDK
   * @internal
   */
  protected async sdkProvider(action: ToolkitAction): Promise<SdkProvider> {
    // @todo this needs to be different instance per action
    if (!this.sdkProviderCache) {
      const ioHelper = asIoHelper(this.ioHost, action);
      const clientConfig: SdkBaseClientConfig = {
        requestHandler: sdkRequestHandler(this.props.sdkConfig?.httpOptions?.agent),
      };

      const config = await this.baseCredentials.sdkBaseConfig(ioHelper, clientConfig);
      this.sdkProviderCache = new SdkProvider(config.credentialProvider, config.defaultRegion, {
        ioHelper,
        logger: new IoHostSdkLogger(ioHelper),
        pluginHost: this.pluginHost,
        requestHandler: clientConfig.requestHandler,
        retry: this.props.sdkConfig?.retry ?? {},
      });
    }

    return this.sdkProviderCache;
  }

  /**
   * Helper to provide the CloudAssemblySourceBuilder with required toolkit services
   * @internal
   */
  protected override async sourceBuilderServices(): Promise<ToolkitServices> {
    return {
      ioHelper: asIoHelper(this.ioHost, 'assembly'),
      sdkProvider: await this.sdkProvider('assembly'),
      pluginHost: this.pluginHost,
    };
  }

  /**
   * Bootstrap Action
   */
  public async bootstrap(environments: BootstrapEnvironments, options: BootstrapOptions = {}): Promise<BootstrapResult> {
    const startTime = Date.now();
    const results: EnvironmentBootstrapResult[] = [];

    const ioHelper = asIoHelper(this.ioHost, 'bootstrap');
    const bootstrapEnvironments = await environments.getEnvironments(this.ioHost);
    const source = options.source ?? BootstrapSource.default();
    const parameters = options.parameters;
    const bootstrapper = new Bootstrapper(source, ioHelper);
    const sdkProvider = await this.sdkProvider('bootstrap');

    const limit = pLimit(20);

    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    await Promise.all(bootstrapEnvironments.map((environment: cxapi.Environment, currentIdx) => limit(async () => {
      const bootstrapSpan = await ioHelper.span(SPAN.BOOTSTRAP_SINGLE)
        .begin(`${chalk.bold(environment.name)}: bootstrapping...`, {
          total: bootstrapEnvironments.length,
          current: currentIdx + 1,
          environment,
        });

      try {
        const bootstrapResult = await bootstrapper.bootstrapEnvironment(
          environment,
          sdkProvider,
          {
            ...options,
            toolkitStackName: this.toolkitStackName,
            source,
            parameters: parameters?.parameters,
            usePreviousParameters: parameters?.keepExistingParameters,
          },
        );

        const message = bootstrapResult.noOp
          ? `✅  ${environment.name} (no changes)`
          : `✅  ${environment.name}`;

        await ioHelper.notify(IO.CDK_TOOLKIT_I9900.msg(chalk.green('\n' + message), { environment }));

        if (options.express) {
          const warning = formatExpressStabilizationWarning(bootstrapResult.stabilizingResources, 'bootstrap');
          if (warning) {
            await ioHelper.notify(IO.CDK_TOOLKIT_W9902.msg(warning));
          }
        }

        const envTime = await bootstrapSpan.end();
        const result: EnvironmentBootstrapResult = {
          environment,
          status: bootstrapResult.noOp ? 'no-op' : 'success',
          duration: envTime.asMs,
        };
        results.push(result);
      } catch (e: any) {
        await ioHelper.notify(IO.CDK_TOOLKIT_E9900.msg(`\n ❌  ${chalk.bold(environment.name)} failed: ${formatErrorMessage(e)}`, { error: e }));
        throw e;
      }
    })));

    return {
      environments: results,
      duration: Date.now() - startTime,
    };
  }

  /**
   * Bootstrap Destroy Action
   *
   * Destroys the bootstrap stack of each environment, one environment at a time, with all assets in its
   * staging bucket and repository. Before deleting anything, it requests a confirmation (`CDK_TOOLKIT_I9110`)
   * that defaults to `false`: respond `true` to proceed. A declined confirmation throws an `AbortError`.
   */
  public async bootstrapDestroy(environments: BootstrapEnvironments, options: BootstrapDestroyOptions = {}): Promise<BootstrapResult> {
    const startTime = Date.now();
    const results: EnvironmentBootstrapResult[] = [];

    const ioHelper = asIoHelper(this.ioHost, 'bootstrap');
    const bootstrapEnvironments = await environments.getEnvironments(this.ioHost);
    const sdkProvider = await this.sdkProvider('bootstrap');

    // One environment at a time, because each one requests its own confirmation
    for (const [currentIdx, environment] of bootstrapEnvironments.entries()) {
      const destroySpan = await ioHelper.span(SPAN.BOOTSTRAP_DESTROY_SINGLE)
        .begin(`${chalk.bold(environment.name)}: destroying the bootstrap stack...`, {
          total: bootstrapEnvironments.length,
          current: currentIdx + 1,
          environment,
        });

      try {
        const destroyResult = await destroyBootstrap(environment, sdkProvider, ioHelper, {
          ...options,
          toolkitStackName: this.toolkitStackName,
        });

        const message = destroyResult.noOp
          ? `✅  ${environment.name} (no changes)`
          : `✅  ${environment.name}`;

        await ioHelper.notify(IO.CDK_TOOLKIT_I9910.msg(chalk.green('\n' + message), { environment }));

        const envTime = await destroySpan.end();
        results.push({
          environment,
          status: destroyResult.noOp ? 'no-op' : 'success',
          duration: envTime.asMs,
        });
      } catch (e: any) {
        if (!AbortError.isAbortError(e)) {
          await ioHelper.notify(IO.CDK_TOOLKIT_E9910.msg(`\n ❌  ${chalk.bold(environment.name)} failed: ${formatErrorMessage(e)}`, { error: e }));
        }
        throw e;
      }
    }

    return {
      environments: results,
      duration: Date.now() - startTime,
    };
  }

  /**
   * Synth Action
   *
   * The caller assumes ownership of the `CachedCloudAssembly` and is responsible for calling `dispose()` on
   * it after use.
   */
  public async synth(cx: ICloudAssemblySource, options: SynthOptions = {}): Promise<CachedCloudAssembly> {
    const ioHelper = asIoHelper(this.ioHost, 'synth');

    await using assembly = new AsyncDisposableBox(await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort));
    await this._synth(assembly.value, options);
    return new CachedCloudAssembly(assembly.take(), { projectRoot: cx.projectRoot });
  }

  /**
   * Helper to allow synth being called with an already-produced assembly,
   * e.g. as part of the watch action which reuses the startup assembly.
   */
  private async _synth(assembly: StackAssembly, options: SynthOptions = {}): Promise<void> {
    const ioHelper = asIoHelper(this.ioHost, 'synth');

    const stacks = await assembly.selectStacks(stacksOpt(options));
    const autoValidateStacks = options.validateStacks ? [assembly.selectStacksForValidation()] : [];

    const allStacksToValidate = stacks.concat(...autoValidateStacks);
    await allStacksToValidate.reportValidationFailuresAndThrow(this.assemblyFailureAt, ioHelper, assembly.projectRoot ?? process.cwd());

    // if we have a single stack, print it to STDOUT
    const message = `Successfully synthesized to ${chalk.blue(path.resolve(stacks.assembly.directory))}`;
    const assemblyData: AssemblyData = {
      assemblyDirectory: stacks.assembly.directory,
      stacksCount: stacks.stackCount,
      stackIds: stacks.hierarchicalIds,
    };

    if (stacks.stackCount === 1) {
      const firstStack = stacks.firstStack!;
      const template = firstStack.template;
      const obscuredTemplate = obscureTemplate(template);
      await ioHelper.notify(IO.CDK_TOOLKIT_I1901.msg(message, {
        ...assemblyData,
        stack: {
          stackName: firstStack.stackName,
          hierarchicalId: firstStack.hierarchicalId,
          template,
          stringifiedJson: serializeStructure(obscuredTemplate, true),
          stringifiedYaml: serializeStructure(obscuredTemplate, false),
        },
      }));
    } else {
      // not outputting template to stdout, let's explain things to the user a little bit...
      await ioHelper.notify(IO.CDK_TOOLKIT_I1902.msg(chalk.green(message), assemblyData));
      await ioHelper.defaults.info(`Supply a stack id (${stacks.stackArtifacts.map((s) => chalk.green(s.hierarchicalId)).join(', ')}) to display its template.`);
    }
  }

  /**
   * Diff Action
   */
  public async diff(cx: ICloudAssemblySource, options: DiffOptions = {}): Promise<{ [name: string]: TemplateDiff }> {
    const ioHelper = asIoHelper(this.ioHost, 'diff');
    const selectStacks = stacksOpt(options);
    const allowChange = options.allowChange ? new ChangeAllowance(options.allowChange) : undefined;
    await using assembly = await synthAndMeasure(ioHelper, cx, selectStacks, options.abort);

    const stacks = await assembly.selectStacks(selectStacks);
    const diffSpan = await ioHelper.span(SPAN.DIFF_STACK).begin({ stacks: selectStacks });
    const deployments = await this.deploymentsForAction('diff');

    const strict = !!options.strict;
    const contextLines = options.contextLines || 3;

    let diffs = 0;
    let securityDiffs = 0;

    const templateInfos = await prepareDiff(diffSpan.asHelper, stacks, deployments, await this.sdkProvider('diff'), options);
    const templateDiffs: { [name: string]: TemplateDiff } = {};
    for (const templateInfo of templateInfos) {
      const formatter = new DiffFormatter({ templateInfo, allowChange });
      const stackDiff = formatter.formatStackDiff({ strict, contextLines });

      // Security Diff
      const securityDiff = formatter.formatSecurityDiff();
      const formattedSecurityDiff = securityDiff.permissionChangeType !== PermissionChangeType.NONE ? stackDiff.formattedDiff : undefined;
      // We only warn about BROADENING changes, which leave out the ones that `allowChange` allows
      const warnedPermissionChangeType = allowChange ? securityDiff.checkedPermissionChangeType : securityDiff.permissionChangeType;
      if (warnedPermissionChangeType == PermissionChangeType.BROADENING) {
        const warningMessage = 'This deployment will make potentially sensitive changes according to your current security approval level.\nPlease confirm you intend to make the following modifications:\n';
        await diffSpan.notify(IO.CDK_TOOLKIT_W4003.msg(warningMessage));
        await diffSpan.notify(IO.CDK_TOOLKIT_I4004.msg(securityDiff.formattedDiff));
      }

      // Stack Diff
      diffs += stackDiff.numStacksWithChanges;
      securityDiffs += securityDiff.numStacksWithChanges;
      appendObject(templateDiffs, formatter.diffs);
      await diffSpan.notify(IO.CDK_TOOLKIT_I4002.msg(stackDiff.formattedDiff, {
        stack: templateInfo.newTemplate,
        diffs: formatter.diffs,
        numStacksWithChanges: stackDiff.numStacksWithChanges,
        numStacksWithSecurityChanges: securityDiff.numStacksWithChanges,
        permissionChanges: securityDiff.permissionChangeType,
        destructiveChanges: findDestructiveChanges(formatter.displayedDiffs, formatter.constructPaths),
        terminationProtectionChange: stackDiff.terminationProtectionChange,
        formattedDiff: {
          diff: stackDiff.formattedDiff,
          security: formattedSecurityDiff,
        },
        checks: allowChange ? formatter.checkResults(stackDiff) : undefined,
      }));
    }

    await diffSpan.end(`✨ Number of stacks with differences: ${diffs}`, {
      numStacksWithChanges: diffs,
      numStacksWithSecurityChanges: securityDiffs,
      diffs: templateDiffs,
      unmatchedAllowChange: allowChange?.unmatchedRules,
    });

    return templateDiffs;
  }

  /**
   * Drift Action
   */
  public async drift(cx: ICloudAssemblySource, options: DriftOptions = {}): Promise<{ [name: string]: DriftResult }> {
    const ioHelper = asIoHelper(this.ioHost, 'drift');
    const selectStacks = stacksOpt(options);
    await using assembly = await synthAndMeasure(ioHelper, cx, selectStacks, options.abort);

    const stacks = await assembly.selectStacks(selectStacks);

    const driftSpan = await ioHelper.span(SPAN.DRIFT_APP).begin({ stacks: selectStacks });
    const allDriftResults: { [name: string]: DriftResult } = {};
    const unavailableDrifts = [];
    const envs = new EnvironmentAccess(await this.sdkProvider('drift'), this.toolkitStackName, ioHelper);

    for (const stack of stacks.stackArtifacts) {
      const cfn = (await envs.accessStackForLookupBestEffort(stack)).sdk.cloudFormation();
      const driftResults = await detectStackDrift(cfn, driftSpan.asHelper, stack.stackName);

      if (!driftResults.StackResourceDrifts) {
        const stackName = stack.displayName ?? stack.stackName;
        unavailableDrifts.push(stackName);
        await driftSpan.notify(IO.CDK_TOOLKIT_W4591.msg(`${stackName}: No drift results available`, { stack }));
        continue;
      }

      const formatter = new DriftFormatter({ stack, resourceDrifts: driftResults.StackResourceDrifts });
      const driftOutput = formatter.formatStackDrift();
      const stackDrift = {
        numResourcesWithDrift: driftOutput.numResourcesWithDrift,
        numResourcesUnchecked: driftOutput.numResourcesUnchecked,
        formattedDrift: {
          unchanged: driftOutput.unchanged,
          unchecked: driftOutput.unchecked,
          modified: driftOutput.modified,
          deleted: driftOutput.deleted,
        },
      };
      allDriftResults[formatter.stackName] = stackDrift;

      // header
      await driftSpan.defaults.info(driftOutput.stackHeader);

      // print the different sections at different levels
      if (driftOutput.unchanged) {
        await driftSpan.defaults.debug(driftOutput.unchanged);
      }
      if (driftOutput.unchecked) {
        await driftSpan.defaults.debug(driftOutput.unchecked);
      }
      if (driftOutput.modified) {
        await driftSpan.defaults.info(driftOutput.modified);
      }
      if (driftOutput.deleted) {
        await driftSpan.defaults.info(driftOutput.deleted);
      }

      // main stack result
      await driftSpan.notify(IO.CDK_TOOLKIT_I4590.msg(driftOutput.summary, {
        stack,
        drift: stackDrift,
      }));
    }

    // print summary
    const totalDrifts = Object.values(allDriftResults).reduce((total, current) => total + (current.numResourcesWithDrift ?? 0), 0);
    const totalUnchecked = Object.values(allDriftResults).reduce((total, current) => total + (current.numResourcesUnchecked ?? 0), 0);
    await driftSpan.end(`\n✨  Number of resources with drift: ${totalDrifts}${totalUnchecked ? ` (${totalUnchecked} unchecked)` : ''}`);
    if (unavailableDrifts.length) {
      await driftSpan.defaults.warn(`\n⚠️  Failed to check drift for ${unavailableDrifts.length} stack(s). Check log for more details.`);
    }

    return allDriftResults;
  }

  /**
   * Publish Assets Action
   *
   * Publishes assets for the selected stacks without deploying
   */
  public async publishAssets(cx: ICloudAssemblySource, options: PublishAssetsOptions = {}): Promise<PublishAssetsResult> {
    this.requireUnstableFeature('publish-assets');

    const ioHelper = asIoHelper(this.ioHost, 'publish-assets');
    const selectStacks = stacksOpt(options);
    await using assembly = await synthAndMeasure(ioHelper, cx, selectStacks, options.abort);

    const stackCollection = await assembly.selectStacks(selectStacks);
    await stackCollection.reportValidationFailuresAndThrow(this.assemblyFailureAt, ioHelper, cx.projectRoot ?? process.cwd());

    if (stackCollection.stackCount === 0) {
      await ioHelper.notify(IO.CDK_TOOLKIT_E5001.msg('No stacks selected'));
      return {
        publishedAssets: [],
      };
    }

    const deployments = await this.deploymentsForAction('publish-assets');

    const stacks = stackCollection.stackArtifacts;
    const stacksAndTheirAssetManifests = stacks.flatMap((stack) => [
      stack,
      ...stack.dependencies.filter(x => cxapi.AssetManifestArtifact.isAssetManifestArtifact(x)),
    ]);

    const workGraph = new WorkGraphBuilder(
      ioHelper,
      true, // prebuild all assets
    ).build(stacksAndTheirAssetManifests);

    if (!options.force) {
      await removePublishedAssetsFromWorkGraph(workGraph, deployments, options);
    }

    const assetNodes = Object.values(workGraph.nodes)
      .filter((n): n is AssetPublishNode => n.type === 'asset-publish');

    if (assetNodes.length === 0) {
      await ioHelper.notify(IO.CDK_TOOLKIT_I9400.msg(chalk.green('\n✨  All assets are already published\n')));
      return {
        publishedAssets: [],
      };
    }

    const assets = assetNodes.map(n => n.asset);
    await ioHelper.notify(IO.CDK_TOOLKIT_I9401.msg('Publishing assets', { assets }));

    const concurrency = options.concurrency ?? 4;
    const graphConcurrency: Concurrency = {
      'stack': 1,
      'asset-build': concurrency,
      'asset-publish': concurrency,
      'marker': 1,
    };

    await workGraph.doParallel(graphConcurrency, {
      // No-op: we're only publishing assets, not deploying
      deployStack: WorkGraph.NOOP,
      buildAsset: this.createBuildAssetFunction(ioHelper, deployments, undefined),
      publishAsset: this.createPublishAssetFunction(ioHelper, deployments, undefined, options.force),
      marker: WorkGraph.NOOP,
    });

    await ioHelper.notify(IO.CDK_TOOLKIT_I9402.msg(chalk.green('\n✨  Assets published successfully\n'), { assets }));

    return {
      publishedAssets: assets,
    };
  }

  /**
   * List Action
   *
   * List selected stacks and their dependencies
   */
  public async list(cx: ICloudAssemblySource, options: ListOptions = {}): Promise<StackDetails[]> {
    const ioHelper = asIoHelper(this.ioHost, 'list');
    const selectStacks = stacksOpt(options);
    await using assembly = await synthAndMeasure(ioHelper, cx, selectStacks, options.abort);

    const stackCollection = await assembly.selectStacks(selectStacks);
    const stacks = stackCollection.withDependencies();
    const message = stacks.map(s => s.id).join('\n');

    await ioHelper.notify(IO.CDK_TOOLKIT_I2901.msg(message, { stacks }));
    return stacks;
  }

  /**
   * Try to find the root causes for deployment failures of the given stacks.
   *
   * Both emits the diagnosis results over the IO host as they are coming in, as well
   * as returns all of them as the result of the function.
   *
   * NOTE: The Cloud Assembly Source **should** be configured with `debug: true` to add
   * the maximum number of diagnostics.
   */
  public async diagnose(cx: ICloudAssemblySource, options: DiagnoseOptions = {}): Promise<DiagnoseResult> {
    this.requireUnstableFeature('diagnose');

    const ioHelper = asIoHelper(this.ioHost, 'diagnose');
    const selectStacks = stacksOpt(options);
    await using assembly = await synthAndMeasure(ioHelper, cx, selectStacks, options.abort);
    const stackCollection = await assembly.selectStacks(selectStacks);
    const envs = new EnvironmentAccess(await this.sdkProvider('diagnose'), options.toolkitStackName ?? DEFAULT_TOOLKIT_STACK_NAME, ioHelper);

    // Do stacks in parallel, for speed.
    const limit = pLimit(options.concurrency ?? 10);

    // eslint-disable-next-line @cdklabs/promiseall-no-unbounded-parallelism
    const stacks = await Promise.all(stackCollection.stackArtifacts.map((stack) => limit(async () => {
      const stackEnv = await envs.accessStackForLookupBestEffort(stack);

      const diagnoser = new CloudFormationStackDiagnoser({
        sdk: stackEnv.sdk,
        envResources: stackEnv.resources,
        sourceTracer: new StackArtifactSourceTracer(stack),
        ioHelper,
        topLevelStackHierarchicalId: stack.hierarchicalId,
        additionalExplorationSdkProvider: () => Promise.resolve(stackEnv.sdk),
        fetchHookFailureDetails: true,
        includeWarnings: true,
      });
      const diagnosis = await diagnoser.diagnoseFromFresh(stack.stackName);

      const ret: DiagnosedStack = {
        stackName: stack.stackName,
        hierarchicalId: stack.hierarchicalId,
        result: diagnosis.result,
      };

      await this.ioHost.notify({
        action: 'diagnose',
        ...diagnoseHostMessageFromDiagnosis(ret, cx.projectRoot ?? process.cwd()),
      });

      return ret;
    })));

    return { stacks };
  }

  /**
   * Validate Action
   *
   * Synthesizes the CDK app and reads the policy validation report
   * from the cloud assembly output directory.
   */
  public async validate(cx: ICloudAssemblySource, options: ValidateOptions = {}): Promise<ValidateResult> {
    const ioHelper = asIoHelper(this.ioHost, 'validate');
    await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);
    return await this._validate(assembly, options);
  }

  /**
   * Helper to allow validate being called with an already-produced assembly,
   * e.g. as part of the watch action which reuses the startup assembly.
   */
  private async _validate(assembly: StackAssembly, options: ValidateOptions = {}): Promise<ValidateResult> {
    const ioHelper = asIoHelper(this.ioHost, 'validate');
    const selectStacks = stacksOpt(options);

    const stacks = await assembly.selectStacks(selectStacks);

    const reports = await stacks.unifiedValidationReport();

    // Online validation: submit templates to CloudFormation for early validation
    let hasOnlineWarnings = false;
    if (options.online ?? true) {
      const deployments = await this.deploymentsForAction('validate');

      const onlineReport = await this.validateOnline(ioHelper, stacks, deployments, options);
      if (onlineReport) {
        reports.push(onlineReport);
        hasOnlineWarnings = onlineReport.violations.some((v) => v.severity === 'warning');
      }
    }

    const hasAnythingToReport = reports.some(report => (report.violations && report.violations.length > 0) || report.preamble);

    const result: ValidateResult = {
      conclusion: combineConclusions(reports),
      title: undefined,
      pluginReports: reports,
    };

    if (!hasAnythingToReport) {
      await ioHelper.notify(IO.CDK_TOOLKIT_I9600.msg('Validation did not find any problems.', result));
    } else {
      const projectRoot = assembly.projectRoot ?? process.cwd();
      // CloudFormation warnings can't be acknowledged one by one, only all of them at once
      const hint = hasOnlineWarnings ? ["Acknowledge all CloudFormation warnings with '--no-online-warnings'"] : [];
      await ioHelper.notify(IO.CDK_TOOLKIT_E9600.msg([formatValidateResult(projectRoot, result), ...hint].join('\n\n'), result));
    }

    return result;
  }

  private async validateOnline(
    ioHelper: IoHelper,
    stacks: StackCollection,
    deployments: Deployments,
    validateOptions: ValidateOptions,
  ): Promise<PluginReportJson | undefined> {
    const reports: PluginReportJson[] = [];
    const preambles: string[] = [];

    for (const stack of stacks.stackArtifacts) {
      try {
        const report = await createValidationChangeSet(ioHelper, {
          deployments,
          stack,
          parameters: {},
          uuid: randomUUID(),
          failOnError: true,
          includeWarnings: validateOptions.onlineWarnings ?? true,
        });

        const stackReport = violationReportFromDiagnosis(report.diagnosis.result);
        reports.push(stackReport);
        if (stackReport.preamble) {
          preambles.push(`Stack ${stack.hierarchicalId}: ${stackReport.preamble}`);
        }
      } catch (e: any) {
        await ioHelper.notify(IO.CDK_TOOLKIT_W9602.msg(`Online validation could not be completed for stack '${stack.hierarchicalId}': ${e.message}`));
      }
    }

    const mergedReport: PluginReportJson = {
      pluginName: 'CloudFormation',
      violations: reports.flatMap(report => report.violations ?? []),
      conclusion: reports.some(report => report.conclusion === 'failure') ? 'failure' : 'success',
      ...(preambles.length > 0 ? { preamble: preambles.join('\n') } : {}),
    };

    return mergedReport.violations.length > 0 || mergedReport.preamble ? mergedReport : undefined;
  }

  /**
   * Deploy Action
   *
   * Deploys the selected stacks into an AWS account
   */
  public async deploy(cx: ICloudAssemblySource, options: DeployOptions = {}): Promise<DeployResult> {
    const ioHelper = asIoHelper(this.ioHost, 'deploy');
    // Fail on invalid values before synthesis
    options.allowChange?.forEach(value => parseAllowChange(value));
    await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);

    return await this._deploy(assembly, 'deploy', assembly.synthDuration, options);
  }

  /**
   * Helper to allow deploy being called as part of the watch action.
   */
  private async _deploy(assembly: StackAssembly, action: 'deploy' | 'watch', synthDuration: ElapsedTime, options: PrivateDeployOptions = {}): Promise<DeployResult> {
    const ioHelper = asIoHelper(this.ioHost, action);
    const selectStacks = stacksOpt(options);
    const allowChange = options.allowChange ? new ChangeAllowance(options.allowChange) : undefined;
    const stackCollection = await assembly.selectStacks(selectStacks);
    await stackCollection.reportValidationFailuresAndThrow(this.assemblyFailureAt, ioHelper, process.cwd());

    const ret: DeployResult = {
      stacks: [],
    };

    if (stackCollection.stackCount === 0) {
      await ioHelper.notify(IO.CDK_TOOLKIT_E5001.msg('This app contains no stacks'));
      return ret;
    }

    const deployments = await this.deploymentsForAction('deploy');

    if (!isExecuteChangeSetDeployment(options.deploymentMethod)) {
      const migrator = new ResourceMigrator({ deployments, ioHelper });
      await migrator.tryMigrateResources(stackCollection, options);
    }

    const parameterMap = buildParameterMap(options.parameters?.parameters);

    if (options.deploymentMethod?.method === 'hotswap') {
      await ioHelper.notify(IO.CDK_TOOLKIT_W5400.msg([
        '⚠️ Hotswap deployments deliberately introduce CloudFormation drift to speed up deployments',
        '⚠️ They should only be used for development - never use them for your production Stacks!',
      ].join('\n')));
    }

    const stacks = stackCollection.stackArtifacts;
    const stackOutputs: { [key: string]: any } = {};
    const outputsFile = options.outputsFile;

    const { buildAsset, publishAsset } = (() => {
      if (isExecuteChangeSetDeployment(options.deploymentMethod)) {
        // No-op: assets are already published
        return {
          buildAsset: WorkGraph.NOOP,
          publishAsset: WorkGraph.NOOP,
        };
      }

      return {
        buildAsset: this.createBuildAssetFunction(ioHelper, deployments, options.roleArn),
        publishAsset: this.createPublishAssetFunction(ioHelper, deployments, options.roleArn, options.forceAssetPublishing),
      };
    })();

    const deployStack = async (stackNode: StackNode) => {
      const stack = stackNode.stack;
      if (stackCollection.stackCount !== 1) {
        await ioHelper.defaults.info(chalk.bold(stack.displayName));
      }

      if (!stack.environment) {
        throw new ToolkitError(
          'StackEnvironmentMissing',
          `Stack ${stack.displayName} does not define an environment, and AWS credentials could not be obtained from standard locations or no region was configured.`,
        );
      }

      // The generated stack has no resources
      const resourceCount = Object.keys(stack.template.Resources || {}).length;
      if (resourceCount === 0) {
        // stack is empty and doesn't exist => do nothing
        const stackExists = await deployments.stackExists({ stack });
        if (!stackExists) {
          return ioHelper.notify(IO.CDK_TOOLKIT_W5021.msg(`${chalk.bold(stack.displayName)}: stack has no resources, skipping deployment.`));
        }

        // stack is empty, but exists => delete
        await ioHelper.notify(IO.CDK_TOOLKIT_W5022.msg(`${chalk.bold(stack.displayName)}: stack has no resources, deleting existing stack.`));
        await this._destroy(assembly, 'deploy', {
          stacks: { patterns: [stack.hierarchicalId], strategy: StackSelectionStrategy.PATTERN_MUST_MATCH_SINGLE },
          roleArn: options.roleArn,
        });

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

      // Rollback triggers follow the same semantics as Notification ARNs:
      //
      //  - undefined  =>  cdk ignores it, leaving any existing triggers in place.
      //  - { triggers: [] }  =>  cdk manages it, clearing any existing triggers.
      //  - { triggers: [...] }  =>  cdk sets the triggers to the provided list.
      const rollbackConfiguration = toCloudFormationRollbackConfiguration(options.rollbackConfiguration);

      // Deploy options that are shared between change set creation and execution
      const sharedDeployOptions = {
        stack,
        deployName: stack.stackName,
        roleArn: options.roleArn,
        toolkitStackName: this.toolkitStackName,
        reuseAssets: options.reuseAssets,
        tags: options.tags?.length ? options.tags : tagsForStack(stack),
        forceDeployment: options.forceDeployment,
        parameters: Object.assign({}, parameterMap['*'], parameterMap[stack.stackName]),
        usePreviousParameters: options.parameters?.keepExistingParameters,
        rollback: options.rollback,
        notificationArns,
        rollbackConfiguration,
        userAgentMetadata: options.userAgentMetadata,
        assetParallelism: options.assetParallelism,
        express: options.express,
        stackEventPollingInterval: options.stackEventPollingInterval,
      };

      // When using change-set method, always create the change set upfront.
      // This gives us an accurate diff for approval and avoids creating it twice.
      // For non-executing deployments (prepare-change-set), this is the final result.
      const prepareResult = isChangeSetDeployment(options.deploymentMethod)
        ? await deployments.prepareStack({
          ...sharedDeployOptions,
          deploymentMethod: options.deploymentMethod,
          willExecuteChangeSet: isExecutingChangeSetDeployment(options.deploymentMethod),
        })
        : undefined;

      // Skip the approval prompt entirely when the prepared change set has no
      // changes — there is nothing for the user to approve. Outputs, stack ARN,
      // and timings are still emitted via the normal no-op deploy path below.
      if (!prepareResult?.noOp) {
        // Nested stacks are included, so that changes to their resources are part of the diff and destructive changes
        const { deployedRootTemplate, nestedStacks } = await deployments.readCurrentTemplateWithNestedStacks(stack);

        // For execute-change-set, describe the existing change set so we can show an accurate diff
        const diffChangeSet = isExecuteChangeSetDeployment(options.deploymentMethod)
          ? (await deployments.describeChangeSet(
            stack, options.deploymentMethod.changeSetName, deployedRootTemplate, prepareResult?.stackArn,
          )).changeSet
          : prepareResult?.changeSet;
        const formatter = new DiffFormatter({
          templateInfo: {
            oldTemplate: deployedRootTemplate,
            newTemplate: stack,
            changeSet: diffChangeSet,
            nestedStacks,
          },
          allowChange,
        });

        const securityDiff = formatter.formatSecurityDiff();
        const stackDiff = formatter.formatStackDiff();
        const checks = allowChange ? formatter.checkDeployResults(stackDiff) : undefined;

        // Send a request response with the diff as part of the message,
        // and the template diff as data. The IoHost decides how to handle the
        // request — interactively prompt the user, auto-confirm, or suppress.
        const hasSecurityChanges = securityDiff.permissionChangeType !== PermissionChangeType.NONE;
        const deployMotivation = hasSecurityChanges
          ? 'Stack includes security-sensitive updates'
          : 'Stack includes updates';
        const diffOutput = hasSecurityChanges ? securityDiff.formattedDiff : stackDiff.formattedDiff;
        const deployQuestion = `${diffOutput}\n\n${deployMotivation}. Do you wish to deploy these changes?`;
        const deployConfirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I5060.req(deployQuestion, {
          motivation: deployMotivation,
          concurrency,
          permissionChangeType: securityDiff.permissionChangeType,
          templateDiffs: formatter.diffs,
          destructiveChanges: findDestructiveChanges(formatter.displayedDiffs, formatter.constructPaths),
          checks,
        }));
        if (!deployConfirmed) {
          if (prepareResult?.changeSet?.ChangeSetName) {
            await deployments.cleanupChangeSet(stack, prepareResult.changeSet.ChangeSetName, options.stackEventPollingInterval);
          }
          throw new AbortError('DeployAborted', 'Deployment cancelled');
        }
      }

      const stackIndex = stacks.indexOf(stack) + 1;
      const deploySpan = await ioHelper.span(SPAN.DEPLOY_STACK)
        .begin(`${chalk.bold(stack.displayName)}: deploying... [${stackIndex}/${stackCollection.stackCount}]`, {
          total: stackCollection.stackCount,
          current: stackIndex,
          stack,
        });
      deploySpan.incCounter('resources', resourceCount);

      let deployDuration;
      try {
        const prepareIsFinal = prepareResult && (prepareResult.noOp || isNonExecutingChangeSetDeployment(options.deploymentMethod));
        let deployResult: SuccessfulDeployStackResult | undefined = prepareIsFinal ? prepareResult : undefined;

        let rollback = options.rollback;
        let iteration = 0;
        while (!deployResult) {
          if (++iteration > 2) {
            throw new ToolkitError('DeployLoopUnstable', 'This loop should have stabilized in 2 iterations, but didn\'t. If you are seeing this error, please report it at https://github.com/aws/aws-cdk/issues/new/choose');
          }

          const r = await deployments.deployStack({
            ...sharedDeployOptions,
            // On the first iteration, execute the prepared change set.
            // On retries (after rollback), create a new change set since the old one is gone.
            deploymentMethod: iteration === 1 && isExecutingChangeSetDeployment(options.deploymentMethod)
              ? toExecuteChangeSetDeployment(options.deploymentMethod)
              : options.deploymentMethod,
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
              const question = `${motivation}. Perform a deployment with rollback enabled`;

              const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I5050.req(question, {
                motivation,
                concurrency,
              }));
              if (!confirmed) {
                throw new AbortError('RollbackAborted', 'Rollback cancelled');
              }

              // Perform a rollback
              await this._rollback(assembly, action, {
                stacks: {
                  patterns: [stack.hierarchicalId],
                  strategy: StackSelectionStrategy.PATTERN_MUST_MATCH_SINGLE,
                },
                orphanFailedResources: options.orphanFailedResourcesDuringRollback,
              });

              // Go around through the 'while' loop again but switch rollback to true.
              rollback = true;
              break;
            }

            case 'replacement-requires-rollback': {
              const motivation = 'Change includes a replacement which cannot be deployed while rollback is disabled';
              const question = `${motivation}. Perform a deployment with rollback enabled`;

              const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I5050.req(question, {
                motivation,
                concurrency,
              }));
              if (!confirmed) {
                throw new AbortError('ReplacementRollbackAborted', 'Rollback cancelled');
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
          ? `✅  ${stack.displayName} (no changes)`
          : `✅  ${stack.displayName}`;

        await ioHelper.notify(IO.CDK_TOOLKIT_I5900.msg(chalk.green('\n' + message), deployResult));
        deployDuration = await deploySpan.timing(IO.CDK_TOOLKIT_I5000);

        if (options.express) {
          const warning = formatExpressStabilizationWarning(deployResult.stabilizingResources, 'deploy');
          if (warning) {
            await ioHelper.notify(IO.CDK_TOOLKIT_W5902.msg(warning));
          }
        }

        if (Object.keys(deployResult.outputs).length > 0) {
          const buffer = ['Outputs:'];
          stackOutputs[stack.stackName] = deployResult.outputs;

          for (const name of Object.keys(deployResult.outputs).sort()) {
            const value = deployResult.outputs[name];
            buffer.push(`${chalk.cyan(stack.id)}.${chalk.cyan(name)} = ${chalk.underline(chalk.cyan(value))}`);
          }
          await ioHelper.notify(IO.CDK_TOOLKIT_I5901.msg(buffer.join('\n')));
        }
        await ioHelper.notify(IO.CDK_TOOLKIT_I5901.msg(`Stack ARN:\n${deployResult.stackArn}`));

        ret.stacks.push({
          stackName: stack.stackName,
          environment: {
            account: stack.environment.account,
            region: stack.environment.region,
          },
          stackArn: deployResult.stackArn,
          outputs: deployResult.outputs,
          hierarchicalId: stack.hierarchicalId,
          deleteFailures: deployResult.deleteFailures,
        });
      } catch (e: any) {
        // It has to be exactly this string because an integration test tests for
        // "bold(stackname) failed: ResourceNotReady: <error>"
        const code = ToolkitError.isToolkitError(e) ? e.name : 'DeployStackFailed';
        const newMessage = [`❌  ${chalk.bold(stack.stackName)} failed:`, ...(e.name ? [`${e.name}:`] : []), e.message].join(' ');
        // Keep the original error as cause, so that specific errors (such as a `BootstrapError`) remain discoverable
        throw ToolkitError.withCause(code, newMessage, e);
      } finally {
        if (options.traceLogs) {
          // deploy calls that originate from watch will come with their own cloudWatchLogMonitor
          const cloudWatchLogMonitor = options.cloudWatchLogMonitor ?? new CloudWatchLogEventMonitor({ ioHelper });
          const foundLogGroupsResult = await findCloudWatchLogGroups(await this.sdkProvider('deploy'), ioHelper, stack);
          cloudWatchLogMonitor.addLogGroups(
            foundLogGroupsResult.env,
            foundLogGroupsResult.sdk,
            foundLogGroupsResult.logGroupNames,
          );
          await ioHelper.notify(IO.CDK_TOOLKIT_I5031.msg(`The following log groups are added: ${foundLogGroupsResult.logGroupNames}`));
        }

        // If an outputs file has been specified, create the file path and write stack outputs to it once.
        // Outputs are written after all stacks have been deployed. If a stack deployment fails,
        // all of the outputs from successfully deployed stacks before the failure will still be written.
        if (outputsFile) {
          fs.ensureFileSync(outputsFile);
          await fs.writeJson(outputsFile, stackOutputs, {
            spaces: 2,
            encoding: 'utf8',
          });
        }
      }
      const duration = synthDuration.asMs + (deployDuration?.asMs ?? 0);
      await deploySpan.end(`\n✨  Total time: ${formatTime(duration)}s\n`, { duration });
    };

    const assetBuildTime = options.assetBuildTime ?? AssetBuildTime.ALL_BEFORE_DEPLOY;
    const prebuildAssets = assetBuildTime === AssetBuildTime.ALL_BEFORE_DEPLOY;
    const concurrency = options.concurrency || 1;

    const stacksAndTheirAssetManifests = stacks.flatMap((stack) => [
      stack,
      ...stack.dependencies.filter(x => cxapi.AssetManifestArtifact.isAssetManifestArtifact(x)),
    ]);
    const workGraph = new WorkGraphBuilder(ioHelper, prebuildAssets).build(stacksAndTheirAssetManifests);

    // Unless we are running with '--force', skip already published assets
    if (!options.forceAssetPublishing) {
      await removePublishedAssetsFromWorkGraph(workGraph, deployments, options);
    }

    const graphConcurrency: Concurrency = {
      'stack': concurrency,
      'asset-build': (options.assetParallelism ?? true) ? options.assetBuildConcurrency ?? 1 : 1, // This will be CPU-bound/memory bound, mostly matters for Docker builds
      'asset-publish': (options.assetParallelism ?? true) ? 8 : 1, // This will be I/O-bound, 8 in parallel seems reasonable
      'marker': 1,
    };

    await workGraph.doParallel(graphConcurrency, {
      deployStack,
      buildAsset,
      publishAsset,
      // Markers are only used for telemetry, and the toolkit-lib isn't currently collecting any, so NOOP is fine.
      marker: WorkGraph.NOOP,
    });

    return ret;
  }

  /**
   * Watch Action
   *
   * Continuously observe project files and deploy the selected stacks
   * automatically when changes are detected. Defaults to hotswap deployments.
   *
   * @deprecated Use `watchDeploy()` instead.
   */
  public async watch(cx: ICloudAssemblySource, options: WatchOptions = {}): Promise<IWatcher> {
    return this.watchDeploy(cx, options);
  }

  /**
   * Continuously observe project files and deploy the selected stacks
   * automatically when changes are detected. Defaults to hotswap deployments.
   *
   * This function returns immediately, starting a watcher in the background.
   */
  public async watchDeploy(cx: ICloudAssemblySource, options: WatchOptions = {}): Promise<IWatcher> {
    const ioHelper = asIoHelper(this.ioHost, 'watch');
    const cloudWatchLogMonitor = options.traceLogs ? new CloudWatchLogEventMonitor({ ioHelper }) : undefined;

    return this._watch(cx, options, {
      command: 'cdk deploy',
      activity: 'deployment',
      invoke: async (initialAssembly) => {
        // The first invocation reuses the assembly produced at watch startup
        // (it is fresh by definition: no file has changed yet). Subsequent
        // invocations are triggered by file changes and re-produce the
        // assembly so the changes are picked up.
        if (initialAssembly) {
          await this.invokeDeployFromWatch(initialAssembly, options, cloudWatchLogMonitor);
          return;
        }
        await using assembly = await assemblyFromSource(ioHelper, cx, { cache: false });
        await this.invokeDeployFromWatch(assembly, options, cloudWatchLogMonitor);
      },
      onBatchStart: async () => cloudWatchLogMonitor?.deactivate(),
      onBatchEnd: async () => cloudWatchLogMonitor?.activate(),
      onDispose: async () => cloudWatchLogMonitor?.deactivate(),
    });
  }

  /**
   * Continuously observe project files and re-synthesize the selected stacks
   * automatically when changes are detected.
   *
   * Never deploys: each iteration re-synthesizes the app to the cloud assembly
   * output directory and runs the same checks as the `synth` action.
   *
   * This function returns immediately, starting a watcher in the background.
   */
  public async watchSynth(cx: ICloudAssemblySource, options: WatchSynthOptions = {}): Promise<IWatcher> {
    const ioHelper = asIoHelper(this.ioHost, 'synth');

    return this._watch(cx, options, {
      command: 'cdk synth',
      activity: 'synthesis',
      // `_watch` runs this inside `invokeSafe`, which reports (and swallows)
      // failures so the loop survives synth errors while the user is mid-edit.
      invoke: async (initialAssembly) => {
        // Reuse the initial assembly, for the same reason as watchDeploy()
        if (initialAssembly) {
          await this._synth(initialAssembly, options);
          return;
        }
        await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);
        await this._synth(assembly, options);
      },
    });
  }

  /**
   * Continuously observe project files and validate the selected stacks
   * automatically when changes are detected.
   *
   * Never deploys: each iteration re-synthesizes the app and runs the same
   * checks as the `validate` action (policy plugin reports and, unless
   * disabled, online CloudFormation validation).
   *
   * This function returns immediately, starting a watcher in the background.
   */
  public async watchValidate(cx: ICloudAssemblySource, options: WatchValidateOptions = {}): Promise<IWatcher> {
    const ioHelper = asIoHelper(this.ioHost, 'validate');

    return this._watch(cx, options, {
      command: 'cdk validate',
      activity: 'validation',
      // `_watch` runs this inside `invokeSafe`, which reports (and swallows)
      // failures so the loop survives synth errors while the user is mid-edit.
      invoke: async (initialAssembly) => {
        // Reuse the initial assembly, for the same reason as watchDeploy()
        if (initialAssembly) {
          await this._validate(initialAssembly, options);
          return;
        }
        await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);
        await this._validate(assembly, options);
      },
    });
  }

  /**
   * The generic file-watching loop. Observes project files and invokes a callback
   * on each change, batching concurrent changes into a single follow-up invocation.
   *
   * Each invocation re-produces the assembly from the source (via `invoke`), so
   * file changes between iterations are picked up.
   */
  private async _watch(cx: ICloudAssemblySource, fileOptions: WatchFileOptions, props: {
    command: string;
    activity: string;
    /**
     * Run the action once.
     *
     * For the initial invocation (before any file has changed) the assembly
     * produced at watch startup is passed in and may be used directly; it is
     * fresh by definition. For subsequent invocations it is `undefined` and
     * the action must re-produce the assembly from the source, so that file
     * changes are picked up.
     */
    invoke: (initialAssembly?: StackAssembly) => Promise<void>;
    onBatchStart?: () => Promise<void>;
    onBatchEnd?: () => Promise<void>;
    onDispose?: () => Promise<void>;
  }): Promise<IWatcher> {
    const ioHelper = asIoHelper(this.ioHost, 'watch');
    const rootDir = fileOptions.watchDir ?? process.cwd();

    // Produce the assembly once at startup: it determines the output directory
    // to exclude from watching, and is reused for the initial invocation (no
    // file has changed yet, so it cannot be stale). Its lifetime is managed
    // manually: disposed after the initial invocation consumes it, or on
    // watcher dispose if the initial invocation never ran.
    let initialAssembly: StackAssembly | undefined = await assemblyFromSource(ioHelper, cx, { cache: false });
    const assemblyOutDir = initialAssembly.directory;
    const consumeInitialAssembly = (): StackAssembly | undefined => {
      const assembly = initialAssembly;
      initialAssembly = undefined;
      return assembly;
    };
    const disposeInitialAssembly = async () => {
      await consumeInitialAssembly()?.dispose();
    };

    // For the "include" setting, the behavior is:
    // 1. "watch" setting without an "include" key? We default to observing "**".
    // 2. "watch" setting with an empty "include" key? We default to observing "**".
    // 3. Non-empty "include" key? Just use the "include" key.
    const watchIncludes = fileOptions.include ?? [];
    if (watchIncludes.length <= 0) {
      watchIncludes.push('**');
    }

    // Usually only the rootDir, unless patterns like '../shared/**' include files outside of it
    const watchedDirs = watchDirectories(watchIncludes);

    // For the "exclude" setting, the behavior is to add some default excludes in addition to
    // patterns specified by the user sensible default patterns:
    const watchExcludes = fileOptions.exclude ?? [...WATCH_EXCLUDE_DEFAULTS];
    // 1. The CDK output directory, if it is under the rootDir or files outside of the rootDir are watched
    const relativeOutDir = path.relative(rootDir, assemblyOutDir).replace(/\\/g, '/');
    const canBeWatched = !relativeOutDir.startsWith('../') || watchedDirs.length > 1;
    if (Boolean(relativeOutDir && canBeWatched && !path.isAbsolute(relativeOutDir))) {
      watchExcludes.push(`${relativeOutDir}/**`);
    }
    // 2. Any file whose name starts with a dot.
    watchExcludes.push('.*', '**/.*');
    // 3. Any directory's content whose name starts with a dot.
    watchExcludes.push('**/.*/**');
    // 4. Any node_modules and its content (even if it's not a JS/TS project, you might be using a local aws-cli package)
    watchExcludes.push('**/node_modules/**');

    // Print some debug information on computed settings
    await ioHelper.notify(IO.CDK_TOOLKIT_I5310.msg([
      `root directory used for 'watch' is: ${rootDir}`,
      `'include' patterns for 'watch': ${JSON.stringify(watchIncludes)}`,
      `'exclude' patterns for 'watch': ${JSON.stringify(watchExcludes)}`,
    ].join('\n'), {
      watchDir: rootDir,
      includes: watchIncludes,
      excludes: watchExcludes,
    }));

    // The invoked command is a relatively slow operation for a 'watch' process,
    // so we use a concurrency latch that tracks the state.
    // If file change events arrive while an invocation is still executing,
    // we batch them and trigger another invocation after the current one finishes,
    // ensuring invocations always execute one at a time.
    //
    // State transitions:
    // --------------                --------    file changed     --------------    file changed     --------------  file changed
    // |            |  ready event   |      | ------------------> |            | ------------------> |            | --------------|
    // | pre-ready  | -------------> | open |                     |  running   |                     |   queued   |               |
    // |            |                |      | <------------------ |            | <------------------ |            | <-------------|
    // --------------                --------   invocation done   --------------   invocation done   --------------
    type LatchState = 'pre-ready' | 'open' | 'running' | 'queued';
    let latch: LatchState = 'pre-ready';

    // Whether the watcher has been disposed. Once set, no new invocations start.
    let stopped = false;
    // The currently executing invocation batch (if any). `dispose()` awaits this
    // so that in-flight work (e.g. a synthesis subprocess) completes before the
    // watcher reports itself as stopped and resources are cleaned up.
    let inFlight: Promise<void> = Promise.resolve();

    // Run one invocation, reporting (never propagating) failures: this runs
    // inside chokidar event callbacks, where a rejection would be unhandled
    // and crash the process. Synthesis failures are expected while the user
    // is mid-edit; watching must survive them and try again on the next change.
    //
    // The first invocation receives the assembly produced at watch startup
    // (fresh by definition); every later invocation re-produces from source.
    const invokeSafe = async () => {
      const assembly = consumeInitialAssembly();
      try {
        await props.invoke(assembly);
      } catch (e: any) {
        await ioHelper.defaults.error(formatErrorMessage(e));
      } finally {
        await assembly?.dispose();
      }
    };

    const invokeAndWatch = async () => {
      latch = 'running' as LatchState;
      await props.onBatchStart?.();

      await invokeSafe();

      // If latch is still 'running' after the 'await', that's fine,
      // but if it's 'queued', that means we need to invoke again
      while (latch === 'queued' && !stopped) {
        latch = 'running';
        await ioHelper.notify(IO.CDK_TOOLKIT_I5315.msg(`Detected file changes during ${props.activity}. Invoking '${props.command}' again`));
        await invokeSafe();
      }
      latch = 'open';
      await props.onBatchEnd?.();
    };

    const startInvocation = async () => {
      if (stopped) {
        return;
      }
      inFlight = invokeAndWatch();
      await inFlight;
    };

    // Create ignore matcher for chokidar v4 compatibility
    // Chokidar v4 removed glob pattern support, so we use picomatch to filter files
    // We pass rootDir because chokidar v4 passes absolute paths to the ignored callback
    const shouldIgnore = createIgnoreMatcher({
      include: watchIncludes,
      exclude: watchExcludes,
      rootDir,
    });

    const watcher = chokidar
      .watch(watchedDirs, {
        ignored: shouldIgnore,
        cwd: rootDir,
      })
      .on('ready', async () => {
        latch = 'open';
        await ioHelper.defaults.debug(`'watch' received the 'ready' event. From now on, all file changes will trigger a ${props.activity}`);
        await ioHelper.notify(IO.CDK_TOOLKIT_I5314.msg(`Triggering initial '${props.command}'`));
        await startInvocation();
      })
      .on('all', async (event: EventName, filePath: string) => {
        // Filter out non-file events (e.g., 'error', 'raw', 'ready', 'all')
        // These are handled separately or not relevant for watch
        if (!isFileEvent(event)) {
          return;
        }
        const watchEvent = {
          event,
          path: filePath,
        };
        if (latch === 'pre-ready') {
          await ioHelper.notify(IO.CDK_TOOLKIT_I5311.msg(`'watch' is observing ${event === 'addDir' ? 'directory' : 'the file'} '${filePath}' for changes`, watchEvent));
        } else if (latch === 'open') {
          await ioHelper.notify(IO.CDK_TOOLKIT_I5312.msg(`Detected change to '${filePath}' (type: ${event}). Triggering '${props.command}'`, watchEvent));
          await startInvocation();
        } else {
          // this means latch is either 'running' or 'queued'
          latch = 'queued';
          await ioHelper.notify(IO.CDK_TOOLKIT_I5313.msg(
            `Detected change to '${filePath}' (type: ${event}) while '${props.command}' is still running. Will queue for another ${props.activity} after this one finishes`,
            watchEvent,
          ));
        }
      });

    const stoppedPromise = promiseWithResolvers<void>();

    return {
      async dispose() {
        // Prevent new invocations, then wait for any in-flight invocation to
        // complete so we don't tear down resources under running work.
        stopped = true;
        await inFlight.catch(() => {
        });
        // Dispose the startup assembly if no invocation ever consumed it.
        await disposeInitialAssembly();
        await props.onDispose?.();
        await watcher.close();
        stoppedPromise.resolve();
        return stoppedPromise.promise;
      },
      async waitForEnd() {
        return stoppedPromise.promise;
      },
      async [Symbol.asyncDispose]() {
        return this.dispose();
      },
    } satisfies IWatcher;
  }

  /**
   * Rollback Action
   *
   * Rolls back the selected stacks.
   */
  public async rollback(cx: ICloudAssemblySource, options: RollbackOptions = {}): Promise<RollbackResult> {
    const ioHelper = asIoHelper(this.ioHost, 'rollback');
    await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);

    return await this._rollback(assembly, 'rollback', options);
  }

  /**
   * Helper to allow rollback being called as part of the deploy or watch action.
   */
  private async _rollback(assembly: StackAssembly, action: 'rollback' | 'deploy' | 'watch', options: RollbackOptions): Promise<RollbackResult> {
    const selectStacks = stacksOpt(options);
    const ioHelper = asIoHelper(this.ioHost, action);

    const stacks = await assembly.selectStacks(selectStacks);
    await stacks.reportValidationFailuresAndThrow(this.assemblyFailureAt, ioHelper, assembly.projectRoot ?? process.cwd());

    const ret: RollbackResult = {
      stacks: [],
    };

    if (stacks.stackCount === 0) {
      await ioHelper.notify(IO.CDK_TOOLKIT_E6001.msg('No stacks selected'));
      return ret;
    }

    let anyRollbackable = false;

    for (const [index, stack] of stacks.stackArtifacts.entries()) {
      const rollbackSpan = await ioHelper.span(SPAN.ROLLBACK_STACK).begin(`Rolling back ${chalk.bold(stack.displayName)}`, {
        total: stacks.stackCount,
        current: index + 1,
        stack,
      });
      const deployments = await this.deploymentsForAction('rollback');
      try {
        const stackResult = await deployments.rollbackStack({
          stack,
          roleArn: options.roleArn,
          toolkitStackName: this.toolkitStackName,
          orphanFailedResources: options.orphanFailedResources,
          validateBootstrapStackVersion: options.validateBootstrapStackVersion,
          orphanLogicalIds: options.orphanLogicalIds,
        });
        if (!stackResult.notInRollbackableState) {
          anyRollbackable = true;
        }
        await rollbackSpan.end();

        ret.stacks.push({
          environment: {
            account: stack.environment.account,
            region: stack.environment.region,
          },
          stackName: stack.stackName,
          stackArn: stackResult.stackArn,
          result: stackResult.notInRollbackableState ? 'already-stable' : 'rolled-back',
        });
      } catch (e: any) {
        await ioHelper.notify(IO.CDK_TOOLKIT_E6900.msg(`\n ❌  ${chalk.bold(stack.displayName)} failed: ${formatErrorMessage(e)}`, { error: e }));
        throw ToolkitError.withCause('RollbackFailed', 'Rollback failed (use --force to orphan failing resources)', e);
      }
    }
    if (!anyRollbackable) {
      throw new ToolkitError('NoRollbackableStacks', 'No stacks were in a state that could be rolled back');
    }

    return ret;
  }

  /**
   * Orphan Action. Detaches resources from a CloudFormation stack without deleting them.
   */
  public async orphan(cx: ICloudAssemblySource, options: OrphanOptions): Promise<void> {
    this.requireUnstableFeature('orphan');

    const ioHelper = asIoHelper(this.ioHost, 'orphan');

    // Synth all stacks, then resolve the construct paths against the real stack IDs.
    await using assembly = await synthAndMeasure(ioHelper, cx, ALL_STACKS, options.abort);
    const allStacks = await assembly.selectStacks(ALL_STACKS);

    const parsed = resolveStackAndConstructPaths(
      options.constructPaths,
      allStacks.stackArtifacts.map(s => s.hierarchicalId),
    );
    const stack = allStacks.stackArtifacts.find(s => s.hierarchicalId === parsed.stackId)!;

    const deployments = await this.deploymentsForAction('orphan');

    const orphaner = new ResourceOrphaner({
      deployments,
      ioHelper,
      roleArn: options.roleArn,
      toolkitStackName: options.toolkitStackName ?? this.toolkitStackName,
    });

    const plan = await orphaner.makePlan(stack, parsed.constructPaths);

    // Show the plan
    const resourceLines = plan.orphanedResources
      .map((r) => `  ${r.logicalId} (${r.resourceType}) - ${r.cdkPath}`)
      .join('\n');
    await ioHelper.defaults.info(
      `Stack: ${plan.stackName}\n` +
      `Resources to orphan (${plan.orphanedResources.length}):\n` +
      resourceLines,
    );

    // Confirm before orphaning
    const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I8810.req(
      'Do you wish to orphan these resources? This will perform 3 CloudFormation deployments.', {
        motivation: 'User confirmation is needed before orphaning resources',
      }));
    if (!confirmed) {
      throw new AbortError('OrphanAborted', 'Orphaning cancelled');
    }

    const result = await plan.execute();

    // Output next steps
    const mappingJson = Object.keys(result.resourceMapping).length > 0
      ? ` --resource-mapping-inline '${JSON.stringify(result.resourceMapping)}'`
      : '';
    await ioHelper.defaults.info(
      `✅ Resources orphaned from ${plan.stackName}\n\n` +
      'Next steps:\n' +
      '  1. Update your CDK code to use the new resource type\n' +
      `  2. cdk import${mappingJson}`,
    );
  }

  /**
   * Refactor Action. Moves resources from one location (stack + logical ID) to another.
   */
  public async refactor(cx: ICloudAssemblySource, options: RefactorOptions = {}): Promise<void> {
    this.requireUnstableFeature('refactor');

    const ioHelper = asIoHelper(this.ioHost, 'refactor');
    await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);
    return await this._refactor(assembly, ioHelper, cx, options);
  }

  private async _refactor(assembly: StackAssembly, ioHelper: IoHelper, cx: ICloudAssemblySource, options: RefactorOptions = {}): Promise<void> {
    const sdkProvider = await this.sdkProvider('refactor');
    const selectedStacks = await assembly.selectStacks(stacksOpt(options));
    const groups = await groupStacks(sdkProvider, selectedStacks.stackArtifacts, options.additionalStackNames ?? []);

    for (let { environment, localStacks, deployedStacks } of groups) {
      await ioHelper.defaults.info(formatEnvironmentSectionHeader(environment));

      const newStacks = localStacks.filter(s => !deployedStacks.map(t => t.stackName).includes(s.stackName));
      if (newStacks.length > 0) {
        /*
         When the CloudFormation stack refactor operation creates a new stack, and the resources being moved to that
         new stack have references to other resources, CloudFormation needs to do what they call "collapsing the
         template". The details don't really matter, except that, in the process, it calls some service APIs, to read
         the resources being moved. The role it uses to call these APIs internally is the role the user called the
         stack refactoring API with, which in our case is the CloudFormation deployment role, from the bootstrap stack,
         by default.

         The problem is that this role does not have permissions to read all resource types. In this case,
         CloudFormation will roll back the refactor operation. Since this is an implementation detail of the API, that
         the user cannot know about, and didn't ask for, it will be very surprising. So we've decided to block this use
         case until CloudFormation supports passing a different role to use for these read operations, as is the case
         with deployment.
         */

        let message = `The following stack${newStacks.length === 1 ? ' is' : 's are'} new: ${newStacks.map(s => s.stackName).join(', ')}\n`;
        message += 'Creation of new stacks is not yet supported by the refactor command. ';
        message += 'Please deploy any new stacks separately before refactoring your stacks.';
        await ioHelper.defaults.error(chalk.red(message));
        continue;
      }

      try {
        const context = new RefactoringContext({
          environment,
          deployedStacks,
          localStacks,
          assumeRoleArn: options.roleArn,
          overrides: getOverrides(environment, deployedStacks, localStacks),
          toolkitStackName: this.toolkitStackName,
        });

        const mappings = context.mappings;

        if (mappings.length === 0 && context.ambiguousPaths.length === 0) {
          await ioHelper.defaults.info('Nothing to refactor.');
          continue;
        }

        const typedMappings = mappings
          .map(m => m.toTypedMapping())
          .filter(m => m.type !== 'AWS::CDK::Metadata');

        let refactorMessage = formatTypedMappings(typedMappings);
        const refactorResult: RefactorResult = { typedMappings };

        const stackDefinitions = await generateStackDefinitions(
          mappings,
          deployedStacks,
          localStacks,
          environment,
          sdkProvider,
          ioHelper,
          this.toolkitStackName,
        );

        if (context.ambiguousPaths.length > 0) {
          const paths = context.ambiguousPaths;
          refactorMessage += '\n' + formatAmbiguousMappings(paths);
          refactorResult.ambiguousPaths = paths;
        }

        await ioHelper.notify(IO.CDK_TOOLKIT_I8900.msg(refactorMessage, refactorResult));

        if (options.dryRun || context.mappings.length === 0 || context.ambiguousPaths.length > 0) {
          // Nothing left to do.
          continue;
        }

        // In interactive mode (TTY) we need confirmation before proceeding
        if (process.stdout.isTTY && !await confirm(options.force ?? false)) {
          await ioHelper.defaults.info(chalk.red(`Refactoring canceled for environment aws://${environment.account}/${environment.region}\n`));
          continue;
        }

        await ioHelper.defaults.info('Refactoring...');
        await context.execute(stackDefinitions, sdkProvider, ioHelper);
        await ioHelper.defaults.info('✅  Stack refactor complete');

        await ioHelper.defaults.info('Deploying updated stacks to finalize refactor...');
        await this.deploy(cx, {
          stacks: ALL_STACKS,
          forceDeployment: true,
        });
      } catch (e: any) {
        const message = `❌  Refactor failed: ${formatError(e)}`;
        await ioHelper.notify(IO.CDK_TOOLKIT_E8900.msg(message, { error: e }));

        // Also debugging the error, because the API does not always return a user-friendly message
        await ioHelper.defaults.debug(e.message);
      }
    }

    function getOverrides(environment: cxapi.Environment, deployedStacks: CloudFormationStack[], localStacks: CloudFormationStack[]) {
      const mappingGroup = options.overrides
        ?.find(g => g.region === environment.region && g.account === environment.account);

      return mappingGroup == null
        ? []
        : Object.entries(mappingGroup.resources ?? {})
          .map(([source, destination]) => new ResourceMapping(
            getResourceLocation(source, deployedStacks),
            getResourceLocation(destination, localStacks),
          ));
    }

    function getResourceLocation(location: string, stacks: CloudFormationStack[]): ResourceLocation {
      for (let stack of stacks) {
        const [stackName, logicalId] = location.split('.');
        if (stackName != null && logicalId != null && stack.stackName === stackName && stack.template.Resources?.[logicalId] != null) {
          return new ResourceLocation(stack, logicalId);
        } else {
          const resourceEntry = Object
            .entries(stack.template.Resources ?? {})
            .find(([_, r]) => r.Metadata?.['aws:cdk:path'] === location);
          if (resourceEntry != null) {
            return new ResourceLocation(stack, resourceEntry[0]);
          }
        }
      }
      throw new ToolkitError('ResourceLocationNotFound', `Cannot find resource in location ${location}`);
    }

    async function confirm(force: boolean): Promise<boolean> {
      // 'force' is set to true is the equivalent of having pre-approval for any refactor
      if (force) {
        return true;
      }

      const question = 'Do you wish to refactor these resources?';
      return ioHelper.requestResponse(IO.CDK_TOOLKIT_I8910.req(question, {
        motivation: 'User input is needed',
      }));
    }

    function formatError(error: any): string {
      try {
        const payload = JSON.parse(error.message);
        const messages: string[] = [];
        if (payload.reason?.StatusReason) {
          messages.push(`Refactor creation: [${payload.reason?.Status}] ${payload.reason.StatusReason}`);
        }
        if (payload.reason?.ExecutionStatusReason) {
          messages.push(`Refactor execution: [${payload.reason?.Status}] ${payload.reason.ExecutionStatusReason}`);
        }
        return messages.length > 0 ? messages.join('\n') : `Unknown error (Stack refactor ID: ${payload.reason?.StackRefactorId ?? 'unknown'})`;
      } catch (e) {
        return formatErrorMessage(error);
      }
    }
  }

  /**
   * Destroy Action
   *
   * Destroys the selected Stacks.
   */
  public async destroy(cx: ICloudAssemblySource, options: DestroyOptions = {}): Promise<DestroyResult> {
    return this._destroyWithAction(cx, 'destroy', options);
  }

  /**
   * Synthesize and destroy, labelling the work with an explicit action.
   *
   * Kept private: the CLI reaches it (via a `// @ts-ignore`) to keep the
   * "deployed" wording when a destroy runs as part of a deploy (rollback
   * cleanup). Not part of the public API.
   */
  private async _destroyWithAction(cx: ICloudAssemblySource, action: 'deploy' | 'destroy', options: DestroyOptions = {}): Promise<DestroyResult> {
    const ioHelper = asIoHelper(this.ioHost, action);
    await using assembly = await synthAndMeasure(ioHelper, cx, stacksOpt(options), options.abort);
    return await this._destroy(assembly, action, options);
  }

  /**
   * Helper to allow destroy being called as part of the deploy action.
   */
  private async _destroy(assembly: StackAssembly, action: 'deploy' | 'destroy', options: DestroyOptions): Promise<DestroyResult> {
    const selectStacks = stacksOpt(options);
    const ioHelper = asIoHelper(this.ioHost, action);
    const { stacks, suggestions } = await assembly.selectStacksWithSuggestions(selectStacks, { suggestPatternMatches: true });

    // Warn about each provided pattern that matched no stack, suggesting a close
    // match when one exists (e.g. only the casing differs).
    for (const [pattern, closeMatches] of Object.entries(suggestions ?? {})) {
      const suggestion = closeMatches.length > 0 ? ` Do you mean ${chalk.blue(closeMatches.join(', '))}?` : '';
      await ioHelper.notify(IO.CDK_TOOLKIT_W7010.msg(`${chalk.red(pattern)} does not exist.${suggestion}`));
    }

    const ret: DestroyResult = {
      stacks: [],
    };

    if (stacks.stackCount === 0) {
      await ioHelper.notify(IO.CDK_TOOLKIT_W7011.msg(
        `No stacks match the name(s): ${chalk.red((selectStacks.patterns ?? []).join(', '))}`,
      ));
      return ret;
    }

    const motivation = 'Destroying stacks is an irreversible action';
    const question = `Are you sure you want to delete: ${chalk.blue(stacks.hierarchicalIds.join(', '))}`;
    const confirmed = await ioHelper.requestResponse(IO.CDK_TOOLKIT_I7010.req(question, { motivation }));
    if (!confirmed) {
      await ioHelper.notify(IO.CDK_TOOLKIT_E7010.msg('Aborted by user'));
      return ret;
    }

    const concurrency = options.concurrency || 1;
    let destroyCount = 0;

    const destroySpan = await ioHelper.span(SPAN.DESTROY_ACTION).begin({
      stacks: stacks.stackArtifacts,
    });
    try {
      const destroyStack = async (stackNode: StackNode) => {
        const stack = stackNode.stack;
        destroyCount++;
        try {
          const singleDestroySpan = await ioHelper.span(SPAN.DESTROY_STACK)
            .begin(chalk.green(`${chalk.blue(stack.displayName)}: destroying... [${destroyCount}/${stacks.stackCount}]`), {
              total: stacks.stackCount,
              current: destroyCount,
              stack,
            });
          const deployments = await this.deploymentsForAction(action);
          const result = await deployments.destroyStack({
            stack,
            deployName: stack.stackName,
            roleArn: options.roleArn,
            express: options.express,
            stackEventPollingInterval: options.stackEventPollingInterval,
          });

          ret.stacks.push({
            environment: {
              account: stack.environment.account,
              region: stack.environment.region,
            },
            stackName: stack.stackName,
            stackArn: result.stackArn,
            stackExisted: result.stackArn !== undefined,
          });

          // `destroyStack` returns no ARN when CloudFormation has no such stack: nothing was deleted
          const outcome = result.stackArn === undefined ? 'not deployed, nothing to destroy' : `${action}ed`;
          await ioHelper.notify(IO.CDK_TOOLKIT_I7900.msg(chalk.green(`\n✅  ${chalk.blue(stack.displayName)}: ${outcome}`), stack));

          if (options.express) {
            const warning = formatExpressStabilizationWarning(result.stabilizingResources, 'destroy');
            if (warning) {
              await ioHelper.notify(IO.CDK_TOOLKIT_W7902.msg(warning));
            }
          }

          await singleDestroySpan.end();
        } catch (e: any) {
          await ioHelper.notify(IO.CDK_TOOLKIT_E7900.msg(`\n ❌  ${chalk.blue(stack.displayName)}: ${action} failed ${e}`, { error: e }));
          throw e;
        }
      };

      const workGraph = buildDestroyWorkGraph(stacks.stackArtifacts, ioHelper);
      await workGraph.processStacks(concurrency, destroyStack);

      return ret;
    } finally {
      await destroySpan.end();
    }
  }

  /**
   * Create a deployments class
   */
  private async deploymentsForAction(action: ToolkitAction): Promise<Deployments> {
    return new Deployments({
      sdkProvider: await this.sdkProvider(action),
      toolkitStackName: this.toolkitStackName,
      ioHelper: asIoHelper(this.ioHost, action),
    });
  }

  private async invokeDeployFromWatch(
    assembly: StackAssembly,
    options: WatchOptions,
    cloudWatchLogMonitor?: CloudWatchLogEventMonitor,
  ): Promise<void> {
    // watch defaults to hotswap deployment
    const deploymentMethod = options.deploymentMethod ?? { method: 'hotswap' };
    const deployOptions: PrivateDeployOptions = {
      ...options,
      cloudWatchLogMonitor,
      deploymentMethod,
      userAgentMetadata: [{ key: 'watch', value: `hotswap-${deploymentMethod.method === 'hotswap' ? 'on' : 'off'}` }],
    };

    await this._deploy(assembly, 'watch', zeroTime(), deployOptions);
  }

  /**
   * Retrieve feature flag information from the cloud assembly
   */
  public async flags(cx: ICloudAssemblySource): Promise<FeatureFlag[]> {
    this.requireUnstableFeature('flags');

    const ioHelper = asIoHelper(this.ioHost, 'flags');
    await using assembly = await assemblyFromSource(ioHelper, cx);
    const artifacts = Object.values(assembly.cloudAssembly.manifest.artifacts ?? {});
    const featureFlagReports = artifacts.filter(a => a.type === ArtifactType.FEATURE_FLAG_REPORT);

    const flags = featureFlagReports.flatMap(report => {
      const properties = report.properties as FeatureFlagReportProperties;
      const moduleName = properties.module;

      const flagsWithUnconfiguredBehavesLike = Object.entries(properties.flags)
        .filter(([_, flagInfo]) => flagInfo.unconfiguredBehavesLike != undefined);

      const shouldIncludeUnconfiguredBehavesLike = flagsWithUnconfiguredBehavesLike.length > 0;

      return Object.entries(properties.flags).map(([flagName, flagInfo]) => {
        const baseFlag = {
          module: moduleName,
          name: flagName,
          recommendedValue: flagInfo.recommendedValue,
          userValue: flagInfo.userValue ?? undefined,
          explanation: flagInfo.explanation ?? '',
        };

        if (shouldIncludeUnconfiguredBehavesLike) {
          return {
            ...baseFlag,
            unconfiguredBehavesLike: {
              v2: flagInfo.unconfiguredBehavesLike?.v2 ?? false,
            },
          };
        }

        return baseFlag;
      });
    });

    return flags;
  }

  private requireUnstableFeature(requestedFeature: UnstableFeature) {
    if (!this.unstableFeatures.includes(requestedFeature)) {
      throw new ToolkitError('UnstableFeatureNotEnabled', `Unstable feature '${requestedFeature}' is not enabled. Please enable it under 'unstableFeatures' (currently enabled: ${this.unstableFeatures})`);
    }
  }

  /**
   * Create a buildAsset function for use in WorkGraph
   */
  private createBuildAssetFunction(
    ioHelper: IoHelper,
    deployments: Deployments,
    roleArn: string | undefined,
  ) {
    return async (assetNode: AssetBuildNode) => {
      const buildAssetSpan = await ioHelper.span(SPAN.BUILD_ASSET).begin({
        asset: assetNode.asset,
      });
      await deployments.buildSingleAsset(
        assetNode.assetManifestArtifact,
        assetNode.assetManifest,
        assetNode.asset,
        {
          stack: assetNode.parentStack,
          roleArn,
          stackName: assetNode.parentStack.stackName,
        },
      );
      await buildAssetSpan.end();
    };
  }

  /**
   * Create a publishAsset function for use in WorkGraph
   */
  private createPublishAssetFunction(
    ioHelper: IoHelper,
    deployments: Deployments,
    roleArn: string | undefined,
    forcePublish?: boolean,
  ) {
    return async (assetNode: AssetPublishNode) => {
      const publishAssetSpan = await ioHelper.span(SPAN.PUBLISH_ASSET).begin({
        asset: assetNode.asset,
      });
      await deployments.publishSingleAsset(assetNode.assetManifest, assetNode.asset, {
        stack: assetNode.parentStack,
        roleArn,
        stackName: assetNode.parentStack.stackName,
        forcePublish,
      });
      await publishAssetSpan.end();
    };
  }
}

/**
 * Centralize the default stack selection logic in a single place
 *
 * Defaults to all stacks in the assembly (including nested assemblies) if no explicit
 * selector is given.
 */
function stacksOpt(o: { stacks?: StackSelector }): StackSelector {
  return o.stacks ?? ALL_STACKS;
}

/**
 * Perform synthesis and emit the time taken to a new span
 */
async function synthAndMeasure(
  ioHelper: IoHelper,
  cx: ICloudAssemblySource,
  selectStacks: StackSelector,
  abort: AbortSignal | undefined,
): Promise<StackAssembly & { synthDuration: ElapsedTime }> {
  const synthSpan = await ioHelper.span(SPAN.SYNTH_ASSEMBLY).begin({ stacks: selectStacks });
  try {
    const ret = await assemblyFromSource(synthSpan.asHelper, cx, { abort });
    countAssemblyResults(synthSpan, ret.assembly);
    const synthDuration = await synthSpan.end({});

    return Object.assign(ret, { synthDuration });
  } catch (error: any) {
    // End the span even if we had a failure
    await synthSpan.end({ error });
    throw error;
  }
}

function zeroTime(): ElapsedTime {
  return { asMs: 0, asSec: 0 };
}
