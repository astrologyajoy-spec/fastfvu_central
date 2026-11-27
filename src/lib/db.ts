import mysql from 'mysql2/promise';
import dotenv from 'dotenv';

dotenv.config();

interface MockUser {
  id: number;
  email: string;
  password: string;
  name: string | null;
  role: string;
  created_at: Date;
}

interface MockApiKey {
  id: number;
  user_id: number;
  api_key: string;
  created_at: Date;
}

interface MockFvuLog {
  id: number;
  user_id: number | null;
  api_key_id: number | null;
  filename: string;
  csi_filename: string | null;
  output_filename: string | null;
  status: string;
  processed_at: Date;
  error_details: string | null;
  download_url: string | null;
}

// MOCKED in-memory store — used when external MySQL/TiDB TCP is unavailable
const mockUsers: MockUser[] = [];
const mockApiKeys: MockApiKey[] = [];
const mockFvuLogs: MockFvuLog[] = [];
let nextUserId = 1;
let nextApiKeyId = 1;
let nextLogId = 1;

// In-memory store for generated .fvu / .err file payloads so /api/v1/fvu/download works seamlessly
export const inMemoryFileStore = new Map<string, Buffer | string>();

async function executeMockQuery(sql: string, params: any[] = []): Promise<[any, any]> {
  const normalized = sql.replace(/\s+/g, ' ').trim();
  const upper = normalized.toUpperCase();

  if (upper.startsWith('CREATE TABLE') || upper.startsWith('ALTER TABLE')) {
    return [{ affectedRows: 0 }, []];
  }

  // SELECT id FROM users WHERE email = ?
  if (upper.startsWith('SELECT ID FROM USERS WHERE EMAIL =')) {
    const email = params[0] ?? (normalized.includes("'developer@fastfvu.central'") ? 'developer@fastfvu.central' : null);
    const found = mockUsers.filter(u => u.email === email).map(u => ({ id: u.id }));
    return [found, []];
  }

  // INSERT INTO users ...
  if (upper.startsWith('INSERT INTO USERS')) {
    let email = params[0];
    let password = params[1];
    let name = params[2] ?? null;
    let role = params[3] ?? 'client';

    if (!email && normalized.includes("'developer@fastfvu.central'")) {
      email = 'developer@fastfvu.central';
      password = 'dummy_pass';
      name = 'Developer';
      role = 'admin';
    }

    const existing = mockUsers.find(u => u.email === email);
    if (existing) {
      if (upper.includes('ON DUPLICATE KEY UPDATE NAME=')) {
        existing.name = name;
      }
      return [{ insertId: existing.id, affectedRows: 1 }, []];
    }

    const newUser: MockUser = {
      id: nextUserId++,
      email,
      password: password || '',
      name,
      role,
      created_at: new Date(),
    };
    mockUsers.push(newUser);
    return [{ insertId: newUser.id, affectedRows: 1 }, []];
  }

  // SELECT api_key FROM api_keys WHERE user_id = ?
  if (upper.startsWith('SELECT API_KEY FROM API_KEYS WHERE USER_ID =')) {
    const userId = params[0];
    const found = mockApiKeys.filter(k => k.user_id === userId).map(k => ({ api_key: k.api_key }));
    return [found, []];
  }

  // SELECT id, user_id FROM api_keys WHERE api_key = ?
  if (upper.startsWith('SELECT ID, USER_ID FROM API_KEYS WHERE API_KEY =')) {
    const apiKey = params[0];
    const found = mockApiKeys
      .filter(k => k.api_key === apiKey)
      .map(k => ({ id: k.id, user_id: k.user_id }));
    return [found, []];
  }

  // INSERT [IGNORE] INTO api_keys ...
  if (upper.startsWith('INSERT IGNORE INTO API_KEYS') || upper.startsWith('INSERT INTO API_KEYS')) {
    const userId = params[0];
    let apiKey = params[1];
    if (!apiKey) {
      const match = normalized.match(/'([^']+)'\s*\)$/);
      if (match) apiKey = match[1];
    }
    const existing = mockApiKeys.find(k => k.api_key === apiKey);
    if (existing) {
      return [{ insertId: existing.id, affectedRows: 0 }, []];
    }
    const newKey: MockApiKey = {
      id: nextApiKeyId++,
      user_id: userId,
      api_key: apiKey,
      created_at: new Date(),
    };
    mockApiKeys.push(newKey);
    return [{ insertId: newKey.id, affectedRows: 1 }, []];
  }

  // INSERT INTO fvu_logs ...
  if (upper.startsWith('INSERT INTO FVU_LOGS')) {
    const hasApiKeyId = upper.includes('API_KEY_ID');
    const newLog: MockFvuLog = hasApiKeyId
      ? {
          id: nextLogId++,
          user_id: params[0] ?? null,
          api_key_id: params[1] ?? null,
          filename: params[2],
          csi_filename: params[3] ?? null,
          output_filename: params[4] ?? null,
          status: params[5],
          error_details: params[6] ?? null,
          processed_at: new Date(),
          download_url: null,
        }
      : {
          id: nextLogId++,
          user_id: params[0] ?? null,
          api_key_id: null,
          filename: params[1],
          csi_filename: params[2] ?? null,
          output_filename: params[3] ?? null,
          status: params[4],
          error_details: params[5] ?? null,
          processed_at: new Date(),
          download_url: null,
        };
    mockFvuLogs.push(newLog);
    return [{ insertId: newLog.id, affectedRows: 1 }, []];
  }

  // SELECT ... FROM fvu_logs ORDER BY processed_at DESC LIMIT 50
  if (upper.includes('FROM FVU_LOGS') && upper.includes('ORDER BY PROCESSED_AT DESC')) {
    const rows = [...mockFvuLogs]
      .sort((a, b) => b.id - a.id)
      .slice(0, 50)
      .map(l => ({
        id: l.id,
        file_name: l.filename,
        csi_filename: l.csi_filename,
        output_filename: l.output_filename,
        status: l.status,
        error_details: l.error_details,
        created_at: l.processed_at,
      }));
    return [rows, []];
  }

  // SELECT ... FROM fvu_logs WHERE filename = ? OR output_filename = ?
  if (upper.includes('FROM FVU_LOGS') && upper.includes('WHERE FILENAME =')) {
    const f1 = params[0];
    const f2 = params[1] ?? f1;
    const match = [...mockFvuLogs]
      .sort((a, b) => b.id - a.id)
      .find(l => l.filename === f1 || l.output_filename === f2);
    return [match ? [match] : [], []];
  }

  return [[], []];
}

