import type * as cxapi from '@aws-cdk/cloud-assembly-api';
import type { ImageIdentifier } from '@aws-sdk/client-ecr';
import type { Tag } from '@aws-sdk/client-s3';
import type { IECRClient, IS3Client, SDK, SdkProvider } from '../aws-auth/private';
import { isAccessDeniedError } from '../aws-auth/util';
import { DEFAULT_TOOLKIT_STACK_NAME, ToolkitInfo } from '../toolkit-info';
import { ProgressPrinter } from './progress-printer';
import { ActiveAssetCache, BackgroundStackRefresh, refreshStacks } from './stack-refresh';
import { ToolkitError, AbortError } from '../../toolkit/toolkit-error';
import { parallelPromises } from '../../util';
import { IO, type IoHelper } from '../io/private';
import { Mode } from '../plugin';

// Must use a require() otherwise esbuild complains
// eslint-disable-next-line @typescript-eslint/no-require-imports,@typescript-eslint/consistent-type-imports
const pLimit: typeof import('p-limit') = require('p-limit');

export const S3_ISOLATED_TAG = 'aws-cdk:isolated';
export const ECR_ISOLATED_TAG = 'aws-cdk.isolated'; // ':' is not valid in ECR tags
const P_LIMIT = 50;
const DAY = 24 * 60 * 60 * 1000; // Number of milliseconds in a day

export type GcAsset = ImageAsset | ObjectAsset;

/**
 * The set of actions that garbage collection can perform.
 */
export type GcAction = 'print' | 'tag' | 'delete-tagged' | 'full';

/**
 * An image asset that lives in the bootstrapped ECR Repository
 */
export class ImageAsset {
  public constructor(
    public readonly digest: string,
    public readonly size: number,
    public readonly tags: string[],
    public readonly manifest: string,
  ) {
  }

  private getTag(tag: string) {
    return this.tags.find(t => t.includes(tag));
  }

  private hasTag(tag: string) {
    return this.tags.some(t => t.includes(tag));
  }

  public hasIsolatedTag() {
    return this.hasTag(ECR_ISOLATED_TAG);
  }

  public getIsolatedTag() {
    return this.getTag(ECR_ISOLATED_TAG);
  }

  public isolatedTagBefore(date: Date) {
    const dateIsolated = this.dateIsolated();
    if (!dateIsolated || dateIsolated == '') {
      return false;
    }

    return new Date(Number(dateIsolated)) < date;
  }

  public buildImageTag(inc: number) {
    // isolatedTag will look like "X-aws-cdk.isolated-YYYYY"
    return `${inc}-${ECR_ISOLATED_TAG}-${String(Date.now())}`;
  }

  public dateIsolated() {
    // isolatedTag will look like "X-aws-cdk.isolated-YYYYY"
    return this.getIsolatedTag()?.split('-')[3];
  }
}

/**
 * An object asset that lives in the bootstrapped S3 Bucket
 */
export class ObjectAsset {
  private cached_tags: Tag[] | undefined = undefined;

  public constructor(private readonly bucket: string, public readonly key: string, public readonly size: number) {
  }

  public fileName(): string {
    return this.key.split('.')[0];
  }

  public async allTags(s3: IS3Client) {
    if (this.cached_tags) {
      return this.cached_tags;
    }

    const response = await s3.getObjectTagging({ Bucket: this.bucket, Key: this.key });
    this.cached_tags = response.TagSet;
    return this.cached_tags;
  }

  private getTag(tag: string) {
    if (!this.cached_tags) {
      throw new ToolkitError('TagsNotLoaded', 'Cannot call getTag before allTags');
    }
    return this.cached_tags.find((t: any) => t.Key === tag)?.Value;
  }

  private hasTag(tag: string) {
    if (!this.cached_tags) {
      throw new ToolkitError('TagsNotLoaded', 'Cannot call hasTag before allTags');
    }
    return this.cached_tags.some((t: any) => t.Key === tag);
  }

  public hasIsolatedTag() {
    return this.hasTag(S3_ISOLATED_TAG);
  }

  public isolatedTagBefore(date: Date) {
    const tagValue = this.getTag(S3_ISOLATED_TAG);
    if (!tagValue || tagValue == '') {
      return false;
    }

    return new Date(Number(tagValue)) < date;
  }
}

/**
 * Props for the Garbage Collector
 */
