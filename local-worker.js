// LOCAL TESTING ONLY: does the job of the background Lambda and the scheduled sweep.
// Run in a second terminal:  node local-worker.js     (Ctrl+C to stop)
require('dotenv').config();
const { Pool } = require('pg');
const { runBulkSweep } = require('./worker');
const { getWalletToken } = require('./util');

if (process.env.ENV !== 'DEV') {
  console.error('Refusing to run: set ENV=DEV in .env');
  process.exit(1);
}

const pool = new Pool({
  user: process.env.DB_USER_DEV,
  host: process.env.HOST_DEV,
  database: process.env.DBNAME_DEV,
  password: process.env.DB_PASSWORD_DEV,
  port: process.env.PORT_DEV,
  max: 2,
});

const context = {
  functionName: 'local',
  getRemainingTimeInMillis: () => 900000, // no time limit locally
};

(async () => {
  console.log('Local worker started');
  for (;;) {
    try {
      await runBulkSweep(pool, context, (partnerId) => getWalletToken(pool, partnerId));
    } catch (error) {
      console.error('Sweep failed:', error.message);
    }
    await new Promise((resolve) => setTimeout(resolve, 10000));
  }
})();
