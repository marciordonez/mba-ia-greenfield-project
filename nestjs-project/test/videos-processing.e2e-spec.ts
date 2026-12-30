import { getQueueToken } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { VIDEO_PROCESSING_QUEUE } from '../src/queue/queue.constants';
import { VideoStatus } from '../src/videos/entities/video.entity';
import { createApp, ErrorBody, TestContext } from './videos.helpers';

describe('videos-processing', () => {
  let ctx: TestContext;
  let queue: Queue;
  let token: string;

  beforeAll(async () => {
    ctx = await createApp();
    queue = ctx.app.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await ctx.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    await queue.obliterate({ force: true });
    token = await ctx.login('a@example.com');
  });

  async function uploaded(bytes = 1024): Promise<string> {
    const { public_id } = await ctx.createDraft(token);
    expect(await ctx.sendPart(token, public_id, Buffer.alloc(bytes))).toBe(200);
    return public_id;
  }

  const complete = (publicId: string, as = token) =>
    ctx.post(`/videos/${publicId}/upload-completion`, as);
  const reprocess = (publicId: string, as = token) =>
    ctx.post(`/videos/${publicId}/processing-jobs`, as);
  const jobId = async (publicId: string) =>
    (await ctx.videos.findOneByOrFail({ public_id: publicId })).id;

  // 1. Conclusão do envio
  test('conclui-e-publica-o-processamento', async () => {
    const publicId = await uploaded();

    const res = await complete(publicId).expect(202);

    expect(res.body).toEqual({ public_id: publicId, status: 'processing' });
    expect(await queue.getJob(await jobId(publicId))).toBeDefined();
  });

  test('repetir-nao-duplica', async () => {
    const publicId = await uploaded();

    await complete(publicId).expect(202);
    await complete(publicId).expect(202);

    expect(await queue.getJobs()).toHaveLength(1);
  });

  test('recusa-envio-incompleto', async () => {
    const publicId = await uploaded(10);

    const res = await complete(publicId).expect(409);

    expect((res.body as ErrorBody).error).toBe('UPLOAD_SIZE_MISMATCH');
    const video = await ctx.videos.findOneByOrFail({ public_id: publicId });
    expect(video.status).toBe(VideoStatus.DRAFT);
    expect(await queue.getJobs()).toHaveLength(0);
  });

  test('recusa-video-pronto', async () => {
    const publicId = await uploaded();
    await ctx.videos.update(
      { public_id: publicId },
      { status: VideoStatus.READY },
    );

    const res = await complete(publicId).expect(409);

    expect((res.body as ErrorBody).error).toBe('INVALID_UPLOAD_STATE');
  });

  test('recusa-quem-nao-e-dono', async () => {
    const publicId = await uploaded();
    const other = await ctx.login('b@example.com');

    const res = await complete(publicId, other).expect(404);

    expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
    await ctx.post(`/videos/${publicId}/upload-completion`).expect(401);
  });

  // 2. Reprocessamento
  async function failed(): Promise<string> {
    const publicId = await uploaded();
    await complete(publicId).expect(202);
    await queue.obliterate({ force: true });
    await ctx.videos.update(
      { public_id: publicId },
      { status: VideoStatus.ERROR },
    );
    return publicId;
  }

  test('reprocessa-video-com-erro', async () => {
    const publicId = await failed();

    const res = await reprocess(publicId).expect(202);

    expect(res.body).toEqual({ public_id: publicId, status: 'processing' });
    expect(await queue.getJob(await jobId(publicId))).toBeDefined();
  });

  test('recusa-outro-status', async () => {
    const publicId = await failed();
    await ctx.videos.update(
      { public_id: publicId },
      { status: VideoStatus.READY },
    );

    const res = await reprocess(publicId).expect(409);

    expect((res.body as ErrorBody).error).toBe('INVALID_UPLOAD_STATE');
  });

  test('recusa-quem-nao-e-dono (reprocessamento)', async () => {
    const publicId = await failed();
    const other = await ctx.login('b@example.com');

    const res = await reprocess(publicId, other).expect(404);

    expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
  });
});