interface GarbageCollectorProps {
  /**
   * The action to perform. Specify this if you want to perform a truncated set
   * of actions available.
   */
  readonly action: GcAction;

  /**
   * The type of asset to garbage collect.
   */
  readonly type: 's3' | 'ecr' | 'all';

  /**
   * The days an asset must be in isolation before being actually deleted.
   */
  readonly rollbackBufferDays: number;

  /**
   * Refuse deletion of any assets younger than this number of days.
   */
  readonly createdBufferDays: number;

  /**
   * The environment to deploy this stack in
   *
   * The environment on the stack artifact may be unresolved, this one
   * must be resolved.
   */
  readonly resolvedEnvironment: cxapi.Environment;

  /**
   * SDK provider (seeded with default credentials)
   *
   * Will be used to make SDK calls to CloudFormation, S3, and ECR.
   */
  readonly sdkProvider: SdkProvider;

  /**
   * Used to send messages.
   */
  readonly ioHelper: IoHelper;

  /**
   * The name of the bootstrap stack to look for.
   *
   * @default DEFAULT_TOOLKIT_STACK_NAME
   */
  readonly bootstrapStackName?: string;

  /**
   * Confirm with the user before actual deletion happens
   *
   * @default true
   */
  readonly confirm?: boolean;
}

/**
 * A class to facilitate Garbage Collection of S3 and ECR assets
 */
export class GarbageCollector {
  private garbageCollectS3Assets: boolean;
  private garbageCollectEcrAssets: boolean;
  private permissionToDelete: boolean;
  private permissionToTag: boolean;
  private bootstrapStackName: string;
  private confirm: boolean;
  private ioHelper: IoHelper;

  public constructor(readonly props: GarbageCollectorProps) {
    this.ioHelper = props.ioHelper;

    this.garbageCollectS3Assets = ['s3', 'all'].includes(props.type);
    this.garbageCollectEcrAssets = ['ecr', 'all'].includes(props.type);

    this.permissionToDelete = ['delete-tagged', 'full'].includes(props.action);
    this.permissionToTag = ['tag', 'full'].includes(props.action);
    this.confirm = props.confirm ?? true;

    this.bootstrapStackName = props.bootstrapStackName ?? DEFAULT_TOOLKIT_STACK_NAME;
  }

  /**
   * Perform garbage collection on the resolved environment.
   */
  public async garbageCollect() {
    await this.ioHelper.defaults.debug(`${this.garbageCollectS3Assets} ${this.garbageCollectEcrAssets}`);

    // SDKs
    const sdk = (await this.props.sdkProvider.forEnvironment(this.props.resolvedEnvironment, Mode.ForWriting)).sdk;
    const cfn = sdk.cloudFormation();

    const qualifier = await this.bootstrapQualifier(sdk, this.bootstrapStackName);
    const activeAssets = new ActiveAssetCache();

    // Grab stack templates first
    await refreshStacks({
      cfn,
      ioHelper: this.ioHelper,
      activeAssets,
      qualifier,
    });
    // Start the background refresh
    const backgroundStackRefresh = new BackgroundStackRefresh({
      cfn,
      ioHelper: this.ioHelper,
      activeAssets,
      qualifier,
    });
    backgroundStackRefresh.start();

    try {
      if (this.garbageCollectS3Assets) {
        await this.garbageCollectS3(sdk, activeAssets, backgroundStackRefresh);
      }

      if (this.garbageCollectEcrAssets) {
        await this.garbageCollectEcr(sdk, activeAssets, backgroundStackRefresh);
      }
    } catch (err: any) {
      throw new ToolkitError('GarbageCollectionFailed', err);
    } finally {
      backgroundStackRefresh.stop();
    }
  }

