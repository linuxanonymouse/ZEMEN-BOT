import { sql } from '../db/client.js';
import { seedCatalog } from '../services/seed.js';

async function main() {
  await seedCatalog();
  console.log('Seeded tracks and languages.');
  await sql.end();
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
