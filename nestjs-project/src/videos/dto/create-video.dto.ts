import {
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';

export class CreateVideoDto {
  /** Original file name, with extension. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  filename: string;

  /** Defaults to the file name without extension. */
  @IsOptional()
  @IsString()
  @MaxLength(255)
  title?: string;

  /** video/mp4, video/quicktime, video/webm or video/x-matroska. */
  @IsString()
  @IsNotEmpty()
  content_type: string;

  /** File size in bytes, at most 10 GiB. */
  @IsInt()
  @Min(1)
  size_bytes: number;
}
