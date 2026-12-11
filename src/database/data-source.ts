import 'dotenv/config';
import { DataSource } from 'typeorm';
import { CurrentSchema1797033600000 } from './migrations/1797033600000-CurrentSchema';

// The default migration track initializes a NEW database using current entities.
// Historical migrations are retained separately; never replay them on a DB_SYNC database.
export default new DataSource({
  type: 'postgres',
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  username: process.env.DB_USERNAME,
  password: process.env.DB_PASSWORD,
  database: process.env.DB_NAME,
  entities: [__dirname + '/../**/*.entity{.ts,.js}'],
  migrations: [CurrentSchema1797033600000],
  migrationsTableName: 'typeorm_migrations',
  synchronize: false,
});