  /**
   * Perform garbage collection on ECR assets
   */
  public async garbageCollectEcr(sdk: SDK, activeAssets: ActiveAssetCache, backgroundStackRefresh: BackgroundStackRefresh) {
    const ecr = sdk.ecr();
    const repo = await this.bootstrapRepositoryName(sdk, this.bootstrapStackName);
    const numImages = await this.numImagesInRepo(ecr, repo);
    const printer = new ProgressPrinter(this.ioHelper, numImages, 1000, this.props.action);

    await this.ioHelper.defaults.debug(`Found bootstrap repo ${repo} with ${numImages} images`);

    try {
      // const batches = 1;
      const batchSize = 1000;
      const currentTime = Date.now();
      const graceDays = this.props.rollbackBufferDays;

      await this.ioHelper.defaults.debug(`Parsing through ${numImages} images in batches`);

      printer.start();

      for await (const batch of this.readRepoInBatches(ecr, repo, batchSize, currentTime)) {
        await backgroundStackRefresh.noOlderThan(600_000); // 10 mins

        const { included: isolated, excluded: notIsolated } = partition(batch, asset => !asset.tags.some(t => activeAssets.contains(t)));

        await this.ioHelper.defaults.debug(`${isolated.length} isolated images`);
        await this.ioHelper.defaults.debug(`${notIsolated.length} not isolated images`);
        await this.ioHelper.defaults.debug(`${batch.length} images total`);

        let deletables: ImageAsset[] = isolated;
        let taggables: ImageAsset[] = [];
        let untaggables: ImageAsset[] = [];

        if (graceDays > 0) {
          await this.ioHelper.defaults.debug('Filtering out images that are not old enough to delete');

          // We delete images that are not referenced in ActiveAssets and have the Isolated Tag with a date
          // earlier than the current time - grace period.
          deletables = isolated.filter(img => img.isolatedTagBefore(new Date(currentTime - (graceDays * DAY))));

          // We tag images that are not referenced in ActiveAssets and do not have the Isolated Tag.
          taggables = isolated.filter(img => !img.hasIsolatedTag());

          // We untag images that are referenced in ActiveAssets and currently have the Isolated Tag.
          untaggables = notIsolated.filter(img => img.hasIsolatedTag());
        }

        await this.ioHelper.defaults.debug(`${deletables.length} deletable assets`);
        await this.ioHelper.defaults.debug(`${taggables.length} taggable assets`);
        await this.ioHelper.defaults.debug(`${untaggables.length} assets to untag`);

        if (this.permissionToDelete && deletables.length > 0) {
          await this.confirmationPrompt(printer, deletables, 'image');
          await this.parallelDeleteEcr(ecr, repo, deletables, printer);
        }

        if (this.permissionToTag && taggables.length > 0) {
          await this.parallelTagEcr(ecr, repo, taggables, printer);
        }

        if (this.permissionToTag && untaggables.length > 0) {
          await this.parallelUntagEcr(ecr, repo, untaggables);
        }

        // The 'print' action does not tag or delete anything, so report the assets that
        // are eligible for garbage collection. Otherwise the output reads as "0 assets"
        // and looks like gc found nothing to do (see #625).
        if (this.props.action === 'print') {
          printer.reportEligibleAsset(isolated);
        }

        printer.reportScannedAsset(batch.length);
      }
    } catch (err: any) {
      throw new ToolkitError('EcrGarbageCollectionFailed', err);
    } finally {
      printer.stop();
    }
  }

