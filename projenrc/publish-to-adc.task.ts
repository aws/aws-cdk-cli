import { createHash } from 'crypto';
import { readFileSync } from 'fs';
import { KMS } from '@aws-sdk/client-kms';
import { S3 } from '@aws-sdk/client-s3';
import { fromTemporaryCredentials, fromNodeProviderChain } from '@aws-sdk/credential-providers';
import { Upload } from '@aws-sdk/lib-storage';

/**
 * Takes files from `dist/standalone` and moves them to specific ADC buckets,
 * and to a bucket that takes signed uploads tagged with their destination partitions.
 * Every upload is signed, and the signature goes in the object's `Signature` tag.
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
  const targetBucketsSigningKey = requireKmsKeyArn('TARGET_BUCKETS_SIGNING_KEY_ARN');

  const SIGNED_TARGET_BUCKET = process.env.SIGNED_TARGET_BUCKET;
  if (!SIGNED_TARGET_BUCKET) {
    throw new Error('Require $SIGNED_TARGET_BUCKET');
  }
  const signingKey = requireKmsKeyArn('SIGNING_KEY_ARN');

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

  const s3 = new S3({ region: 'us-east-1', credentials, followRegionRedirects: true });
  const targetBucketsKms = new KMS({ region: targetBucketsSigningKey.region, credentials });
  const kms = new KMS({ region: signingKey.region, credentials });

  // These values are secret-ish, mask them out
  const secrets = [
    ...buckets,
    targetBucketsSigningKey.arn,
    targetBucketsSigningKey.account,
    SIGNED_TARGET_BUCKET,
    signingKey.arn,
    signingKey.account,
  ];
  for (const value of secrets) {
    // this is a cli
    // eslint-disable-next-line no-console
    console.log(`::add-mask::${value}`);
  }

  for (const file of filesToPublish) {
    const key = `aws-cdk-v2/${file}`;
    const body = readFileSync(`${root}/${file}`);
    const digest = createHash('sha384').update(body).digest();

    const targetBucketsSignature = await sign(targetBucketsKms, targetBucketsSigningKey.arn, digest, file);
    for (const bucket of buckets) {
      const upload = new Upload({
        client: s3,
        params: {
          Bucket: bucket,
          Key: key,
          Body: body,
          ChecksumAlgorithm: 'SHA256',
        },
      });
      await upload.done();
      await s3.putObjectTagging({
        Bucket: bucket,
        Key: key,
        Tagging: { TagSet: [{ Key: 'Signature', Value: targetBucketsSignature }] },
      });
    }

    const signature = await sign(kms, signingKey.arn, digest, file);
    await s3.putObject({
      Bucket: SIGNED_TARGET_BUCKET,
      Key: key,
      Body: body,
      ChecksumAlgorithm: 'SHA256',
      Tagging: [
        `Signature=${encodeURIComponent(signature)}`,
        `DestinationPartition=${encodeURIComponent(partitions.join(' '))}`,
      ].join('&'),
    });
  }
}

/**
 * Reads a KMS key ARN or alias ARN from the environment, with the region and account it lives in
 */
function requireKmsKeyArn(name: string) {
  const arn = process.env[name];
  if (!arn) {
    throw new Error(`Require $${name}`);
  }
  const [, , , region, account] = arn.split(':');
  if (!region || !account) {
    throw new Error(`$${name} must be a KMS key ARN or alias ARN`);
  }
  return { arn, region, account };
}

/**
 * Signs a SHA-384 digest with an ECDSA KMS key, and returns the signature in base64
 */
async function sign(kms: KMS, keyArn: string, digest: Buffer, file: string): Promise<string> {
  const { Signature: signature } = await kms.sign({
    KeyId: keyArn,
    Message: digest,
    MessageType: 'DIGEST',
    SigningAlgorithm: 'ECDSA_SHA_384',
  });
  if (!signature) {
    throw new Error(`KMS returned no signature for ${file}`);
  }
  return Buffer.from(signature).toString('base64');
}

main().catch(e => {
  // this is a cli
  // eslint-disable-next-line no-console
  console.error(e);
  process.exitCode = 1;
});
