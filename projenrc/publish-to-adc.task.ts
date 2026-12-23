import { createHash } from 'crypto';
import { createReadStream, readFileSync } from 'fs';
import { KMS } from '@aws-sdk/client-kms';
import { S3 } from '@aws-sdk/client-s3';
import { fromTemporaryCredentials, fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { Upload } from '@aws-sdk/lib-storage';

/**
 * Takes files from `dist/standalone` and moves them to specific ADC buckets,
 * and to a bucket that takes signed uploads tagged with their destination partitions
 */
async function main() {
  const PUBLISHING_ROLE_ARN = process.env.PUBLISHING_ROLE_ARN;
  if (!PUBLISHING_ROLE_ARN) {
    throw new Error('Require $PUBLISHING_ROLE_ARN');
  }

  const TARGET_BUCKETS = process.env.TARGET_BUCKETS;
  if (!TARGET_BUCKETS) {
    throw new Error('Require $TARGET_BUCKETS');
  }
  const buckets = TARGET_BUCKETS.split(/\s+|,+/).filter(x => x);

  const SIGNED_TARGET_BUCKET = process.env.SIGNED_TARGET_BUCKET;
  if (!SIGNED_TARGET_BUCKET) {
    throw new Error('Require $SIGNED_TARGET_BUCKET');
  }

  const SIGNING_KEY_ARN = process.env.SIGNING_KEY_ARN;
  if (!SIGNING_KEY_ARN) {
    throw new Error('Require $SIGNING_KEY_ARN');
  }
  const [, , , signingKeyRegion, signingKeyAccount] = SIGNING_KEY_ARN.split(':');
  if (!signingKeyRegion || !signingKeyAccount) {
    throw new Error('$SIGNING_KEY_ARN must be a KMS key ARN or alias ARN');
  }

  const DESTINATION_PARTITIONS = process.env.DESTINATION_PARTITIONS;
  if (!DESTINATION_PARTITIONS) {
    throw new Error('Require $DESTINATION_PARTITIONS');
  }
  const partitions = DESTINATION_PARTITIONS.split(/\s+|,+/).filter(x => x);

  const root = 'dist/standalone';
  const filesToPublish = ['aws-cdk-cli.zip'];

  const credentials = fromTemporaryCredentials({
    masterCredentials: fromNodeProviderChain(),
    params: {
      RoleArn: PUBLISHING_ROLE_ARN,
      RoleSessionName: 'cdk-adc-publish',
    },
    clientConfig: {
      region: 'us-east-1',
    },
  });

  const s3 = new S3({ region: 'us-east-1', credentials });
  const kms = new KMS({ region: signingKeyRegion, credentials });

  // These values are secret-ish, mask them out
  for (const value of [...buckets, SIGNED_TARGET_BUCKET, SIGNING_KEY_ARN, signingKeyAccount]) {
    // this is a cli
    // eslint-disable-next-line no-console
    console.log(`::add-mask::${value}`);
  }

  for (const bucket of buckets) {
    for (const file of filesToPublish) {
      const upload = new Upload({
        client: s3,
        params: {
          Bucket: bucket,
          Key: `aws-cdk-v2/${file}`,
          Body: createReadStream(`${root}/${file}`),
          ChecksumAlgorithm: 'SHA256',
        },
      });
      await upload.done();
    }
  }

  for (const file of filesToPublish) {
    const body = readFileSync(`${root}/${file}`);
    const { Signature: signature } = await kms.sign({
      KeyId: SIGNING_KEY_ARN,
      Message: createHash('sha384').update(body).digest(),
      MessageType: 'DIGEST',
      SigningAlgorithm: 'ECDSA_SHA_384',
    });
    if (!signature) {
      throw new Error(`KMS returned no signature for ${file}`);
    }

    await s3.putObject({
      Bucket: SIGNED_TARGET_BUCKET,
      Key: `aws-cdk-v2/${file}`,
      Body: body,
      ChecksumAlgorithm: 'SHA256',
      Tagging: [
        `Signature=${encodeURIComponent(Buffer.from(signature).toString('base64'))}`,
        `DestinationPartition=${encodeURIComponent(partitions.join(' '))}`,
      ].join('&'),
    });
  }
}

main().catch(e => {
  // this is a cli
  // eslint-disable-next-line no-console
  console.error(e);
  process.exitCode = 1;
});
