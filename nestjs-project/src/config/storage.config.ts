import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  // Used by the API and the worker, inside the Compose network.
  endpoint: process.env.S3_ENDPOINT || 'http://minio:9000',
  // Used only to sign URLs handed to clients, outside that network.
  publicEndpoint: process.env.S3_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.S3_REGION || 'us-east-1',
  accessKey: process.env.S3_ACCESS_KEY as string,
  secretKey: process.env.S3_SECRET_KEY as string,
  bucket: process.env.S3_BUCKET || 'streamtube-videos',
  partUrlExpirationSeconds: parseInt(
    process.env.S3_PART_URL_EXPIRATION_SECONDS || '3600',
    10,
  ),
  streamUrlExpirationSeconds: parseInt(
    process.env.S3_STREAM_URL_EXPIRATION_SECONDS || '21600',
    10,
  ),
}));
