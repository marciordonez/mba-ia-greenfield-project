import { envValidationSchema } from './env.validation';

const requiredEnv = {
  DB_USERNAME: 'user',
  DB_PASSWORD: 'pass',
  DB_NAME: 'db',
  JWT_SECRET: 'secret',
  JWT_REFRESH_SECRET: 'refresh-secret',
  S3_ACCESS_KEY: 'access',
  S3_SECRET_KEY: 'secret-key',
};

const validate = (env: Record<string, string | undefined>) =>
  envValidationSchema.validate(env, { allowUnknown: true, abortEarly: false });

describe('envValidationSchema — storage and queue', () => {
  it.each(['S3_ACCESS_KEY', 'S3_SECRET_KEY'])(
    'should require %s and name it in the error',
    (key) => {
      const { error } = validate({ ...requiredEnv, [key]: undefined });
      expect(error?.message).toContain(key);
    },
  );

  it('should apply the defaults', () => {
    const result = validate(requiredEnv);
    expect(result.error).toBeUndefined();
    expect(result.value).toMatchObject({
      S3_ENDPOINT: 'http://minio:9000',
      S3_BUCKET: 'streamtube-videos',
      S3_PART_URL_EXPIRATION_SECONDS: 3600,
      S3_STREAM_URL_EXPIRATION_SECONDS: 21600,
      REDIS_HOST: 'redis',
      REDIS_PORT: 6379,
      QUEUE_PREFIX: 'streamtube',
    });
  });
});

describe('test environment', () => {
  it('should not share the bucket or the queue prefix with development', () => {
    expect(process.env.S3_BUCKET).toBe('streamtube-videos-test');
    expect(process.env.QUEUE_PREFIX).toBe('streamtube-test');
    expect(process.env.S3_PUBLIC_ENDPOINT).toBe(process.env.S3_ENDPOINT);
  });
});
