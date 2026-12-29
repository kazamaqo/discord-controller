// Rule storage: Postgres when DATABASE_URL is set, memory otherwise.
// Rules survive restarts only with Postgres (Railway reference variable).

export class MemoryStore {
  constructor() {
    this.rules = new Map(); // key -> rule
    this.persistent = false;
  }
  key(rule) {
    return `${rule.guildId}:${rule.channelId ?? "all"}:${rule.targetId}`;
  }
  async init() {}
  async list() {
    return [...this.rules.values()];
  }
  async upsert(rule) {
    this.rules.set(this.key(rule), rule);
    return rule;
  }
  async remove(guildId, targetId) {
    let removed = 0;
    for (const [key, rule] of this.rules) {
      if (rule.guildId === guildId && rule.targetId === targetId) {
        this.rules.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
  async clear(guildId) {
    let removed = 0;
    for (const [key, rule] of this.rules) {
      if (rule.guildId === guildId) {
        this.rules.delete(key);
        removed += 1;
      }
    }
    return removed;
  }
  async log() {}
}

export class PostgresStore {
  constructor(databaseUrl) {
    this.databaseUrl = databaseUrl;
    this.persistent = true;
    this.pool = null;
  }
  async init() {
    const { default: pg } = await import("pg");
    this.pool = new pg.Pool({
      connectionString: this.databaseUrl,
      ssl: /railway|proxy\.rlwy\.net/.test(this.databaseUrl)
        ? { rejectUnauthorized: false }
        : undefined,
      max: 3,
    });
    await this.pool.query(`
      CREATE TABLE IF NOT EXISTS autoreact_rules (
        guild_id TEXT NOT NULL,
        channel_id TEXT NOT NULL DEFAULT 'all',
        target_id TEXT NOT NULL,
        emojis JSONB NOT NULL,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (guild_id, channel_id, target_id)
      );
      CREATE TABLE IF NOT EXISTS autoreact_log (
        id BIGSERIAL PRIMARY KEY,
        guild_id TEXT,
        channel_id TEXT,
        message_id TEXT,
        target_id TEXT,
        emoji TEXT,
        ok BOOLEAN NOT NULL,
        error TEXT,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `);
  }
  async list() {
    const { rows } = await this.pool.query(
      "SELECT guild_id, channel_id, target_id, emojis FROM autoreact_rules",
    );
    return rows.map((r) => ({
      guildId: r.guild_id,
      channelId: r.channel_id === "all" ? null : r.channel_id,
      targetId: r.target_id,
      emojis: r.emojis,
    }));
  }
  async upsert(rule) {
    await this.pool.query(
      `INSERT INTO autoreact_rules (guild_id, channel_id, target_id, emojis)
       VALUES ($1, $2, $3, $4)
       ON CONFLICT (guild_id, channel_id, target_id)
       DO UPDATE SET emojis = EXCLUDED.emojis`,
      [rule.guildId, rule.channelId ?? "all", rule.targetId, JSON.stringify(rule.emojis)],
    );
    return rule;
  }
  async remove(guildId, targetId) {
    const res = await this.pool.query(
      "DELETE FROM autoreact_rules WHERE guild_id = $1 AND target_id = $2",
      [guildId, targetId],
    );
    return res.rowCount;
  }
  async clear(guildId) {
    const res = await this.pool.query(
      "DELETE FROM autoreact_rules WHERE guild_id = $1",
      [guildId],
    );
    return res.rowCount;
  }
  async log(entry) {
    try {
      await this.pool.query(
        `INSERT INTO autoreact_log (guild_id, channel_id, message_id, target_id, emoji, ok, error)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [
          entry.guildId ?? null,
          entry.channelId ?? null,
          entry.messageId ?? null,
          entry.targetId ?? null,
          entry.emoji ?? null,
          Boolean(entry.ok),
          entry.error ?? null,
        ],
      );
    } catch {
      // Logging must never break reacting.
    }
  }
}

export async function createStore(databaseUrl) {
  if (!databaseUrl) return new MemoryStore();
  const store = new PostgresStore(databaseUrl);
  await store.init();
  return store;
}
