import { execFileSync } from 'child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { createServer } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { FfmpegService, InvalidVideoError } from './ffmpeg.service';

describe('FfmpegService (integration)', () => {
  const service = new FfmpegService();
  let dir: string;
  const file = (name: string) => join(dir, name);

  function generate(name: string, audio: boolean, seconds = 2): void {
    execFileSync('ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      `testsrc=size=320x240:rate=25:duration=${seconds}`,
      ...(audio
        ? ['-f', 'lavfi', '-i', `sine=duration=${seconds}`, '-c:a', 'aac']
        : []),
      '-c:v',
      'libx264',
      '-pix_fmt',
      'yuv420p',
      file(name),
    ]);
  }

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'ffmpeg-'));
    generate('sound.mp4', true);
    generate('silent.mkv', false);
    writeFileSync(file('text.mp4'), 'this is not a video\n'.repeat(100));
  });

  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('should read duration, size, codecs and format', async () => {
    const metadata = await service.probe(file('sound.mp4'));

    expect(metadata).toMatchObject({
      width: 320,
      height: 240,
      videoCodec: 'h264',
      audioCodec: 'aac',
    });
    expect(metadata.containerFormat).toContain('mp4');
    expect(metadata.durationSeconds).toBeCloseTo(2, 0);
  });

  it('should report no audio codec for a silent video', async () => {
    const metadata = await service.probe(file('silent.mkv'));

    expect(metadata.audioCodec).toBeNull();
    expect(metadata.containerFormat).toContain('matroska');
  });

  it.each(['text.mp4', 'playlist.m3u8'])(
    'should fail definitively for %s',
    async (name) => {
      if (name.endsWith('m3u8')) {
        writeFileSync(
          file(name),
          '#EXTM3U\n#EXTINF:1,\nhttp://127.0.0.1:1/a.ts\n',
        );
      }

      await expect(service.probe(file(name))).rejects.toThrow(
        InvalidVideoError,
      );
    },
  );

  it('should fail temporarily when the address cannot be reached', async () => {
    const error = await service
      .probe('http://127.0.0.1:1/video?X-Amz-Signature=secret')
      .catch((e: Error) => e);

    expect(error).toBeInstanceOf(Error);
    expect(error).not.toBeInstanceOf(InvalidVideoError);
    expect((error as Error).message).not.toContain('secret');
  });

  it('should create a JPEG with the dimensions of the video', async () => {
    const image = await service.extractThumbnail(file('sound.mp4'), 2);
    writeFileSync(file('thumb.jpg'), image);

    expect(image.subarray(0, 2)).toEqual(Buffer.from([0xff, 0xd8]));
    const size = execFileSync('ffprobe', [
      '-v',
      'error',
      '-show_entries',
      'stream=width,height',
      '-of',
      'csv=p=0',
      file('thumb.jpg'),
    ]);
    expect(size.toString().trim()).toBe('320,240');
  });

  it('should seek to an index at the end of the file over HTTP ranges', async () => {
    generate('long.mp4', true, 20);
    const content = readFileSync(file('long.mp4'));
    // ffmpeg writes the index (moov) after the media data by default.
    expect(content.indexOf('moov')).toBeGreaterThan(content.indexOf('mdat'));

    const starts: number[] = [];
    const server = createServer((req, res) => {
      const start = Number(/bytes=(\d+)-/.exec(req.headers.range ?? '')?.[1]);
      starts.push(start || 0);
      res.writeHead(206, {
        'Accept-Ranges': 'bytes',
        'Content-Range': `bytes ${start || 0}-${content.length - 1}/${content.length}`,
        'Content-Length': content.length - (start || 0),
      });
      res.end(content.subarray(start || 0));
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as AddressInfo;

    const metadata = await service.probe(`http://127.0.0.1:${port}/video`);
    server.closeAllConnections();
    server.close();

    expect(metadata.durationSeconds).toBeCloseTo(20, 0);
    expect(Math.max(...starts)).toBeGreaterThan(content.length / 2);
  });
});
