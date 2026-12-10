import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import sharp from 'sharp';
import { UploadResultDto } from './dto/result.dto';

export function localUploadRoot(config: ConfigService): string {
  return resolve(config.get<string>('LOCAL_UPLOAD_ROOT') || join(__dirname, '../../../uploads'));
}
const FOLDERS = ['product', 'farm', 'users', 'auction', 'category'];
const TYPES: Record<string, string> = { jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp' };
export class LocalImageStorage {
  constructor(private readonly config: ConfigService) {}
  async upload(file: Express.Multer.File, folder: string): Promise<UploadResultDto> {
    if (!FOLDERS.includes(folder)) throw new BadRequestException('Invalid image folder');
    if (!file?.buffer?.length || file.buffer.length > 5 * 1024 * 1024) throw new BadRequestException('Images must be at most 5 MB');
    let converted: {data: Buffer; info: sharp.OutputInfo};
    try {
      const image = sharp(file.buffer, { limitInputPixels: 25000000, failOn: 'warning' });
      const metadata = await image.metadata();
      if (!metadata.format || TYPES[metadata.format] !== file.mimetype || !TYPES[metadata.format]) throw new Error('Unsupported image');
      converted = await image.rotate().resize({ width: 2400, height: 2400, fit: 'inside', withoutEnlargement: true }).webp({ quality: 85 }).toBuffer({ resolveWithObject: true });
    } catch {
      throw new BadRequestException('Choose a valid JPEG, PNG or WebP image (up to 25 megapixels)');
    }
    const filename = randomUUID() + '.webp';
    const directory = join(localUploadRoot(this.config), folder);
    await mkdir(directory, { recursive: true });
    await writeFile(join(directory, filename), converted.data, { flag: 'wx' });
    const base = (this.config.get<string>('LOCAL_UPLOAD_BASE_URL') || 'http://localhost:3000').replace(/\/+$/, '');
    return { url: `${base}/uploads/${folder}/${filename}`, publicId: `local/${folder}/${filename}`, width: converted.info.width, height: converted.info.height, bytes: converted.info.size, format: 'webp' };
  }
  async delete(publicId: string): Promise<void> {
    const match = /^local\/(product|farm|users|auction|category)\/([a-f0-9-]{36}\.webp)$/.exec(publicId);
    if (!match) throw new BadRequestException('Invalid local image ID');
    try { await unlink(join(localUploadRoot(this.config), match[1], match[2])); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
}