  /**
   * Perform garbage collection on S3 assets
   */
  public async garbageCollectS3(sdk: SDK, activeAssets: ActiveAssetCache, backgroundStackRefresh: BackgroundStackRefresh) {
    const s3 = sdk.s3();
    const bucket = await this.bootstrapBucketName(sdk, this.bootstrapStackName);
    const numObjects = await this.numObjectsInBucket(s3, bucket);
    const printer = new ProgressPrinter(this.ioHelper, numObjects, 1000, this.props.action);

    await this.ioHelper.defaults.debug(`Found bootstrap bucket ${bucket} with ${numObjects} objects`);

    try {
      const batchSize = 1000;
      const currentTime = Date.now();
      const graceDays = this.props.rollbackBufferDays;

      await this.ioHelper.defaults.debug(`Parsing through ${numObjects} objects in batches`);

      printer.start();

      // Process objects in batches of 1000
      // This is the batch limit of s3.DeleteObject and we intend to optimize for the "worst case" scenario
      // where gc is run for the first time on a long-standing bucket where ~100% of objects are isolated.
      for await (const batch of this.readBucketInBatches(s3, bucket, batchSize, currentTime)) {
        await backgroundStackRefresh.noOlderThan(600_000); // 10 mins

        const { included: isolated, excluded: notIsolated } = partition(batch, asset => !activeAssets.contains(asset.fileName()));

        await this.ioHelper.defaults.debug(`${isolated.length} isolated assets`);
        await this.ioHelper.defaults.debug(`${notIsolated.length} not isolated assets`);
        await this.ioHelper.defaults.debug(`${batch.length} objects total`);

        let deletables: ObjectAsset[] = isolated;
        let taggables: ObjectAsset[] = [];
        let untaggables: ObjectAsset[] = [];

        if (graceDays > 0) {
          await this.ioHelper.defaults.debug('Filtering out assets that are not old enough to delete');
          await this.parallelReadAllTags(s3, batch);

          // We delete objects that are not referenced in ActiveAssets and have the Isolated Tag with a date
          // earlier than the current time - grace period.
          deletables = isolated.filter(obj => obj.isolatedTagBefore(new Date(currentTime - (graceDays * DAY))));

          // We tag objects that are not referenced in ActiveAssets and do not have the Isolated Tag.
          taggables = isolated.filter(obj => !obj.hasIsolatedTag());

          // We untag objects that are referenced in ActiveAssets and currently have the Isolated Tag.
          untaggables = notIsolated.filter(obj => obj.hasIsolatedTag());
        }

        await this.ioHelper.defaults.debug(`${deletables.length} deletable assets`);
        await this.ioHelper.defaults.debug(`${taggables.length} taggable assets`);
        await this.ioHelper.defaults.debug(`${untaggables.length} assets to untag`);

        if (this.permissionToDelete && deletables.length > 0) {
          await this.confirmationPrompt(printer, deletables, 'object');
          await this.parallelDeleteS3(s3, bucket, deletables, printer);
        }

        if (this.permissionToTag && taggables.length > 0) {
          await this.parallelTagS3(s3, bucket, taggables, currentTime, printer);
        }

        if (this.permissionToTag && untaggables.length > 0) {
          await this.parallelUntagS3(s3, bucket, untaggables);
        }

        // The 'print' action does not tag or delete anything, so report the assets that
        // are eligible for garbage collection. Otherwise the output reads as "0 assets"
        // and looks like gc found nothing to do (see #625).
        if (this.props.action === 'print') {
          printer.reportEligibleAsset(isolated);
        }

        printer.reportScannedAsset(batch.length);
      }
    } catch (err: any) {
      throw new ToolkitError('S3GarbageCollectionFailed', err);
    } finally {
      printer.stop();
    }
  }

  private async parallelReadAllTags(s3: IS3Client, objects: ObjectAsset[]) {
    await parallelPromises(P_LIMIT, objects.map((obj) => () => obj.allTags(s3)));
  }

  /**
   * Untag assets that were previously tagged, but now currently referenced.
   * Since this is treated as an implementation detail, we do not print the results in the printer.
   */
  private async parallelUntagEcr(ecr: IECRClient, repo: string, untaggables: ImageAsset[]) {
    const limit = pLimit(P_LIMIT);

    for (const img of untaggables) {
      const tag = img.getIsolatedTag();
      await limit(() =>
        ecr.batchDeleteImage({
          repositoryName: repo,
          imageIds: [{
            imageTag: tag,
          }],
        }),
      );
    }

    await this.ioHelper.defaults.debug(`Untagged ${untaggables.length} assets`);
  }

  /**
   * Untag assets that were previously tagged, but now currently referenced.
   * Since this is treated as an implementation detail, we do not print the results in the printer.
   */
  private async parallelUntagS3(s3: IS3Client, bucket: string, untaggables: ObjectAsset[]) {
    await parallelPromises(P_LIMIT, untaggables.map((obj) => async () => {
      const tags = await obj.allTags(s3) ?? [];
      const updatedTags = tags.filter((tag: Tag) => tag.Key !== S3_ISOLATED_TAG);
      await s3.deleteObjectTagging({
        Bucket: bucket,
        Key: obj.key,
      });
      await s3.putObjectTagging({
        Bucket: bucket,
        Key: obj.key,
        Tagging: {
          TagSet: updatedTags,
        },
      });
    }));

    await this.ioHelper.defaults.debug(`Untagged ${untaggables.length} assets`);
  }

