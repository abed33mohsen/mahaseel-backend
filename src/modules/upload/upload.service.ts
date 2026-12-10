import { ConfigService } from '@nestjs/config';
import { LocalImageStorage } from './local-image-storage';
import {
  Injectable,
  ServiceUnavailableException,
  Inject,
  Logger,
  InternalServerErrorException,
} from '@nestjs/common';
import {
  v2 as cloudinary,
  UploadApiOptions,
  UploadApiResponse,
} from 'cloudinary';

import { CLOUDINARY } from './cloudinary.provider';
import { UploadResultDto } from './dto/result.dto';

// ─── Folder map — one folder per entity type ──────────────────────────────────

export const UPLOAD_FOLDERS = {
  product: 'mahaseel/products',
  farm: 'mahaseel/farms',
  users: 'mahaseel/users',
  auction: 'mahaseel/auctions',
  category: 'mahaseel/categories',
} as const;

export type UploadFolder = keyof typeof UPLOAD_FOLDERS;

// ─── Service ──────────────────────────────────────────────────────────────────

@Injectable()
export class UploadService {
  private readonly logger = new Logger(UploadService.name);

  private readonly localStorage: LocalImageStorage;

  constructor(
    @Inject(CLOUDINARY) private readonly configuredCloudinary: typeof cloudinary | null,
    private readonly config: ConfigService,
  ) { this.localStorage = new LocalImageStorage(config); }

  private get cloudinaryClient(): typeof cloudinary {
    if (!this.configuredCloudinary) throw new ServiceUnavailableException('Image uploads are not configured');
    return this.configuredCloudinary;
  }

  // ── Upload ─────────────────────────────────────────────────────────────────

  async upload(
    file: Express.Multer.File,
    folder: UploadFolder,
  ): Promise<UploadResultDto> {
    if (this.config.get('UPLOAD_STORAGE') === 'local') return this.localStorage.upload(file, folder);
    const cloudFolder = UPLOAD_FOLDERS[folder];

    const result = await this.streamToCloudinary(file.buffer, {
      folder: cloudFolder,
      transformation: [{ quality: 'auto', fetch_format: 'auto' }],
    });

    this.logger.log(`Uploaded [${result.public_id}] to ${cloudFolder}`);

    return this.toDto(result);
  }

  /**
   * Uploads new file first, then deletes old asset —
   * old URL stays valid until the new one is confirmed.
   */
  async replace(
    file: Express.Multer.File,
    folder: UploadFolder,
    oldPublicId: string,
  ): Promise<UploadResultDto> {
    const newAsset = await this.upload(file, folder);
    await this.delete(oldPublicId);
    return newAsset;
  }

  // ── Delete ─────────────────────────────────────────────────────────────────

  async delete(publicId: string): Promise<void> {
    if (publicId.startsWith('local/')) return this.localStorage.delete(publicId);
    try {
      const result = await this.cloudinaryClient.uploader.destroy(publicId);
      if (result.result !== 'ok' && result.result !== 'not found') {
        this.logger.warn(
          `Unexpected delete result for [${publicId}]: ${result.result}`,
        );
      }
    } catch (err) {
      // Log but never throw — a failed delete must not block the caller.
      this.logger.error(`Failed to delete asset [${publicId}]`, err);
    }
  }

  // ── Helpers ────────────────────────────────────────────────────────────────

  private streamToCloudinary(
    buffer: Buffer,
    options: UploadApiOptions,
  ): Promise<UploadApiResponse> {
    return new Promise((resolve, reject) => {
      const uploadStream = this.cloudinaryClient.uploader.upload_stream(
        options,
        (error, result) => {
          if (error || !result) {
            reject(
              new InternalServerErrorException(
                error?.message ?? 'Cloudinary upload failed',
              ),
            );
          } else {
            resolve(result);
          }
        },
      );

      uploadStream.on('error', (err) =>
        reject(
          // ← was missing
          new InternalServerErrorException(
            err?.message ?? 'Cloudinary stream error',
          ),
        ),
      );

      uploadStream.end(buffer);
    });
  }

  private toDto(result: UploadApiResponse): UploadResultDto {
    return {
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height,
      bytes: result.bytes,
      format: result.format,
    };
  }
}
