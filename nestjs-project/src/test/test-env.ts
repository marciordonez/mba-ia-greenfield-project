// Loaded by Jest after dotenv: keeps tests away from the development bucket and
// queue, so a running video worker never consumes jobs created by tests.
process.env.S3_BUCKET = 'streamtube-videos-test';
process.env.QUEUE_PREFIX = 'streamtube-test';
// Tests run inside the container, so signed "public" URLs must be reachable there.
process.env.S3_PUBLIC_ENDPOINT = process.env.S3_ENDPOINT || 'http://minio:9000';