  /**
   * Tag images in parallel using p-limit
   */
  private async parallelTagEcr(ecr: IECRClient, repo: string, taggables: ImageAsset[], printer: ProgressPrinter) {
    const limit = pLimit(P_LIMIT);

    for (let i = 0; i < taggables.length; i++) {
      const img = taggables[i];
      const tagEcr = async () => {
        try {
          await ecr.putImage({
            repositoryName: repo,
            imageDigest: img.digest,
            imageManifest: img.manifest,
            imageTag: img.buildImageTag(i),
          });
        } catch (error) {
          // A permission error (e.g. a missing ecr:PutImage) would otherwise be
          // swallowed here and make gc silently no-op, so surface it instead.
          if (isAccessDeniedError(error)) {
            throw error;
          }
          // Otherwise this is a false negative -- an isolated asset is untagged
          // likely due to an imageTag collision. We can safely ignore,
          // and the isolated asset will be tagged next time.
          await this.ioHelper.defaults.debug(`Warning: unable to tag image ${JSON.stringify(img.tags)} with ${img.buildImageTag(i)} due to the following error: ${error}`);
        }
      };
      await limit(() => tagEcr());
    }

    printer.reportTaggedAsset(taggables);
    await this.ioHelper.defaults.debug(`Tagged ${taggables.length} assets`);
  }

  /**
   * Tag objects in parallel. The putObjectTagging API does not
   * support batch tagging so we must handle the parallelism client-side.
   */
  private async parallelTagS3(s3: IS3Client, bucket: string, taggables: ObjectAsset[], date: number, printer: ProgressPrinter) {
    await parallelPromises(P_LIMIT, taggables.map((obj) => async () =>
      s3.putObjectTagging({
        Bucket: bucket,
        Key: obj.key,
        Tagging: {
          TagSet: [
            {
              Key: S3_ISOLATED_TAG,
              Value: String(date),
            },
          ],
        },
      }),
    ));

    printer.reportTaggedAsset(taggables);
    await this.ioHelper.defaults.debug(`Tagged ${taggables.length} assets`);
  }

  /**
   * Delete images in batches. The batchDeleteImage API supports batches of 100.
   */
  private async parallelDeleteEcr(ecr: IECRClient, repo: string, deletables: ImageAsset[], printer: ProgressPrinter) {
    await this.deleteInBatches(deletables, 100, printer, {
      assetPlural: 'images',
      assetSingular: 'image',
      sendBatch: async (batch) => {
        const response = await ecr.batchDeleteImage({
          imageIds: batch.map(img => ({ imageDigest: img.digest })),
          repositoryName: repo,
        });
        return response?.failures ?? [];
      },
      failureId: f => f.imageId?.imageDigest ?? f.imageId?.imageTag,
      failureCode: f => f.failureCode,
      failureReason: f => f.failureReason,
      assetIds: img => [img.digest, ...img.tags],
      isPermissionFailure: f =>
        f.failureCode === 'UpstreamAccessDenied' || isAccessDeniedError({ Code: f.failureCode }),
    });
  }

  /**
   * Delete objects in batches. The deleteObjects API supports batches of 1000.
   */
  private async parallelDeleteS3(s3: IS3Client, bucket: string, deletables: ObjectAsset[], printer: ProgressPrinter) {
    await this.deleteInBatches(deletables, 1000, printer, {
      assetPlural: 'objects',
      assetSingular: 'object',
      sendBatch: async (batch) => {
        const response = await s3.deleteObjects({
          Bucket: bucket,
          Delete: {
            Objects: batch.map(asset => ({ Key: asset.key })),
            Quiet: true,
          },
        });
        return response?.Errors ?? [];
      },
      failureId: e => e.Key,
      failureCode: e => e.Code,
      failureReason: e => e.Message,
      assetIds: asset => [asset.key],
      isPermissionFailure: e => isAccessDeniedError(e),
    });
  }

