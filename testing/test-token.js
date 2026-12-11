require('dotenv').config();
const { Pool } = require('pg');
const { getWalletToken } = require('../util');

const pool = new Pool({
  user: process.env.DB_USER_DEV,
  host: process.env.HOST_DEV,
  database: process.env.DBNAME_DEV,
  password: process.env.DB_PASSWORD_DEV,
  port: process.env.PORT_DEV,
});

(async () => {
  const partnerId = process.argv[2];
  try {
    const token = await getWalletToken(pool, partnerId);
    console.log({
      database: process.env.DBNAME_DEV,
      partnerId,
      rowFound: Boolean(token),
      designId: token?.design_id,
      hasApiToken: Boolean(token?.api_token),   // the token itself is not printed
    });
  } catch (error) {
    console.error('Query failed:', error.message);
  } finally {
    await pool.end();
  }
})();