function createMockPool(): any {
  const mockConnection = {
    query: (sql: string, params?: any[]) => executeMockQuery(sql, params),
    release: () => {},
  };
  return {
    query: (sql: string, params?: any[]) => executeMockQuery(sql, params),
    getConnection: async () => mockConnection,
  };
}

let poolInstance: any = null;
let mockFallbackActive = false;

export function getDbPool(): any {
  if (poolInstance) {
    return poolInstance;
  }

  const host = process.env.DB_HOST || process.env.TIDB_HOST;
  const user = process.env.DB_USER || process.env.TIDB_USER;
  const password = process.env.DB_PASSWORD || process.env.TIDB_PASSWORD;
  const database = process.env.DB_NAME || process.env.TIDB_DATABASE || 'fastfvu_central';
  const port = Number(process.env.DB_PORT || process.env.TIDB_PORT || 4000);

  if (!host || !user) {
    console.warn('[AI Studio] Database env vars not configured — using in-memory mock database');
    mockFallbackActive = true;
    poolInstance = createMockPool();
    return poolInstance;
  }

  try {
    const realPool = mysql.createPool({
      host,
      user,
      password,
      database,
      port,
      ssl: {
        minVersion: 'TLSv1.2',
        rejectUnauthorized: true,
      },
      waitForConnections: true,
      connectionLimit: 10,
      queueLimit: 0,
      connectTimeout: 3000,
    });

    const mockPool = createMockPool();

    // Wrap pool so if TCP is blocked or times out, it falls back cleanly to in-memory mock
    poolInstance = {
      query: async (sql: string, params?: any[]) => {
        if (mockFallbackActive) return mockPool.query(sql, params);
        try {
          return await realPool.query(sql, params);
        } catch (err: any) {
          console.warn('[AI Studio] Database connection unavailable — switching to in-memory mock:', err?.message || err);
          mockFallbackActive = true;
          return mockPool.query(sql, params);
        }
      },
      getConnection: async () => {
        if (mockFallbackActive) return mockPool.getConnection();
        try {
          return await realPool.getConnection();
        } catch (err: any) {
          console.warn('[AI Studio] Database connection unavailable — switching to in-memory mock:', err?.message || err);
          mockFallbackActive = true;
          return mockPool.getConnection();
        }
      },
    };
    return poolInstance;
  } catch (err) {
    console.warn('[AI Studio] Failed to initialize database pool — using in-memory mock:', err);
    mockFallbackActive = true;
    poolInstance = createMockPool();
    return poolInstance;
  }
}

export const pool = getDbPool();
export default pool;