  /**
   * Delete assets in batches, reporting only assets that succeeded, logging
   * failures, and rethrowing permission errors so gc does not silently succeed.
   */
  private async deleteInBatches<T extends GcAsset, F>(
    deletables: T[],
    batchSize: number,
    printer: ProgressPrinter,
    opts: {
      assetPlural: string;
      assetSingular: string;
      sendBatch: (batch: T[]) => Promise<F[]>;
      failureId: (failure: F) => string | undefined;
      failureCode: (failure: F) => string | undefined;
      failureReason: (failure: F) => string | undefined;
      assetIds: (asset: T) => string[];
      isPermissionFailure: (failure: F) => boolean;
    },
  ) {
    for (let i = 0; i < deletables.length; i += batchSize) {
      const batch = deletables.slice(i, i + batchSize);
      let failures: F[];
      try {
        failures = await opts.sendBatch(batch);
      } catch (err) {
        if (isAccessDeniedError(err)) {
          throw err;
        }
        await this.ioHelper.defaults.error(`Error deleting ${opts.assetPlural}: ${err}`);
        continue;
      }

      const failedIds = new Set(
        failures.map(opts.failureId).filter((id): id is string => id !== undefined),
      );
      const allFailuresIdentified = failures.every(f => opts.failureId(f) !== undefined);
      const succeeded = failures.length === 0
        ? batch
        : allFailuresIdentified
          ? batch.filter(asset => !opts.assetIds(asset).some(id => failedIds.has(id)))
          : [];

      if (succeeded.length > 0) {
        await this.ioHelper.defaults.debug(`Deleted ${succeeded.length} assets`);
        printer.reportDeletedAsset(succeeded);
      }

      for (const failure of failures) {
        const id = opts.failureId(failure) ?? 'unknown';
        const code = opts.failureCode(failure) ?? 'UnknownError';
        const reason = opts.failureReason(failure);
        await this.ioHelper.defaults.error(
          `Error deleting ${opts.assetSingular} ${id}: ${code}${reason ? `: ${reason}` : ''}`,
        );
      }

      const accessDenied = failures.find(opts.isPermissionFailure);
      if (accessDenied) {
        const id = opts.failureId(accessDenied) ?? 'unknown';
        const code = opts.failureCode(accessDenied) ?? 'AccessDenied';
        const reason = opts.failureReason(accessDenied) ?? code;
        const err = new Error(`Access denied deleting ${opts.assetSingular} ${id}: ${reason}`);
        err.name = code;
        throw err;
      }
    }
  }

  private async bootstrapBucketName(sdk: SDK, bootstrapStackName: string): Promise<string> {
    const toolkitInfo = await ToolkitInfo.lookup(this.props.resolvedEnvironment, sdk, this.ioHelper, bootstrapStackName);
    return toolkitInfo.bucketName;
  }

  private async bootstrapRepositoryName(sdk: SDK, bootstrapStackName: string): Promise<string> {
    const toolkitInfo = await ToolkitInfo.lookup(this.props.resolvedEnvironment, sdk, this.ioHelper, bootstrapStackName);
    return toolkitInfo.repositoryName;
  }

  private async bootstrapQualifier(sdk: SDK, bootstrapStackName: string): Promise<string | undefined> {
    const toolkitInfo = await ToolkitInfo.lookup(this.props.resolvedEnvironment, sdk, this.ioHelper, bootstrapStackName);
    return toolkitInfo.bootstrapStack.parameters.Qualifier;
  }

  private async numObjectsInBucket(s3: IS3Client, bucket: string): Promise<number> {
    let totalCount = 0;
    let continuationToken: string | undefined;

    do {
      const response = await s3.listObjectsV2({
        Bucket: bucket,
        ContinuationToken: continuationToken,
      });

      totalCount += response.KeyCount ?? 0;
      continuationToken = response.NextContinuationToken;
    } while (continuationToken);

    return totalCount;
  }

  private async numImagesInRepo(ecr: IECRClient, repo: string): Promise<number> {
    let totalCount = 0;
    let nextToken: string | undefined;

    do {
      const response = await ecr.listImages({
        repositoryName: repo,
        nextToken: nextToken,
      });

      totalCount += response.imageIds?.length ?? 0;
      nextToken = response.nextToken;
    } while (nextToken);

    return totalCount;
  }

  private async *readRepoInBatches(ecr: IECRClient, repo: string, batchSize: number = 1000, currentTime: number): AsyncGenerator<ImageAsset[]> {
    let continuationToken: string | undefined;

    do {
      const batch: ImageAsset[] = [];

      while (batch.length < batchSize) {
        const response = await ecr.listImages({
          repositoryName: repo,
          nextToken: continuationToken,
        });

        // No images in the repository
        if (!response.imageIds || response.imageIds.length === 0) {
          break;
        }

        // map unique image digest to (possibly multiple) tags
        const images = imageMap(response.imageIds ?? []);

        const imageIds = Object.keys(images).map(key => ({
          imageDigest: key,
        }));

        // imageMap() leaves out untagged images, so a page can end up with no image IDs
        // (for example one holding only the child manifests of image indexes). ECR rejects
        // an empty imageIds list, so move on to the next page.
        if (imageIds.length === 0) {
          continuationToken = response.nextToken;
          if (!continuationToken) break;
          continue;
        }

        const describeImageInfo = await ecr.describeImages({
          repositoryName: repo,
          imageIds: imageIds,
        });

        const getImageInfo = await ecr.batchGetImage({
          repositoryName: repo,
          imageIds: imageIds,
        });

        const combinedImageInfo = describeImageInfo.imageDetails?.map(imageDetail => {
          const matchingImage = getImageInfo.images?.find(
            img => img.imageId?.imageDigest === imageDetail.imageDigest,
          );

          return {
            ...imageDetail,
            manifest: matchingImage?.imageManifest,
          };
        });

        for (const image of combinedImageInfo ?? []) {
          const lastModified = image.imagePushedAt ?? new Date(currentTime);
          // Store the image if it was pushed earlier than today - createdBufferDays
          if (image.imageDigest && lastModified < new Date(currentTime - (this.props.createdBufferDays * DAY))) {
            batch.push(new ImageAsset(image.imageDigest, image.imageSizeInBytes ?? 0, image.imageTags ?? [], image.manifest ?? ''));
          }
        }

        continuationToken = response.nextToken;

        if (!continuationToken) break; // No more images to fetch
      }

      if (batch.length > 0) {
        yield batch;
      }
    } while (continuationToken);
  }

