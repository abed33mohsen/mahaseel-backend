import { DataSource } from 'typeorm';
import { seedCategories } from './categories.seed';
export class CategorySeeder {
  async run(dataSource: DataSource): Promise<void> {
    await seedCategories(dataSource);
  }
}
