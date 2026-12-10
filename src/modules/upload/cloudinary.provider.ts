import { v2 as cloudinary } from 'cloudinary';
import { ConfigService } from '@nestjs/config';

export const CLOUDINARY = 'CLOUDINARY';

export const CloudinaryProvider = {
  provide: CLOUDINARY,
  inject: [ConfigService],
  useFactory: (config: ConfigService): typeof cloudinary | null => {
    const ready = config.get('CLOUDINARY_CLOUD_NAME') && config.get('CLOUDINARY_API_KEY') && config.get('CLOUDINARY_API_SECRET');
    if (!ready) {
      if (config.get('app.env') !== 'development') throw new Error('Cloudinary configuration is required');
      return null;
    }
    cloudinary.config({
      cloud_name: config.getOrThrow<string>('CLOUDINARY_CLOUD_NAME'),
      api_key: config.getOrThrow<string>('CLOUDINARY_API_KEY'),
      api_secret: config.getOrThrow<string>('CLOUDINARY_API_SECRET'),
    });

    return cloudinary;
  },
};