  /**
   * Generator function that reads objects from the S3 Bucket in batches.
   */
  private async *readBucketInBatches(s3: IS3Client, bucket: string, batchSize: number = 1000, currentTime: number): AsyncGenerator<ObjectAsset[]> {
    let continuationToken: string | undefined;

    do {
      const batch: ObjectAsset[] = [];

      while (batch.length < batchSize) {
        const response = await s3.listObjectsV2({
          Bucket: bucket,
          ContinuationToken: continuationToken,
        });

        response.Contents?.forEach((obj: any) => {
          const key = obj.Key ?? '';
          const size = obj.Size ?? 0;
          const lastModified = obj.LastModified ?? new Date(currentTime);
          // Store the object if it has a Key and
          // if it has not been modified since today - createdBufferDays
          if (key && lastModified < new Date(currentTime - (this.props.createdBufferDays * DAY))) {
            batch.push(new ObjectAsset(bucket, key, size));
          }
        });

        continuationToken = response.NextContinuationToken;

        if (!continuationToken) break; // No more objects to fetch
      }

      if (batch.length > 0) {
        yield batch;
      }
    } while (continuationToken);
  }

  private async confirmationPrompt(printer: ProgressPrinter, deletables: GcAsset[], type: 'image' | 'object') {
    const pluralize = (name: string, count: number): string => {
      return count === 1 ? name : `${name}s`;
    };

    if (this.confirm) {
      const message = [
        `Found ${deletables.length} ${pluralize(type, deletables.length)} to delete based off of the following criteria:`,
        `- ${type}s have been isolated for > ${this.props.rollbackBufferDays} days`,
        `- ${type}s were created > ${this.props.createdBufferDays} days ago`,
        '',
        'Delete this batch?',
      ].join('\n');
      printer.pause();
      const response = await this.ioHelper.requestResponse(IO.CDK_TOOLKIT_I9210.req(message, {
        batch: {
          type,
          count: deletables.length,
          rollbackBufferDays: this.props.rollbackBufferDays,
          createdBufferDays: this.props.createdBufferDays,
        },
        responseDescription: '[y]es/[n]o/[a]ll',
      }, 'y'));

      // Anything other than yes/all is treated as no
      const yes = ['y', 'yes'];
      const all = ['a', 'all', 'delete-all'];
      if (!response || ![...yes, ...all].includes(response.toLowerCase())) {
        throw new AbortError('DeletionAborted', 'Garbage collection cancelled');
      } else if (all.includes(response.toLowerCase())) {
        this.confirm = false;
      }
    }
    printer.resume();
  }
}

function partition<A>(xs: Iterable<A>, pred: (x: A) => boolean): { included: A[]; excluded: A[] } {
  const result = {
    included: [] as A[],
    excluded: [] as A[],
  };

  for (const x of xs) {
    if (pred(x)) {
      result.included.push(x);
    } else {
      result.excluded.push(x);
    }
  }

  return result;
}

function imageMap(imageIds: ImageIdentifier[]) {
  const images: Record<string, string[]> = {};
  for (const image of imageIds ?? []) {
    if (!image.imageDigest || !image.imageTag) {
      continue;
    }
    if (!images[image.imageDigest]) {
      images[image.imageDigest] = [];
    }
    images[image.imageDigest].push(image.imageTag);
  }
  return images;
}
