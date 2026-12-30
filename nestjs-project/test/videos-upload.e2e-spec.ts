import { VideoStatus } from '../src/videos/entities/video.entity';
import {
  CreatedBody,
  createApp,
  ErrorBody,
  PartUrlsBody,
  TestContext,
} from './videos.helpers';

const body = {
  filename: 'ferias.mp4',
  content_type: 'video/mp4',
  size_bytes: 1024,
};

describe('videos-upload', () => {
  let ctx: TestContext;
  let token: string;

  beforeAll(async () => {
    ctx = await createApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    token = await ctx.login('a@example.com');
  });

  // 1. Pré-cadastro
  test('cria-rascunho', async () => {
    const res = await ctx
      .post('/videos', token)
      .send({ ...body, title: 'Minhas férias' })
      .expect(201);
    const created = res.body as CreatedBody;

    expect(created.public_id).toHaveLength(11);
    expect(created.status).toBe('draft');
    expect(created.upload).toEqual({ part_size: 67108864, part_count: 1 });
    const video = await ctx.videos.findOneOrFail({
      where: { public_id: created.public_id },
      relations: ['channel'],
    });
    expect(video.title).toBe('Minhas férias');
    expect(video.channel.nickname).toBe('a');
  });

  test('titulo-padrao-vem-do-nome-do-arquivo', async () => {
    const { public_id } = await ctx.createDraft(token);

    const video = await ctx.videos.findOneByOrFail({ public_id });
    expect(video.title).toBe('ferias');
  });

  test('aceita-exatamente-10-gib', async () => {
    const created = await ctx.createDraft(token, { size_bytes: 10737418240 });

    expect(created.upload.part_count).toBe(160);
  });

  test('recusa-sem-token', async () => {
    await ctx.post('/videos').send(body).expect(401);

    expect(await ctx.videos.count()).toBe(0);
  });

  test('recusa-campo-ausente', async () => {
    const res = await ctx
      .post('/videos', token)
      .send({ content_type: 'video/mp4', size_bytes: 1 })
      .expect(400);

    expect((res.body as ErrorBody).error).toBe('VALIDATION_ERROR');
  });

  test.each([
    [
      'recusa-arquivo-grande-demais',
      { size_bytes: 10737418241 },
      413,
      'VIDEO_TOO_LARGE',
    ],
    [
      'recusa-formato-nao-aceito',
      { filename: 'foto.png', content_type: 'image/png' },
      415,
      'UNSUPPORTED_VIDEO_FORMAT',
    ],
  ])('%s', async (_name, override, status, error) => {
    const res = await ctx
      .post('/videos', token)
      .send({ ...body, ...override })
      .expect(status);

    expect((res.body as ErrorBody).error).toBe(error);
    expect(await ctx.videos.count()).toBe(0);
  });

  test('nao-aplica-limite-de-requisicoes', async () => {
    for (let i = 0; i < 11; i++) {
      await ctx.post('/videos', token).send(body).expect(201);
    }
  });

  // 2. URLs das partes
  test('entrega-uma-url-por-parte', async () => {
    const { public_id } = await ctx.createDraft(token);

    const res = await ctx
      .post(`/videos/${public_id}/upload-part-urls`, token)
      .send({ part_numbers: [1] })
      .expect(200);
    const { parts, expires_in } = res.body as PartUrlsBody;

    expect(parts).toHaveLength(1);
    expect(parts[0].part_number).toBe(1);
    expect(typeof expires_in).toBe('number');
    const upload = await fetch(parts[0].url, { method: 'PUT', body: 'bytes' });
    expect(upload.status).toBe(200);
  });

  test('recusa-usuario-que-nao-e-dono', async () => {
    const { public_id } = await ctx.createDraft(token);
    const other = await ctx.login('b@example.com');

    const res = await ctx
      .post(`/videos/${public_id}/upload-part-urls`, other)
      .send({ part_numbers: [1] })
      .expect(404);

    expect((res.body as ErrorBody).error).toBe('VIDEO_NOT_FOUND');
  });

  test('recusa-parte-fora-do-intervalo', async () => {
    const { public_id } = await ctx.createDraft(token);

    const res = await ctx
      .post(`/videos/${public_id}/upload-part-urls`, token)
      .send({ part_numbers: [2] })
      .expect(400);

    expect((res.body as ErrorBody).error).toBe('VALIDATION_ERROR');
  });

  test('recusa-video-fora-de-rascunho', async () => {
    const { public_id } = await ctx.createDraft(token);
    await ctx.videos.update({ public_id }, { status: VideoStatus.READY });

    const res = await ctx
      .post(`/videos/${public_id}/upload-part-urls`, token)
      .send({ part_numbers: [1] })
      .expect(409);

    expect((res.body as ErrorBody).error).toBe('INVALID_UPLOAD_STATE');
  });
});
