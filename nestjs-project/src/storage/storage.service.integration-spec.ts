import { randomBytes, randomUUID } from 'crypto';
import storageConfig from '../config/storage.config';
import { StorageService } from './storage.service';

const FIVE_MIB = 5 * 1024 * 1024;

describe('StorageService (integration)', () => {
  const config = storageConfig();
  let storage: StorageService;

  beforeAll(async () => {
    storage = new StorageService(config);
    await storage.onModuleInit();
  });

  async function upload(key: string, parts: Buffer[]): Promise<void> {
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');
    for (const [index, body] of parts.entries()) {
      const url = await storage.getPartUploadUrl(key, uploadId, index + 1);
      const response = await fetch(url, {
        method: 'PUT',
        body: new Uint8Array(body),
      });
      expect(response.status).toBe(200);
    }
    const uploaded = await storage.listParts(key, uploadId);
    await storage.completeMultipartUpload(key, uploadId, uploaded);
  }

  it('should upload two parts and read back the same content', async () => {
    const key = `test/${randomUUID()}`;
    const parts = [randomBytes(FIVE_MIB), randomBytes(1024)];

    await upload(key, parts);

    const url = await storage.getDownloadUrl(key, { expiresInSeconds: 60 });
    const body = Buffer.from(await (await fetch(url)).arrayBuffer());
    expect(body.equals(Buffer.concat(parts))).toBe(true);
    expect(await storage.getObjectSize(key)).toBe(FIVE_MIB + 1024);
  });

  it('should answer a Range request with 206 and keep the disposition', async () => {
    const key = `test/${randomUUID()}`;
    await upload(key, [randomBytes(1024)]);
    const url = await storage.getDownloadUrl(key, {
      expiresInSeconds: 60,
      downloadFilename: 'férias "2026".mp4',
    });

    const full = await fetch(url);
    const range = await fetch(url, { headers: { Range: 'bytes=0-99' } });

    expect(range.status).toBe(206);
    expect((await range.arrayBuffer()).byteLength).toBe(100);
    for (const response of [full, range]) {
      expect(response.headers.get('content-disposition')).toContain(
        'attachment; filename="f_rias _2026_.mp4"; filename*=UTF-8\'\'f%C3%A9rias',
      );
    }
  });

  it('should refuse an unsigned request', async () => {
    const key = `test/${randomUUID()}`;
    await storage.putObject(key, Buffer.from('x'), 'image/jpeg');

    const response = await fetch(`${config.endpoint}/${config.bucket}/${key}`);

    expect(response.status).toBe(403);
  });

  it('should return null for a missing object', async () => {
    expect(await storage.getObjectSize(`test/${randomUUID()}`)).toBeNull();
  });

  it('should drop the parts of an aborted upload', async () => {
    const key = `test/${randomUUID()}`;
    const uploadId = await storage.createMultipartUpload(key, 'video/mp4');

    await storage.abortMultipartUpload(key, uploadId);

    await expect(storage.listParts(key, uploadId)).rejects.toThrow();
  });

  it('should sign client URLs with the public address', async () => {
    const service = new StorageService({
      ...config,
      publicEndpoint: 'http://public.example:9000',
    });

    const external = await service.getDownloadUrl('a', {
      expiresInSeconds: 60,
    });
    const internal = await service.getDownloadUrl('a', {
      expiresInSeconds: 60,
      internal: true,
    });
    const part = await service.getPartUploadUrl('a', 'id', 1);

    expect(new URL(external).host).toBe('public.example:9000');
    expect(new URL(part).host).toBe('public.example:9000');
    expect(new URL(internal).host).toBe(new URL(config.endpoint).host);
  });
});
