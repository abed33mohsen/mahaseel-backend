// Local PostgreSQL only. The suite creates and removes a uniquely named test DB.
process.env.MAHASEEL_TEST_DB = 'true';
require('jest').run([
  '--runInBand',
  '--testPathPatterns=trading.integration',
  ...process.argv.slice(2),
]);
