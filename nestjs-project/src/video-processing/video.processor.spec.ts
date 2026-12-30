import { getRepositoryToken } from '@nestjs/typeorm';
import { Test } from '@nestjs/testing';
import { Job, UnrecoverableError } from 'bullmq';
import type { ProcessVideoJob } from '../queue/queue.constants';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { FfmpegService, InvalidVideoError } from './ffmpeg.service';
import { VideoProcessor } from './video.processor';

const job = (attemptsMade = 0) =>
  ({
    data: { videoId: 'video-1' },
    attemptsMade,
    opts: { attempts: 3 },
  }) as Job<ProcessVideoJob>;

describe('VideoProcessor', () => {
  let processor: VideoProcessor;
  const repository = { findOneBy: jest.fn(), update: jest.fn() };
  const storage = { getDownloadUrl: jest.fn(), putObject: jest.fn() };
  const ffmpeg = { probe: jest.fn(), extractThumbnail: jest.fn() };
  const statusWritten = () =>
    (repository.update.mock.calls as [unknown, Partial<Video>][]).map(
      ([, data]) => data.status,
    );

  beforeEach(async () => {
    jest.resetAllMocks();
    repository.findOneBy.mockResolvedValue({
      id: 'video-1',
      status: VideoStatus.PROCESSING,
      storage_key: 'videos/video-1/original',
    });
    ffmpeg.probe.mockResolvedValue({ durationSeconds: 2 });
    ffmpeg.extractThumbnail.mockResolvedValue(Buffer.from('jpeg'));

    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: FfmpegService, useValue: ffmpeg },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  it('should save the thumbnail and mark the video ready', async () => {
    await processor.process(job());

    expect(storage.putObject).toHaveBeenCalledWith(
      'videos/video-1/thumbnail.jpg',
      expect.any(Buffer),
      'image/jpeg',
    );
    expect(statusWritten()).toEqual([VideoStatus.READY]);
  });

  it('should not retry a file that is not a video', async () => {
    ffmpeg.probe.mockRejectedValue(new InvalidVideoError('bad'));

    await expect(processor.process(job())).rejects.toThrow(UnrecoverableError);
    expect(statusWritten()).toEqual([VideoStatus.ERROR]);
  });

  it('should keep processing after a temporary failure', async () => {
    ffmpeg.probe.mockRejectedValue(new Error('network'));

    await expect(processor.process(job(0))).rejects.toThrow('network');
    expect(statusWritten()).toEqual([]);
  });

  it('should mark the error on the last attempt', async () => {
    ffmpeg.probe.mockRejectedValue(new Error('network'));

    await expect(processor.process(job(2))).rejects.toThrow('network');
    expect(statusWritten()).toEqual([VideoStatus.ERROR]);
  });

  it.each([VideoStatus.READY, VideoStatus.DRAFT])(
    'should ignore a %s video',
    async (status) => {
      repository.findOneBy.mockResolvedValue({ id: 'video-1', status });

      await processor.process(job());

      expect(ffmpeg.probe).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    },
  );
});
