import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../../auth/entities/refresh-token.entity';
import { VerificationToken } from '../../auth/entities/verification-token.entity';
import { Channel } from '../../channels/entities/channel.entity';
import {
  cleanAllTables,
  createTestDataSource,
} from '../../test/create-test-data-source';
import { User } from '../../users/entities/user.entity';
import { Video, VideoStatus } from './video.entity';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('Video entity (integration)', () => {
  let dataSource: DataSource;
  let videos: Repository<Video>;
  let channel: Channel;

  beforeAll(async () => {
    dataSource = createTestDataSource(ALL_ENTITIES);
    await dataSource.initialize();
    videos = dataSource.getRepository(Video);
  });

  afterAll(async () => {
    await dataSource.destroy();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'video@example.com', password: 'hash' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'video', nickname: 'video', user_id: user.id });
  });

  const buildVideo = (overrides: Partial<Video> = {}) =>
    videos.create({
      channel_id: channel.id,
      public_id: 'abcdefghijk',
      title: 'ferias',
      original_filename: 'ferias.mp4',
      content_type: 'video/mp4',
      size_bytes: 10737418240,
      storage_key: 'videos/x/original',
      ...overrides,
    });

  it('should default to draft and read bigint and numeric as numbers', async () => {
    const { id } = await videos.save(buildVideo({ duration_seconds: 12.345 }));

    const found = await videos.findOneByOrFail({ id });

    expect(found.status).toBe(VideoStatus.DRAFT);
    expect(found.size_bytes).toBe(10737418240);
    expect(found.duration_seconds).toBe(12.345);
    expect(found.width).toBeNull();
  });

  it('should reject a repeated public_id', async () => {
    await videos.save(buildVideo());

    await expect(videos.save(buildVideo())).rejects.toThrow(/duplicate key/);
  });

  it('should reject a channel that does not exist', async () => {
    const video = buildVideo({
      channel_id: '00000000-0000-0000-0000-000000000000',
    });

    await expect(videos.save(video)).rejects.toThrow(/foreign key/);
  });

  it('should be loaded from the channel and deleted with it', async () => {
    await videos.save(buildVideo());

    const found = await dataSource
      .getRepository(Channel)
      .findOneOrFail({ where: { id: channel.id }, relations: ['videos'] });
    expect(found.videos).toHaveLength(1);

    await dataSource.query('DELETE FROM "channels"');
    expect(await videos.count()).toBe(0);
  });
});
