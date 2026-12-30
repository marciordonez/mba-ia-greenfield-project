import { VideoStatus } from '../src/videos/entities/video.entity';
import { createApp, type ErrorBody, type TestContext } from './videos.helpers';

const content = Buffer.from('0123456789abcdefghij');

interface VideoBody {
  public_id: string;
  title: string;
  status: string;
  thumbnail_url: string | null;
  error_reason: string | null;
}

describe('Videos playback (e2e)', () => {
  let ctx: TestContext;
  let owner: string;
  let other: string;
  let publicId: string;

  beforeAll(async () => {
    ctx = await createApp();
  });

  afterAll(async () => {
    await ctx.app.close();
  });

  beforeEach(async () => {
    await ctx.reset();
    owner = await ctx.login('a@example.com');
    other = await ctx.login('b@example.com');
    ({ public_id: publicId } = await ctx.createDraft(owner, {
      size_bytes: content.length,
    }));
    await ctx.sendPart(owner, publicId, content);
    await ctx.post(`/videos/${publicId}/upload-completion`, owner).expect(202);
  });

  const setStatus = (status: VideoStatus, extra: object = {}) =>
    ctx.videos.update({ public_id: publicId }, { status, ...extra });

  const errorOf = (response: { body: unknown }) =>
    (response.body as ErrorBody).error;

  describe('GET /videos/:publicId', () => {
    it('should show a ready video to anonymous visitors', async () => {
      await setStatus(VideoStatus.READY, {
        thumbnail_key: 'videos/x/thumbnail.jpg',
      });

      const response = await ctx.get(`/videos/${publicId}`).expect(200);
      const body = response.body as VideoBody;

      expect(body).toMatchObject({
        public_id: publicId,
        title: 'ferias',
        status: 'ready',
        error_reason: null,
      });
      expect(body.thumbnail_url).toContain('videos/x/thumbnail.jpg');
    });

    it('should hide a video that is not ready from others', async () => {
      await setStatus(VideoStatus.ERROR);

      for (const token of [undefined, other]) {
        const response = await ctx
          .get(`/videos/${publicId}`, token)
          .expect(404);
        expect(errorOf(response)).toBe('VIDEO_NOT_FOUND');
      }
    });

    it('should show the failure to the owner', async () => {
      await setStatus(VideoStatus.ERROR, { error_reason: 'broken file' });

      const response = await ctx.get(`/videos/${publicId}`, owner).expect(200);

      expect(response.body).toMatchObject({
        status: 'error',
        error_reason: 'broken file',
      });
    });
  });

  describe('GET /videos/:publicId/stream', () => {
    it('should redirect to a URL that serves ranges', async () => {
      await setStatus(VideoStatus.READY);

      const response = await ctx.get(`/videos/${publicId}/stream`).expect(302);
      const partial = await fetch(response.headers.location, {
        headers: { Range: 'bytes=0-9' },
      });

      expect(partial.status).toBe(206);
      expect(partial.headers.get('content-range')).toBe('bytes 0-9/20');
      expect(await partial.text()).toBe('0123456789');
    });
  });

  describe('GET /videos/:publicId/download', () => {
    it('should redirect to an attachment with the original name', async () => {
      await setStatus(VideoStatus.READY);

      const response = await ctx
        .get(`/videos/${publicId}/download`)
        .expect(302);
      const file = await fetch(response.headers.location);

      expect(file.status).toBe(200);
      expect(file.headers.get('content-disposition')).toMatch(
        /^attachment.*ferias\.mp4/,
      );
      expect(Buffer.from(await file.arrayBuffer())).toEqual(content);
    });
  });

  it.each(['stream', 'download'])(
    'should not serve %s before the video is ready',
    async (route) => {
      const notReady = await ctx
        .get(`/videos/${publicId}/${route}`, owner)
        .expect(409);
      const hidden = await ctx.get(`/videos/${publicId}/${route}`).expect(404);

      expect(errorOf(notReady)).toBe('VIDEO_NOT_READY');
      expect(errorOf(hidden)).toBe('VIDEO_NOT_FOUND');
    },
  );
});
