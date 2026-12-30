import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  Redirect,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiOperation,
  ApiResponse,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { Public } from '../auth/decorators/public.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CreatePartUrlsDto } from './dto/create-part-urls.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { VideoStatus } from './entities/video.entity';
import { VideosService } from './videos.service';

const errorSchema = { $ref: getSchemaPath(ApiErrorEnvelope) };
const processingSchema = {
  properties: {
    public_id: { type: 'string' },
    status: { type: 'string', example: 'processing' },
  },
};

@ApiTags('videos')
@SkipThrottle()
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      'Saves the video as a draft and opens a multipart upload. The file is sent straight to storage.',
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created',
    schema: {
      properties: {
        public_id: { type: 'string' },
        status: { type: 'string', example: 'draft' },
        upload: {
          type: 'object',
          properties: {
            part_size: { type: 'integer' },
            part_count: { type: 'integer' },
          },
        },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 413,
    description: 'File above 10 GiB',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 415,
    description: 'Unsupported video format',
    schema: errorSchema,
  })
  async create(@CurrentUser() user: JwtPayload, @Body() dto: CreateVideoDto) {
    const { video, partSize, partCount } =
      await this.videosService.createUpload(user.sub, {
        filename: dto.filename,
        title: dto.title,
        contentType: dto.content_type,
        sizeBytes: dto.size_bytes,
      });

    return {
      public_id: video.public_id,
      status: video.status,
      upload: { part_size: partSize, part_count: partCount },
    };
  }

  @Post(':publicId/upload-part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Get upload URLs for parts',
    description: 'Returns short-lived signed URLs; send each part with PUT.',
  })
  @ApiResponse({
    status: 200,
    description: 'Signed URLs',
    schema: {
      properties: {
        parts: {
          type: 'array',
          items: {
            type: 'object',
            properties: {
              part_number: { type: 'integer' },
              url: { type: 'string', format: 'uri' },
            },
          },
        },
        expires_in: { type: 'integer' },
      },
    },
  })
  @ApiResponse({
    status: 400,
    description: 'Validation failed',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Video is not a draft',
    schema: errorSchema,
  })
  async createPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
    @Body() dto: CreatePartUrlsDto,
  ) {
    const { parts, expiresIn } = await this.videosService.createPartUrls(
      user.sub,
      publicId,
      dto.part_numbers,
    );

    return {
      parts: parts.map(({ partNumber, url }) => ({
        part_number: partNumber,
        url,
      })),
      expires_in: expiresIn,
    };
  }

  @Post(':publicId/upload-completion')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Finish a video upload',
    description:
      'Assembles the parts and queues the processing. Safe to repeat.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing queued',
    schema: processingSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description:
      'The video is not a draft, or the parts do not add up to the size',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Queue unavailable',
    schema: errorSchema,
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ) {
    const video = await this.videosService.completeUpload(user.sub, publicId);
    return { public_id: video.public_id, status: video.status };
  }

  @Post(':publicId/processing-jobs')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiOperation({
    summary: 'Process a failed video again',
    description: 'Queues a video in error again, without a new upload.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing queued',
    schema: processingSchema,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid token',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'The video did not fail',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 503,
    description: 'Queue unavailable',
    schema: errorSchema,
  })
  async reprocess(
    @CurrentUser() user: JwtPayload,
    @Param('publicId') publicId: string,
  ) {
    const video = await this.videosService.reprocess(user.sub, publicId);
    return { public_id: video.public_id, status: video.status };
  }

  @Get(':publicId')
  @Public()
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Public when the video is ready. The owner also sees it in any other status.',
  })
  @ApiResponse({
    status: 200,
    description: 'Video details',
    schema: {
      properties: {
        public_id: { type: 'string' },
        title: { type: 'string' },
        status: { type: 'string', enum: Object.values(VideoStatus) },
        original_filename: { type: 'string' },
        content_type: { type: 'string' },
        size_bytes: { type: 'integer' },
        duration_seconds: { type: 'number', nullable: true },
        width: { type: 'integer', nullable: true },
        height: { type: 'integer', nullable: true },
        video_codec: { type: 'string', nullable: true },
        audio_codec: { type: 'string', nullable: true },
        container_format: { type: 'string', nullable: true },
        thumbnail_url: { type: 'string', format: 'uri', nullable: true },
        error_reason: {
          type: 'string',
          nullable: true,
          description: 'Filled for the owner only',
        },
        created_at: { type: 'string', format: 'date-time' },
      },
    },
  })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  async findOne(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('publicId') publicId: string,
  ) {
    const { video, isOwner } = await this.videosService.findVisible(
      user?.sub,
      publicId,
    );

    return {
      public_id: video.public_id,
      title: video.title,
      status: video.status,
      original_filename: video.original_filename,
      content_type: video.content_type,
      size_bytes: video.size_bytes,
      duration_seconds: video.duration_seconds,
      width: video.width,
      height: video.height,
      video_codec: video.video_codec,
      audio_codec: video.audio_codec,
      container_format: video.container_format,
      thumbnail_url: await this.videosService.getThumbnailUrl(video),
      error_reason: isOwner ? video.error_reason : null,
      created_at: video.created_at,
    };
  }

  @Get(':publicId/stream')
  @Public()
  @Redirect()
  @ApiOperation({
    summary: 'Watch a video',
    description: 'Redirects to a signed URL that accepts Range requests.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to the file' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Not ready yet (answered to the owner only)',
    schema: errorSchema,
  })
  async stream(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('publicId') publicId: string,
  ) {
    const url = await this.videosService.getStreamUrl(user?.sub, publicId);
    return { url };
  }

  @Get(':publicId/download')
  @Public()
  @Redirect()
  @ApiOperation({
    summary: 'Download a video',
    description:
      'Redirects to a signed URL that saves the file with its original name.',
  })
  @ApiResponse({ status: 302, description: 'Redirect to the file' })
  @ApiResponse({
    status: 404,
    description: 'Video not found',
    schema: errorSchema,
  })
  @ApiResponse({
    status: 409,
    description: 'Not ready yet (answered to the owner only)',
    schema: errorSchema,
  })
  async download(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('publicId') publicId: string,
  ) {
    const url = await this.videosService.getAttachmentUrl(user?.sub, publicId);
    return { url };
  }
}
