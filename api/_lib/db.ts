import mysql from 'mysql2/promise';

let poolInstance: mysql.Pool | null = null;

export function getDbPool(): mysql.Pool | null {
  if (poolInstance) {
    return poolInstance;
  }

  const host = process.env.DB_HOST || process.env.TIDB_HOST;
  const user = process.env.DB_USER || process.env.TIDB_USER;
  const password = process.env.DB_PASSWORD || process.env.TIDB_PASSWORD;
  const database = process.env.DB_NAME || process.env.TIDB_DATABASE || "fastfvu_central";
  const port = Number(process.env.DB_PORT || process.env.TIDB_PORT || 4000);

  if (!host || !user) {
    return null;
  }

  try {
    poolInstance = mysql.createPool({
      host,
      user,
      password,
      database,
      port,
      ssl: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true
      },
      waitForConnections: true,
      connectionLimit: 5,
      queueLimit: 0,
      connectTimeout: 10000
    });
    return poolInstance;
  } catch (err) {
    console.warn("Failed to initialize TiDB connection pool:", err);
    return null;
  }
}

export const pool = getDbPool();
export default pool;
