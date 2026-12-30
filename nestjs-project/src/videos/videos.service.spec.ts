import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from './entities/video.entity';
import { VideoProcessingPublisher } from './video-processing.publisher';
import { MAX_VIDEO_SIZE_BYTES } from './videos.constants';
import { VideosService } from './videos.service';

const input = {
  filename: 'ferias.mp4',
  contentType: 'video/mp4',
  sizeBytes: 1024,
};

const ownedVideo = (overrides: Partial<Video> = {}) =>
  ({
    id: 'video-1',
    public_id: 'abcdefghijk',
    status: VideoStatus.DRAFT,
    size_bytes: 1024,
    storage_key: 'videos/video-1/original',
    upload_id: 'upload-1',
    channel: { user_id: 'owner' },
    ...overrides,
  }) as Video;

describe('VideosService', () => {
  let service: VideosService;
  const repository = {
    create: jest.fn((data: object) => data),
    save: jest.fn(),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const publisher = { publish: jest.fn() };
  const channels = { findByUserId: jest.fn() };
  const storage = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    getPartUploadUrl: jest.fn(),
    partUrlExpirationSeconds: 3600,
    listParts: jest.fn(),
    completeMultipartUpload: jest.fn(),
    getObjectSize: jest.fn(),
  };

  beforeEach(async () => {
    jest.resetAllMocks();
    repository.create.mockImplementation((data: object) => data);
    repository.save.mockImplementation((data: object) => Promise.resolve(data));
    channels.findByUserId.mockResolvedValue({ id: 'channel-1' });
    storage.createMultipartUpload.mockResolvedValue('upload-1');

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channels },
        { provide: StorageService, useValue: storage },
        { provide: VideoProcessingPublisher, useValue: publisher },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('createUpload', () => {
    it('should default the title to the file name without extension', async () => {
      const { video, partCount } = await service.createUpload('owner', input);

      expect(video.title).toBe('ferias');
      expect(partCount).toBe(1);
    });

    it('should split exactly 10 GiB into 160 parts', async () => {
      const { partCount } = await service.createUpload('owner', {
        ...input,
        sizeBytes: MAX_VIDEO_SIZE_BYTES,
      });

      expect(partCount).toBe(160);
    });

    it.each([
      ['one byte above 10 GiB', { sizeBytes: MAX_VIDEO_SIZE_BYTES + 1 }],
      ['an unknown content type', { contentType: 'image/png' }],
      ['a prototype key as content type', { contentType: 'toString' }],
      ['a mismatching extension', { filename: 'ferias.png' }],
    ])('should reject %s without saving', async (_label, override) => {
      await expect(
        service.createUpload('owner', { ...input, ...override }),
      ).rejects.toMatchObject({
        errorCode: expect.stringMatching(
          /VIDEO_TOO_LARGE|UNSUPPORTED/,
        ) as string,
      });
      expect(repository.save).not.toHaveBeenCalled();
      expect(storage.createMultipartUpload).not.toHaveBeenCalled();
    });

    it('should save nothing when the multipart upload cannot be opened', async () => {
      storage.createMultipartUpload.mockRejectedValue(new Error('down'));

      await expect(service.createUpload('owner', input)).rejects.toThrow(
        'down',
      );
      expect(repository.save).not.toHaveBeenCalled();
    });

    it('should abort the multipart upload when saving fails', async () => {
      repository.save.mockRejectedValue(new Error('db down'));

      await expect(service.createUpload('owner', input)).rejects.toThrow(
        'db down',
      );
      expect(storage.abortMultipartUpload).toHaveBeenCalled();
    });

    it('should retry with another public id on collision', async () => {
      const collision = Object.assign(
        new QueryFailedError('insert', [], new Error('duplicate')),
        { code: '23505', detail: 'Key (public_id)=(x) already exists.' },
      );
      repository.save.mockRejectedValueOnce(collision);

      await service.createUpload('owner', input);

      expect(repository.save).toHaveBeenCalledTimes(2);
    });
  });

  describe('createPartUrls', () => {
    it('should sign the requested parts', async () => {
      repository.findOne.mockResolvedValue(ownedVideo());
      storage.getPartUploadUrl.mockResolvedValue('http://signed');

      await expect(
        service.createPartUrls('owner', 'abcdefghijk', [1]),
      ).resolves.toEqual({
        parts: [{ partNumber: 1, url: 'http://signed' }],
        expiresIn: 3600,
      });
    });

    it.each([
      ['another user', ownedVideo(), 'intruder', [1], 'VIDEO_NOT_FOUND'],
      ['a missing video', null, 'owner', [1], 'VIDEO_NOT_FOUND'],
      [
        'a video that is not a draft',
        ownedVideo({ status: VideoStatus.READY }),
        'owner',
        [1],
        'INVALID_UPLOAD_STATE',
      ],
      ['a part out of range', ownedVideo(), 'owner', [2], 'VALIDATION_ERROR'],
    ])('should reject %s', async (_label, video, user, parts, errorCode) => {
      repository.findOne.mockResolvedValue(video);

      await expect(
        service.createPartUrls(user, 'abcdefghijk', parts),
      ).rejects.toMatchObject({ errorCode });
    });
  });

  describe('completeUpload', () => {
    beforeEach(() => {
      repository.update.mockResolvedValue({ affected: 1 });
      storage.listParts.mockResolvedValue([
        { partNumber: 1, etag: 'e', size: 1024 },
      ]);
    });

    it('should assemble the object, mark processing and publish', async () => {
      repository.findOne.mockResolvedValue(ownedVideo());

      const video = await service.completeUpload('owner', 'abcdefghijk');

      expect(video.status).toBe(VideoStatus.PROCESSING);
      expect(storage.completeMultipartUpload).toHaveBeenCalled();
      expect(publisher.publish).toHaveBeenCalledWith('video-1');
    });

    it('should only publish again when already processing', async () => {
      repository.findOne.mockResolvedValue(
        ownedVideo({ status: VideoStatus.PROCESSING, upload_id: null }),
      );

      await service.completeUpload('owner', 'abcdefghijk');

      expect(storage.completeMultipartUpload).not.toHaveBeenCalled();
      expect(publisher.publish).toHaveBeenCalledTimes(1);
    });

    it('should keep the upload open when the size does not match', async () => {
      repository.findOne.mockResolvedValue(ownedVideo({ size_bytes: 2048 }));

      await expect(
        service.completeUpload('owner', 'abcdefghijk'),
      ).rejects.toMatchObject({ errorCode: 'UPLOAD_SIZE_MISMATCH' });
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should go back to draft when the queue is unavailable', async () => {
      repository.findOne.mockResolvedValue(ownedVideo());
      publisher.publish.mockRejectedValue(new Error('redis down'));

      await expect(
        service.completeUpload('owner', 'abcdefghijk'),
      ).rejects.toMatchObject({ errorCode: 'PROCESSING_UNAVAILABLE' });
      expect(repository.update).toHaveBeenLastCalledWith(
        { id: 'video-1', status: VideoStatus.PROCESSING },
        { status: VideoStatus.DRAFT },
      );
    });

    it('should complete after a failure, when the object already exists', async () => {
      repository.findOne.mockResolvedValue(ownedVideo({ upload_id: null }));
      storage.getObjectSize.mockResolvedValue(1024);

      const video = await service.completeUpload('owner', 'abcdefghijk');

      expect(video.status).toBe(VideoStatus.PROCESSING);
    });

    it.each([VideoStatus.READY, VideoStatus.ERROR])(
      'should reject a %s video',
      async (status) => {
        repository.findOne.mockResolvedValue(ownedVideo({ status }));

        await expect(
          service.completeUpload('owner', 'abcdefghijk'),
        ).rejects.toMatchObject({ errorCode: 'INVALID_UPLOAD_STATE' });
      },
    );
  });

  describe('reprocess', () => {
    it('should publish a failed video again', async () => {
      repository.findOne.mockResolvedValue(
        ownedVideo({ status: VideoStatus.ERROR }),
      );
      repository.update.mockResolvedValue({ affected: 1 });

      const video = await service.reprocess('owner', 'abcdefghijk');

      expect(video.status).toBe(VideoStatus.PROCESSING);
      expect(publisher.publish).toHaveBeenCalledWith('video-1');
    });

    it('should reject a video that did not fail', async () => {
      repository.findOne.mockResolvedValue(ownedVideo());
      repository.update.mockResolvedValue({ affected: 0 });

      await expect(
        service.reprocess('owner', 'abcdefghijk'),
      ).rejects.toMatchObject({ errorCode: 'INVALID_UPLOAD_STATE' });
      expect(publisher.publish).not.toHaveBeenCalled();
    });
  });

  describe('visibility', () => {
    it.each([
      [VideoStatus.READY, undefined, true],
      [VideoStatus.READY, 'other', true],
      [VideoStatus.READY, 'owner', true],
      [VideoStatus.DRAFT, undefined, false],
      [VideoStatus.DRAFT, 'other', false],
      [VideoStatus.PROCESSING, 'owner', true],
      [VideoStatus.ERROR, 'other', false],
      [VideoStatus.ERROR, 'owner', true],
    ])('%s video seen by %s: %s', async (status, userId, visible) => {
      repository.findOne.mockResolvedValue(ownedVideo({ status }));
      const result = service.findVisible(userId, 'abcdefghijk');

      if (visible) {
        await expect(result).resolves.toMatchObject({
          isOwner: userId === 'owner',
        });
      } else {
        await expect(result).rejects.toMatchObject({
          errorCode: 'VIDEO_NOT_FOUND',
        });
      }
    });

    it.each(['getStreamUrl', 'getAttachmentUrl'] as const)(
      '%s should refuse a video the owner cannot watch yet',
      async (method) => {
        repository.findOne.mockResolvedValue(
          ownedVideo({ status: VideoStatus.PROCESSING }),
        );

        await expect(
          service[method]('owner', 'abcdefghijk'),
        ).rejects.toMatchObject({ errorCode: 'VIDEO_NOT_READY' });
      },
    );
  });
});
