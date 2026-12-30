import { Injectable } from '@nestjs/common';
import { spawn } from 'child_process';

export interface VideoMetadata {
  durationSeconds: number | null;
  width: number;
  height: number;
  videoCodec: string;
  audioCodec: string | null;
  containerFormat: string;
}

/** The file itself is not a usable video: retrying would not help. */
export class InvalidVideoError extends Error {}

interface ProbeOutput {
  streams?: {
    codec_type?: string;
    codec_name?: string;
    width?: number;
    height?: number;
    disposition?: { attached_pic?: number };
  }[];
  format?: { format_name?: string; duration?: string };
}

const PROBE_TIMEOUT_MS = 60_000;
const THUMBNAIL_TIMEOUT_MS = 120_000;
const THUMBNAIL_POSITION = 0.1;
// MP4/MOV and MKV/WebM demuxers only, so an uploaded playlist cannot make
// ffmpeg fetch other addresses.
const ALLOWED_DEMUXERS = 'mov,matroska';
const INVALID_FILE_MESSAGES =
  /Invalid data found|moov atom not found|not on whitelist|End of file/i;

@Injectable()
export class FfmpegService {
  /** `input` is a file path or a URL; URLs are read by ranges, not downloaded. */
  async probe(input: string): Promise<VideoMetadata> {
    const stdout = await this.run(
      'ffprobe',
      [
        '-v',
        'error',
        '-format_whitelist',
        ALLOWED_DEMUXERS,
        '-print_format',
        'json',
        '-show_format',
        '-show_streams',
        input,
      ],
      PROBE_TIMEOUT_MS,
    );

    const { streams = [], format } = JSON.parse(
      stdout.toString('utf8'),
    ) as ProbeOutput;
    // Cover art is also reported as a video stream.
    const video = streams.find(
      (stream) =>
        stream.codec_type === 'video' && !stream.disposition?.attached_pic,
    );
    if (!video?.codec_name || !video.width || !video.height) {
      throw new InvalidVideoError('File has no video stream');
    }
    const audio = streams.find((stream) => stream.codec_type === 'audio');
    const duration = Number(format?.duration);

    return {
      durationSeconds: Number.isFinite(duration) ? duration : null,
      width: video.width,
      height: video.height,
      videoCodec: video.codec_name,
      audioCodec: audio?.codec_name ?? null,
      containerFormat: format?.format_name ?? 'unknown',
    };
  }

  /** JPEG of the frame at 10% of the duration. */
  async extractThumbnail(
    input: string,
    durationSeconds: number | null,
  ): Promise<Buffer> {
    const position = (durationSeconds ?? 0) * THUMBNAIL_POSITION;
    const image = await this.run(
      'ffmpeg',
      [
        '-v',
        'error',
        '-format_whitelist',
        ALLOWED_DEMUXERS,
        '-ss',
        position.toFixed(3),
        '-i',
        input,
        '-frames:v',
        '1',
        '-f',
        'image2pipe',
        '-c:v',
        'mjpeg',
        'pipe:1',
      ],
      THUMBNAIL_TIMEOUT_MS,
    );
    if (image.length === 0) {
      throw new InvalidVideoError('Could not decode a frame from the video');
    }
    return image;
  }

  private run(
    command: 'ffmpeg' | 'ffprobe',
    args: string[],
    timeoutMs: number,
  ): Promise<Buffer> {
    return new Promise((resolve, reject) => {
      // Arguments as a list: nothing goes through a shell.
      const child = spawn(command, args, {
        stdio: ['ignore', 'pipe', 'pipe'],
        timeout: timeoutMs,
        killSignal: 'SIGKILL',
      });
      const stdout: Buffer[] = [];
      let stderr = '';
      child.stdout.on('data', (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on('data', (chunk: Buffer) => {
        stderr = (stderr + chunk.toString('utf8')).slice(-2000);
      });
      child.on('error', reject);
      child.on('close', (code, signal) => {
        if (code === 0) return resolve(Buffer.concat(stdout));

        // Signed URLs must not reach logs or the database.
        const detail = stderr.replace(/https?:\/\/\S+/g, '<url>').trim();
        const message = `${command} failed (${signal ?? code}): ${detail}`;
        reject(
          !signal && INVALID_FILE_MESSAGES.test(detail)
            ? new InvalidVideoError(message)
            : new Error(message),
        );
      });
    });
  }
}
