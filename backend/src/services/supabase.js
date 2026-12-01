import { createClient } from '@supabase/supabase-js';
import { AppError } from '../utils/AppError.js';

export const REQUIRED_TABLES = [
  'campaigns',
  'leads',
  'lead_sources',
  'agent_runs',
  'website_audits',
  'lead_analyses',
  'lead_scores',
  'outreach_drafts',
  'outreach_logs',
  'suppression_list',
];

// Columns added by later migrations; the health check reports which
// migration still has to be applied.
export const REQUIRED_COLUMNS = [
  {
    table: 'lead_analyses',
    columns: ['services_offered', 'operational_needs', 'data_gaps'],
    migration: '20261121020000_lead_analyses_research_details.sql',
  },
];

const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);
const MISSING_COLUMN_CODES = new Set(['42703', 'PGRST204']);

const SCHEMA_OUTDATED = [500, 'DB_SCHEMA_OUTDATED', 'The database schema is out of date - apply the latest SQL migrations in database/migrations'];

const DB_ERRORS = {
  42703: SCHEMA_OUTDATED,
  PGRST204: SCHEMA_OUTDATED,
  23505: [409, 'DB_UNIQUE_VIOLATION', 'A record with the same unique value already exists'],
  23503: [409, 'DB_REFERENCE_VIOLATION', 'A referenced record does not exist or is still in use'],
  23514: [400, 'DB_CHECK_VIOLATION', 'A value violates a database rule'],
  23502: [400, 'DB_NOT_NULL_VIOLATION', 'A required value is missing'],
  '22P02': [400, 'DB_INVALID_INPUT', 'A value has an invalid format'],
};

// Check constraints that newer migrations widen: hitting one means the
// database has not been migrated yet, not that the input is wrong.
const MIGRATED_CHECKS = /lead_sources_source_type_check|suppression_list_has_identifier|outreach_drafts_status_check/;

export function mapDbError(error, operation) {
  const known = error?.code === '23514' && MIGRATED_CHECKS.test(error.message ?? '') ? SCHEMA_OUTDATED : DB_ERRORS[error?.code];
  if (known) {
    const [status, code, message] = known;
    return new AppError(message, {
      status,
      code,
      details: { operation, reason: error.message },
      cause: error,
    });
  }
  return new AppError(`Database operation failed: ${operation}`, {
    status: 502,
    code: 'DB_ERROR',
    details: { operation, dbCode: error?.code || undefined },
    cause: error,
  });
}

export function createSupabaseService(config, { client } = {}) {
  const { url, serviceRoleKey } = config.supabase;
  const configured = Boolean(client || (url && serviceRoleKey));

  const db =
    client ??
    (configured
      ? createClient(url, serviceRoleKey, {
          auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
          global: { headers: { 'x-application-name': 'naty-acquisition-backend' } },
        })
      : null);

  function getClient() {
    if (!db) throw AppError.notConfigured('Supabase');
    return db;
  }

  async function checkTable(table) {
    const { error, count } = await getClient()
      .from(table)
      .select('*', { count: 'exact', head: true });
    if (!error) return { table, exists: true, rowCount: count ?? 0 };
    if (MISSING_TABLE_CODES.has(error.code)) return { table, exists: false };
    throw new AppError(`Supabase query failed on table "${table}"`, {
      status: 502,
      code: 'SUPABASE_QUERY_FAILED',
      details: { table, code: error.code, hint: error.hint ?? undefined },
      cause: error,
    });
  }

  async function missingMigration({ table, columns, migration }) {
    const { error } = await getClient().from(table).select(columns.join(',')).limit(0);
    if (!error) return null;
    if (MISSING_COLUMN_CODES.has(error.code) || MISSING_TABLE_CODES.has(error.code)) return migration;
    throw new AppError(`Supabase query failed on table "${table}"`, {
      status: 502,
      code: 'SUPABASE_QUERY_FAILED',
      details: { table, code: error.code },
      cause: error,
    });
  }

  async function healthCheck() {
    if (!configured) return { configured: false, ok: false, message: 'SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY not set' };
    const started = Date.now();
    try {
      const tables = await Promise.all(REQUIRED_TABLES.map(checkTable));
      const missing = tables.filter((t) => !t.exists).map((t) => t.table);
      const pendingMigrations = missing.length
        ? []
        : (await Promise.all(REQUIRED_COLUMNS.map(missingMigration))).filter(Boolean);
      const ok = missing.length === 0 && pendingMigrations.length === 0;
      return {
        configured: true,
        ok,
        latencyMs: Date.now() - started,
        schemaApplied: ok,
        missingTables: missing,
        pendingMigrations,
        message: missing.length
          ? 'Connected, but the initial migration has not been fully applied'
          : pendingMigrations.length
            ? `Connected, but migrations are pending: ${pendingMigrations.join(', ')}`
            : 'Connected and schema verified',
      };
    } catch (error) {
      return {
        configured: true,
        ok: false,
        latencyMs: Date.now() - started,
        message: error instanceof AppError ? error.message : 'Unable to reach Supabase',
        details: error instanceof AppError ? error.details : { reason: error?.message },
      };
    }
  }

  return { isConfigured: () => configured, getClient, healthCheck };
}
