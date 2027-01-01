// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
const Database = require('better-sqlite3');
const path = require('path');
const fs = require('fs').promises;
const fsSync = require('fs');
const { getConfigDir } = require('./config');
const { normalizeRepoPath } = require('./utils/paths');
const { isFileCouncilId, readCouncilFiles } = require('./councils/council-files');

let dbPath = null;

/**
 * Gets the database file path, lazily defaulting to the standard location.
 * @returns {string} - Database file path
 */
function getDbPath() {
  if (!dbPath) {
    dbPath = path.join(getConfigDir(), 'database.db');
  }
  return dbPath;
}

/**
 * Current schema version - increment this when adding new migrations
 */
const CURRENT_SCHEMA_VERSION = 63;

/**
 * Database schema SQL statements
 */
const SCHEMA_SQL = {
  reviews: `
    CREATE TABLE IF NOT EXISTS reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_number INTEGER,
      repository TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'submitted', 'pending')),
      review_id INTEGER,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      submitted_at DATETIME,
      review_data TEXT,
      custom_instructions TEXT,
      review_type TEXT DEFAULT 'pr' CHECK(review_type IN ('pr', 'local')),
      local_path TEXT,
      local_head_sha TEXT,
      summary TEXT,
      name TEXT,
      local_mode TEXT DEFAULT 'uncommitted',
      local_base_branch TEXT,
      local_head_branch TEXT,
      local_scope_start TEXT DEFAULT 'unstaged',
      local_scope_end TEXT DEFAULT 'untracked',
      associated_prs TEXT
    )
  `,

  comment_postings: `
    CREATE TABLE IF NOT EXISTS comment_postings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      comment_id INTEGER NOT NULL REFERENCES comments(id) ON DELETE CASCADE,
      github_review_row_id INTEGER REFERENCES github_reviews(id) ON DELETE SET NULL,
      comment_body TEXT,
      body TEXT NOT NULL,
      file TEXT,
      line_start INTEGER,
      line_end INTEGER,
      side TEXT,
      is_file_level INTEGER NOT NULL DEFAULT 0,
      github_comment_id TEXT,
      github_comment_node_id TEXT,
      github_comment_url TEXT,
      backfilled INTEGER NOT NULL DEFAULT 0,
      kind TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'update')),
      posted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP
    )
  `,

  comments_old: `
    CREATE TABLE IF NOT EXISTS comments_old (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      file_path TEXT NOT NULL,
      line_number INTEGER,
      comment_text TEXT NOT NULL,
      comment_type TEXT NOT NULL DEFAULT 'user' CHECK(comment_type IN ('user', 'ai', 'system')),
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'adopted', 'discarded')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews (id) ON DELETE CASCADE
    )
  `,

  comments: `
    CREATE TABLE IF NOT EXISTS comments (
      id INTEGER PRIMARY KEY,
      review_id INTEGER,
      source TEXT,
      author TEXT,

      ai_run_id TEXT,
      ai_level INTEGER,
      ai_confidence REAL,

      file TEXT,
      line_start INTEGER,
      line_end INTEGER,
      diff_position INTEGER,
      side TEXT DEFAULT 'RIGHT' CHECK(side IN ('LEFT', 'RIGHT')),
      commit_sha TEXT,
      type TEXT,
      title TEXT,
      body TEXT,
      suggestion_text TEXT,
      reasoning TEXT,

      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'dismissed', 'adopted', 'submitted', 'draft', 'inactive')),
      status_reason TEXT,
      adopted_as_id INTEGER,
      parent_id INTEGER,
      is_file_level INTEGER DEFAULT 0,

      voice_id TEXT,
      is_raw INTEGER DEFAULT 0,

      severity TEXT,
      file_blob TEXT,

      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (adopted_as_id) REFERENCES comments(id),
      FOREIGN KEY (parent_id) REFERENCES comments(id)
    )
  `,

  pr_metadata: `
    CREATE TABLE IF NOT EXISTS pr_metadata (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      pr_number INTEGER NOT NULL,
      repository TEXT NOT NULL,
      title TEXT,
      description TEXT,
      author TEXT,
      base_branch TEXT,
      head_branch TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      pr_data TEXT,
      last_ai_run_id TEXT,
      last_accessed_at TEXT,
      host TEXT,
      UNIQUE(pr_number, repository)
    )
  `,

  worktrees: `
    CREATE TABLE IF NOT EXISTS worktrees (
      id TEXT PRIMARY KEY,
      pr_number INTEGER NOT NULL,
      repository TEXT NOT NULL,
      branch TEXT NOT NULL,
      path TEXT NOT NULL,
      created_at TEXT NOT NULL,
      last_accessed_at TEXT NOT NULL,
      UNIQUE(pr_number, repository)
    )
  `,

  repo_settings: `
    CREATE TABLE IF NOT EXISTS repo_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      repository TEXT NOT NULL UNIQUE COLLATE NOCASE,
      default_instructions TEXT,
      default_provider TEXT,
      default_model TEXT,
      default_council_id TEXT,
      default_tab TEXT,
      default_chat_instructions TEXT,
      local_path TEXT,
      auto_branch_review INTEGER DEFAULT 0,
      pool_size INTEGER,
      pool_fetch_interval_minutes INTEGER,
      pool_fetch_started_at TEXT,
      pool_fetch_finished_at TEXT,
      pool_fetch_owner TEXT,
      load_skills INTEGER,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `,

  analysis_runs: `
    CREATE TABLE IF NOT EXISTS analysis_runs (
      id TEXT PRIMARY KEY,
      review_id INTEGER NOT NULL,
      provider TEXT,
      model TEXT,
      tier TEXT,
      custom_instructions TEXT,
      global_instructions TEXT,
      repo_instructions TEXT,
      request_instructions TEXT,
      head_sha TEXT,
      diff TEXT,
      summary TEXT,
      status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
      total_suggestions INTEGER DEFAULT 0,
      files_analyzed INTEGER DEFAULT 0,
      started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMP,
      parent_run_id TEXT,
      config_type TEXT DEFAULT 'single',
      levels_config TEXT,
      level_outcomes TEXT,
      scope_start TEXT,
      scope_end TEXT,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
    )
  `,

  local_diffs: `
    CREATE TABLE IF NOT EXISTS local_diffs (
      review_id INTEGER PRIMARY KEY,
      diff_text TEXT,
      stats TEXT,
      digest TEXT,
      captured_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
    )
  `,

  github_reviews: `
    CREATE TABLE IF NOT EXISTS github_reviews (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
      github_review_id TEXT,
      github_node_id TEXT,
      state TEXT NOT NULL DEFAULT 'local' CHECK(state IN ('local', 'pending', 'submitted', 'dismissed')),
      event TEXT CHECK(event IN ('APPROVE', 'COMMENT', 'REQUEST_CHANGES')),
      body TEXT,
      submitted_at DATETIME,
      github_url TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  councils: `
    CREATE TABLE IF NOT EXISTS councils (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      type TEXT DEFAULT 'advanced',
      config JSON NOT NULL,
      last_used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  chat_sessions: `
    CREATE TABLE IF NOT EXISTS chat_sessions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      context_comment_id INTEGER,
      agent_session_id TEXT, -- Reserved: agent session ID for future reconnection support
      provider TEXT NOT NULL,
      model TEXT,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'closed', 'error')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (context_comment_id) REFERENCES comments(id) ON DELETE SET NULL
    )
  `,

  chat_messages: `
    CREATE TABLE IF NOT EXISTS chat_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id INTEGER NOT NULL,
      role TEXT NOT NULL,
      type TEXT DEFAULT 'message',
      content TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
    )
  `,

  context_files: `
    CREATE TABLE IF NOT EXISTS context_files (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      file TEXT NOT NULL,
      line_start INTEGER NOT NULL,
      line_end INTEGER NOT NULL,
      label TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
    )
  `,

  hunk_summaries: `
    CREATE TABLE IF NOT EXISTS hunk_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      file_path TEXT NOT NULL,
      content_hash TEXT NOT NULL,
      summary_text TEXT,
      trivial_reason TEXT,
      provider TEXT,
      model TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      CHECK (summary_text IS NOT NULL OR trivial_reason IS NOT NULL),
      UNIQUE (review_id, content_hash)
    )
  `,

  tours: `
    CREATE TABLE IF NOT EXISTS tours (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL UNIQUE,
      stops TEXT NOT NULL,
      diff_hash TEXT NOT NULL,
      provider TEXT,
      model TEXT,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
    )
  `,

  github_pr_cache: `
    CREATE TABLE IF NOT EXISTS github_pr_cache (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      owner TEXT NOT NULL,
      repo TEXT NOT NULL,
      number INTEGER NOT NULL,
      title TEXT,
      author TEXT,
      updated_at TEXT,
      html_url TEXT,
      state TEXT DEFAULT 'open',
      collection TEXT NOT NULL,
      host TEXT,
      fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  worktree_pool: `
    CREATE TABLE IF NOT EXISTS worktree_pool (
      id TEXT PRIMARY KEY,
      repository TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'available'
        CHECK(status IN ('available', 'in_use', 'switching', 'creating')),
      current_pr_number INTEGER,
      current_review_id INTEGER,
      last_switched_at TEXT,
      last_fetched_at TEXT,
      last_fetch_attempt_at TEXT,
      fetch_failure_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      holder_pid INTEGER,
      holder_claimed_at TEXT
    )
  `,

  external_comments: `
    CREATE TABLE IF NOT EXISTS external_comments (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      source TEXT NOT NULL,
      external_id TEXT NOT NULL,
      in_reply_to_id TEXT,
      parent_id INTEGER,
      external_url TEXT,
      author TEXT,
      author_url TEXT,
      file TEXT NOT NULL,
      side TEXT,
      line_start INTEGER,
      line_end INTEGER,
      diff_position INTEGER,
      commit_sha TEXT,
      is_outdated INTEGER NOT NULL DEFAULT 0,
      is_file_level INTEGER NOT NULL DEFAULT 0,
      original_line_start INTEGER,
      original_line_end INTEGER,
      original_commit_sha TEXT,
      body TEXT,
      external_created_at TEXT,
      synced_at TEXT,
      pull_request TEXT,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (parent_id) REFERENCES external_comments(id) ON DELETE SET NULL
    )
  `,

  global_settings: `
    CREATE TABLE IF NOT EXISTS global_settings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      key TEXT NOT NULL UNIQUE,
      value TEXT NOT NULL,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `,

  // Global (user-level) reusable chat prompt snippets. No `repository` column
  // now; repo-scoping later is a non-breaking ALTER TABLE ADD COLUMN + WHERE
  // filter. MRU order comes from last_used_at (see ChatSnippetRepository).
  chat_snippets: `
    CREATE TABLE IF NOT EXISTS chat_snippets (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      body TEXT NOT NULL,
      last_used_at DATETIME,
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
    )
  `
};

/**
 * Index SQL statements for performance
 */
const INDEX_SQL = [
  'CREATE INDEX IF NOT EXISTS idx_comment_postings_comment ON comment_postings(comment_id, id)',
  'CREATE INDEX IF NOT EXISTS idx_comment_postings_github_review ON comment_postings(github_review_row_id)',
  'CREATE INDEX IF NOT EXISTS idx_reviews_pr ON reviews(pr_number, repository)',
  'CREATE INDEX IF NOT EXISTS idx_comments_review_file ON comments(review_id, file, line_start)',
  'CREATE INDEX IF NOT EXISTS idx_comments_ai_run ON comments(ai_run_id)',
  'CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status)',
  'CREATE INDEX IF NOT EXISTS idx_comments_file_level ON comments(review_id, file, is_file_level)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_pr_metadata_unique ON pr_metadata(pr_number, repository)',
  'CREATE INDEX IF NOT EXISTS idx_pr_metadata_last_accessed ON pr_metadata(last_accessed_at)',
  'CREATE INDEX IF NOT EXISTS idx_worktrees_last_accessed ON worktrees(last_accessed_at)',
  'CREATE INDEX IF NOT EXISTS idx_worktrees_repo ON worktrees(repository)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_repo_settings_repository ON repo_settings(repository COLLATE NOCASE)',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_local ON reviews(local_path, local_head_sha, local_head_branch) WHERE review_type = \'local\'',
  // Partial unique index for PR reviews only (NULL pr_number values for local reviews should not conflict)
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_pr_unique ON reviews(pr_number, repository) WHERE review_type = \'pr\'',
  // Analysis runs indexes
  'CREATE INDEX IF NOT EXISTS idx_analysis_runs_review_id ON analysis_runs(review_id, started_at DESC)',
  'CREATE INDEX IF NOT EXISTS idx_analysis_runs_status ON analysis_runs(status)',
  'CREATE INDEX IF NOT EXISTS idx_analysis_runs_parent ON analysis_runs(parent_run_id)',
  // GitHub reviews indexes
  'CREATE INDEX IF NOT EXISTS idx_github_reviews_review_id ON github_reviews(review_id)',
  'CREATE INDEX IF NOT EXISTS idx_github_reviews_state ON github_reviews(state)',
  // One row per GitHub review; rows without a GitHub identity stay unconstrained
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_github_reviews_node_unique ON github_reviews(review_id, github_node_id) WHERE github_node_id IS NOT NULL',
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_github_reviews_id_unique ON github_reviews(review_id, github_review_id) WHERE github_review_id IS NOT NULL',
  // Council indexes
  'CREATE INDEX IF NOT EXISTS idx_councils_name ON councils(name)',
  // Voice tracking indexes
  'CREATE INDEX IF NOT EXISTS idx_comments_voice ON comments(voice_id)',
  'CREATE INDEX IF NOT EXISTS idx_comments_is_raw ON comments(is_raw)',
  // Chat indexes
  'CREATE INDEX IF NOT EXISTS idx_chat_sessions_review ON chat_sessions(review_id)',
  'CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id)',
  // Context files indexes
  'CREATE INDEX IF NOT EXISTS idx_context_files_review ON context_files(review_id)',
  // Hunk summaries indexes
  'CREATE INDEX IF NOT EXISTS idx_hunk_summaries_review ON hunk_summaries(review_id)',
  // GitHub PR cache indexes. `host` is part of the unique key so a dual-host
  // repo can cache the same (collection, owner, repo, number) from github.com
  // (host NULL) AND its alt host (host = api_host URL) without colliding —
  // independently-numbered PRs across systems overlap on small numbers. SQLite
  // treats NULLs as distinct in unique indexes, so two NULL-host rows would not
  // collide, but the collections refresh DELETEs the collection before
  // re-inserting, so duplicate NULL-host rows can't accumulate. See migration 51.
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_github_pr_cache_unique ON github_pr_cache(collection, owner, repo, number, host)',
  // Worktree pool indexes
  'CREATE INDEX IF NOT EXISTS idx_worktree_pool_repo ON worktree_pool(repository)',
  'CREATE INDEX IF NOT EXISTS idx_worktree_pool_status ON worktree_pool(repository, status)',
  'CREATE INDEX IF NOT EXISTS idx_worktree_pool_lru ON worktree_pool(repository, status, last_switched_at)',
  // External comments indexes (read-only mirror of GitHub/etc. PR review comments)
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_external_comments_unique ON external_comments(review_id, source, external_id)',
  'CREATE INDEX IF NOT EXISTS idx_external_comments_anchor ON external_comments(review_id, file, line_end)',
  'CREATE INDEX IF NOT EXISTS idx_external_comments_parent_lookup ON external_comments(review_id, source, in_reply_to_id)',
  // Global settings (in-app overrides). key is already UNIQUE in the table, but
  // the explicit index keeps parity with the test schema and lookup by key fast.
  'CREATE UNIQUE INDEX IF NOT EXISTS idx_global_settings_key ON global_settings(key)',
  // Chat snippets MRU lookup by last_used_at.
  'CREATE INDEX IF NOT EXISTS idx_chat_snippets_last_used ON chat_snippets(last_used_at DESC)'
];

/**
 * Migration definitions - each migration brings the database from version N-1 to N
 * Migrations are run sequentially based on schema version
 *
 * Migration 0->1: Initial migration for existing databases
 * - Adds diff_position column to comments table
 * - Adds review_id column to reviews table
 * - Adds side column to comments table
 * - Adds commit_sha column to comments table
 * - Adds custom_instructions column to reviews table
 * - Creates repo_settings table if not exists
 */

/**
 * Helper to check if a column exists in a table
 * Used by migrations to safely add columns idempotently
 * @param {Database} db - Database instance
 * @param {string} table - Table name
 * @param {string} column - Column name
 * @returns {boolean} True if column exists
 */
function columnExists(db, table, column) {
  const rows = db.prepare(`PRAGMA table_info(${table})`).all();
  return rows ? rows.some(row => row.name === column) : false;
}

/**
 * Helper to check if a table exists in the database
 * Used by migrations to safely create tables idempotently
 * @param {Database} db - Database instance
 * @param {string} tableName - Table name
 * @returns {boolean} True if table exists
 */
function tableExists(db, tableName) {
  const row = db.prepare(
    `SELECT name FROM sqlite_master WHERE type='table' AND name=?`
  ).get(tableName);
  return !!row;
}

// Bind each legacy comment's values rather than referencing outer columns in
// ORDER BY (unsupported by SQLite). Guarding by posting makes crash retry safe.
function backfillLegacyPostings(db) {
  const comments = db.prepare(`SELECT * FROM comments c
    WHERE status IN ('submitted', 'draft')
      AND NOT EXISTS (SELECT 1 FROM comment_postings p WHERE p.comment_id = c.id)`).all();
  const findReview = db.prepare(`SELECT id FROM github_reviews WHERE review_id = ?
    ORDER BY (state = 'pending') = ? DESC,
      julianday(created_at) <= julianday(?) + 5.0/86400 DESC,
      created_at DESC, id DESC LIMIT 1`);
  const insert = db.prepare(`INSERT INTO comment_postings
    (comment_id, github_review_row_id, comment_body, body, file, line_start, line_end,
      side, is_file_level, backfilled, posted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, COALESCE(?, CURRENT_TIMESTAMP))`);
  for (const c of comments) {
    const review = findReview.get(c.review_id, c.status === 'draft' ? 1 : 0, c.updated_at);
    insert.run(c.id, review?.id ?? null, c.body, c.body ?? '', c.file,
      c.line_start, c.line_end, c.side, c.is_file_level || 0, c.updated_at);
  }
}

/**
 * Fold one github_reviews row into another row of the same GitHub review and
 * delete it. Its comment postings move along, or they would lose their review
 * (ON DELETE SET NULL). The kept row is the newer one and wins, except that it
 * takes what it lacks, that a submitted review stays submitted, and that the
 * summary, event and time come from the row that recorded the submission. Only
 * that row has an event: a draft sync knows none.
 */
function foldGitHubReviewRow(db, dropId, keepId) {
  const get = db.prepare('SELECT * FROM github_reviews WHERE id = ?');
  const drop = get.get(dropId);
  const keep = get.get(keepId);
  const wasSubmitted = drop.state === 'submitted' && ['local', 'pending'].includes(keep.state);
  const [first, second] = !keep.event && (drop.event || wasSubmitted) ? [drop, keep] : [keep, drop];
  db.prepare('UPDATE comment_postings SET github_review_row_id = ? WHERE github_review_row_id = ?').run(keepId, dropId);
  // Before the update: the unique indexes allow an identity only once.
  db.prepare('DELETE FROM github_reviews WHERE id = ?').run(dropId);
  db.prepare(`UPDATE github_reviews SET github_node_id = ?, github_review_id = ?, state = ?,
    event = ?, body = ?, submitted_at = ?, github_url = ? WHERE id = ?`).run(
    preferredNodeId(keep.github_node_id, drop.github_node_id), keep.github_review_id ?? drop.github_review_id,
    wasSubmitted ? 'submitted' : keep.state, first.event ?? second.event, first.body ?? second.body,
    first.submitted_at ?? second.submitted_at, first.github_url ?? second.github_url, keepId
  );
}

/** A host without node ids reports the number in their place: a real one wins. */
function preferredNodeId(stored, other) {
  return stored == null || (/^\d+$/.test(stored) && other != null) ? other : stored;
}

/** Under the write lock, so that a second process starting now waits and then finds the column (as in migration 59). */
function addTextColumn(db, table, column) {
  db.transaction(() => {
    if (tableExists(db, table) && !columnExists(db, table, column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} TEXT`);
    }
  }).immediate();
}

const MIGRATIONS = {
  // Migration to version 1: handles all legacy column additions
  1: (db) => {
    console.log('Running migration to schema version 1...');

    // Helper to add column if not exists (idempotent)
    const addColumnIfNotExists = (table, column, definition) => {
      const exists = columnExists(db, table, column);
      if (!exists) {
        console.log(`  Adding ${column} column to ${table} table...`);
        try {
          db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
          console.log(`  Successfully added ${column} column`);
        } catch (error) {
          // Ignore duplicate column errors (race condition protection)
          if (!error.message.includes('duplicate column name')) {
            throw error;
          }
        }
      }
    };

    // Add columns to comments table
    addColumnIfNotExists('comments', 'diff_position', 'INTEGER');
    addColumnIfNotExists('comments', 'side', "TEXT DEFAULT 'RIGHT'");
    addColumnIfNotExists('comments', 'commit_sha', 'TEXT');

    // Add columns to reviews table
    addColumnIfNotExists('reviews', 'review_id', 'INTEGER');
    addColumnIfNotExists('reviews', 'custom_instructions', 'TEXT');

    // Create repo_settings table if not exists
    const hasRepoSettings = tableExists(db, 'repo_settings');
    if (!hasRepoSettings) {
      console.log('  Creating repo_settings table...');
      db.exec(SCHEMA_SQL.repo_settings);
      console.log('  Successfully created repo_settings table');
    }

    console.log('Migration to schema version 1 complete');
  },

  // Migration to version 2: adds default_provider column to repo_settings
  2: (db) => {
    console.log('Running migration to schema version 2...');

    // Add default_provider column to repo_settings if it doesn't exist
    const hasDefaultProvider = columnExists(db, 'repo_settings', 'default_provider');
    if (!hasDefaultProvider) {
      db.prepare(`ALTER TABLE repo_settings ADD COLUMN default_provider TEXT`).run();
      console.log('  Added default_provider column to repo_settings');
    }

    console.log('Migration to schema version 2 complete');
  },

  // Migration to version 3: adds last_ai_run_id column to pr_metadata
  3: (db) => {
    console.log('Running migration to schema version 3...');

    // First ensure pr_metadata table exists
    const hasPrMetadata = tableExists(db, 'pr_metadata');
    if (!hasPrMetadata) {
      console.log('  Creating pr_metadata table...');
      db.exec(SCHEMA_SQL.pr_metadata);
      console.log('  Successfully created pr_metadata table');
    }

    // Add last_ai_run_id column to pr_metadata if it doesn't exist
    const hasLastAiRunId = columnExists(db, 'pr_metadata', 'last_ai_run_id');
    if (!hasLastAiRunId) {
      try {
        db.prepare(`ALTER TABLE pr_metadata ADD COLUMN last_ai_run_id TEXT`).run();
        console.log('  Added last_ai_run_id column to pr_metadata');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column last_ai_run_id already exists (race condition)');
      }
    } else {
      console.log('  Column last_ai_run_id already exists');
    }

    console.log('Migration to schema version 3 complete');
  },

  // Migration to version 4: adds local review support columns to reviews table
  4: (db) => {
    console.log('Running migration to schema version 4...');

    // Helper to add column if not exists (idempotent)
    const addColumnIfNotExists = (table, column, definition) => {
      const exists = columnExists(db, table, column);
      if (!exists) {
        console.log(`  Adding ${column} column to ${table} table...`);
        try {
          db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
          console.log(`  Successfully added ${column} column`);
        } catch (error) {
          // Ignore duplicate column errors (race condition protection)
          if (!error.message.includes('duplicate column name')) {
            throw error;
          }
        }
      }
    };

    // Add local review columns to reviews table
    addColumnIfNotExists('reviews', 'review_type', "TEXT DEFAULT 'pr'");
    addColumnIfNotExists('reviews', 'local_path', 'TEXT');
    addColumnIfNotExists('reviews', 'local_head_sha', 'TEXT');

    console.log('Migration to schema version 4 complete');
  },

  // Migration to version 5: Make pr_number nullable in reviews table
  // SQLite doesn't support ALTER COLUMN, so we recreate the table
  5: (db) => {
    console.log('Running migration to schema version 5...');

    // Recreate reviews table with pr_number as nullable
    console.log('  Recreating reviews table with nullable pr_number...');

    db.exec(`
      -- Create new table with correct schema
      CREATE TABLE IF NOT EXISTS reviews_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pr_number INTEGER,
        repository TEXT NOT NULL,
        status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'submitted', 'pending')),
        review_id INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
        submitted_at DATETIME,
        review_data TEXT,
        custom_instructions TEXT,
        review_type TEXT DEFAULT 'pr' CHECK(review_type IN ('pr', 'local')),
        local_path TEXT,
        local_head_sha TEXT
      );

      -- Copy data from old table
      INSERT INTO reviews_new (id, pr_number, repository, status, review_id, created_at, updated_at, submitted_at, review_data, custom_instructions, review_type, local_path, local_head_sha)
      SELECT id, pr_number, repository, status, review_id, created_at, updated_at, submitted_at, review_data, custom_instructions,
             COALESCE(review_type, 'pr'), local_path, local_head_sha
      FROM reviews;

      -- Drop old table
      DROP TABLE reviews;

      -- Rename new table
      ALTER TABLE reviews_new RENAME TO reviews;

      -- Recreate indexes
      CREATE INDEX IF NOT EXISTS idx_reviews_pr ON reviews(pr_number, repository);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_local ON reviews(local_path, local_head_sha) WHERE review_type = 'local';
    `);

    // Add partial unique index for PR reviews only
    console.log('  Creating partial unique index for PR reviews...');
    db.exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_pr_unique
      ON reviews(pr_number, repository)
      WHERE review_type = 'pr'
    `);

    console.log('Migration to schema version 5 complete');
  },

  // Migration to version 6: adds is_file_level column to comments for file-level comments support
  6: (db) => {
    console.log('Running migration to schema version 6...');

    // Add is_file_level column to comments if it doesn't exist
    const hasIsFileLevel = columnExists(db, 'comments', 'is_file_level');
    if (!hasIsFileLevel) {
      try {
        db.prepare(`ALTER TABLE comments ADD COLUMN is_file_level INTEGER DEFAULT 0`).run();
        console.log('  Added is_file_level column to comments');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column is_file_level already exists (race condition)');
      }
    } else {
      console.log('  Column is_file_level already exists');
    }

    console.log('Migration to schema version 6 complete');
  },

  // Migration to version 7: adds summary column to reviews table for storing AI analysis summary
  7: (db) => {
    console.log('Running migration to schema version 7...');

    // Add summary column to reviews if it doesn't exist
    const hasSummary = columnExists(db, 'reviews', 'summary');
    if (!hasSummary) {
      try {
        db.prepare(`ALTER TABLE reviews ADD COLUMN summary TEXT`).run();
        console.log('  Added summary column to reviews');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column summary already exists (race condition)');
      }
    } else {
      console.log('  Column summary already exists');
    }

    console.log('Migration to schema version 7 complete');
  },

  // Migration to version 8: adds analysis_runs table to track AI analysis run history
  8: (db) => {
    console.log('Running migration to schema version 8...');

    // Create analysis_runs table if it doesn't exist
    if (!tableExists(db, 'analysis_runs')) {
      db.exec(`
        CREATE TABLE analysis_runs (
          id TEXT PRIMARY KEY,
          review_id INTEGER NOT NULL,
          provider TEXT,
          model TEXT,
          custom_instructions TEXT,
          summary TEXT,
          status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'completed', 'failed', 'cancelled')),
          total_suggestions INTEGER DEFAULT 0,
          files_analyzed INTEGER DEFAULT 0,
          started_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
          completed_at TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
        )
      `);
      console.log('  Created analysis_runs table');

      // Create indexes
      db.exec('CREATE INDEX idx_analysis_runs_review_id ON analysis_runs(review_id, started_at DESC)');
      db.exec('CREATE INDEX idx_analysis_runs_status ON analysis_runs(status)');
      console.log('  Created indexes for analysis_runs table');
    } else {
      console.log('  Table analysis_runs already exists');
    }

    console.log('Migration to schema version 8 complete');
  },

  // Migration to version 9: rename pr_id column to review_id in comments table
  9: (db) => {
    console.log('Running migration to schema version 9...');

    // Check if already migrated (review_id exists)
    if (columnExists(db, 'comments', 'review_id')) {
      console.log('  Column review_id already exists, skipping rename');
    } else if (columnExists(db, 'comments', 'pr_id')) {
      // Rename pr_id to review_id
      db.prepare('ALTER TABLE comments RENAME COLUMN pr_id TO review_id').run();
      console.log('  Renamed pr_id column to review_id in comments table');
    } else {
      console.log('  Neither pr_id nor review_id column found - table may have different schema');
    }

    // Drop old indexes if they exist and create new ones
    // Note: SQLite doesn't have DROP INDEX IF EXISTS in all versions,
    // so we ignore errors when dropping
    try {
      db.exec('DROP INDEX idx_comments_pr_file');
    } catch (e) {
      // Index may not exist, that's fine
    }
    try {
      db.exec('DROP INDEX idx_comments_file_level');
    } catch (e) {
      // Index may not exist, that's fine
    }

    // Create new indexes with review_id
    db.exec('CREATE INDEX IF NOT EXISTS idx_comments_review_file ON comments(review_id, file, line_start)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_comments_file_level ON comments(review_id, file, is_file_level)');
    console.log('  Updated indexes to use review_id');

    console.log('Migration to schema version 9 complete');
  },

  // Migration to version 10: adds local_path column to repo_settings for known repository location tracking
  10: (db) => {
    console.log('Running migration to schema version 10...');

    // Add local_path column to repo_settings if it doesn't exist
    const hasLocalPath = columnExists(db, 'repo_settings', 'local_path');
    if (!hasLocalPath) {
      try {
        db.prepare(`ALTER TABLE repo_settings ADD COLUMN local_path TEXT`).run();
        console.log('  Added local_path column to repo_settings');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column local_path already exists (race condition)');
      }
    } else {
      console.log('  Column local_path already exists');
    }

    console.log('Migration to schema version 10 complete');
  },

  // Migration to version 11: adds separate instruction columns to analysis_runs
  11: (db) => {
    console.log('Running migration to schema version 11...');

    // Helper to add column if not exists (idempotent)
    const addColumnIfNotExists = (table, column, definition) => {
      const exists = columnExists(db, table, column);
      if (!exists) {
        console.log(`  Adding ${column} column to ${table} table...`);
        try {
          db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
          console.log(`  Successfully added ${column} column`);
        } catch (error) {
          // Ignore duplicate column errors (race condition protection)
          if (!error.message.includes('duplicate column name')) {
            throw error;
          }
        }
      }
    };

    // Add repo_instructions column to analysis_runs if it doesn't exist
    addColumnIfNotExists('analysis_runs', 'repo_instructions', 'TEXT');

    // Add request_instructions column to analysis_runs if it doesn't exist
    addColumnIfNotExists('analysis_runs', 'request_instructions', 'TEXT');

    console.log('Migration to schema version 11 complete');
  },

  // Migration to version 12: adds head_sha column to analysis_runs for traceability
  12: (db) => {
    console.log('Running migration to schema version 12...');

    // Add head_sha column to analysis_runs if it doesn't exist
    const hasHeadSha = columnExists(db, 'analysis_runs', 'head_sha');
    if (!hasHeadSha) {
      try {
        db.prepare(`ALTER TABLE analysis_runs ADD COLUMN head_sha TEXT`).run();
        console.log('  Added head_sha column to analysis_runs');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column head_sha already exists (race condition)');
      }
    } else {
      console.log('  Column head_sha already exists');
    }

    console.log('Migration to schema version 12 complete');
  },

  // Migration to version 13: adds github_reviews table for tracking GitHub review submissions
  13: (db) => {
    console.log('Running migration to schema version 13...');

    // Create github_reviews table if it doesn't exist
    if (!tableExists(db, 'github_reviews')) {
      db.exec(`
        CREATE TABLE github_reviews (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL REFERENCES reviews(id) ON DELETE CASCADE,
          github_review_id TEXT,
          github_node_id TEXT,
          state TEXT NOT NULL DEFAULT 'local' CHECK(state IN ('local', 'pending', 'submitted', 'dismissed')),
          event TEXT CHECK(event IN ('APPROVE', 'COMMENT', 'REQUEST_CHANGES')),
          body TEXT,
          submitted_at DATETIME,
          github_url TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      console.log('  Created github_reviews table');

      // Create indexes
      db.exec('CREATE INDEX IF NOT EXISTS idx_github_reviews_review_id ON github_reviews(review_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_github_reviews_state ON github_reviews(state)');
      console.log('  Created indexes for github_reviews table');
    } else {
      console.log('  Table github_reviews already exists');
    }

    console.log('Migration to schema version 13 complete');
  },

  // Migration to version 14: adds name column to reviews and creates local_diffs table
  14: (db) => {
    console.log('Running migration to schema version 14...');

    // Add name column to reviews if it doesn't exist
    const hasName = columnExists(db, 'reviews', 'name');
    if (!hasName) {
      try {
        db.prepare(`ALTER TABLE reviews ADD COLUMN name TEXT`).run();
        console.log('  Added name column to reviews');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column name already exists (race condition)');
      }
    } else {
      console.log('  Column name already exists');
    }

    // Create local_diffs table if it doesn't exist
    if (!tableExists(db, 'local_diffs')) {
      db.exec(`
        CREATE TABLE local_diffs (
          review_id INTEGER PRIMARY KEY,
          diff_text TEXT,
          stats TEXT,
          digest TEXT,
          captured_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
        )
      `);
      console.log('  Created local_diffs table');
    } else {
      console.log('  Table local_diffs already exists');
    }

    // Add index for listing local sessions (WHERE review_type = 'local' ORDER BY updated_at DESC)
    db.exec('CREATE INDEX IF NOT EXISTS idx_reviews_type_updated ON reviews(review_type, updated_at DESC)');
    console.log('  Created index idx_reviews_type_updated');

    console.log('Migration to schema version 14 complete');
  },

  // Migration to version 15: adds councils table and voice tracking columns to comments
  15: (db) => {
    console.log('Running migration to schema version 15...');

    // Create councils table if it doesn't exist
    if (!tableExists(db, 'councils')) {
      db.exec(`
        CREATE TABLE councils (
          id TEXT PRIMARY KEY,
          name TEXT NOT NULL,
          config JSON NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      db.exec('CREATE INDEX IF NOT EXISTS idx_councils_name ON councils(name)');
      console.log('  Created councils table');
    } else {
      console.log('  Table councils already exists');
    }

    // Add voice_id column to comments if it doesn't exist
    const hasVoiceId = columnExists(db, 'comments', 'voice_id');
    if (!hasVoiceId) {
      try {
        db.prepare(`ALTER TABLE comments ADD COLUMN voice_id TEXT`).run();
        db.exec('CREATE INDEX IF NOT EXISTS idx_comments_voice ON comments(voice_id)');
        console.log('  Added voice_id column to comments');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column voice_id already exists (race condition)');
      }
    } else {
      console.log('  Column voice_id already exists');
    }

    // Add is_raw column to comments if it doesn't exist
    const hasIsRaw = columnExists(db, 'comments', 'is_raw');
    if (!hasIsRaw) {
      try {
        db.prepare(`ALTER TABLE comments ADD COLUMN is_raw INTEGER DEFAULT 0`).run();
        db.exec('CREATE INDEX IF NOT EXISTS idx_comments_is_raw ON comments(is_raw)');
        console.log('  Added is_raw column to comments');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column is_raw already exists (race condition)');
      }
    } else {
      console.log('  Column is_raw already exists');
    }

    console.log('Migration to schema version 15 complete');
  },

  // Migration to version 16: Add council MRU tracking and repo default council
  16: (db) => {
    console.log('Running migration to schema version 16...');

    // Add last_used_at column to councils for MRU ordering
    const hasLastUsedAt = columnExists(db, 'councils', 'last_used_at');
    if (!hasLastUsedAt) {
      try {
        db.prepare(`ALTER TABLE councils ADD COLUMN last_used_at DATETIME`).run();
        console.log('  Added last_used_at column to councils');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column last_used_at already exists (race condition)');
      }
    } else {
      console.log('  Column last_used_at already exists');
    }

    // Add default_council_id column to repo_settings
    const hasDefaultCouncilId = columnExists(db, 'repo_settings', 'default_council_id');
    if (!hasDefaultCouncilId) {
      try {
        db.prepare(`ALTER TABLE repo_settings ADD COLUMN default_council_id TEXT`).run();
        console.log('  Added default_council_id column to repo_settings');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column default_council_id already exists (race condition)');
      }
    } else {
      console.log('  Column default_council_id already exists');
    }

    console.log('Migration to schema version 16 complete');
  },

  // Migration to version 17: Add voice-centric council columns and repo default_tab
  17: (db) => {
    console.log('Running migration to schema version 17...');

    // Add parent_run_id to analysis_runs for child voice runs
    const hasParentRunId = columnExists(db, 'analysis_runs', 'parent_run_id');
    if (!hasParentRunId) {
      try {
        db.prepare(`ALTER TABLE analysis_runs ADD COLUMN parent_run_id TEXT`).run();
        console.log('  Added parent_run_id column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column parent_run_id already exists (race condition)');
      }
    } else {
      console.log('  Column parent_run_id already exists');
    }

    // Add config_type to analysis_runs
    const hasConfigType = columnExists(db, 'analysis_runs', 'config_type');
    if (!hasConfigType) {
      try {
        db.prepare(`ALTER TABLE analysis_runs ADD COLUMN config_type TEXT DEFAULT 'single'`).run();
        console.log('  Added config_type column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column config_type already exists (race condition)');
      }
    } else {
      console.log('  Column config_type already exists');
    }

    // Add levels_config to analysis_runs
    const hasLevelsConfig = columnExists(db, 'analysis_runs', 'levels_config');
    if (!hasLevelsConfig) {
      try {
        db.prepare(`ALTER TABLE analysis_runs ADD COLUMN levels_config TEXT`).run();
        console.log('  Added levels_config column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column levels_config already exists (race condition)');
      }
    } else {
      console.log('  Column levels_config already exists');
    }

    // Add default_tab to repo_settings
    const hasDefaultTab = columnExists(db, 'repo_settings', 'default_tab');
    if (!hasDefaultTab) {
      try {
        db.prepare(`ALTER TABLE repo_settings ADD COLUMN default_tab TEXT`).run();
        console.log('  Added default_tab column to repo_settings');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column default_tab already exists (race condition)');
      }
    } else {
      console.log('  Column default_tab already exists');
    }

    // Add index for parent_run_id lookups
    try {
      db.prepare(`CREATE INDEX IF NOT EXISTS idx_analysis_runs_parent ON analysis_runs(parent_run_id)`).run();
      console.log('  Created idx_analysis_runs_parent index');
    } catch (error) {
      console.log('  Index idx_analysis_runs_parent already exists');
    }

    console.log('Migration to schema version 17 complete');
  },

  // Migration to version 18: Add type column to councils table
  18: (db) => {
    console.log('Running migration to schema version 18...');

    // Add type column to councils for distinguishing 'council' (voice-centric) from 'advanced' (level-centric)
    const hasType = columnExists(db, 'councils', 'type');
    if (!hasType) {
      try {
        db.prepare(`ALTER TABLE councils ADD COLUMN type TEXT DEFAULT 'advanced'`).run();
        console.log('  Added type column to councils');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column type already exists (race condition)');
      }
    } else {
      console.log('  Column type already exists');
    }

    console.log('Migration to schema version 18 complete');
  },

  // Migration to version 19: adds reasoning column to comments for AI reasoning chains
  19: (db) => {
    console.log('Running migration to schema version 19...');

    const hasReasoning = columnExists(db, 'comments', 'reasoning');
    if (!hasReasoning) {
      try {
        db.prepare(`ALTER TABLE comments ADD COLUMN reasoning TEXT`).run();
        console.log('  Added reasoning column to comments');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column reasoning already exists (race condition)');
      }
    } else {
      console.log('  Column reasoning already exists');
    }

    console.log('Migration to schema version 19 complete');
  },

  // Migration to version 20: adds chat_sessions and chat_messages tables
  20: (db) => {
    console.log('Running migration to schema version 20...');

    // Create chat_sessions table if it doesn't exist
    if (!tableExists(db, 'chat_sessions')) {
      db.exec(`
        CREATE TABLE chat_sessions (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL,
          context_comment_id INTEGER,
          agent_session_id TEXT, -- Reserved: agent session ID for future reconnection support
          provider TEXT NOT NULL,
          model TEXT,
          status TEXT DEFAULT 'active' CHECK(status IN ('active', 'closed', 'error')),
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id),
          FOREIGN KEY (context_comment_id) REFERENCES comments(id)
        )
      `);
      console.log('  Created chat_sessions table');

      // Create index
      db.exec('CREATE INDEX IF NOT EXISTS idx_chat_sessions_review ON chat_sessions(review_id)');
      console.log('  Created index for chat_sessions table');
    } else {
      console.log('  Table chat_sessions already exists');
    }

    // Create chat_messages table if it doesn't exist
    if (!tableExists(db, 'chat_messages')) {
      db.exec(`
        CREATE TABLE chat_messages (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          session_id INTEGER NOT NULL,
          role TEXT NOT NULL,
          type TEXT DEFAULT 'message',
          content TEXT NOT NULL,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (session_id) REFERENCES chat_sessions(id) ON DELETE CASCADE
        )
      `);
      console.log('  Created chat_messages table');

      // Create index
      db.exec('CREATE INDEX IF NOT EXISTS idx_chat_messages_session ON chat_messages(session_id)');
      console.log('  Created index for chat_messages table');
    } else {
      console.log('  Table chat_messages already exists');
    }

    console.log('Migration to schema version 20 complete');
  },

  // Migration to version 21: adds type column to chat_messages for distinguishing context vs message
  21: (db) => {
    console.log('Running migration to schema version 21...');

    const hasType = columnExists(db, 'chat_messages', 'type');
    if (!hasType) {
      try {
        db.prepare(`ALTER TABLE chat_messages ADD COLUMN type TEXT DEFAULT 'message'`).run();
        console.log('  Added type column to chat_messages');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column type already exists (race condition)');
      }
    } else {
      console.log('  Column type already exists');
    }

    console.log('Migration to schema version 21 complete');
  },

  22: (db) => {
    console.log('Migrating to schema version 22: Add tier column to analysis_runs');

    const columns = db.prepare('PRAGMA table_info(analysis_runs)').all();
    if (!columns.some(c => c.name === 'tier')) {
      try {
        db.prepare('ALTER TABLE analysis_runs ADD COLUMN tier TEXT').run();
        console.log('  Added tier column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column tier already exists (race condition)');
      }
    } else {
      console.log('  Column tier already exists');
    }

    console.log('Migration to schema version 22 complete');
  },

  23: (db) => {
    console.log('Migrating to schema version 23: Add default_chat_instructions to repo_settings');

    const columns = db.prepare('PRAGMA table_info(repo_settings)').all();
    if (!columns.some(c => c.name === 'default_chat_instructions')) {
      try {
        db.prepare('ALTER TABLE repo_settings ADD COLUMN default_chat_instructions TEXT').run();
        console.log('  Added default_chat_instructions column to repo_settings');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column default_chat_instructions already exists (race condition)');
      }
    } else {
      console.log('  Column default_chat_instructions already exists');
    }

    console.log('Migration to schema version 23 complete');
  },

  // Migration to version 24: adds context_files table for pinning non-diff file ranges to the diff panel
  24: (db) => {
    console.log('Migrating to schema version 24: Add context_files table');

    if (!tableExists(db, 'context_files')) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS context_files (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL,
          file TEXT NOT NULL,
          line_start INTEGER NOT NULL,
          line_end INTEGER NOT NULL,
          label TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
        )
      `);
      db.exec('CREATE INDEX IF NOT EXISTS idx_context_files_review ON context_files(review_id)');
      console.log('  Created context_files table');
    } else {
      console.log('  Table context_files already exists');
    }

    console.log('Migration to schema version 24 complete');
  },

  // Migration to version 25: adds suggestion_text column to comments for structured suggestion storage
  25: (db) => {
    console.log('Migrating to schema version 25: Add suggestion_text column to comments');

    const columns = db.prepare('PRAGMA table_info(comments)').all();
    if (!columns.some(c => c.name === 'suggestion_text')) {
      try {
        db.prepare('ALTER TABLE comments ADD COLUMN suggestion_text TEXT').run();
        console.log('  Added suggestion_text column to comments');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column suggestion_text already exists (race condition)');
      }
    } else {
      console.log('  Column suggestion_text already exists');
    }

    console.log('Migration to schema version 25 complete');
  },

  // Migration to version 26: adds github_pr_cache table for PR collections
  26: (db) => {
    console.log('Migrating to schema version 26: Add github_pr_cache table');

    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='github_pr_cache'").all();
    if (tables.length === 0) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS github_pr_cache (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          owner TEXT NOT NULL,
          repo TEXT NOT NULL,
          number INTEGER NOT NULL,
          title TEXT,
          author TEXT,
          updated_at TEXT,
          html_url TEXT,
          state TEXT DEFAULT 'open',
          collection TEXT NOT NULL,
          fetched_at DATETIME DEFAULT CURRENT_TIMESTAMP
        )
      `);
      // Historical shape: no `host` column exists at v26 (added in migration
      // 50). Migration 51 widens this index to include `host`. Do NOT add
      // `host` here — it would reference a column that doesn't exist yet.
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_github_pr_cache_unique ON github_pr_cache(collection, owner, repo, number)');
      console.log('  Created github_pr_cache table');
    } else {
      console.log('  Table github_pr_cache already exists');
    }

    console.log('Migration to schema version 26 complete');
  },

  // Migration to version 27: adds diff column to analysis_runs for snapshot preservation
  27: (db) => {
    console.log('Migrating to schema version 27: Add diff column to analysis_runs');

    const hasDiff = columnExists(db, 'analysis_runs', 'diff');
    if (!hasDiff) {
      try {
        db.prepare('ALTER TABLE analysis_runs ADD COLUMN diff TEXT').run();
        console.log('  Added diff column to analysis_runs');
      } catch (error) {
        // Ignore duplicate column errors (race condition protection)
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column diff already exists (race condition)');
      }
    } else {
      console.log('  Column diff already exists');
    }

    console.log('Migration to schema version 27 complete');
  },

  28: (db) => {
    console.log('Migrating to schema version 28: Add branch review columns');

    // Add local_mode to reviews
    if (!columnExists(db, 'reviews', 'local_mode')) {
      try {
        db.prepare("ALTER TABLE reviews ADD COLUMN local_mode TEXT DEFAULT 'uncommitted'").run();
        console.log('  Added local_mode column to reviews');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column local_mode already exists (race condition)');
      }
    } else {
      console.log('  Column local_mode already exists');
    }

    // Add local_base_branch to reviews
    if (!columnExists(db, 'reviews', 'local_base_branch')) {
      try {
        db.prepare('ALTER TABLE reviews ADD COLUMN local_base_branch TEXT').run();
        console.log('  Added local_base_branch column to reviews');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column local_base_branch already exists (race condition)');
      }
    } else {
      console.log('  Column local_base_branch already exists');
    }

    // Add auto_branch_review to repo_settings
    if (!columnExists(db, 'repo_settings', 'auto_branch_review')) {
      try {
        db.prepare('ALTER TABLE repo_settings ADD COLUMN auto_branch_review INTEGER DEFAULT 0').run();
        console.log('  Added auto_branch_review column to repo_settings');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column auto_branch_review already exists (race condition)');
      }
    } else {
      console.log('  Column auto_branch_review already exists');
    }

    console.log('Migration to schema version 28 complete');
  },

  // Migration to version 29: adds scope columns for flexible diff range selection
  29: (db) => {
    console.log('Migrating to schema version 29: Add scope columns to reviews and analysis_runs');

    // Add local_scope_start to reviews
    if (!columnExists(db, 'reviews', 'local_scope_start')) {
      try {
        db.prepare("ALTER TABLE reviews ADD COLUMN local_scope_start TEXT DEFAULT 'unstaged'").run();
        console.log('  Added local_scope_start column to reviews');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column local_scope_start already exists (race condition)');
      }
    } else {
      console.log('  Column local_scope_start already exists');
    }

    // Add local_scope_end to reviews
    if (!columnExists(db, 'reviews', 'local_scope_end')) {
      try {
        db.prepare("ALTER TABLE reviews ADD COLUMN local_scope_end TEXT DEFAULT 'untracked'").run();
        console.log('  Added local_scope_end column to reviews');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column local_scope_end already exists (race condition)');
      }
    } else {
      console.log('  Column local_scope_end already exists');
    }

    // Migrate existing data from local_mode to new scope columns
    // uncommitted → start='unstaged', end='untracked'
    db.prepare(`
      UPDATE reviews SET local_scope_start = 'unstaged', local_scope_end = 'untracked'
      WHERE local_mode = 'uncommitted' OR local_mode IS NULL
    `).run();
    console.log('  Migrated uncommitted reviews to scope columns');

    // branch → start='branch', end='branch'
    db.prepare(`
      UPDATE reviews SET local_scope_start = 'branch', local_scope_end = 'branch'
      WHERE local_mode = 'branch'
    `).run();
    console.log('  Migrated branch reviews to scope columns');

    // Add scope_start to analysis_runs
    if (!columnExists(db, 'analysis_runs', 'scope_start')) {
      try {
        db.prepare('ALTER TABLE analysis_runs ADD COLUMN scope_start TEXT').run();
        console.log('  Added scope_start column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column scope_start already exists (race condition)');
      }
    } else {
      console.log('  Column scope_start already exists');
    }

    // Add scope_end to analysis_runs
    if (!columnExists(db, 'analysis_runs', 'scope_end')) {
      try {
        db.prepare('ALTER TABLE analysis_runs ADD COLUMN scope_end TEXT').run();
        console.log('  Added scope_end column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column scope_end already exists (race condition)');
      }
    } else {
      console.log('  Column scope_end already exists');
    }

    console.log('Migration to schema version 29 complete');
  },

  // Migration to version 30: adds head branch tracking for branch-aware session identity
  30: (db) => {
    console.log('Migrating to schema version 30: Add local_head_branch to reviews');

    if (!columnExists(db, 'reviews', 'local_head_branch')) {
      try {
        db.prepare('ALTER TABLE reviews ADD COLUMN local_head_branch TEXT').run();
        console.log('  Added local_head_branch column to reviews');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) throw error;
        console.log('  Column local_head_branch already exists (race condition)');
      }
    } else {
      console.log('  Column local_head_branch already exists');
    }

    // Recreate unique index to include local_head_branch in session identity
    db.prepare('DROP INDEX IF EXISTS idx_reviews_local').run();
    db.prepare("CREATE UNIQUE INDEX IF NOT EXISTS idx_reviews_local ON reviews(local_path, local_head_sha, local_head_branch) WHERE review_type = 'local'").run();
    console.log('  Recreated idx_reviews_local with local_head_branch');

    console.log('Migration to schema version 30 complete');
  },

  // Migration to version 31: Add last_accessed_at to pr_metadata and backfill from worktrees
  31: (db) => {
    console.log('Migrating to schema version 31: Add last_accessed_at to pr_metadata');

    const hasCol = columnExists(db, 'pr_metadata', 'last_accessed_at');
    if (!hasCol) {
      try {
        db.prepare('ALTER TABLE pr_metadata ADD COLUMN last_accessed_at TEXT').run();
        console.log('  Added last_accessed_at column to pr_metadata');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column last_accessed_at already exists (race condition)');
      }
    } else {
      console.log('  Column last_accessed_at already exists');
    }

    // Backfill from worktrees table (best available access timestamp)
    const backfilled = db.prepare(`
      UPDATE pr_metadata
      SET last_accessed_at = (
        SELECT MAX(w.last_accessed_at) FROM worktrees w
        WHERE w.pr_number = pr_metadata.pr_number
          AND w.repository = pr_metadata.repository COLLATE NOCASE
      )
      WHERE last_accessed_at IS NULL
    `).run();
    console.log(`  Backfilled ${backfilled.changes} pr_metadata rows from worktrees`);

    // For any remaining rows without a worktree, use updated_at as fallback
    const fallback = db.prepare(`
      UPDATE pr_metadata
      SET last_accessed_at = updated_at
      WHERE last_accessed_at IS NULL
    `).run();
    if (fallback.changes > 0) {
      console.log(`  Used updated_at fallback for ${fallback.changes} pr_metadata rows`);
    }

    console.log('Migration to schema version 31 complete');
  },

  // Migration to version 32: Add ON DELETE CASCADE/SET NULL to chat_sessions FKs
  // SQLite doesn't support ALTER CONSTRAINT, so we recreate the table.
  32: (db) => {
    console.log('Migrating to schema version 32: Add cascade deletes to chat_sessions FKs');

    if (!tableExists(db, 'chat_sessions')) {
      console.log('  chat_sessions table does not exist, skipping');
      console.log('Migration to schema version 32 complete');
      return;
    }

    db.prepare(`CREATE TABLE IF NOT EXISTS chat_sessions_new (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      review_id INTEGER NOT NULL,
      context_comment_id INTEGER,
      agent_session_id TEXT,
      provider TEXT NOT NULL,
      model TEXT,
      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'closed', 'error')),
      created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (context_comment_id) REFERENCES comments(id) ON DELETE SET NULL
    )`).run();

    db.prepare(`INSERT INTO chat_sessions_new
      SELECT * FROM chat_sessions`).run();

    db.prepare('DROP TABLE chat_sessions').run();
    db.prepare('ALTER TABLE chat_sessions_new RENAME TO chat_sessions').run();

    console.log('  Recreated chat_sessions with ON DELETE CASCADE/SET NULL');
    console.log('Migration to schema version 32 complete');
  },

  // Migration to version 33: Add ON DELETE CASCADE to comments FK for review_id
  // SQLite doesn't support ALTER CONSTRAINT, so we recreate the table.
  33: (db) => {
    console.log('Migrating to schema version 33: Add cascade delete to comments.review_id FK');

    if (!tableExists(db, 'comments')) {
      console.log('  comments table does not exist, skipping');
      console.log('Migration to schema version 33 complete');
      return;
    }

    // Disable FK checks for the rebuild — old databases may have orphaned
    // comments (review_id pointing to deleted reviews) because FK enforcement
    // wasn't always active or CASCADE wasn't defined.
    db.pragma('foreign_keys = OFF');

    // Clean up orphaned comments before rebuild
    if (tableExists(db, 'reviews')) {
      const orphaned = db.prepare(
        'DELETE FROM comments WHERE review_id IS NOT NULL AND review_id NOT IN (SELECT id FROM reviews)'
      ).run();
      if (orphaned.changes > 0) {
        console.log(`  Cleaned up ${orphaned.changes} orphaned comments`);
      }
    }

    db.prepare(`CREATE TABLE IF NOT EXISTS comments_rebuild (
      id INTEGER PRIMARY KEY,
      review_id INTEGER,
      source TEXT,
      author TEXT,

      ai_run_id TEXT,
      ai_level INTEGER,
      ai_confidence REAL,

      file TEXT,
      line_start INTEGER,
      line_end INTEGER,
      diff_position INTEGER,
      side TEXT DEFAULT 'RIGHT' CHECK(side IN ('LEFT', 'RIGHT')),
      commit_sha TEXT,
      type TEXT,
      title TEXT,
      body TEXT,
      suggestion_text TEXT,
      reasoning TEXT,

      status TEXT DEFAULT 'active' CHECK(status IN ('active', 'dismissed', 'adopted', 'submitted', 'draft', 'inactive')),
      adopted_as_id INTEGER,
      parent_id INTEGER,
      is_file_level INTEGER DEFAULT 0,

      voice_id TEXT,
      is_raw INTEGER DEFAULT 0,

      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,

      FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
      FOREIGN KEY (adopted_as_id) REFERENCES comments(id),
      FOREIGN KEY (parent_id) REFERENCES comments(id)
    )`).run();

    // Use explicit column names — SELECT * would break if column order differs
    // (e.g., columns added via ALTER TABLE ADD COLUMN are appended to the end)
    const cols = [
      'id', 'review_id', 'source', 'author',
      'ai_run_id', 'ai_level', 'ai_confidence',
      'file', 'line_start', 'line_end', 'diff_position',
      'side', 'commit_sha', 'type', 'title', 'body',
      'suggestion_text', 'reasoning',
      'status', 'adopted_as_id', 'parent_id', 'is_file_level',
      'voice_id', 'is_raw',
      'created_at', 'updated_at'
    ].join(', ');
    // Wrap in transaction so a crash between DROP and RENAME can't strand
    // data in comments_rebuild. PRAGMA foreign_keys = OFF must stay outside
    // the transaction (SQLite requirement).
    const rebuild = db.transaction(() => {
      db.prepare(`INSERT INTO comments_rebuild (${cols}) SELECT ${cols} FROM comments`).run();
      db.prepare('DROP TABLE comments').run();
      db.prepare('ALTER TABLE comments_rebuild RENAME TO comments').run();
    });
    rebuild();

    // Re-enable FK checks
    db.pragma('foreign_keys = ON');

    // Recreate all indexes on the new table
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_review_file ON comments(review_id, file, line_start)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_ai_run ON comments(ai_run_id)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_status ON comments(status)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_file_level ON comments(review_id, file, is_file_level)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_voice ON comments(voice_id)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_comments_is_raw ON comments(is_raw)').run();

    console.log('  Recreated comments with ON DELETE CASCADE for review_id');
    console.log('Migration to schema version 33 complete');
  },

  34: (db) => {
    console.log('Migrating to schema version 34: Add global_instructions to analysis_runs');

    if (!columnExists(db, 'analysis_runs', 'global_instructions')) {
      try {
        db.prepare('ALTER TABLE analysis_runs ADD COLUMN global_instructions TEXT').run();
        console.log('  Added global_instructions column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column global_instructions already exists (race condition)');
      }
    } else {
      console.log('  Column global_instructions already exists');
    }

    console.log('Migration to schema version 34 complete');
  },

  // Migration to version 35: Add severity column to comments table
  35: (db) => {
    console.log('Running migration to schema version 35...');

    const addColumnIfNotExists = (table, column, definition) => {
      const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all();
      const columnExists = tableInfo.some(col => col.name === column);
      if (!columnExists) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
        console.log(`  Added column ${column} to ${table}`);
      }
    };

    addColumnIfNotExists('comments', 'severity', 'TEXT');

    console.log('Migration to schema version 35 complete');
  },

  // Migration to version 36: Normalize diff scopes to always include 'unstaged'.
  // AI models read files from the working tree, so the diff scope must always
  // cover at least the unstaged state for review context to be coherent.
  36: (db) => {
    console.log('Running migration to schema version 36...');

    // Expand scopes where end < unstaged (branch-only, branch-staged, staged-only)
    const expandEnd = db.prepare(
      `UPDATE reviews SET local_scope_end = 'unstaged'
       WHERE local_scope_end IN ('branch', 'staged') AND review_type = 'local'`
    );
    const expandResult = expandEnd.run();
    if (expandResult.changes > 0) {
      console.log(`  Expanded scope end to 'unstaged' for ${expandResult.changes} review(s)`);
    }

    // Fix untracked-only → unstaged..untracked
    const fixUntracked = db.prepare(
      `UPDATE reviews SET local_scope_start = 'unstaged'
       WHERE local_scope_start = 'untracked' AND local_scope_end = 'untracked'
       AND review_type = 'local'`
    );
    const fixResult = fixUntracked.run();
    if (fixResult.changes > 0) {
      console.log(`  Normalized untracked-only scope for ${fixResult.changes} review(s)`);
    }

    console.log('Migration to schema version 36 complete');
  },

  37: (db) => {
    console.log('Running migration to schema version 37...');

    if (!tableExists(db, 'worktree_pool')) {
      db.exec(SCHEMA_SQL.worktree_pool);
      console.log('  Created worktree_pool table');
    }

    db.exec('CREATE INDEX IF NOT EXISTS idx_worktree_pool_repo ON worktree_pool(repository)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_worktree_pool_status ON worktree_pool(repository, status)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_worktree_pool_lru ON worktree_pool(repository, status, last_switched_at)');

    console.log('Migration to schema version 37 complete');
  },

  // Migration to version 38: Add current_review_id to worktree_pool for persistent ownership
  38: (db) => {
    console.log('Running migration to schema version 38...');

    if (tableExists(db, 'worktree_pool') && !columnExists(db, 'worktree_pool', 'current_review_id')) {
      db.prepare('ALTER TABLE worktree_pool ADD COLUMN current_review_id INTEGER').run();
      console.log('  Added column current_review_id to worktree_pool');
    }

    console.log('Migration to schema version 38 complete');
  },

  39: (db) => {
    console.log('Running migration to schema version 39: Add creating status to worktree_pool...');

    if (!tableExists(db, 'worktree_pool')) {
      console.log('  worktree_pool table does not exist, skipping');
      console.log('Migration to schema version 39 complete');
      return;
    }

    // SQLite does not support ALTER TABLE to modify CHECK constraints.
    // Rebuild the table with the updated constraint.
    db.pragma('foreign_keys = OFF');

    db.prepare(`CREATE TABLE IF NOT EXISTS worktree_pool_rebuild (
      id TEXT PRIMARY KEY,
      repository TEXT NOT NULL,
      path TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'available'
        CHECK(status IN ('available', 'in_use', 'switching', 'creating')),
      current_pr_number INTEGER,
      current_review_id INTEGER,
      last_switched_at TEXT,
      last_fetched_at TEXT,
      created_at TEXT NOT NULL
    )`).run();

    const cols = [
      'id', 'repository', 'path', 'status',
      'current_pr_number', 'current_review_id',
      'last_switched_at', 'last_fetched_at', 'created_at'
    ].join(', ');

    const rebuild = db.transaction(() => {
      db.prepare(`INSERT INTO worktree_pool_rebuild (${cols}) SELECT ${cols} FROM worktree_pool`).run();
      db.prepare('DROP TABLE worktree_pool').run();
      db.prepare('ALTER TABLE worktree_pool_rebuild RENAME TO worktree_pool').run();
    });
    rebuild();

    db.pragma('foreign_keys = ON');

    // Recreate indexes on the rebuilt table (must match INDEX_SQL definitions)
    db.prepare('CREATE INDEX IF NOT EXISTS idx_worktree_pool_repo ON worktree_pool(repository)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_worktree_pool_status ON worktree_pool(repository, status)').run();
    db.prepare('CREATE INDEX IF NOT EXISTS idx_worktree_pool_lru ON worktree_pool(repository, status, last_switched_at)').run();

    console.log('  Rebuilt worktree_pool with creating status in CHECK constraint');
    console.log('Migration to schema version 39 complete');
  },
  40: (db) => {
    console.log('Running migration to schema version 40: Add pool settings to repo_settings...');
    const addColumnIfNotExists = (table, column, definition) => {
      const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all();
      const columnExists = tableInfo.some(col => col.name === column);
      if (!columnExists) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
        console.log(`  Added column ${column} to ${table}`);
      }
    };
    addColumnIfNotExists('repo_settings', 'pool_size', 'INTEGER');
    addColumnIfNotExists('repo_settings', 'pool_fetch_interval_minutes', 'INTEGER');
    console.log('Migration to schema version 40 complete');
  },

  41: (db) => {
    console.log('Running migration to schema version 41: Add pool fetch coordination columns to repo_settings...');
    const addColumnIfNotExists = (table, column, definition) => {
      const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all();
      const columnExists = tableInfo.some(col => col.name === column);
      if (!columnExists) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
        console.log(`  Added column ${column} to ${table}`);
      }
    };
    addColumnIfNotExists('repo_settings', 'pool_fetch_started_at', 'TEXT');
    addColumnIfNotExists('repo_settings', 'pool_fetch_finished_at', 'TEXT');
    console.log('Migration to schema version 41 complete');
  },

  42: (db) => {
    console.log('Running migration to schema version 42: Add COLLATE NOCASE to repo_settings.repository...');

    if (!tableExists(db, 'repo_settings')) {
      console.log('  repo_settings table does not exist, skipping');
      console.log('Migration to schema version 42 complete');
      return;
    }

    // SQLite does not support ALTER TABLE to modify column collation.
    // Rebuild the table with the updated column definition.
    db.pragma('foreign_keys = OFF');
    try {
      db.prepare('DROP TABLE IF EXISTS repo_settings_rebuild').run();

      db.prepare(`CREATE TABLE IF NOT EXISTS repo_settings_rebuild (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        repository TEXT NOT NULL UNIQUE COLLATE NOCASE,
        default_instructions TEXT,
        default_provider TEXT,
        default_model TEXT,
        default_council_id TEXT,
        default_tab TEXT,
        default_chat_instructions TEXT,
        local_path TEXT,
        auto_branch_review INTEGER DEFAULT 0,
        pool_size INTEGER,
        pool_fetch_interval_minutes INTEGER,
        pool_fetch_started_at TEXT,
        pool_fetch_finished_at TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP
      )`).run();

      // Auto-merge case-duplicate repositories, keeping the most recently updated row.
      const dupes = db.prepare(`SELECT LOWER(repository) as repo, COUNT(*) as cnt FROM repo_settings GROUP BY LOWER(repository) HAVING cnt > 1`).all();
      if (dupes.length > 0) {
        const removedRows = [];
        for (const { repo } of dupes) {
          const rows = db.prepare(`SELECT * FROM repo_settings WHERE LOWER(repository) = ? ORDER BY julianday(updated_at) DESC, id DESC`).all(repo);
          const kept = rows[0];
          const discarded = rows.slice(1);
          for (const row of discarded) {
            removedRows.push(row);
            db.prepare('DELETE FROM repo_settings WHERE id = ?').run(row.id);
          }
          console.warn(`  [migration 42] Case-duplicate repo "${repo}": kept id=${kept.id} (updated ${kept.updated_at}), removed ${discarded.length} older row(s)`);
        }

        // Write backup of removed rows to ~/.pair-review/ so no data is truly lost
        try {
          const backupPath = path.join(getConfigDir(), `migration-42-backup-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
          fsSync.writeFileSync(backupPath, JSON.stringify(removedRows, null, 2));
          console.warn(`  [migration 42] Backup of ${removedRows.length} removed row(s) written to ${backupPath}`);
        } catch (backupErr) {
          console.warn(`  [migration 42] Warning: could not write backup file: ${backupErr.message}`);
          console.warn(`  [migration 42] Removed row data: ${JSON.stringify(removedRows)}`);
        }
      }

      const cols = [
        'id', 'repository', 'default_instructions', 'default_provider',
        'default_model', 'default_council_id', 'default_tab',
        'default_chat_instructions', 'local_path', 'auto_branch_review',
        'pool_size', 'pool_fetch_interval_minutes',
        'pool_fetch_started_at', 'pool_fetch_finished_at',
        'created_at', 'updated_at'
      ].join(', ');

      const rebuild = db.transaction(() => {
        db.prepare(`INSERT INTO repo_settings_rebuild (${cols}) SELECT ${cols} FROM repo_settings`).run();
        db.prepare('DROP TABLE repo_settings').run();
        db.prepare('ALTER TABLE repo_settings_rebuild RENAME TO repo_settings').run();
      });
      rebuild();

      // Recreate the index with COLLATE NOCASE (must match INDEX_SQL definition)
      db.prepare('CREATE UNIQUE INDEX IF NOT EXISTS idx_repo_settings_repository ON repo_settings(repository COLLATE NOCASE)').run();

      console.log('  Rebuilt repo_settings with COLLATE NOCASE on repository column');
      console.log('Migration to schema version 42 complete');
    } finally {
      db.pragma('foreign_keys = ON');
    }
  },

  43: (db) => {
    console.log('Running migration to schema version 43: Add load_skills to repo_settings...');
    const addColumnIfNotExists = (table, column, definition) => {
      const tableInfo = db.prepare(`PRAGMA table_info(${table})`).all();
      const columnExists = tableInfo.some(col => col.name === column);
      if (!columnExists) {
        db.prepare(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`).run();
        console.log(`  Added column ${column} to ${table}`);
      }
    };
    addColumnIfNotExists('repo_settings', 'load_skills', 'INTEGER');
    console.log('Migration to schema version 43 complete');
  },

  44: (db) => {
    console.log('Running migration to schema version 44: Add level_outcomes to analysis_runs...');
    const hasLevelOutcomes = columnExists(db, 'analysis_runs', 'level_outcomes');
    if (!hasLevelOutcomes) {
      try {
        db.prepare(`ALTER TABLE analysis_runs ADD COLUMN level_outcomes TEXT`).run();
        console.log('  Added level_outcomes column to analysis_runs');
      } catch (error) {
        if (!error.message.includes('duplicate column name')) {
          throw error;
        }
        console.log('  Column level_outcomes already exists (race condition)');
      }
    } else {
      console.log('  Column level_outcomes already exists');
    }
    console.log('Migration to schema version 44 complete');
  },

  // Migration to version 45: Create external_comments table for read-only mirroring
  // of GitHub (and future GitLab/Linear/etc.) PR review comments.
  // Idempotent: CREATE TABLE / CREATE INDEX use IF NOT EXISTS. Wrapped in a
  // transaction so a crash mid-rebuild won't leave the schema half-built.
  // No foreign_keys pragma toggle needed — this is a brand-new table with no
  // existing data to migrate.
  // NOTE: Migration 46 rebuilds this table to change the parent_id FK from
  // ON DELETE CASCADE to ON DELETE SET NULL. The constraint here matches
  // what 46 enforces so fresh installs land at the correct state before 46
  // runs, and so a databases re-running this migration (idempotent path)
  // doesn't fight 46's rebuild.
  45: (db) => {
    console.log('Running migration to schema version 45: Create external_comments table...');

    const createSchema = db.transaction(() => {
      db.exec(`
        CREATE TABLE IF NOT EXISTS external_comments (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL,
          source TEXT NOT NULL,
          external_id TEXT NOT NULL,
          in_reply_to_id TEXT,
          parent_id INTEGER,
          external_url TEXT,
          author TEXT,
          author_url TEXT,
          file TEXT NOT NULL,
          side TEXT,
          line_start INTEGER,
          line_end INTEGER,
          diff_position INTEGER,
          commit_sha TEXT,
          is_outdated INTEGER NOT NULL DEFAULT 0,
          original_line_start INTEGER,
          original_line_end INTEGER,
          original_commit_sha TEXT,
          body TEXT,
          external_created_at TEXT,
          synced_at TEXT,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
          FOREIGN KEY (parent_id) REFERENCES external_comments(id) ON DELETE SET NULL
        )
      `);
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_external_comments_unique ON external_comments(review_id, source, external_id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_external_comments_anchor ON external_comments(review_id, file, line_end)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_external_comments_parent_lookup ON external_comments(review_id, source, in_reply_to_id)');
    });
    createSchema();

    console.log('  Created external_comments table with indexes');
    console.log('Migration to schema version 45 complete');
  },

  // Migration to version 46: Rebuild external_comments so parent_id uses
  // ON DELETE SET NULL instead of ON DELETE CASCADE.
  //
  // Why: the sync route prunes parent rows that disappear from the upstream
  // snapshot while keeping replies whose external IDs are still present.
  // Under CASCADE the kept replies were silently destroyed when their
  // parent was deleted, defeating `listThreadsByReview`'s orphan-promotion
  // logic and causing silent data loss.
  //
  // Follows the SQLite migration safety rules in CLAUDE.md:
  //   - DROP TABLE IF EXISTS for the temp/rebuild table (idempotent restart)
  //   - PRAGMA foreign_keys OFF in try/finally so the toggle is restored
  //     even if the rebuild throws
  //   - Transaction-wrapped DDL so partial failures don't leave a broken schema
  //   - Indexes recreated by name to match production exactly
  46: (db) => {
    console.log('Running migration to schema version 46: Rebuild external_comments with ON DELETE SET NULL on parent_id...');

    // Quick exit when the table doesn't exist yet — migration 45 hasn't run
    // (older instance with version<45 will run 45 first; if someone reset
    // user_version backwards this avoids crashing).
    const tableInfo = db.prepare(
      "SELECT name FROM sqlite_master WHERE type='table' AND name='external_comments'"
    ).get();
    if (!tableInfo) {
      console.log('  external_comments table not present; nothing to rebuild');
      console.log('Migration to schema version 46 complete');
      return;
    }

    // Disable foreign-key enforcement for the duration of the rebuild so
    // existing rows can be copied without spurious cascade checks. ALWAYS
    // restore in a finally — partial restores corrupt later writes.
    const originalForeignKeys = db.prepare('PRAGMA foreign_keys').get().foreign_keys;
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      const rebuild = db.transaction(() => {
        // Drop any leftover rebuild table from a previous crashed run.
        // Without this the next CREATE would either UNIQUE-conflict on its
        // index name or silently keep stale rows around.
        db.exec('DROP TABLE IF EXISTS external_comments_new');

        db.exec(`
          CREATE TABLE external_comments_new (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            review_id INTEGER NOT NULL,
            source TEXT NOT NULL,
            external_id TEXT NOT NULL,
            in_reply_to_id TEXT,
            parent_id INTEGER,
            external_url TEXT,
            author TEXT,
            author_url TEXT,
            file TEXT NOT NULL,
            side TEXT,
            line_start INTEGER,
            line_end INTEGER,
            diff_position INTEGER,
            commit_sha TEXT,
            is_outdated INTEGER NOT NULL DEFAULT 0,
            original_line_start INTEGER,
            original_line_end INTEGER,
            original_commit_sha TEXT,
            body TEXT,
            external_created_at TEXT,
            synced_at TEXT,
            FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
            FOREIGN KEY (parent_id) REFERENCES external_comments(id) ON DELETE SET NULL
          )
        `);

        db.exec(`
          INSERT INTO external_comments_new (
            id, review_id, source, external_id, in_reply_to_id, parent_id,
            external_url, author, author_url, file, side,
            line_start, line_end, diff_position, commit_sha,
            is_outdated, original_line_start, original_line_end, original_commit_sha,
            body, external_created_at, synced_at
          )
          SELECT
            id, review_id, source, external_id, in_reply_to_id, parent_id,
            external_url, author, author_url, file, side,
            line_start, line_end, diff_position, commit_sha,
            is_outdated, original_line_start, original_line_end, original_commit_sha,
            body, external_created_at, synced_at
          FROM external_comments
        `);

        db.exec('DROP TABLE external_comments');
        db.exec('ALTER TABLE external_comments_new RENAME TO external_comments');

        // Recreate indexes by their canonical names — must match the
        // INDEX_SQL block and the test schemas exactly.
        db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_external_comments_unique ON external_comments(review_id, source, external_id)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_external_comments_anchor ON external_comments(review_id, file, line_end)');
        db.exec('CREATE INDEX IF NOT EXISTS idx_external_comments_parent_lookup ON external_comments(review_id, source, in_reply_to_id)');
      });
      rebuild();
    } finally {
      db.exec(`PRAGMA foreign_keys = ${originalForeignKeys ? 'ON' : 'OFF'}`);
    }

    console.log('  Rebuilt external_comments with ON DELETE SET NULL on parent_id');
    console.log('Migration to schema version 46 complete');
  },

  47: (db) => {
    console.log('Running migration to schema version 47: Add hunk_summaries table...');
    if (!tableExists(db, 'hunk_summaries')) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS hunk_summaries (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL,
          file_path TEXT NOT NULL,
          content_hash TEXT NOT NULL,
          summary_text TEXT,
          trivial_reason TEXT,
          provider TEXT,
          model TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE,
          CHECK (summary_text IS NOT NULL OR trivial_reason IS NOT NULL),
          UNIQUE (review_id, content_hash)
        )
      `);
      console.log('  Created hunk_summaries table');
    } else {
      console.log('  Table hunk_summaries already exists');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_hunk_summaries_review ON hunk_summaries(review_id)');
    console.log('Migration to schema version 47 complete');
  },

  48: (db) => {
    console.log('Running migration to schema version 48: Add tours table...');
    if (!tableExists(db, 'tours')) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS tours (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          review_id INTEGER NOT NULL UNIQUE,
          stops TEXT NOT NULL,
          diff_hash TEXT NOT NULL,
          provider TEXT,
          model TEXT,
          created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
          FOREIGN KEY (review_id) REFERENCES reviews(id) ON DELETE CASCADE
        )
      `);
      console.log('  Created tours table');
    } else {
      console.log('  Table tours already exists');
    }
    console.log('Migration to schema version 48 complete');
  },

  // Migration to version 49: Add is_file_level flag to external_comments so
  // file-level review comments (GitHub subject_type='file') can be rendered in
  // the per-file comments zone instead of as a bogus line-1 annotation.
  // Idempotent single-column ALTER guarded by columnExists — safe to re-run.
  // A single DDL statement needs no transaction wrapper.
  49: (db) => {
    console.log('Running migration to schema version 49: Add is_file_level to external_comments...');
    if (!tableExists(db, 'external_comments')) {
      // Table not created yet (older instance below version 45). Migration 45
      // creates it with the current base schema; nothing to alter here.
      console.log('  external_comments table not present; nothing to alter');
    } else if (!columnExists(db, 'external_comments', 'is_file_level')) {
      db.exec('ALTER TABLE external_comments ADD COLUMN is_file_level INTEGER NOT NULL DEFAULT 0');
      console.log('  Added is_file_level column to external_comments');
    } else {
      console.log('  Column is_file_level already exists');
    }
    console.log('Migration to schema version 49 complete');
  },

  // Migration to version 50: Add host column to pr_metadata and github_pr_cache
  // for per-PR host resolution (dual GitHub + alt-host repos). NULL means
  // github.com; otherwise the configured api_host URL string. No backfill — the
  // NULL-means-github fallback makes existing rows resolve identically, and rows
  // are re-stamped on next fetch. Each ALTER is guarded by columnExists so the
  // migration is idempotent; single DDL statements need no transaction wrapper.
  50: (db) => {
    console.log('Running migration to schema version 50: Add host to pr_metadata and github_pr_cache...');
    if (tableExists(db, 'pr_metadata') && !columnExists(db, 'pr_metadata', 'host')) {
      db.exec('ALTER TABLE pr_metadata ADD COLUMN host TEXT');
      console.log('  Added host column to pr_metadata');
    } else {
      console.log('  Column host already exists on pr_metadata (or table absent)');
    }
    if (tableExists(db, 'github_pr_cache') && !columnExists(db, 'github_pr_cache', 'host')) {
      db.exec('ALTER TABLE github_pr_cache ADD COLUMN host TEXT');
      console.log('  Added host column to github_pr_cache');
    } else {
      console.log('  Column host already exists on github_pr_cache (or table absent)');
    }
    console.log('Migration to schema version 50 complete');
  },

  // Migration to version 51: widen idx_github_pr_cache_unique to include host.
  // The collections refresh inserts github rows (host NULL) and alt-host rows
  // (host = api_host URL) under the same collection in one transaction. For a
  // dual-host repo whose PRs are numbered independently per system, a shared
  // (collection, owner, repo, number) would violate the old 4-column unique
  // index — and the single throw rolls back the DELETE plus BOTH insert loops,
  // so the user sees zero PRs for that collection. Adding host to the key lets
  // the two systems' same-numbered PRs coexist. The new index is strictly wider
  // than the old one, so existing data can never violate it. Idempotent:
  // DROP IF EXISTS then CREATE IF NOT EXISTS yields the same shape on re-run and
  // is safe on both a v50 DB (old 4-column index) and a fresh DB.
  51: (db) => {
    console.log('Running migration to schema version 51: widen idx_github_pr_cache_unique to include host...');
    if (tableExists(db, 'github_pr_cache')) {
      db.exec('DROP INDEX IF EXISTS idx_github_pr_cache_unique');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_github_pr_cache_unique ON github_pr_cache(collection, owner, repo, number, host)');
      console.log('  Rebuilt idx_github_pr_cache_unique with host in the key');
    } else {
      console.log('  Table github_pr_cache absent; nothing to reindex');
    }
    console.log('Migration to schema version 51 complete');
  },

  // Migration to version 52: add status_reason column to comments table.
  // Stores the human/agent-provided reason a suggestion was dismissed (and the
  // canonical cascade reason when an adopted comment is deleted). Nullable; the
  // invariant is that it is only ever populated on 'dismissed' suggestions.
  52: (db) => {
    console.log('Running migration to schema version 52: add status_reason to comments...');
    if (!tableExists(db, 'comments')) {
      console.log('  comments table does not exist, skipping');
      console.log('Migration to schema version 52 complete');
      return;
    }
    if (!columnExists(db, 'comments', 'status_reason')) {
      db.prepare('ALTER TABLE comments ADD COLUMN status_reason TEXT').run();
      console.log('  Added status_reason column to comments');
    } else {
      console.log('  status_reason column already present; nothing to do');
    }
    console.log('Migration to schema version 52 complete');
  },

  // Migration to version 53: add the global_settings table backing the
  // /settings page's in-app overrides. A single CREATE TABLE needs no
  // transaction; the tableExists guard keeps it idempotent if the migration
  // re-runs after a crash. The unique index is created separately (also
  // idempotent) so the schema matches SCHEMA_SQL + INDEX_SQL exactly.
  53: (db) => {
    console.log('Running migration to schema version 53: Add global_settings table...');
    if (!tableExists(db, 'global_settings')) {
      db.exec(SCHEMA_SQL.global_settings);
      console.log('  Created global_settings table');
    } else {
      console.log('  Table global_settings already exists');
    }
    db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_global_settings_key ON global_settings(key)');
    console.log('Migration to schema version 53 complete');
  },

  // Migration to version 54: add the chat_snippets table backing the reusable
  // chat prompt snippets library. Fresh installs already create the table via
  // SCHEMA_SQL before migrations run, so the tableExists guard keeps this
  // idempotent. The index is created separately (also idempotent) so the schema
  // matches SCHEMA_SQL + INDEX_SQL exactly.
  54: (db) => {
    console.log('Running migration to schema version 54: Add chat_snippets table...');
    if (!tableExists(db, 'chat_snippets')) {
      db.exec(SCHEMA_SQL.chat_snippets);
      console.log('  Created chat_snippets table');
    } else {
      console.log('  Table chat_snippets already exists');
    }
    db.exec('CREATE INDEX IF NOT EXISTS idx_chat_snippets_last_used ON chat_snippets(last_used_at DESC)');
    console.log('Migration to schema version 54 complete');
  },

  // Migration to version 55: track background fetch attempts (not just
  // successes) on pool worktrees. `last_fetched_at` only advances on success,
  // so a repeatedly failing fetch stayed permanently "due" and re-ran every
  // tick — on a large monorepo that re-downloaded the same pack forever.
  // `last_fetch_attempt_at` + `fetch_failure_count` drive an exponential
  // backoff instead. Also records which instance holds the repo fetch lease
  // (`pool_fetch_owner`) so a stale heartbeat cannot refresh — or a late
  // release cannot clear — a lease another instance has since claimed.
  // Each ALTER is guarded by columnExists so re-running the migration after a
  // crash is safe, and each table is guarded independently so a partial apply
  // finishes the remaining pieces.
  55: (db) => {
    console.log('Running migration to schema version 55: add fetch attempt tracking to worktree_pool...');
    if (!tableExists(db, 'worktree_pool')) {
      console.log('  worktree_pool table does not exist, skipping');
    } else {
      if (!columnExists(db, 'worktree_pool', 'last_fetch_attempt_at')) {
        db.exec('ALTER TABLE worktree_pool ADD COLUMN last_fetch_attempt_at TEXT');
        console.log('  Added last_fetch_attempt_at column to worktree_pool');
      } else {
        console.log('  last_fetch_attempt_at column already present; nothing to do');
      }
      if (!columnExists(db, 'worktree_pool', 'fetch_failure_count')) {
        db.exec('ALTER TABLE worktree_pool ADD COLUMN fetch_failure_count INTEGER NOT NULL DEFAULT 0');
        console.log('  Added fetch_failure_count column to worktree_pool');
      } else {
        console.log('  fetch_failure_count column already present; nothing to do');
      }
    }
    if (!tableExists(db, 'repo_settings')) {
      console.log('  repo_settings table does not exist, skipping fetch lease owner');
    } else if (!columnExists(db, 'repo_settings', 'pool_fetch_owner')) {
      db.exec('ALTER TABLE repo_settings ADD COLUMN pool_fetch_owner TEXT');
      console.log('  Added pool_fetch_owner column to repo_settings');
    } else {
      console.log('  pool_fetch_owner column already present; nothing to do');
    }
    console.log('Migration to schema version 55 complete');
  },

  56: (db) => {
    db.transaction(() => {
      db.exec(SCHEMA_SQL.comment_postings);
      db.exec('CREATE INDEX IF NOT EXISTS idx_comment_postings_comment ON comment_postings(comment_id, id)');
      db.exec('CREATE INDEX IF NOT EXISTS idx_comment_postings_github_review ON comment_postings(github_review_row_id)');
      backfillLegacyPostings(db);
    })();
  },

  57: (db) => {
    db.transaction(() => {
      backfillLegacyPostings(db);
      // Fix obsolete pending duplicates without deleting history. Subsequent
      // upserts propagate state to all rows of the same GitHub identity.
      const pending = db.prepare("SELECT * FROM github_reviews WHERE state = 'pending'").all();
      const newer = db.prepare(`SELECT * FROM github_reviews WHERE review_id = ? AND id > ?
        AND state != 'pending' AND
        ((? IS NOT NULL AND github_node_id = ?) OR (? IS NOT NULL AND github_review_id = ?))
        ORDER BY id DESC LIMIT 1`);
      for (const row of pending) {
        const match = newer.get(row.review_id, row.id, row.github_node_id, row.github_node_id,
          row.github_review_id, row.github_review_id);
        if (match) db.prepare('UPDATE github_reviews SET state = ?, submitted_at = ?, event = ? WHERE id = ?')
          .run(match.state, match.submitted_at, match.event, row.id);
      }
      db.exec("UPDATE comments SET status = 'active' WHERE source = 'user' AND status IN ('submitted', 'draft')");
      db.exec("UPDATE comments SET status = 'submitted' WHERE source = 'ai' AND status = 'draft'");
    })();
  },

  58: (db) => {
    if (!columnExists(db, 'comment_postings', 'kind')) {
      db.exec("ALTER TABLE comment_postings ADD COLUMN kind TEXT NOT NULL DEFAULT 'post' CHECK (kind IN ('post', 'update'))");
    }
  },

  // Migration to version 59: record which pair-review process holds a pool
  // worktree. Several processes can share one database (two --headless runs,
  // or a headless run beside the server); startup cleanup and idle release
  // now skip or refuse rows a live peer holds. Existing rows get NULL holders,
  // which startup treats as dead. Each ALTER is guarded by columnExists so a
  // re-run after a crash between the two finishes the remaining piece.
  // The checks and ALTERs run in one IMMEDIATE transaction: two processes
  // starting together against a v58 database would otherwise both see the
  // column missing, and the second ALTER would fail with a duplicate-column
  // error. Under the write lock the second process waits (busy timeout),
  // then sees the columns and skips. runVersionedMigrations does not wrap
  // migrations in a transaction; if a caller ever does, better-sqlite3 turns
  // this into a SAVEPOINT inside the caller's transaction.
  59: (db) => {
    console.log('Running migration to schema version 59: add holder process to worktree_pool...');
    db.transaction(() => {
      if (!tableExists(db, 'worktree_pool')) {
        console.log('  worktree_pool table does not exist, skipping');
        return;
      }
      if (!columnExists(db, 'worktree_pool', 'holder_pid')) {
        db.exec('ALTER TABLE worktree_pool ADD COLUMN holder_pid INTEGER');
        console.log('  Added holder_pid column to worktree_pool');
      } else {
        console.log('  holder_pid column already present; nothing to do');
      }
      if (!columnExists(db, 'worktree_pool', 'holder_claimed_at')) {
        db.exec('ALTER TABLE worktree_pool ADD COLUMN holder_claimed_at TEXT');
        console.log('  Added holder_claimed_at column to worktree_pool');
      } else {
        console.log('  holder_claimed_at column already present; nothing to do');
      }
    }).immediate();
    console.log('Migration to schema version 59 complete');
  },

  // Migration to version 60: one github_reviews row per GitHub review.
  // Overlapping draft syncs could store one draft twice. Duplicates are folded
  // into the newest row before the unique indexes go on.
  60: (db) => {
    console.log('Running migration to schema version 60: one github_reviews row per GitHub review...');
    if (!tableExists(db, 'github_reviews')) return;
    const columns = ['github_node_id', 'github_review_id'];
    db.transaction(() => {
      // Older versions stored a missing id as text, which unrelated reviews
      // share. Both columns first: folding keeps the id of the newest row.
      for (const column of columns) {
        db.exec(`UPDATE github_reviews SET ${column} = NULL WHERE TRIM(${column}) IN ('', 'null', 'undefined')`);
      }
      for (const column of columns) {
        const groups = db.prepare(`SELECT json_group_array(id) AS ids FROM github_reviews
          WHERE ${column} IS NOT NULL GROUP BY review_id, ${column} HAVING COUNT(*) > 1`).all();
        for (const group of groups) {
          const ids = JSON.parse(group.ids).sort((a, b) => a - b);
          const keepId = ids.pop();
          for (const dropId of ids.reverse()) foldGitHubReviewRow(db, dropId, keepId);
        }
      }
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_github_reviews_node_unique ON github_reviews(review_id, github_node_id) WHERE github_node_id IS NOT NULL');
      db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_github_reviews_id_unique ON github_reviews(review_id, github_review_id) WHERE github_review_id IS NOT NULL');
    }).immediate();
    console.log('Migration to schema version 60 complete');
  },

  // Migration to version 61: a local review's own records of its GitHub PRs, by branch (JSON).
  61: (db) => {
    console.log('Running migration to schema version 61: the PR of a local review...');
    addTextColumn(db, 'reviews', 'associated_prs');
    console.log('Migration to schema version 61 complete');
  },

  // Migration to version 62: which PR a local review's PR comment belongs to.
  62: (db) => {
    console.log('Running migration to schema version 62: the PR of an external comment...');
    addTextColumn(db, 'external_comments', 'pull_request');
    console.log('Migration to schema version 62 complete');
  },

  // Migration to version 63: the file version a local review's comment was written on.
  63: (db) => {
    console.log('Running migration to schema version 63: the file version of a comment...');
    addTextColumn(db, 'comments', 'file_blob');
    console.log('Migration to schema version 63 complete');
  }
};

/**
 * Get current schema version from database
 * @param {Database} db - Database instance
 * @returns {number} Current schema version (0 if not set)
 */
function getSchemaVersion(db) {
  const row = db.prepare('PRAGMA user_version').get();
  return row ? row.user_version : 0;
}

/**
 * Set schema version in database
 * @param {Database} db - Database instance
 * @param {number} version - Version to set
 */
function setSchemaVersion(db, version) {
  db.exec(`PRAGMA user_version = ${version}`);
}

/**
 * Run all pending migrations
 * @param {Database} db - Database instance
 */
function runVersionedMigrations(db) {
  const currentVersion = getSchemaVersion(db);

  if (currentVersion >= CURRENT_SCHEMA_VERSION) {
    console.log(`Database schema is up to date (version ${currentVersion})`);
    return;
  }

  console.log(`Database schema version: ${currentVersion}, target: ${CURRENT_SCHEMA_VERSION}`);

  // Run migrations sequentially
  for (let version = currentVersion + 1; version <= CURRENT_SCHEMA_VERSION; version++) {
    const migration = MIGRATIONS[version];
    if (migration) {
      migration(db);
      setSchemaVersion(db, version);
      console.log(`Database schema updated to version ${version}`);
    } else {
      console.warn(`Warning: No migration defined for version ${version}`);
    }
  }
}

/**
 * Initialize database with schema
 * @returns {Promise<Database>} - Database instance
 */
async function initializeDatabase(dbName) {
  if (dbName) {
    dbPath = path.join(getConfigDir(), dbName);
  }
  try {
    const db = new Database(getDbPath());
    // Enable foreign key enforcement (required for CASCADE to work)
    db.pragma('foreign_keys = ON');
    setupSchema(db);
    return db;
  } catch (error) {
    console.error('Database connection error:', error.message);

    // If database is corrupted, try to recreate it
    if (error.code === 'SQLITE_CORRUPT' || error.code === 'SQLITE_NOTADB') {
      console.log('Database appears corrupted, recreating with fresh schema...');
      await recreateDatabase();
      // Retry connection
      const newDb = new Database(getDbPath());
      // Enable foreign key enforcement (required for CASCADE to work)
      newDb.pragma('foreign_keys = ON');
      setupSchema(newDb);
      return newDb;
    }

    throw error;
  }
}

/**
 * Setup database schema and indexes
 * @param {Database} db - Database instance
 */
function setupSchema(db) {
  // Check current schema version before any changes
  const currentVersion = getSchemaVersion(db);
  const isFreshInstall = currentVersion === 0;

  // Create tables (only if they don't exist) - this is safe for both fresh and existing installs
  for (const sql of Object.values(SCHEMA_SQL)) {
    db.exec(sql);
  }

  // Run versioned migrations for existing databases
  // For fresh installs, tables already have all columns, so migrations are no-ops
  // but we still run them to ensure the schema version gets set correctly
  runVersionedMigrations(db);

  // Create indexes (only if they don't exist)
  for (const sql of INDEX_SQL) {
    db.exec(sql);
  }

  console.log(isFreshInstall
    ? `Created new database at: ${getDbPath()}`
    : `Connected to existing database at: ${getDbPath()}`);
}

/**
 * Recreate database from scratch
 */
async function recreateDatabase() {
  try {
    await fs.unlink(getDbPath());
    console.log('Removed corrupted database file');
  } catch (error) {
    if (error.code !== 'ENOENT') {
      throw error;
    }
  }
}

/**
 * Close database connection
 * @param {Database} db - Database instance
 */
function closeDatabase(db) {
  db.close();
  console.log('Database connection closed');
}

/**
 * Execute a database query
 *
 * Note: async is retained for backward compatibility with existing callers,
 * but the underlying better-sqlite3 operation is synchronous.
 *
 * @param {Database} db - Database instance
 * @param {string} sql - SQL query
 * @param {Array} params - Query parameters
 * @returns {Promise<any>} - Query result
 */
async function query(db, sql, params = []) {
  const stmt = db.prepare(sql);
  return stmt.all(...params);
}

/**
 * Execute a database query that returns a single row
 * @param {Database} db - Database instance
 * @param {string} sql - SQL query
 * @param {Array} params - Query parameters
 * @returns {Promise<any>} - Query result
 */
async function queryOne(db, sql, params = []) {
  const stmt = db.prepare(sql);
  return stmt.get(...params);
}

/**
 * Execute a database query that modifies data
 * @param {Database} db - Database instance
 * @param {string} sql - SQL query
 * @param {Array} params - Query parameters
 * @returns {Promise<any>} - Query result with lastID and changes
 */
async function run(db, sql, params = []) {
  const stmt = db.prepare(sql);
  const result = stmt.run(...params);
  // Map lastInsertRowid to lastID for backward compatibility
  return { lastID: result.lastInsertRowid, changes: result.changes };
}

/**
 * Begin a database transaction
 * @param {Database} db - Database instance
 * @returns {Promise<void>}
 */
async function beginTransaction(db) {
  db.exec('BEGIN TRANSACTION');
}

/**
 * Commit a database transaction
 * @param {Database} db - Database instance
 * @returns {Promise<void>}
 */
async function commit(db) {
  db.exec('COMMIT');
}

/**
 * Rollback a database transaction
 * @param {Database} db - Database instance
 * @returns {Promise<void>}
 */
async function rollback(db) {
  try {
    db.exec('ROLLBACK');
  } catch (error) {
    // Log but don't reject - rollback failures are usually because
    // there's no active transaction (already rolled back or committed)
    console.warn('Rollback warning:', error.message);
  }
}

/**
 * Execute a function within a database transaction
 * Automatically commits on success or rolls back on error
 * @param {Database} db - Database instance
 * @param {Function} fn - Async function to execute within the transaction
 * @returns {Promise<any>} - Result of the function
 */
async function withTransaction(db, fn) {
  await beginTransaction(db);
  try {
    const result = await fn();
    await commit(db);
    return result;
  } catch (error) {
    await rollback(db);
    throw error;
  }
}

/**
 * Check database status and table counts (for debugging)
 * @param {Database} db - Database instance
 * @returns {Promise<Object>} Database status information
 */
async function getDatabaseStatus(db) {
  try {
    const tables = await query(db, `
      SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'
    `);

    const status = { tables: {}, total_records: 0 };

    for (const table of tables) {
      const count = await queryOne(db, `SELECT COUNT(*) as count FROM ${table.name}`);
      status.tables[table.name] = count.count;
      status.total_records += count.count;
    }

    return status;
  } catch (error) {
    return { error: error.message };
  }
}

/**
 * Generate a worktree ID with pair-review prefix
 * Format: pair-review--{random} where random is alphanumeric
 * @param {number} length - Length of the random part (default: 3)
 * @returns {string} Worktree ID in format "pair-review--xyz"
 */
function generateWorktreeId(length = 3) {
  const chars = '0123456789abcdefghijklmnopqrstuvwxyz';
  let randomPart = '';
  for (let i = 0; i < length; i++) {
    randomPart += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return `pair-review--${randomPart}`;
}

// The pr_number for the next detached worktrees record (see WorktreeRepository):
// the next free negative number. Evaluate it inside the statement that writes it.
const NEXT_DETACHED_PR_NUMBER = '(SELECT MIN(0, MIN(pr_number)) - 1 FROM worktrees)';

/**
 * WorktreeRepository class for managing worktree database records
 *
 * Each record is a folder and the PR it is for. UNIQUE(pr_number, repository)
 * allows one record per PR, but a PR can have two folders: a temporary
 * (non-pool) one, made while the pool was full, and a pool one that switched to
 * the PR, or was created for it, meanwhile. Another process may still be reading
 * the temporary folder, so the pool folder takes the PR and the temporary folder
 * keeps a "detached" record: a negative pr_number that is not a PR. Lookups by
 * PR never find it, and cleanupStaleWorktrees removes the folder by age like any
 * other. When two pool folders are created for one PR at once, the first one's
 * record is detached too, but stale cleanup skips it, as it does every pool folder.
 * A pool folder's record is also detached while the folder switches PRs, and after
 * a switch that failed. If the old PR has another pool folder, that folder's record
 * gets the PR (see WorktreePoolRepository.claimAvailable).
 */
class WorktreeRepository {
  /**
   * Create a new WorktreeRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a new worktree record
   * @param {Object} prInfo - PR information { prNumber, repository, branch, path, explicitId }
   * @returns {Promise<Object>} Created worktree record
   */
  async create(prInfo) {
    const { prNumber, repository, branch, path: worktreePath, explicitId } = prInfo;

    let id;
    if (explicitId) {
      // Use the caller-supplied ID (e.g. pool worktree ID)
      id = explicitId;
    } else {
      // Generate unique ID (retry if collision)
      let attempts = 0;
      const maxAttempts = 10;

      while (attempts < maxAttempts) {
        id = generateWorktreeId();
        const existing = await queryOne(this.db,
          'SELECT id FROM worktrees WHERE id = ?',
          [id]
        );
        if (!existing) break;
        attempts++;
      }

      if (attempts >= maxAttempts) {
        throw new Error('Failed to generate unique worktree ID after maximum attempts');
      }
    }

    const now = new Date().toISOString();

    await run(this.db, `
      INSERT INTO worktrees (id, pr_number, repository, branch, path, created_at, last_accessed_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `, [id, prNumber, repository, branch, worktreePath, now, now]);

    return {
      id,
      pr_number: prNumber,
      repository,
      branch,
      path: worktreePath,
      created_at: now,
      last_accessed_at: now
    };
  }

  /**
   * Find a worktree by PR number and repository
   * @param {number} prNumber - Pull request number
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<Object|null>} Worktree record or null if not found
   */
  async findByPR(prNumber, repository) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, branch, path, created_at, last_accessed_at
      FROM worktrees
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);

    return row || null;
  }

  /**
   * Find a worktree by its ID
   * @param {string} id - Worktree ID
   * @returns {Promise<Object|null>} Worktree record or null if not found
   */
  async findById(id) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, branch, path, created_at, last_accessed_at
      FROM worktrees
      WHERE id = ?
    `, [id]);

    return row || null;
  }

  /**
   * Update the last_accessed_at timestamp for a worktree
   * @param {string} id - Worktree ID
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateLastAccessed(id) {
    const now = new Date().toISOString();
    const result = await run(this.db, `
      UPDATE worktrees
      SET last_accessed_at = ?
      WHERE id = ?
    `, [now, id]);

    return result.changes > 0;
  }

  /**
   * Find worktrees that haven't been accessed since a given date
   * @param {Date|string} olderThan - Date threshold (worktrees not accessed since this date)
   * @returns {Promise<Array<Object>>} Array of stale worktree records
   */
  async findStale(olderThan) {
    const dateStr = olderThan instanceof Date ? olderThan.toISOString() : olderThan;

    const rows = await query(this.db, `
      SELECT w.id, w.pr_number, w.repository, w.branch, w.path, w.created_at, w.last_accessed_at
      FROM worktrees w
      LEFT JOIN worktree_pool wp ON w.id = wp.id
      WHERE w.last_accessed_at < ? AND wp.id IS NULL
      ORDER BY w.last_accessed_at ASC
    `, [dateStr]);

    return rows;
  }

  /**
   * Delete a worktree record by ID
   * @param {string} id - Worktree ID
   * @returns {Promise<boolean>} True if record was deleted
   */
  async delete(id) {
    const result = await run(this.db, `
      DELETE FROM worktrees WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * List recently accessed worktrees
   * @param {number} limit - Maximum number of records to return (default: 10)
   * @returns {Promise<Array<Object>>} Array of worktree records ordered by last_accessed_at DESC
   */
  async listRecent(limit = 10) {
    const rows = await query(this.db, `
      SELECT id, pr_number, repository, branch, path, created_at, last_accessed_at
      FROM worktrees
      ORDER BY last_accessed_at DESC
      LIMIT ?
    `, [limit]);

    return rows;
  }

  /**
   * Find all worktrees for a given repository.
   * @param {string} repository - Repository in "owner/repo" format
   * @returns {Promise<Array<Object>>} Array of worktree records ordered by last_accessed_at DESC
   */
  async findAllByRepository(repository) {
    return await query(this.db, `
      SELECT id, pr_number, repository, branch, path, created_at, last_accessed_at
      FROM worktrees
      WHERE repository = ? COLLATE NOCASE
      ORDER BY last_accessed_at DESC
    `, [repository]);
  }

  /**
   * Update the path of an existing worktree record
   * @param {string} id - Worktree ID
   * @param {string} newPath - New filesystem path
   * @returns {Promise<boolean>} True if record was updated
   */
  async updatePath(id, newPath) {
    const now = new Date().toISOString();
    const result = await run(this.db, `
      UPDATE worktrees
      SET path = ?, last_accessed_at = ?
      WHERE id = ?
    `, [newPath, now, id]);

    return result.changes > 0;
  }

  /**
   * Store the record for a folder that is ready for a PR, and return it.
   *
   * With an explicitId (the ID of a new pool worktree) see _getOrCreateForPool,
   * without one see _getOrCreateByFolder. Either way another folder that has the
   * PR keeps a record.
   * @param {Object} prInfo - PR information { prNumber, repository, branch, path, explicitId }
   * @returns {Promise<Object>} Worktree record (existing or newly created)
   */
  async getOrCreate(prInfo) {
    return prInfo.explicitId ? this._getOrCreateForPool(prInfo) : this._getOrCreateByFolder(prInfo);
  }

  /**
   * getOrCreate for a new pool worktree: the record gets the pool's ID and the PR.
   * One transaction, because another process may store its own folder for the PR
   * at the same time.
   *
   * If the folder is one the PR already had (from before the pool was enabled),
   * its record moves to the pool's ID. A record of any other folder that has the
   * PR is detached (see the class comment).
   * @param {Object} prInfo - { prNumber, repository, branch, path, explicitId }
   * @returns {Object} Worktree record
   */
  _getOrCreateForPool({ prNumber, repository, branch, path: worktreePath, explicitId }) {
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      // SQLite can't update a primary key in place, so moving is delete and insert.
      // Another PR's record can name this folder too (older stack reviews): keep it.
      const [moved] = this.db.prepare(`
        DELETE FROM worktrees
        WHERE path = ? AND id != ? AND (pr_number < 0 OR (pr_number = ? AND repository = ? COLLATE NOCASE))
        RETURNING created_at
      `).all(worktreePath, explicitId, prNumber, repository);

      this.db.prepare(`
        UPDATE worktrees SET pr_number = ${NEXT_DETACHED_PR_NUMBER}, last_accessed_at = ?
        WHERE pr_number = ? AND repository = ? COLLATE NOCASE AND id != ?
      `).run(now, prNumber, repository, explicitId);

      this.db.prepare(`
        INSERT INTO worktrees (id, pr_number, repository, branch, path, created_at, last_accessed_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET pr_number = excluded.pr_number, branch = excluded.branch,
          path = excluded.path, last_accessed_at = excluded.last_accessed_at
      `).run(explicitId, prNumber, repository, branch, worktreePath, moved?.created_at ?? now, now);
      return this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get(explicitId);
    }).immediate();
  }

  /**
   * getOrCreate without an explicitId, in one transaction so a switch in another
   * process cannot come between the lookups and the write.
   *
   * The folder takes the PR's record, or gets a new one, unless the PR belongs to
   * another folder: a pool worktree with a different path, or any record while
   * this folder already has a detached one. Then this folder's detached record is
   * updated or created, and returned (pr_number is negative). A detached record
   * gets the PR back once no other record has it.
   * @param {Object} prInfo - { prNumber, repository, branch, path }
   * @returns {Object} Worktree record
   */
  _getOrCreateByFolder({ prNumber, repository, branch, path: worktreePath }) {
    const now = new Date().toISOString();
    return this.db.transaction(() => {
      // Compare with the pool's own path: the worktrees row may name another folder.
      // A slot still being created has only a placeholder there.
      const holder = this.db.prepare(`
        SELECT w.id, CASE wp.status WHEN 'creating' THEN w.path ELSE wp.path END AS pool_path FROM worktrees w
        LEFT JOIN worktree_pool wp ON wp.id = w.id
        WHERE w.pr_number = ? AND w.repository = ? COLLATE NOCASE
      `).get(prNumber, repository);
      const detached = this.db.prepare('SELECT id FROM worktrees WHERE path = ? AND pr_number < 0').get(worktreePath);
      const isTaken = holder && (detached || (holder.pool_path && holder.pool_path !== worktreePath));

      const newPrNumber = isTaken ? null : prNumber;

      let id = isTaken ? detached?.id : (holder ?? detached)?.id;
      if (id) {
        this.db.prepare(`
          UPDATE worktrees SET pr_number = COALESCE(?, pr_number), path = ?, branch = ?, last_accessed_at = ?
          WHERE id = ?
        `).run(newPrNumber, worktreePath, branch, now, id);
      } else {
        const idInUse = this.db.prepare('SELECT 1 FROM worktrees WHERE id = ?');
        do { id = generateWorktreeId(); } while (idInUse.get(id));
        this.db.prepare(`
          INSERT INTO worktrees (id, pr_number, repository, branch, path, created_at, last_accessed_at)
          VALUES (?, COALESCE(?, ${NEXT_DETACHED_PR_NUMBER}), ?, ?, ?, ?, ?)
        `).run(id, newPrNumber, repository, branch, worktreePath, now, now);
      }
      return this.db.prepare('SELECT * FROM worktrees WHERE id = ?').get(id);
    }).immediate();
  }

  /**
   * Switch a worktree's PR assignment (for pool worktree switching).
   * Unlike getOrCreate, this updates an existing record by ID rather than by PR number.
   * A non-pool worktree record for the target PR is detached (see the class
   * comment) to avoid a UNIQUE(pr_number, repository) violation. Its folder is
   * left alone, because another process may be reading it.
   * @param {string} id - Worktree ID
   * @param {number} prNumber - New PR number
   * @param {string} branch - New branch name
   */
  async switchPR(id, prNumber, branch) {
    const now = new Date().toISOString();
    // Look up this worktree's repository so we can check for conflicts
    const self = await queryOne(this.db, `SELECT repository FROM worktrees WHERE id = ?`, [id]);
    if (self && self.repository) {
      // Detach and switch in one transaction to avoid partial state
      await run(this.db, 'BEGIN IMMEDIATE');
      try {
        // Touch last_accessed_at so stale cleanup counts from now: from here on,
        // using the PR no longer updates this record
        await run(this.db, `
          UPDATE worktrees SET pr_number = ${NEXT_DETACHED_PR_NUMBER}, last_accessed_at = ?
          WHERE pr_number = ? AND repository = ? COLLATE NOCASE AND id != ?
            AND id NOT IN (SELECT id FROM worktree_pool)
        `, [now, prNumber, self.repository, id]);
        await run(this.db, `UPDATE worktrees SET pr_number = ?, branch = ?, last_accessed_at = ? WHERE id = ?`, [prNumber, branch, now, id]);
        await run(this.db, 'COMMIT');
      } catch (err) {
        await run(this.db, 'ROLLBACK');
        throw err;
      }
    } else {
      await run(this.db, `UPDATE worktrees SET pr_number = ?, branch = ?, last_accessed_at = ? WHERE id = ?`, [prNumber, branch, now, id]);
    }
  }


  /**
   * Find a worktree record by its filesystem path.
   * @param {string} worktreePath - Absolute path to the worktree
   * @returns {Promise<Object|null>} Worktree record or null
   */
  async findByPath(worktreePath) {
    return queryOne(this.db, `SELECT * FROM worktrees WHERE path = ?`, [worktreePath]);
  }

  /**
   * Count total worktrees in the database
   * @returns {Promise<number>} Total count
   */
  async count() {
    const result = await queryOne(this.db, 'SELECT COUNT(*) as count FROM worktrees');
    return result ? result.count : 0;
  }
}

/**
 * Validate the process ID a pool claim is stamped with. Every holder-taking
 * WorktreePoolRepository method requires one; the repository never reads
 * process.pid itself, so the caller (WorktreePoolLifecycle) owns identity.
 * @param {*} holderPid
 * @param {string} method - Method name for the error message
 */
function assertHolderPid(holderPid, method) {
  if (!Number.isInteger(holderPid) || holderPid <= 0) {
    throw new TypeError(`WorktreePoolRepository.${method}: holderPid must be a positive integer, got ${holderPid}`);
  }
}

/**
 * Pool worktree rows record the pair-review process that holds them
 * (`holder_pid`, `holder_claimed_at`). Several processes can share one
 * database, so every claim stamps the claimant, and the normal releases
 * (`markAvailable`, `abandonSwitch`) are gated on still being the holder: in
 * normal operation a process only frees a row it holds.
 *
 * Deliberate exceptions, which do not check the holder:
 * - `forceMarkAvailable` serves user-initiated deletes (releaseForDeletion)
 *   and frees the row whoever holds it;
 * - `delete` serves user-initiated destroys (destroyPoolWorktree) and the
 *   removal of stale or orphaned rows the caller has just claimed;
 * - `deleteReservation` removes a failed `creating` placeholder, gated on
 *   status only;
 * - `resetStaleAndPreserve` (startup) checks holder liveness instead of
 *   holding: it reclaims or resets only rows whose holder is dead.
 */
class WorktreePoolRepository {
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a pool entry for a worktree.
   * @param {object} params
   * @param {string} params.id - Pool worktree ID (e.g., 'pool-abc')
   * @param {string} params.repository - owner/repo
   * @param {string} params.path - Absolute filesystem path
   * @param {number} [params.prNumber] - If provided, insert as 'in_use' for this PR (avoids race with claimAvailable)
   * @param {number} [params.holderPid] - Required with prNumber: the process that holds the in_use row
   */
  async create({ id, repository, path, prNumber, holderPid }) {
    const now = new Date().toISOString();
    if (prNumber != null) {
      assertHolderPid(holderPid, 'create');
      await run(this.db, `INSERT INTO worktree_pool (id, repository, path, status, current_pr_number, last_switched_at, created_at, holder_pid, holder_claimed_at) VALUES (?, ?, ?, 'in_use', ?, ?, ?, ?, ?)`, [id, repository, path, prNumber, now, now, holderPid, now]);
    } else {
      await run(this.db, `INSERT INTO worktree_pool (id, repository, path, status, created_at) VALUES (?, ?, ?, 'available', ?)`, [id, repository, path, now]);
    }
  }

  /**
   * Find an available (evictable) pool worktree for a repository,
   * ordered by LRU (oldest last_switched_at first, NULLs first).
   */
  async findAvailable(repository) {
    return await queryOne(this.db, `
      SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
      FROM worktree_pool
      WHERE repository = ? COLLATE NOCASE AND status = 'available'
      ORDER BY last_switched_at ASC NULLS FIRST
      LIMIT 1
    `, [repository]);
  }

  /**
   * Find a pool worktree currently assigned to a PR.
   */
  async findByPR(prNumber, repository) {
    return await queryOne(this.db, `
      SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
      FROM worktree_pool
      WHERE current_pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);
  }

  /**
   * Count pool worktrees for a repository.
   */
  async countForRepo(repository) {
    const row = await queryOne(this.db, `SELECT COUNT(*) as count FROM worktree_pool WHERE repository = ? COLLATE NOCASE`, [repository]);
    return row ? row.count : 0;
  }

  /**
   * Find worktrees for a repository that are NOT in the pool. Skips detached
   * records (see WorktreeRepository): a review may still be reading the folder.
   * Joins reviews to get the review ID in one query (avoids N+1).
   *
   * @param {string} repository - Repository in "owner/repo" format
   * @returns {Promise<Array<{id: string, path: string, pr_number: number, repository: string, reviewId: number|null}>>}
   */
  async findOrphanWorktrees(repository) {
    return await query(this.db, `
      SELECT w.id, w.path, w.pr_number, w.repository,
             r.id AS reviewId
      FROM worktrees w
      LEFT JOIN worktree_pool wp ON w.id = wp.id
      LEFT JOIN reviews r ON r.pr_number = w.pr_number AND r.repository = w.repository COLLATE NOCASE
      WHERE w.repository = ? COLLATE NOCASE AND wp.id IS NULL AND w.pr_number > 0
    `, [repository]);
  }

  /**
   * Conditionally mark a pool worktree in_use for a PR, completing a claim
   * this process already holds. Clears current_review_id (the caller sets
   * the review owner afterwards).
   *
   * - fromStatus 'switching' (end of a PR switch): requires the row to still be
   *   `switching` and held by holderPid.
   * - fromStatus 'in_use' (end of a refresh): requires the row to still be
   *   `in_use` for this PR and held by holderPid.
   *
   * A false return means the row was freed or taken over while the caller was
   * working on it; nothing is written.
   *
   * @param {string} id - Pool worktree ID
   * @param {number} prNumber - PR number the row is being marked for
   * @param {number} holderPid - Process that must hold the row
   * @param {'switching'|'in_use'} fromStatus - Status the row must still be in
   * @returns {Promise<boolean>} true if the row was updated
   */
  async markInUse(id, prNumber, holderPid, fromStatus) {
    assertHolderPid(holderPid, 'markInUse');
    const now = new Date().toISOString();
    let result;
    if (fromStatus === 'switching') {
      result = await run(this.db, `UPDATE worktree_pool SET status = 'in_use', current_pr_number = ?, last_switched_at = ?, current_review_id = NULL WHERE id = ? AND status = 'switching' AND holder_pid = ?`, [prNumber, now, id, holderPid]);
    } else if (fromStatus === 'in_use') {
      result = await run(this.db, `UPDATE worktree_pool SET status = 'in_use', current_pr_number = ?, last_switched_at = ?, current_review_id = NULL WHERE id = ? AND status = 'in_use' AND current_pr_number = ? AND holder_pid = ?`, [prNumber, now, id, prNumber, holderPid]);
    } else {
      throw new TypeError(`WorktreePoolRepository.markInUse: fromStatus must be 'switching' or 'in_use', got ${fromStatus}`);
    }
    return result.changes > 0;
  }

  /**
   * Atomically take an `available` pool worktree that still carries this PR
   * back into use (the setup route's reclaim fast path). Conditional on the
   * row still being available for the same PR, so a peer that claimed it
   * first is never overwritten.
   *
   * @param {string} id - Pool worktree ID
   * @param {number} prNumber - PR number the row must still carry
   * @param {number} holderPid - Process taking the row
   * @returns {Promise<boolean>} true if the row was reclaimed
   */
  async reclaimAvailableForPR(id, prNumber, holderPid) {
    assertHolderPid(holderPid, 'reclaimAvailableForPR');
    const now = new Date().toISOString();
    const result = await run(this.db, `UPDATE worktree_pool SET status = 'in_use', last_switched_at = ?, current_review_id = NULL, holder_pid = ?, holder_claimed_at = ? WHERE id = ? AND status = 'available' AND current_pr_number = ?`, [now, holderPid, now, id, prNumber]);
    return result.changes > 0;
  }

  /**
   * Mark a pool worktree available (evictable), but only if it is `in_use`
   * and held by holderPid. Clears review ownership and the holder.
   *
   * @param {string} id - Pool worktree ID
   * @param {number} holderPid - Process that must hold the row
   * @returns {Promise<boolean>} true if the row was released
   */
  async markAvailable(id, holderPid) {
    assertHolderPid(holderPid, 'markAvailable');
    const result = await run(this.db, `UPDATE worktree_pool SET status = 'available', current_review_id = NULL, holder_pid = NULL, holder_claimed_at = NULL WHERE id = ? AND status = 'in_use' AND holder_pid = ?`, [id, holderPid]);
    return result.changes > 0;
  }

  /**
   * Roll back a failed PR switch: return a `switching` row held by holderPid
   * to `available`. Clears review ownership and the holder. The row keeps no PR
   * (see claimAvailable).
   *
   * @param {string} id - Pool worktree ID
   * @param {number} holderPid - Process that must hold the row
   * @returns {Promise<boolean>} true if the row was rolled back
   */
  async abandonSwitch(id, holderPid) {
    assertHolderPid(holderPid, 'abandonSwitch');
    const result = await run(this.db, `UPDATE worktree_pool SET status = 'available', current_review_id = NULL, holder_pid = NULL, holder_claimed_at = NULL WHERE id = ? AND status = 'switching' AND holder_pid = ?`, [id, holderPid]);
    return result.changes > 0;
  }

  /**
   * Unconditionally mark a pool worktree available, clearing review ownership
   * and the holder. Only for user-initiated deletes (releaseForDeletion).
   *
   * @param {string} id - Pool worktree ID
   */
  async forceMarkAvailable(id) {
    await run(this.db, `UPDATE worktree_pool SET status = 'available', current_review_id = NULL, holder_pid = NULL, holder_claimed_at = NULL WHERE id = ?`, [id]);
  }

  /**
   * Record a successful fetch: stamp both the success and attempt timestamps
   * and clear the failure streak that drives the backoff.
   */
  async updateLastFetched(id) {
    const now = new Date().toISOString();
    await run(this.db, `UPDATE worktree_pool SET last_fetched_at = ?, last_fetch_attempt_at = ?, fetch_failure_count = 0 WHERE id = ?`, [now, now, id]);
  }

  /**
   * Stamp last_fetch_attempt_at before a fetch starts, so a fetch that is
   * killed (or that dies with the whole process) still backs off on restart.
   */
  async recordFetchAttempt(id) {
    const now = new Date().toISOString();
    await run(this.db, `UPDATE worktree_pool SET last_fetch_attempt_at = ? WHERE id = ?`, [now, id]);
  }

  /**
   * Increment the consecutive failure count for a pool worktree's fetch and
   * re-stamp the attempt time. The backoff is measured from when the failure
   * landed, not when the fetch started — otherwise a fetch that grinds for most
   * of its timeout consumes its own cooldown and retries almost immediately.
   */
  async recordFetchFailure(id) {
    const now = new Date().toISOString();
    await run(this.db, `UPDATE worktree_pool SET fetch_failure_count = fetch_failure_count + 1, last_fetch_attempt_at = ? WHERE id = ?`, [now, id]);
  }

  /**
   * Find idle pool worktrees for a repository (status = 'available').
   */
  async findIdleForRepo(repository) {
    return await query(this.db, `
      SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
      FROM worktree_pool
      WHERE repository = ? COLLATE NOCASE AND status = 'available'
      ORDER BY last_switched_at ASC NULLS FIRST
    `, [repository]);
  }

  /**
   * Find all pool worktrees for a repository.
   */
  async findAllForRepo(repository) {
    return await query(this.db, `
      SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
      FROM worktree_pool
      WHERE repository = ? COLLATE NOCASE
    `, [repository]);
  }

  /**
   * Find all pool worktrees for background fetch (excludes transient statuses).
   * Ordered by last_fetched_at ASC NULLS FIRST (coldest first).
   */
  async findAllForFetch(repository) {
    return await query(this.db, `
      SELECT id, path, last_fetched_at, last_fetch_attempt_at, fetch_failure_count, status
      FROM worktree_pool
      WHERE repository = ? COLLATE NOCASE AND status NOT IN ('switching', 'creating')
      ORDER BY last_fetched_at ASC NULLS FIRST
    `, [repository]);
  }

  /**
   * Check if a worktree ID belongs to the pool.
   */
  async isPoolWorktree(id) {
    const row = await queryOne(this.db, `SELECT id FROM worktree_pool WHERE id = ?`, [id]);
    return !!row;
  }

  /**
   * Check if a folder belongs to the pool. Ignores case, because on a
   * case-insensitive disk two spellings of a path are one folder. A slot still
   * being created has no folder path yet, so it never matches.
   * @param {string} worktreePath - Absolute path to the folder
   * @returns {Promise<boolean>}
   */
  async isPoolPath(worktreePath) {
    const row = await queryOne(this.db, `SELECT id FROM worktree_pool WHERE path = ? COLLATE NOCASE`, [worktreePath]);
    return !!row;
  }

  /**
   * Get a pool entry by worktree ID, returning the full row including status.
   * @param {string} id - Pool worktree ID
   * @returns {Promise<Object|undefined>} Pool entry or undefined if not found
   */
  async getPoolEntry(id) {
    return await queryOne(this.db, `
      SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
      FROM worktree_pool WHERE id = ?
    `, [id]);
  }

  /**
   * Delete a pool entry.
   */
  async delete(id) {
    await run(this.db, `DELETE FROM worktree_pool WHERE id = ?`, [id]);
  }

  /**
   * Find a pool worktree currently assigned to a review.
   * @param {number} reviewId - The review ID
   * @returns {Promise<{id: string}|undefined>} Pool entry with worktree ID, or undefined
   */
  async findByReviewId(reviewId) {
    return await queryOne(this.db, `SELECT id FROM worktree_pool WHERE current_review_id = ? AND status = 'in_use'`, [reviewId]);
  }

  /**
   * Set the current review ID for a pool worktree (persistent ownership).
   * @param {string} id - Pool worktree ID
   * @param {number|null} reviewId - Review ID that owns the worktree
   */
  async setCurrentReviewId(id, reviewId) {
    await run(this.db, `UPDATE worktree_pool SET current_review_id = ? WHERE id = ?`, [reviewId, id]);
  }

  /**
   * Atomically reserve a new pool slot if capacity allows.
   * Uses BEGIN IMMEDIATE to serialize against concurrent callers, preventing
   * two requests from both observing spare capacity and both creating slots.
   *
   * Inserts a placeholder row with status 'creating', held by holderPid.
   * The caller must:
   * - On success: call finalizeReservation() to transition to 'in_use'
   * - On failure: call deleteReservation() to remove the placeholder
   *
   * @param {string} id - Pool worktree ID (e.g., 'pool-abc')
   * @param {string} repository - Repository in "owner/repo" format
   * @param {number} poolSize - Maximum pool slots for this repository
   * @param {number} holderPid - Process reserving the slot
   * @returns {Promise<boolean>} true if the slot was reserved, false if at capacity
   */
  async reserveSlot(id, repository, poolSize, holderPid) {
    assertHolderPid(holderPid, 'reserveSlot');
    const reserveTx = this.db.transaction(() => {
      const row = this.db.prepare(
        `SELECT COUNT(*) as count FROM worktree_pool WHERE repository = ? COLLATE NOCASE`
      ).get(repository);
      const currentCount = row ? row.count : 0;
      if (currentCount >= poolSize) {
        return false;
      }
      const now = new Date().toISOString();
      // Use a unique placeholder path to satisfy the UNIQUE constraint.
      // finalizeReservation will replace it with the real path.
      const placeholderPath = `__creating__${id}`;
      this.db.prepare(
        `INSERT INTO worktree_pool (id, repository, path, status, created_at, holder_pid, holder_claimed_at) VALUES (?, ?, ?, 'creating', ?, ?, ?)`
      ).run(id, repository, placeholderPath, now, holderPid, now);
      return true;
    });
    return reserveTx.immediate();
  }

  /**
   * Finalize a reserved pool slot after successful worktree creation.
   * Updates the placeholder row with the actual path and marks it in_use.
   * Requires the row to still be `creating` and held by holderPid.
   *
   * @param {string} id - Pool worktree ID
   * @param {string} path - Absolute filesystem path to the created worktree
   * @param {number} prNumber - PR number to assign
   * @param {number} holderPid - Process that must hold the reservation
   * @returns {Promise<boolean>} true if the reservation was finalized
   */
  async finalizeReservation(id, path, prNumber, holderPid) {
    assertHolderPid(holderPid, 'finalizeReservation');
    const now = new Date().toISOString();
    const result = await run(this.db, `UPDATE worktree_pool SET path = ?, status = 'in_use', current_pr_number = ?, last_switched_at = ? WHERE id = ? AND status = 'creating' AND holder_pid = ?`, [path, prNumber, now, id, holderPid]);
    return result.changes > 0;
  }

  /**
   * Delete a reserved pool slot placeholder (cleanup on creation failure).
   *
   * @param {string} id - Pool worktree ID to remove
   */
  async deleteReservation(id) {
    await run(this.db, `DELETE FROM worktree_pool WHERE id = ? AND status = 'creating'`, [id]);
  }

  /**
   * Atomically find and claim a pool worktree already assigned to a PR.
   * Uses BEGIN IMMEDIATE to serialize against concurrent callers.
   * The holder moves to holderPid. Same-PR sharing is intentional: a row
   * held by another process for the same PR is still taken, and that
   * process's pid is returned as `previousHolderPid` so the caller can log it.
   * If two slots were created for the PR at once, this takes the one whose
   * worktrees record has the PR, which is the folder lookups by PR return.
   *
   * @param {number} prNumber - PR number to find
   * @param {string} repository - Repository in "owner/repo" format
   * @param {number} holderPid - Process claiming the row
   * @returns {Promise<Object|null>} Claimed pool entry (with `previousHolderPid`,
   *   null unless a different process held it, and `claim` for undoClaim) or null
   *   if not found
   */
  async claimByPR(prNumber, repository, holderPid) {
    assertHolderPid(holderPid, 'claimByPR');
    const claimTx = this.db.transaction(() => {
      const entry = this.db.prepare(`
        SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at,
               holder_pid, holder_claimed_at, current_review_id
        FROM worktree_pool
        WHERE current_pr_number = ? AND repository = ? COLLATE NOCASE
          AND status IN ('in_use', 'available')
        ORDER BY (SELECT w.pr_number = current_pr_number FROM worktrees w WHERE w.id = worktree_pool.id) DESC
      `).get(prNumber, repository);
      if (!entry) return null;
      const now = new Date().toISOString();
      this.db.prepare(
        `UPDATE worktree_pool SET status = 'in_use', current_pr_number = ?, last_switched_at = ?, current_review_id = NULL, holder_pid = ?, holder_claimed_at = ? WHERE id = ?`
      ).run(prNumber, now, holderPid, now, entry.id);
      const { holder_pid: priorHolder, holder_claimed_at: priorClaimedAt, current_review_id: priorReviewId, ...claimed } = entry;
      return {
        ...claimed,
        previousHolderPid: priorHolder != null && priorHolder !== holderPid ? priorHolder : null,
        claim: {
          holderPid,
          claimedAt: now,
          previous: {
            status: entry.status,
            holderPid: priorHolder,
            claimedAt: priorClaimedAt,
            reviewId: priorReviewId,
            lastSwitchedAt: entry.last_switched_at,
          },
        },
      };
    });
    return claimTx.immediate();
  }

  /**
   * Undo a claimByPR whose refresh failed: put the row back as it was before the
   * claim. Does nothing unless the row is still in_use under this exact claim
   * (holder and claim time), so a later claim is never overwritten. A review ID
   * set since the claim is kept.
   *
   * @param {string} id - Pool worktree ID
   * @param {Object} claim - `claim` from the claimByPR result
   * @returns {Promise<boolean>} true if the row was put back
   */
  async undoClaim(id, { holderPid, claimedAt, previous }) {
    const result = await run(this.db, `
      UPDATE worktree_pool
      SET status = ?, holder_pid = ?, holder_claimed_at = ?, last_switched_at = ?,
          current_review_id = COALESCE(current_review_id, ?)
      WHERE id = ? AND status = 'in_use' AND holder_pid = ? AND holder_claimed_at = ?
    `, [previous.status, previous.holderPid, previous.claimedAt, previous.lastSwitchedAt, previous.reviewId, id, holderPid, claimedAt]);
    return result.changes > 0;
  }

  /**
   * Atomically find and claim the LRU available pool worktree for a repository.
   * Uses BEGIN IMMEDIATE to serialize against concurrent callers.
   * Marks the claimed entry as 'switching', held by holderPid, so no other
   * caller can grab it.
   *
   * In the same transaction the folder stops being its old PR's: the pool row
   * loses its PR and the worktrees record is detached (see WorktreeRepository).
   * This must happen here, not when the switch ends (switchPR): the claimant
   * changes the folder's files in between, and if the old PR is opened again
   * then, lookups by PR would hand it this folder.
   *
   * The old PR can have a second pool folder, if two were created for it at once.
   * That folder's record is detached, so it gets the PR here. Otherwise no record
   * would have the PR: claimByPR would still find the second folder, but lookups
   * by PR would not.
   *
   * A switch that fails does not give the folder back to the old PR, because its
   * files may have changed already. The folder is then available with no PR, and
   * any PR, the old one included, can take it with a normal switch.
   *
   * @param {string} repository - Repository in "owner/repo" format
   * @param {number} holderPid - Process claiming the row
   * @returns {Promise<Object|null>} The pool entry as it was before the claim, or
   *   null if none available
   */
  async claimAvailable(repository, holderPid) {
    assertHolderPid(holderPid, 'claimAvailable');
    const claimTx = this.db.transaction(() => {
      const entry = this.db.prepare(`
        SELECT id, repository, path, status, current_pr_number, last_switched_at, last_fetched_at, created_at
        FROM worktree_pool
        WHERE repository = ? COLLATE NOCASE AND status = 'available'
        ORDER BY last_switched_at ASC NULLS FIRST
        LIMIT 1
      `).get(repository);
      if (entry) {
        const now = new Date().toISOString();
        this.db.prepare(
          `UPDATE worktree_pool SET status = 'switching', current_pr_number = NULL, holder_pid = ?, holder_claimed_at = ? WHERE id = ?`
        ).run(holderPid, now, entry.id);
        this.db.prepare(
          `UPDATE worktrees SET pr_number = ${NEXT_DETACHED_PR_NUMBER} WHERE id = ?`
        ).run(entry.id);
        if (entry.current_pr_number != null) {
          this.db.prepare(`
            UPDATE worktrees SET pr_number = @prNumber
            WHERE id = (
              SELECT id FROM worktree_pool
              WHERE current_pr_number = @prNumber AND repository = @repository COLLATE NOCASE
                AND status IN ('in_use', 'available')
              ORDER BY status = 'in_use' DESC
              LIMIT 1
            ) AND NOT EXISTS (
              SELECT 1 FROM worktrees WHERE pr_number = @prNumber AND repository = @repository COLLATE NOCASE
            )
          `).run({ prNumber: entry.current_pr_number, repository });
        }
      }
      return entry || null;
    });
    return claimTx.immediate();
  }

  /**
   * Reset stale pool entries on startup while preserving valid ownership.
   * Runs in one IMMEDIATE transaction.
   *
   * Rows held by a live process (`isHolderDead(row)` false) are skipped: not
   * written and not returned — another pair-review process sharing this
   * database is preparing or using them. For rows whose holder is dead:
   * - `creating` placeholders are deleted (no worktree on disk to recover);
   * - `in_use` rows whose review still exists are taken over (holder =
   *   selfPid) and returned for in-memory rehydration;
   * - everything else (`switching`, `in_use` with no or a deleted review) is
   *   reset to `available` with review ownership and holder cleared.
   *
   * @param {number} selfPid - The starting process, which takes over preserved rows
   * @param {(row: {id: string, status: string, current_review_id: number|null,
   *   holder_pid: number|null, holder_claimed_at: string|null}) => boolean} isHolderDead
   *   Synchronous predicate deciding whether a row's holder is gone
   * @returns {Promise<Array<{id: string, current_review_id: number}>>} Preserved entries for in-memory rehydration
   */
  async resetStaleAndPreserve(selfPid, isHolderDead) {
    assertHolderPid(selfPid, 'resetStaleAndPreserve');
    if (typeof isHolderDead !== 'function') {
      throw new TypeError('WorktreePoolRepository.resetStaleAndPreserve: isHolderDead must be a function');
    }
    const resetTx = this.db.transaction(() => {
      const rows = this.db.prepare(`
        SELECT wp.id, wp.status, wp.current_review_id, wp.holder_pid, wp.holder_claimed_at,
               (r.id IS NOT NULL) AS review_exists
        FROM worktree_pool wp
        LEFT JOIN reviews r ON r.id = wp.current_review_id
        WHERE wp.status != 'available'
        ORDER BY wp.id
      `).all();
      const deleteCreating = this.db.prepare(`DELETE FROM worktree_pool WHERE id = ? AND status = 'creating'`);
      const takeOver = this.db.prepare(`UPDATE worktree_pool SET holder_pid = ?, holder_claimed_at = ? WHERE id = ?`);
      const reset = this.db.prepare(`UPDATE worktree_pool SET status = 'available', current_review_id = NULL, holder_pid = NULL, holder_claimed_at = NULL WHERE id = ?`);
      const now = new Date().toISOString();
      const preserved = [];
      for (const { review_exists: reviewExists, ...row } of rows) {
        if (!isHolderDead(row)) continue;
        if (row.status === 'creating') {
          deleteCreating.run(row.id);
        } else if (row.status === 'in_use' && reviewExists) {
          takeOver.run(selfPid, now, row.id);
          preserved.push({ id: row.id, current_review_id: row.current_review_id });
        } else {
          reset.run(row.id);
        }
      }
      return preserved;
    });
    return resetTx.immediate();
  }
}

/**
 * RepoSettingsRepository class for managing per-repository AI settings
 */
/**
 * Repository for global (non-repo) in-app setting overrides.
 *
 * Backs the /settings page. Values are JSON-encoded per row so booleans,
 * integers, and strings round-trip with their original type. Methods are
 * synchronous (better-sqlite3) because the GlobalSettingsService resolves
 * effective config synchronously at startup and per request.
 */
class GlobalSettingsRepository {
  /**
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Get all overrides as a plain map of key -> parsed value. Rows whose value
   * is not valid JSON are skipped (defensive against manual DB edits).
   * @returns {Object}
   */
  getAll() {
    const rows = this.db.prepare('SELECT key, value FROM global_settings').all();
    const out = {};
    for (const row of rows) {
      try {
        out[row.key] = JSON.parse(row.value);
      } catch {
        // Skip malformed row rather than throw — resolution must not break.
      }
    }
    return out;
  }

  /**
   * Get a single override's parsed value, or undefined if unset/malformed.
   * @param {string} key
   * @returns {*}
   */
  get(key) {
    const row = this.db.prepare('SELECT value FROM global_settings WHERE key = ?').get(key);
    if (!row) return undefined;
    try {
      return JSON.parse(row.value);
    } catch {
      return undefined;
    }
  }

  /**
   * Upsert an override. Value is JSON-encoded.
   * @param {string} key
   * @param {*} value
   */
  set(key, value) {
    const now = new Date().toISOString();
    this.db.prepare(`
      INSERT INTO global_settings (key, value, created_at, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at
    `).run(key, JSON.stringify(value), now, now);
  }

  /**
   * Delete a single override (no-op if absent).
   * @param {string} key
   */
  delete(key) {
    this.db.prepare('DELETE FROM global_settings WHERE key = ?').run(key);
  }

  /** Delete all overrides. */
  deleteAll() {
    this.db.prepare('DELETE FROM global_settings').run();
  }
}

class RepoSettingsRepository {
  /**
   * Create a new RepoSettingsRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Get settings for a repository
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<Object|null>} Settings object or null if not found
   */
  async getRepoSettings(repository) {
    const row = await queryOne(this.db, `
      SELECT id, repository, default_instructions, default_provider, default_model, default_council_id, default_tab, default_chat_instructions, local_path, auto_branch_review, pool_size, pool_fetch_interval_minutes, load_skills, created_at, updated_at
      FROM repo_settings
      WHERE repository = ?
    `, [repository]);

    return row || null;
  }

  /**
   * Get the known local path for a repository
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<string|null>} Local path or null if not set
   */
  async getLocalPath(repository) {
    const row = await queryOne(this.db, `
      SELECT local_path FROM repo_settings WHERE repository = ?
    `, [repository]);

    return row ? row.local_path : null;
  }

  /**
   * Set or update the known local path for a repository
   * Creates a new repo_settings record if one doesn't exist
   * @param {string} repository - Repository in owner/repo format
   * @param {string|null} localPath - The git root directory path (or null to clear)
   * @returns {Promise<void>}
   */
  async setLocalPath(repository, localPath) {
    const now = new Date().toISOString();

    // Check if settings already exist
    const existing = await this.getRepoSettings(repository);

    if (existing) {
      // Update existing settings
      await run(this.db, `
        UPDATE repo_settings
        SET local_path = ?, updated_at = ?
        WHERE repository = ?
      `, [localPath, now, repository]);
    } else {
      // Insert new settings with just local_path
      await run(this.db, `
        INSERT INTO repo_settings (repository, local_path, created_at, updated_at)
        VALUES (?, ?, ?, ?)
      `, [repository, localPath, now, now]);
    }
  }

  /**
   * Save settings for a repository (upsert)
   * @param {string} repository - Repository in owner/repo format
   * @param {Object} settings - Settings object { default_instructions?, default_provider?, default_model?, local_path? }
   * @returns {Promise<Object>} Saved settings object
   */
  async saveRepoSettings(repository, settings) {
    const { default_instructions, default_provider, default_model, default_council_id, default_tab, default_chat_instructions, local_path, pool_size, pool_fetch_interval_minutes, load_skills } = settings;
    const now = new Date().toISOString();

    // Check if settings already exist
    const existing = await this.getRepoSettings(repository);

    if (existing) {
      // Update existing settings
      await run(this.db, `
        UPDATE repo_settings
        SET default_instructions = ?,
            default_provider = ?,
            default_model = ?,
            default_council_id = ?,
            default_tab = ?,
            default_chat_instructions = ?,
            local_path = ?,
            pool_size = ?,
            pool_fetch_interval_minutes = ?,
            load_skills = ?,
            updated_at = ?
        WHERE repository = ?
      `, [
        default_instructions !== undefined ? default_instructions : existing.default_instructions,
        default_provider !== undefined ? default_provider : existing.default_provider,
        default_model !== undefined ? default_model : existing.default_model,
        default_council_id !== undefined ? default_council_id : existing.default_council_id,
        default_tab !== undefined ? default_tab : existing.default_tab,
        default_chat_instructions !== undefined ? default_chat_instructions : existing.default_chat_instructions,
        local_path !== undefined ? local_path : existing.local_path,
        pool_size !== undefined ? pool_size : existing.pool_size,
        pool_fetch_interval_minutes !== undefined ? pool_fetch_interval_minutes : existing.pool_fetch_interval_minutes,
        load_skills !== undefined ? load_skills : existing.load_skills,
        now,
        repository
      ]);

      return {
        ...existing,
        default_instructions: default_instructions !== undefined ? default_instructions : existing.default_instructions,
        default_provider: default_provider !== undefined ? default_provider : existing.default_provider,
        default_model: default_model !== undefined ? default_model : existing.default_model,
        default_council_id: default_council_id !== undefined ? default_council_id : existing.default_council_id,
        default_tab: default_tab !== undefined ? default_tab : existing.default_tab,
        default_chat_instructions: default_chat_instructions !== undefined ? default_chat_instructions : existing.default_chat_instructions,
        local_path: local_path !== undefined ? local_path : existing.local_path,
        pool_size: pool_size !== undefined ? pool_size : existing.pool_size,
        pool_fetch_interval_minutes: pool_fetch_interval_minutes !== undefined ? pool_fetch_interval_minutes : existing.pool_fetch_interval_minutes,
        load_skills: load_skills !== undefined ? load_skills : existing.load_skills,
        updated_at: now
      };
    } else {
      // Insert new settings
      const result = await run(this.db, `
        INSERT INTO repo_settings (repository, default_instructions, default_provider, default_model, default_council_id, default_tab, default_chat_instructions, local_path, pool_size, pool_fetch_interval_minutes, load_skills, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [repository, default_instructions || null, default_provider || null, default_model || null, default_council_id || null, default_tab || null, default_chat_instructions || null, local_path || null, pool_size ?? null, pool_fetch_interval_minutes ?? null, load_skills ?? null, now, now]);

      return {
        id: result.lastID,
        repository,
        default_instructions: default_instructions || null,
        default_provider: default_provider || null,
        default_model: default_model || null,
        default_council_id: default_council_id || null,
        default_tab: default_tab || null,
        default_chat_instructions: default_chat_instructions || null,
        local_path: local_path || null,
        pool_size: pool_size ?? null,
        pool_fetch_interval_minutes: pool_fetch_interval_minutes ?? null,
        load_skills: load_skills ?? null,
        created_at: now,
        updated_at: now
      };
    }
  }

  /**
   * Atomically attempt to claim the background fetch lease for a repository.
   * Uses SQLite UPSERT with a conditional WHERE clause to avoid TOCTOU races
   * between instances sharing the same database. Creates a repo_settings row
   * if one doesn't exist yet (config-only repos).
   *
   * The claim stamps `pool_fetch_owner` with the caller's instance id. Refresh
   * and release are gated on that token, so an instance whose lease already
   * expired and was taken over cannot extend or clear the new holder's lease.
   *
   * @param {string} repository - Repository in owner/repo format
   * @param {string} ownerId - Opaque id identifying the claiming instance
   * @param {number} [staleGuardMs=600000] - Consider a fetch stale after this many ms (default 10 min)
   * @returns {Promise<boolean>} true if the lease was successfully claimed
   */
  async tryClaimFetch(repository, ownerId, staleGuardMs = 600000) {
    const now = new Date().toISOString();
    const staleThreshold = new Date(Date.now() - staleGuardMs).toISOString();
    const result = await run(this.db,
      `INSERT INTO repo_settings (repository, pool_fetch_started_at, pool_fetch_owner, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(repository) DO UPDATE SET pool_fetch_started_at = excluded.pool_fetch_started_at,
         pool_fetch_owner = excluded.pool_fetch_owner,
         pool_fetch_finished_at = NULL
       WHERE pool_fetch_started_at IS NULL
         OR pool_fetch_finished_at >= pool_fetch_started_at
         OR pool_fetch_started_at < ?`,
      [repository, now, ownerId ?? null, now, now, staleThreshold]
    );
    return result.changes > 0;
  }

  /**
   * Extend the fetch lease for a repository (heartbeat).
   *
   * A single healthy fetch on a large monorepo can outlive the 10-minute stale
   * guard, so the holder re-stamps `pool_fetch_started_at` periodically while
   * its fetches run; without that, another instance would deem the lease stale
   * mid-fetch and start a concurrent fetch into the same object store.
   * The update is a no-op unless `ownerId` still matches the recorded owner, so
   * a heartbeat from an instance that already lost the lease cannot revive it.
   *
   * @param {string} repository - Repository in owner/repo format
   * @param {string} ownerId - Instance id that claimed the lease
   */
  async refreshFetchLease(repository, ownerId) {
    const now = new Date().toISOString();
    await run(this.db, `UPDATE repo_settings SET pool_fetch_started_at = ? WHERE repository = ? AND pool_fetch_owner = ?`, [now, repository, ownerId ?? null]);
  }

  /**
   * Mark a repo-level background fetch as finished.
   * Only the instance that still owns the lease may release it — a late release
   * from a previous holder must not clear a lease someone else has claimed.
   * @param {string} repository - Repository in owner/repo format
   * @param {string} ownerId - Instance id that claimed the lease
   */
  async markFetchFinished(repository, ownerId) {
    const now = new Date().toISOString();
    await run(this.db, `UPDATE repo_settings SET pool_fetch_finished_at = ? WHERE repository = ? AND pool_fetch_owner = ?`, [now, repository, ownerId ?? null]);
  }

  /**
   * List repositories with pool settings stored in the database.
   * Includes rows with a fetch interval only so callers can resolve complete
   * pool configuration with file fallback through resolvePoolConfig().
   * @returns {Promise<Array<{repository: string, pool_size: number|null, pool_fetch_interval_minutes: number|null}>>}
   */
  async findPoolConfiguredRepoSettings() {
    return await query(this.db, `
      SELECT repository, pool_size, pool_fetch_interval_minutes
      FROM repo_settings
      WHERE pool_size IS NOT NULL OR pool_fetch_interval_minutes IS NOT NULL
    `);
  }

  /**
   * Delete settings for a repository
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<boolean>} True if settings were deleted
   */
  async deleteRepoSettings(repository) {
    const result = await run(this.db, `
      DELETE FROM repo_settings WHERE repository = ?
    `, [repository]);

    return result.changes > 0;
  }
}

/**
 * CommentRepository class for managing comment database records
 */
// Shared joins for list/single/restore responses. Publication is independent
// of lifecycle: dismissed comments retain their posting history.
const PUBLICATION_JOIN = `LEFT JOIN comment_postings lp ON lp.id =
  (SELECT MAX(id) FROM comment_postings WHERE comment_id = c.id)
  LEFT JOIN github_reviews lgr ON lgr.id = lp.github_review_row_id`;
const PUBLICATION_COLUMNS = `lp.id AS posting_id, lp.posted_at AS publication_posted_at,
  lp.github_review_row_id, lp.github_comment_url, lgr.github_url AS review_url,
  lgr.state AS publication_review_state, lp.comment_body IS NOT c.body AS publication_changed,
  (SELECT COUNT(*) FROM comment_postings WHERE comment_id = c.id) AS posting_count`;

function shapePublication(row) {
  if (!row) return row;
  const { posting_id, publication_posted_at, github_review_row_id,
    github_comment_url, review_url, publication_review_state, publication_changed, posting_count, ...comment } = row;
  return { ...comment, publication: posting_id == null ? null : {
    state: publication_review_state === 'pending' ? 'draft' : 'posted',
    posted_at: publication_posted_at, review_url, comment_url: github_comment_url,
    github_review_row_id, posting_count, changed: Boolean(publication_changed)
  } };
}

/**
 * A comment row (user comment or AI suggestion) with its `file` under the
 * repository-relative path the diff, the pane and GitHub use.
 *
 * The comment route and auto-context normalize a path when a comment is
 * created, but no migration rewrites the rows stored before (#647): a user
 * comment an agent posted as `./src/a.js`, and every AI suggestion, which
 * keeps the path the model wrote. Read raw, such a row names no file of the
 * diff pane and is submitted file-level under a path GitHub does not know.
 * So every read of comment rows that leaves the database layer goes through
 * this: the CommentRepository reads and the raw `SELECT ... FROM comments`
 * sites that feed the browser, the submit paths (web and headless), MCP, the
 * CLI JSON, chat context and the share payload. The stored column is not
 * rewritten; a query BY file compares normalized paths (see
 * getFinalSuggestionsByRunId), never the column against the argument.
 *
 * The path loses only a leading `./` or `/` and doubled slashes
 * (normalizeRepoPath): never whitespace, which is part of a file name
 * (`sp.js ` and `sp.js` are two files; fix round 2, M1).
 *
 * Returns the row itself when its path is already canonical, a shallow copy
 * otherwise (the input is never changed). A row without a string path, or
 * whose path is nothing once normalized (`./`), is returned unchanged.
 *
 * @param {Object|null|undefined} row
 * @returns {Object|null|undefined}
 */
function canonicalCommentRow(row) {
  if (!row || typeof row.file !== 'string') return row;
  const file = normalizeRepoPath(row.file);
  return file && file !== row.file ? { ...row, file } : row;
}

class CommentRepository {
  // Mirrored by isPendingComment in posted-comment.js; pinned by parity tests.
  static pendingCommentSql(alias = 'c') {
    return `${alias}.status = 'active' AND NOT EXISTS (SELECT 1 FROM comment_postings p WHERE p.comment_id = ${alias}.id)`;
  }
  /**
   * Create a new CommentRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a line-level user comment
   * @param {Object} commentData - Comment data
   * @param {number} commentData.review_id - Review ID (from reviews table)
   * @param {string} commentData.file - File path
   * @param {number} commentData.line_start - Starting line number
   * @param {number} [commentData.line_end] - Ending line number (defaults to line_start)
   * @param {string} commentData.body - Comment body text
   * @param {number} [commentData.diff_position] - Diff position for GitHub API
   * @param {string} [commentData.side='RIGHT'] - Side of diff (LEFT or RIGHT)
   * @param {string} [commentData.commit_sha] - Commit SHA
   * @param {string} [commentData.type='comment'] - Comment type
   * @param {string} [commentData.title] - Comment title
   * @param {number} [commentData.parent_id] - Parent AI suggestion ID if adopted
   * @param {string} [commentData.author='Current User'] - Comment author
   * @param {string} [commentData.file_blob] - Blob id of the file version the lines count in
   * @returns {Promise<number>} Created comment ID
   */
  async createLineComment({
    review_id,
    file,
    line_start,
    line_end,
    body,
    diff_position = null,
    side = 'RIGHT',
    commit_sha = null,
    type = 'comment',
    title = null,
    parent_id = null,
    author = 'Current User',
    file_blob = null
  }) {
    // Validate required fields
    if (!review_id || !file || !line_start || !body) {
      throw new Error('Missing required fields: review_id, file, line_start, body');
    }

    // Validate side
    const validSide = side === 'LEFT' ? 'LEFT' : 'RIGHT';

    const result = await run(this.db, `
      INSERT INTO comments (
        review_id, source, author, file, line_start, line_end, diff_position, side, commit_sha,
        type, title, body, status, parent_id, file_blob
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      review_id,
      'user',
      author,
      file,
      line_start,
      line_end || line_start,
      diff_position,
      validSide,
      commit_sha,
      type,
      title,
      body.trim(),
      'active',
      parent_id,
      file_blob
    ]);

    return result.lastID;
  }

  /**
   * Create a file-level user comment
   * @param {Object} commentData - Comment data
   * @param {number} commentData.review_id - Review ID (from reviews table)
   * @param {string} commentData.file - File path
   * @param {string} commentData.body - Comment body text
   * @param {string} [commentData.commit_sha] - Commit SHA
   * @param {string} [commentData.type='comment'] - Comment type
   * @param {string} [commentData.title] - Comment title
   * @param {number} [commentData.parent_id] - Parent AI suggestion ID if adopted
   * @param {string} [commentData.author='Current User'] - Comment author
   * @returns {Promise<number>} Created comment ID
   */
  async createFileComment({
    review_id,
    file,
    body,
    commit_sha = null,
    type = 'comment',
    title = null,
    parent_id = null,
    author = 'Current User'
  }) {
    // Validate required fields
    if (!review_id || !file || !body) {
      throw new Error('Missing required fields: review_id, file, body');
    }

    const result = await run(this.db, `
      INSERT INTO comments (
        review_id, source, author, file, line_start, line_end, diff_position, side, commit_sha,
        type, title, body, status, parent_id, is_file_level
      ) VALUES (?, ?, ?, ?, NULL, NULL, NULL, NULL, ?, ?, ?, ?, ?, ?, 1)
    `, [
      review_id,
      'user',
      author,
      file,
      commit_sha,
      type,
      title,
      body.trim(),
      'active',
      parent_id
    ]);

    return result.lastID;
  }

  /**
   * Adopt an AI suggestion as a user comment (with optional edits)
   * Creates a new user comment linked to the AI suggestion via parent_id
   * @param {number} suggestionId - AI suggestion comment ID
   * @param {string} editedBody - The adopted/edited comment body
   * @returns {Promise<number>} Created user comment ID
   */
  async adoptSuggestion(suggestionId, editedBody) {
    // Validate inputs
    if (!suggestionId || !editedBody || !editedBody.trim()) {
      throw new Error('Missing required fields: suggestionId, editedBody');
    }

    // Get the AI suggestion
    const suggestion = await queryOne(this.db, `
      SELECT * FROM comments WHERE id = ? AND source = 'ai'
    `, [suggestionId]);

    if (!suggestion) {
      throw new Error('AI suggestion not found');
    }

    if (suggestion.status !== 'active') {
      throw new Error('This suggestion has already been processed');
    }


    // Create user comment preserving metadata from the suggestion, under
    // the repository-relative path (a suggestion keeps the model's `./src/a.js`).
    const result = await run(this.db, `
      INSERT INTO comments (
        review_id, source, author, file, line_start, line_end,
        diff_position, side, commit_sha,
        type, title, body, status, parent_id, is_file_level, file_blob
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      suggestion.review_id,
      'user',
      'Current User',
      canonicalCommentRow(suggestion).file,
      suggestion.line_start,
      suggestion.line_end,
      suggestion.diff_position,
      suggestion.side || 'RIGHT',
      suggestion.commit_sha,
      'comment',
      suggestion.title,
      editedBody.trim(),
      'active',
      suggestionId,
      suggestion.is_file_level || 0,
      suggestion.file_blob
    ]);

    return result.lastID;
  }

  /**
   * Update AI suggestion status and link to adopted comment
   *
   * status_reason invariant: a reason only ever lives on a 'dismissed'
   * suggestion. Restoring to 'active' and adopting both clear it.
   * @param {number} suggestionId - AI suggestion comment ID
   * @param {string} status - New status ('adopted', 'dismissed', 'active')
   * @param {number} [adoptedAsId] - ID of the user comment if adopted
   * @param {string|null} [reason] - Dismissal reason (only meaningful for 'dismissed'); trimmed empty → null
   * @returns {Promise<boolean>} True if updated successfully
   */
  async updateSuggestionStatus(suggestionId, status, adoptedAsId = null, reason = null) {
    const validStatuses = ['adopted', 'dismissed', 'active'];
    if (!validStatuses.includes(status)) {
      throw new Error('Invalid status. Must be "adopted", "dismissed", or "active"');
    }

    // When restoring to active, clear adopted_as_id and status_reason
    if (status === 'active') {
      const result = await run(this.db, `
        UPDATE comments
        SET status = ?, adopted_as_id = NULL, status_reason = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `, [status, suggestionId]);
      return result.changes > 0;
    }

    // Adopting clears any prior dismissal reason (invariant: reason only on 'dismissed').
    if (status === 'adopted') {
      const result = await run(this.db, `
        UPDATE comments
        SET status = ?, adopted_as_id = ?, status_reason = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id = ?
      `, [status, adoptedAsId, suggestionId]);
      return result.changes > 0;
    }

    // Dismissing: persist the (already trimmed/normalized) reason, or null.
    const normalizedReason = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
    const result = await run(this.db, `
      UPDATE comments
      SET status = ?, adopted_as_id = ?, status_reason = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [status, adoptedAsId, normalizedReason, suggestionId]);

    return result.changes > 0;
  }

  /**
   * Get a single comment by ID
   * @param {number} id - Comment ID
   * @param {string} [source] - Optional filter by source ('user' or 'ai')
   * @returns {Promise<Object|null>} Comment record or null if not found
   */
  async getComment(id, source = null) {
    let sql = `SELECT c.*, ${PUBLICATION_COLUMNS} FROM comments c ${PUBLICATION_JOIN} WHERE c.id = ?`;
    const params = [id];

    if (source) {
      sql += ' AND source = ?';
      params.push(source);
    }

    return canonicalCommentRow(shapePublication(await queryOne(this.db, sql, params)));
  }

  /**
   * Update a user comment's body
   * @param {number} id - Comment ID
   * @param {string} body - New comment body
   * @returns {Promise<boolean>} True if updated successfully
   */
  async updateComment(id, body) {
    if (!body || !body.trim()) {
      throw new Error('Comment body cannot be empty');
    }

    // Verify it's a user comment
    const comment = await this.getComment(id, 'user');
    if (!comment) {
      throw new Error('User comment not found');
    }

    const result = await run(this.db, `
      UPDATE comments
      SET body = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [body.trim(), id]);

    return result.changes > 0;
  }

  /**
   * Soft delete a user comment (set status to inactive)
   * If the comment was adopted from an AI suggestion (has parent_id),
   * the parent AI suggestion is automatically transitioned to 'dismissed' state.
   * @param {number} id - Comment ID
   * @returns {Promise<{deleted: boolean, dismissedSuggestionId: number|null}>} Result with deleted status and dismissed suggestion ID if applicable
   */
  async deleteComment(id) {
    // Verify it's a user comment
    const comment = await this.getComment(id, 'user');
    if (!comment) {
      throw new Error('User comment not found');
    }

    // Soft delete the user comment
    const result = await run(this.db, `
      UPDATE comments
      SET status = 'inactive', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [id]);

    let dismissedSuggestionId = null;

    // If this comment was adopted from an AI suggestion, dismiss the parent suggestion
    if (comment.parent_id) {
      await this.updateSuggestionStatus(comment.parent_id, 'dismissed', null, 'Adopted comment was deleted');
      dismissedSuggestionId = comment.parent_id;
    }

    return { deleted: result.changes > 0, dismissedSuggestionId };
  }

  /**
   * Bulk dismiss only user comments not yet posted for a review
   * Also dismisses any AI suggestions that were parents of the deleted comments.
   * @param {number} reviewId - Review ID (from reviews table)
   * @returns {Promise<{deletedCount: number, dismissedSuggestionIds: number[]}>} Number of comments deleted and list of dismissed suggestion IDs
   */
  async bulkDeleteComments(reviewId) {
    // Implementation note: We use a two-query approach (SELECT then UPDATE) because:
    // 1. SQLite's RETURNING clause was added in v3.35 (2021) and may not be available
    //    on all systems, especially older deployments
    // 2. We need to return the dismissed suggestion IDs to the frontend so it can
    //    update the UI (collapse suggestions, update AI panel status)
    // 3. A single UPDATE with subquery would dismiss the suggestions but not return
    //    the IDs to the caller
    // The caller is responsible for wrapping this in a transaction if atomicity
    // with other operations is required.

    // First, find all user comments with parent_id (adopted from AI suggestions)
    const adoptedComments = await query(this.db, `
      SELECT parent_id FROM comments c
      WHERE review_id = ? AND source = 'user' AND parent_id IS NOT NULL
        AND ${CommentRepository.pendingCommentSql()}
    `, [reviewId]);

    // Soft delete all user comments
    const result = await run(this.db, `
      UPDATE comments AS c
      SET status = 'inactive', updated_at = CURRENT_TIMESTAMP
      WHERE review_id = ? AND source = 'user' AND ${CommentRepository.pendingCommentSql()}
    `, [reviewId]);

    // Dismiss all parent AI suggestions with a single UPDATE statement
    // Note: parent_id is already guaranteed non-null by the SQL query above
    // Use a Set to deduplicate IDs in case multiple user comments share the same parent
    const dismissedSuggestionIds = Array.from(
      new Set(adoptedComments.map(c => c.parent_id))
    );

    if (dismissedSuggestionIds.length > 0) {
      const placeholders = dismissedSuggestionIds.map(() => '?').join(',');
      await run(this.db, `
        UPDATE comments
        SET status = 'dismissed', status_reason = 'Adopted comment was deleted',
            adopted_as_id = NULL, updated_at = CURRENT_TIMESTAMP
        WHERE id IN (${placeholders})
      `, dismissedSuggestionIds);
    }

    return { deletedCount: result.changes, dismissedSuggestionIds };
  }

  /**
   * Get all user comments for a review
   * @param {number} reviewId - Review ID (from reviews table)
   * @param {Object} [options] - Query options
   * @param {boolean} [options.includeDismissed=false] - Include dismissed (inactive) comments
   * @returns {Promise<Array<Object>>} Array of comment records
   */
  async getUserComments(reviewId, options = {}) {
    const { includeDismissed = false } = options;
    const statusFilter = includeDismissed ? "c.status IN ('active', 'inactive')" : "c.status = 'active'";
    const rows = await query(this.db, `
      SELECT c.*, ${PUBLICATION_COLUMNS}
      FROM comments c ${PUBLICATION_JOIN}
      WHERE c.review_id = ? AND c.source = 'user' AND ${statusFilter}
      ORDER BY c.file, c.line_start, c.created_at
    `, [reviewId]);
    return rows.map(row => canonicalCommentRow(shapePublication(row)));
  }

  /**
   * Get the consolidated final AI suggestions for a single analysis run.
   *
   * This returns the run-scoped, orchestrated (consolidated) layer: the final
   * suggestions the app shows by default for a run — `source='ai'`,
   * `ai_level IS NULL` (not per-level), non-raw, and (by default) not dismissed.
   * It is the shared retrieval used by both the MCP `get_ai_suggestions` tool
   * and the CLI JSON output for agents.
   *
   * INTENTIONALLY DISTINCT from the review-scoped submit query in
   * `performHeadlessReview` (src/main.js ~1195-1207), which must NOT be migrated
   * to this method. That query has different semantics on purpose:
   *   - review-scoped (latest-review-wide), not single-run-scoped;
   *   - `status = 'active'` only (no adopted);
   *   - thin columns tailored for GitHub submission.
   * Keep the two queries separate.
   *
   * @param {string} runId - Analysis run ID (`ai_run_id`)
   * @param {Object} [options] - Query options
   * @param {string[]} [options.statuses=['active','adopted']] - Statuses to include
   * @param {string|null} [options.file=null] - Restrict to a single file path
   * @returns {Promise<Array<Object>>} Consolidated final suggestion rows
   */
  async getFinalSuggestionsByRunId(runId, { statuses = ['active', 'adopted'], file = null } = {}) {
    const params = [runId];
    const conditions = [
      'ai_run_id = ?',
      "source = 'ai'",
      'ai_level IS NULL',
      '(is_raw = 0 OR is_raw IS NULL)'
    ];

    const placeholders = statuses.map(() => '?').join(', ');
    conditions.push(`status IN (${placeholders})`);
    params.push(...statuses);

    const rows = (await query(this.db, `
      SELECT
        id, ai_run_id, ai_level, ai_confidence,
        file, line_start, line_end, type, title, body,
        reasoning, status, status_reason, is_file_level, severity, created_at
      FROM comments
      WHERE ${conditions.join('\n          AND ')}
      ORDER BY file, line_start
    `, params)).map(canonicalCommentRow);

    // By file: compared normalized on both sides, so a row stored as
    // `./src/a.js` is found by `src/a.js` and the other way round (#647).
    if (!file) return rows;
    const wanted = normalizeRepoPath(file);
    return rows.filter(row => row.file === wanted);
  }

  /**
   * Restore a soft-deleted user comment. Postings survive dismissal, so
   * restoring a posted comment does not queue it for another submission.
   * @param {number} id - Comment ID
   * @returns {Promise<boolean>} True if restored successfully
   */
  async restoreComment(id) {
    // Verify it's a user comment with inactive status
    const comment = await queryOne(this.db, `
      SELECT id, status FROM comments WHERE id = ? AND source = 'user'
    `, [id]);

    if (!comment) {
      throw new Error('User comment not found');
    }

    if (comment.status !== 'inactive') {
      throw new Error('Comment is not dismissed');
    }

    const result = await run(this.db, `
      UPDATE comments
      SET status = 'active', updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * Bulk insert AI suggestions into the comments table
   * @param {number} reviewId - Review ID (from reviews table)
   * @param {string} runId - Analysis run ID
   * @param {Array<Object>} suggestions - Normalized suggestion array (with is_file_level already set)
   */
  async bulkInsertAISuggestions(reviewId, runId, suggestions, level = null) {
    // Normalize: convert single 'line' field to 'line_start'/'line_end'
    // Work with shallow copies to avoid mutating the caller's array
    const normalized = suggestions.map(s => ({ ...s }));
    for (const s of normalized) {
      if (s.line !== undefined && s.line_start === undefined) {
        s.line_start = s.line;
        s.line_end = s.line_end ?? s.line_start;
        delete s.line;
      }
    }

    for (const suggestion of normalized) {
      const body = suggestion.description;
      const suggestionText = suggestion.suggestion || null;

      // File-level suggestions have is_file_level=true or have null line_start
      const isFileLevel = suggestion.is_file_level === true || suggestion.line_start === null ? 1 : 0;
      // Map old_or_new to database side column: OLD -> LEFT, NEW -> RIGHT
      // File-level suggestions (null old_or_new) default to RIGHT
      const side = suggestion.old_or_new === 'OLD' ? 'LEFT' : 'RIGHT';

      await run(this.db, `
        INSERT INTO comments (
          review_id, source, author, ai_run_id, ai_level, ai_confidence,
          file, line_start, line_end, side, type, title, body, suggestion_text, reasoning, status, is_file_level, severity
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `, [
        reviewId,
        'ai',
        'AI Assistant',
        runId,
        level,
        suggestion.confidence ?? null,
        suggestion.file,
        suggestion.line_start ?? null,
        suggestion.line_end ?? null,
        side,
        suggestion.type,
        suggestion.title,
        body,
        suggestionText,
        suggestion.reasoning ? JSON.stringify(suggestion.reasoning) : null,
        'active',
        isFileLevel,
        suggestion.severity ?? null
      ]);
    }
  }
}

/**
 * ExternalCommentRepository class for managing external review comments
 *
 * External comments are a read-only mirror of review comments from external
 * systems (GitHub, GitLab, etc.). The repository is the ONLY layer that talks
 * to the external_comments table — routes and sync logic go through it.
 *
 * Upsert is keyed on UNIQUE(review_id, source, external_id). Parent resolution
 * is a separate second pass because external APIs return rows in arrival order,
 * not parent-before-child.
 */
class ExternalCommentRepository {
  /**
   * Create a new ExternalCommentRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Insert or update a single external comment row.
   *
   * Keyed on (review_id, source, external_id). On conflict, updates all
   * columns except `id` and `parent_id` (parent_id is set later by
   * `resolveParents`). `synced_at` is set automatically to the current
   * ISO timestamp.
   *
   * @param {number} reviewId - Local review id (FK → reviews.id)
   * @param {string} source - Source system identifier (e.g. 'github')
   * @param {Object} mappedRow - Mapped comment row (output of an adapter)
   * @param {string} mappedRow.external_id - Source-system comment id
   * @param {string} [mappedRow.in_reply_to_id] - Source-system parent comment id
   * @param {string} [mappedRow.external_url] - Permalink
   * @param {string} [mappedRow.author]
   * @param {string} [mappedRow.author_url]
   * @param {string} mappedRow.file
   * @param {string} [mappedRow.side] - 'LEFT' or 'RIGHT'
   * @param {number} [mappedRow.line_start]
   * @param {number} [mappedRow.line_end]
   * @param {number} [mappedRow.diff_position]
   * @param {string} [mappedRow.commit_sha]
   * @param {boolean|number} [mappedRow.is_outdated]
   * @param {boolean|number} [mappedRow.is_file_level] - 1 for file-level (no line anchor)
   * @param {number} [mappedRow.original_line_start]
   * @param {number} [mappedRow.original_line_end]
   * @param {string} [mappedRow.original_commit_sha]
   * @param {string} [mappedRow.body]
   * @param {string} [mappedRow.external_created_at]
   * @param {string} [mappedRow.pull_request] - Local reviews: the PR it belongs to
   * @returns {Promise<number>} Local id of the inserted/updated row
   */
  async upsert(reviewId, source, mappedRow) {
    if (!reviewId) {
      throw new Error('upsert: reviewId is required');
    }
    if (!source) {
      throw new Error('upsert: source is required');
    }
    if (!mappedRow || mappedRow.external_id === undefined || mappedRow.external_id === null) {
      throw new Error('upsert: mappedRow.external_id is required');
    }
    if (!mappedRow.file) {
      throw new Error('upsert: mappedRow.file is required');
    }

    const syncedAt = new Date().toISOString();
    const externalId = String(mappedRow.external_id);
    const inReplyToId = mappedRow.in_reply_to_id !== undefined && mappedRow.in_reply_to_id !== null
      ? String(mappedRow.in_reply_to_id)
      : null;
    const isOutdated = mappedRow.is_outdated ? 1 : 0;
    const isFileLevel = mappedRow.is_file_level ? 1 : 0;
    const side = mappedRow.side === 'LEFT' ? 'LEFT' : (mappedRow.side === 'RIGHT' ? 'RIGHT' : null);

    // SQLite UPSERT. Update every column except id and parent_id; parent_id is
    // resolved by the second pass (resolveParents). RETURNING id gives the
    // local row id whether it was inserted or updated.
    const row = await queryOne(this.db, `
      INSERT INTO external_comments (
        review_id, source, external_id, in_reply_to_id,
        external_url, author, author_url,
        file, side, line_start, line_end, diff_position, commit_sha,
        is_outdated, is_file_level, original_line_start, original_line_end, original_commit_sha,
        body, external_created_at, synced_at, pull_request
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(review_id, source, external_id) DO UPDATE SET
        in_reply_to_id = excluded.in_reply_to_id,
        external_url = excluded.external_url,
        author = excluded.author,
        author_url = excluded.author_url,
        file = excluded.file,
        side = excluded.side,
        line_start = excluded.line_start,
        line_end = excluded.line_end,
        diff_position = excluded.diff_position,
        commit_sha = excluded.commit_sha,
        is_outdated = excluded.is_outdated,
        is_file_level = excluded.is_file_level,
        original_line_start = excluded.original_line_start,
        original_line_end = excluded.original_line_end,
        original_commit_sha = excluded.original_commit_sha,
        body = excluded.body,
        external_created_at = excluded.external_created_at,
        synced_at = excluded.synced_at,
        pull_request = excluded.pull_request
      RETURNING id
    `, [
      reviewId,
      source,
      externalId,
      inReplyToId,
      mappedRow.external_url ?? null,
      mappedRow.author ?? null,
      mappedRow.author_url ?? null,
      mappedRow.file,
      side,
      mappedRow.line_start ?? null,
      mappedRow.line_end ?? null,
      mappedRow.diff_position ?? null,
      mappedRow.commit_sha ?? null,
      isOutdated,
      isFileLevel,
      mappedRow.original_line_start ?? null,
      mappedRow.original_line_end ?? null,
      mappedRow.original_commit_sha ?? null,
      mappedRow.body ?? null,
      mappedRow.external_created_at ?? null,
      syncedAt,
      mappedRow.pull_request ?? null
    ]);

    return row.id;
  }

  /**
   * Resolve `parent_id` for every row that has an `in_reply_to_id`.
   *
   * Looks up the parent row by (review_id, source, external_id =
   * in_reply_to_id) and sets parent_id to its local id. Rows whose
   * in_reply_to_id doesn't match any sibling stay with parent_id = NULL
   * (orphan / out-of-batch parent).
   *
   * Returns the count of rows that had a non-null parent_id after the
   * update — i.e. rows that successfully resolved. Idempotent: re-running
   * produces the same count without further changes.
   *
   * @param {number} reviewId
   * @param {string} source
   * @returns {Promise<number>} Number of rows whose parent_id is now non-null
   */
  async resolveParents(reviewId, source) {
    if (!reviewId) {
      throw new Error('resolveParents: reviewId is required');
    }
    if (!source) {
      throw new Error('resolveParents: source is required');
    }

    // EXISTS guard: SQLite's correlated subquery returns NULL when no
    // sibling matches, which would silently NULL-overwrite a
    // previously-resolved parent_id. Restrict the UPDATE to rows where the
    // parent actually exists in the current snapshot — replies whose
    // parent has been pruned (deleteMissing) keep their previously-resolved
    // parent_id, and orphan-promotion in listThreadsByReview takes over.
    await run(this.db, `
      UPDATE external_comments
      SET parent_id = (
        SELECT p.id
        FROM external_comments AS p
        WHERE p.review_id = external_comments.review_id
          AND p.source = external_comments.source
          AND p.external_id = external_comments.in_reply_to_id
      )
      WHERE review_id = ?
        AND source = ?
        AND in_reply_to_id IS NOT NULL
        AND EXISTS (
          SELECT 1
          FROM external_comments AS p
          WHERE p.review_id = external_comments.review_id
            AND p.source = external_comments.source
            AND p.external_id = external_comments.in_reply_to_id
        )
    `, [reviewId, source]);

    // Return the count of resolved (non-null parent_id) rows for this batch.
    const row = await queryOne(this.db, `
      SELECT COUNT(*) AS count
      FROM external_comments
      WHERE review_id = ?
        AND source = ?
        AND in_reply_to_id IS NOT NULL
        AND parent_id IS NOT NULL
    `, [reviewId, source]);

    return row ? row.count : 0;
  }

  /**
   * List all external comments for a review, flat (roots + replies).
   *
   * Ordered by file, then line_end with NULLs last (outdated rows sink to
   * the bottom of their file group), then external_created_at.
   *
   * @param {number} reviewId
   * @param {Object} [options]
   * @param {string} [options.source] - Filter by source if provided
   * @param {string} [options.pullRequest] - Only the comments of this PR (local reviews)
   * @returns {Promise<Array<Object>>} All matching rows
   */
  async listByReview(reviewId, options = {}) {
    if (!reviewId) {
      throw new Error('listByReview: reviewId is required');
    }

    const params = [reviewId];
    let sql = `
      SELECT *
      FROM external_comments
      WHERE review_id = ?
    `;
    if (options.source) {
      sql += ' AND source = ?';
      params.push(options.source);
    }
    if (options.pullRequest) {
      sql += ' AND pull_request = ?';
      params.push(options.pullRequest);
    }
    // Sort by COALESCE(line_end, original_line_end) so outdated rows (line_end
    // null because the comment's current anchor was lost upstream) still sort
    // near their renderable position via original_line_end. Without COALESCE,
    // every outdated row sinks to the bottom of its file regardless of which
    // original line it was anchored to — confusing when the original anchor
    // is in the middle of the file.
    sql += `
      ORDER BY
        file ASC,
        CASE WHEN COALESCE(line_end, original_line_end) IS NULL THEN 1 ELSE 0 END,
        COALESCE(line_end, original_line_end) ASC,
        external_created_at ASC,
        id ASC
    `;

    return query(this.db, sql, params);
  }

  /**
   * List external comments grouped into threads.
   *
   * Returns one object per thread root (rows where parent_id IS NULL).
   * Each root has a `replies` array containing reply rows ordered by
   * `external_created_at`. Roots themselves are ordered the same way as
   * `listByReview`.
   *
   * A reply whose `parent_id` does not resolve to a root in this result
   * set (shouldn't happen if `resolveParents` ran, but defensive) is
   * promoted to a root with `replies: []`.
   *
   * @param {number} reviewId
   * @param {Object} [options]
   * @param {string} [options.source] - Filter by source if provided
   * @returns {Promise<Array<Object>>}
   */
  async listThreadsByReview(reviewId, options = {}) {
    const rows = await this.listByReview(reviewId, options);

    // Split rows into roots and replies in a single pass.
    const roots = [];
    const rootById = new Map();
    const replies = [];

    for (const row of rows) {
      if (row.parent_id === null || row.parent_id === undefined) {
        const thread = { ...row, replies: [] };
        roots.push(thread);
        rootById.set(row.id, thread);
      } else {
        replies.push(row);
      }
    }

    // Attach replies to their root. Orphans (parent_id refers to a row not
    // in this result — possible if filtered by source, or a defensive guard
    // against data inconsistency) are promoted to standalone roots.
    for (const reply of replies) {
      const root = rootById.get(reply.parent_id);
      if (root) {
        root.replies.push(reply);
      } else {
        const thread = { ...reply, replies: [] };
        roots.push(thread);
        rootById.set(reply.id, thread);
      }
    }

    // listByReview already ordered replies by external_created_at, so reply
    // arrays are pre-sorted. Re-sort defensively for promoted orphans that
    // were appended after roots in their file group.
    for (const thread of roots) {
      if (thread.replies.length > 1) {
        thread.replies.sort((a, b) => {
          const ta = a.external_created_at || '';
          const tb = b.external_created_at || '';
          if (ta < tb) return -1;
          if (ta > tb) return 1;
          return a.id - b.id;
        });
      }
    }

    return roots;
  }

  /**
   * Delete external comment rows whose external_id is NOT in the provided
   * set, scoped to (review_id, source). Used by the sync route to reconcile
   * the local mirror after upserting the latest snapshot — rows that
   * upstream removed (or that the snapshot no longer contains because they
   * lost anchors) get pruned.
   *
   * Comments of another PR than `pullRequest` stay: a local review can be
   * linked to that one again, and shows only those of its linked PR.
   *
   * When `keepExternalIds` is empty, this deletes every row for that
   * (review_id, source, pullRequest). Callers must wrap this in the same transaction as
   * the upserts to avoid a window where rows are missing.
   *
   * @param {number} reviewId
   * @param {string} source
   * @param {Iterable<string>} keepExternalIds - Set/Array of external_ids to keep
   * @param {string|null} [pullRequest] - Local reviews: the PR that was read
   * @returns {Promise<number>} Count of rows deleted
   */
  async deleteMissing(reviewId, source, keepExternalIds, pullRequest = null) {
    if (!reviewId) {
      throw new Error('deleteMissing: reviewId is required');
    }
    if (!source) {
      throw new Error('deleteMissing: source is required');
    }

    const keepList = Array.from(keepExternalIds || []).map((v) => String(v));

    if (keepList.length === 0) {
      const result = await run(this.db,
        'DELETE FROM external_comments WHERE review_id = ? AND source = ? AND pull_request IS ?',
        [reviewId, source, pullRequest]
      );
      return result.changes || 0;
    }

    const placeholders = keepList.map(() => '?').join(',');
    const result = await run(this.db, `
      DELETE FROM external_comments
      WHERE review_id = ?
        AND source = ?
        AND pull_request IS ?
        AND external_id NOT IN (${placeholders})
    `, [reviewId, source, pullRequest, ...keepList]);
    return result.changes || 0;
  }

  /**
   * Count of external comments for a review, optionally filtered by source.
   *
   * @param {number} reviewId
   * @param {string} [source]
   * @returns {Promise<number>}
   */
  async countByReview(reviewId, source) {
    if (!reviewId) {
      throw new Error('countByReview: reviewId is required');
    }

    let sql = 'SELECT COUNT(*) AS count FROM external_comments WHERE review_id = ?';
    const params = [reviewId];
    if (source) {
      sql += ' AND source = ?';
      params.push(source);
    }

    const row = await queryOne(this.db, sql, params);
    return row ? row.count : 0;
  }
}

/**
 * ReviewRepository class for managing review database records
 */
class ReviewRepository {
  /**
   * Create a new ReviewRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a new review record
   * @param {Object} reviewInfo - Review information
   * @param {number} reviewInfo.prNumber - Pull request number
   * @param {string} reviewInfo.repository - Repository in owner/repo format
   * @param {string} [reviewInfo.status='draft'] - Review status
   * @param {Object} [reviewInfo.reviewData] - Additional review data (will be JSON stringified)
   * @param {string} [reviewInfo.customInstructions] - Custom instructions used for AI analysis
   * @param {string} [reviewInfo.summary] - AI analysis summary
   * @returns {Promise<Object>} Created review record
   */
  async createReview({ prNumber, repository, status = 'draft', reviewData = null, customInstructions = null, summary = null }) {
    const result = await run(this.db, `
      INSERT INTO reviews (pr_number, repository, status, review_data, custom_instructions, summary)
      VALUES (?, ?, ?, ?, ?, ?)
    `, [
      prNumber,
      repository,
      status,
      reviewData ? JSON.stringify(reviewData) : null,
      customInstructions,
      summary
    ]);

    return {
      id: result.lastID,
      pr_number: prNumber,
      repository,
      status,
      review_data: reviewData,
      custom_instructions: customInstructions,
      summary,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString()
    };
  }

  /**
   * Update an existing review record
   * @param {number} id - Review ID
   * @param {Object} updates - Fields to update
   * @param {string} [updates.status] - Review status
   * @param {number} [updates.reviewId] - GitHub review ID after submission
   * @param {Object} [updates.reviewData] - Additional review data (will be JSON stringified)
   * @param {string} [updates.customInstructions] - Custom instructions used for AI analysis
   * @param {string} [updates.summary] - AI analysis summary
   * @param {string} [updates.local_head_sha] - Local HEAD SHA
   * @param {Date|string} [updates.submittedAt] - Submission timestamp
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateReview(id, updates) {
    const setClauses = [];
    const params = [];

    if (updates.status !== undefined) {
      setClauses.push('status = ?');
      params.push(updates.status);
    }

    if (updates.reviewId !== undefined) {
      setClauses.push('review_id = ?');
      params.push(updates.reviewId);
    }

    if (updates.reviewData !== undefined) {
      setClauses.push('review_data = ?');
      params.push(updates.reviewData ? JSON.stringify(updates.reviewData) : null);
    }

    if (updates.customInstructions !== undefined) {
      setClauses.push('custom_instructions = ?');
      params.push(updates.customInstructions);
    }

    if (updates.summary !== undefined) {
      setClauses.push('summary = ?');
      params.push(updates.summary);
    }

    if (updates.name !== undefined) {
      setClauses.push('name = ?');
      params.push(updates.name);
    }

    if (updates.local_base_branch !== undefined) {
      setClauses.push('local_base_branch = ?');
      params.push(updates.local_base_branch);
    }

    if (updates.local_head_branch !== undefined) {
      setClauses.push('local_head_branch = ?');
      params.push(updates.local_head_branch);
    }

    if (updates.local_head_sha !== undefined) {
      setClauses.push('local_head_sha = ?');
      params.push(updates.local_head_sha);
    }

    if (updates.submittedAt !== undefined) {
      setClauses.push('submitted_at = ?');
      const submittedAt = updates.submittedAt instanceof Date
        ? updates.submittedAt.toISOString()
        : updates.submittedAt;
      params.push(submittedAt);
    }

    if (setClauses.length === 0) {
      return false;
    }

    // Always update updated_at
    setClauses.push('updated_at = CURRENT_TIMESTAMP');
    params.push(id);

    const result = await run(this.db, `
      UPDATE reviews
      SET ${setClauses.join(', ')}
      WHERE id = ?
    `, params);

    return result.changes > 0;
  }

  /**
   * Get a review by its ID
   * @param {number} id - Review ID
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async getReview(id) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions, summary,
             review_type, local_path, local_head_sha,
             local_scope_start, local_scope_end, local_base_branch
      FROM reviews
      WHERE id = ?
    `, [id]);

    if (!row) return null;

    // Parse review_data JSON if present
    return {
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    };
  }

  /**
   * Get a review by PR number and repository
   * @param {number} prNumber - Pull request number
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async getReviewByPR(prNumber, repository) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions, summary
      FROM reviews
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);

    if (!row) return null;

    // Parse review_data JSON if present
    return {
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    };
  }

  /**
   * Get or create a review record (upsert-like behavior)
   * If a review exists for the PR, return it
   * Otherwise, create a new record
   * @param {Object} reviewInfo - Review information
   * @param {number} reviewInfo.prNumber - Pull request number
   * @param {string} reviewInfo.repository - Repository in owner/repo format
   * @param {Object} [reviewInfo.reviewData] - Additional review data
   * @param {string} [reviewInfo.customInstructions] - Custom instructions
   * @returns {Promise<{review: Object, created: boolean}>} Tuple with review record and creation flag
   */
  async getOrCreate({ prNumber, repository, reviewData = null, customInstructions = null }) {
    const existing = await this.getReviewByPR(prNumber, repository);

    if (existing) {
      return { review: existing, created: false };
    }

    const review = await this.createReview({ prNumber, repository, reviewData, customInstructions });
    return { review, created: true };
  }

  /**
   * Upsert custom instructions for a review - creates if not exists, updates if exists
   * Uses SQLite's INSERT OR REPLACE for atomic operation
   * @param {number} prNumber - Pull request number
   * @param {string} repository - Repository in owner/repo format
   * @param {string} customInstructions - Custom instructions to save
   * @returns {Promise<Object>} The updated or created review record
   */
  async upsertCustomInstructions(prNumber, repository, customInstructions) {
    const existing = await this.getReviewByPR(prNumber, repository);

    if (existing) {
      await this.updateReview(existing.id, { customInstructions });
      return { ...existing, custom_instructions: customInstructions };
    }

    return this.createReview({ prNumber, repository, customInstructions });
  }

  /**
   * Update a review record after submission to GitHub
   *
   * This method is used after submitting a review (draft or final) to GitHub.
   * It updates the review record with the submission status and metadata.
   *
   * IMPORTANT: This method uses UPDATE, not INSERT OR REPLACE. Using INSERT OR REPLACE
   * would trigger a DELETE+INSERT sequence, which cascade-deletes all associated
   * comments and analysis_runs due to foreign key constraints.
   *
   * @param {number} id - Review ID (from reviews table)
   * @param {Object} submissionData - Submission result data
   * @param {string} submissionData.event - Review event type ('DRAFT', 'APPROVE', 'REQUEST_CHANGES', 'COMMENT')
   * @param {Object} submissionData.reviewData - Additional review metadata (github_node_id, github_url, comments_count, etc.)
   * @returns {Promise<boolean>} True if record was updated
   */
  updateAfterSubmission(id, { event, reviewData }) {
    const now = new Date().toISOString();
    const status = event === 'DRAFT' ? 'draft' : 'submitted';

    // Note: reviews.review_id is legacy and no longer written.
    // GitHub review IDs are now tracked in the github_reviews table.
    if (event === 'DRAFT') {
      const result = this.db.prepare(`
        UPDATE reviews
        SET status = ?, updated_at = ?, review_data = ?
        WHERE id = ?
      `).run(status, now, JSON.stringify(reviewData), id);

      return result.changes > 0;
    } else {
      const result = this.db.prepare(`
        UPDATE reviews
        SET status = ?, updated_at = ?, submitted_at = ?, review_data = ?
        WHERE id = ?
      `).run(status, now, now, JSON.stringify(reviewData), id);

      return result.changes > 0;
    }
  }

  /**
   * List reviews for a repository
   * @param {string} repository - Repository in owner/repo format
   * @param {number} [limit=50] - Maximum number of records to return
   * @returns {Promise<Array<Object>>} Array of review records
   */
  async listByRepository(repository, limit = 50) {
    const rows = await query(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions,
             review_type, local_path, local_head_sha, summary
      FROM reviews
      WHERE repository = ? COLLATE NOCASE
      ORDER BY updated_at DESC
      LIMIT ?
    `, [repository, limit]);

    return rows.map(row => ({
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    }));
  }

  /**
   * Create or resume a local review session
   * Finds existing session by path+sha or creates a new one
   * @param {Object} context - Local review context
   * @param {string} context.localPath - Absolute path to the local repository
   * @param {string} context.localHeadSha - Current HEAD SHA of the repository
   * @param {string} context.repository - Repository identifier (can be derived from path)
   * @returns {Promise<number>} The review ID
   */
  async upsertLocalReview({ localPath, localHeadSha, repository, scopeStart, scopeEnd, localMode, localBaseBranch, localHeadBranch }) {
    // Try to find existing local review by path, SHA, and branch
    const existing = await this.getLocalReview(localPath, localHeadSha, localHeadBranch);

    if (existing) {
      // Update the updated_at timestamp (and scope/base if provided)
      const updates = ['updated_at = CURRENT_TIMESTAMP'];
      const params = [];
      if (scopeStart !== undefined) {
        updates.push('local_scope_start = ?');
        params.push(scopeStart);
        // Also write local_mode for backward compat during transition
        updates.push('local_mode = ?');
        params.push(scopeStart === 'branch' ? 'branch' : 'uncommitted');
      } else if (localMode !== undefined) {
        updates.push('local_mode = ?');
        params.push(localMode);
      }
      if (scopeEnd !== undefined) {
        updates.push('local_scope_end = ?');
        params.push(scopeEnd);
      }
      if (localBaseBranch !== undefined) {
        updates.push('local_base_branch = ?');
        params.push(localBaseBranch);
      }
      if (localHeadBranch !== undefined) {
        updates.push('local_head_branch = ?');
        params.push(localHeadBranch);
      }
      params.push(existing.id);
      await run(this.db, `
        UPDATE reviews
        SET ${updates.join(', ')}
        WHERE id = ?
      `, params);
      return existing.id;
    }

    // Derive local_mode from scopeStart for backward compat
    const effectiveMode = scopeStart === 'branch' ? 'branch' : (localMode || 'uncommitted');
    const effectiveScopeStart = scopeStart || 'unstaged';
    const effectiveScopeEnd = scopeEnd || 'untracked';

    // Create new local review
    const result = await run(this.db, `
      INSERT INTO reviews (pr_number, repository, status, review_type, local_path, local_head_sha, local_mode, local_base_branch, local_head_branch, local_scope_start, local_scope_end)
      VALUES (NULL, ?, 'draft', 'local', ?, ?, ?, ?, ?, ?, ?)
    `, [repository, localPath, localHeadSha, effectiveMode, localBaseBranch || null, localHeadBranch || null, effectiveScopeStart, effectiveScopeEnd]);

    return result.lastID;
  }

  /**
   * Get a local review by path, HEAD SHA, and branch.
   * @param {string} localPath - Absolute path to the local repository
   * @param {string} localHeadSha - Current HEAD SHA of the repository
   * @param {string} [headBranch] - Branch name; when falsy, matches only NULL-branch sessions
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async getLocalReview(localPath, localHeadSha, headBranch) {
    const branchClause = headBranch
      ? 'AND local_head_branch = ?'
      : 'AND local_head_branch IS NULL';
    const params = [localPath, localHeadSha];
    if (headBranch) params.push(headBranch);
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions,
             review_type, local_path, local_head_sha, summary, name,
             local_mode, local_base_branch, local_head_branch, local_scope_start, local_scope_end
      FROM reviews
      WHERE review_type = 'local' AND local_path = ? AND local_head_sha = ? ${branchClause}
    `, params);

    if (!row) return null;

    return {
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    };
  }

  /**
   * Get a local review by path and HEAD SHA only (ignoring branch).
   * Used by external callers (MCP, analysis results) that may not have branch context.
   * @param {string} localPath - Absolute path to the local repository
   * @param {string} localHeadSha - Current HEAD SHA of the repository
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async getLocalReviewByPathAndSha(localPath, localHeadSha) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions,
             review_type, local_path, local_head_sha, summary, name,
             local_mode, local_base_branch, local_head_branch, local_scope_start, local_scope_end
      FROM reviews
      WHERE review_type = 'local' AND local_path = ? AND local_head_sha = ?
      ORDER BY updated_at DESC
      LIMIT 1
    `, [localPath, localHeadSha]);

    if (!row) return null;

    return {
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    };
  }

  /**
   * Find a local review by path and SHA, trying branch-exact match first,
   * then falling back to branch-agnostic lookup.
   * @param {string} localPath - Absolute path to the local repository
   * @param {string} localHeadSha - Current HEAD SHA of the repository
   * @param {string} [headBranch] - Branch name for exact match
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async findLocalReview(localPath, localHeadSha, headBranch) {
    const review = await this.getLocalReview(localPath, localHeadSha, headBranch);
    if (review) return review;
    // Only adopt sessions that predate branch tracking (NULL branch)
    const fallback = await this.getLocalReviewByPathAndSha(localPath, localHeadSha);
    if (fallback && fallback.local_head_branch === null) return fallback;
    return null;
  }

  /**
   * Get an existing branch-mode local review by path (ignoring HEAD SHA).
   * Branch-mode sessions persist across HEAD changes — only the path matters.
   * @param {string} localPath - Absolute path to the local repository
   * @returns {Promise<Object|null>} Most recent branch-mode review or null
   */
  async getLocalBranchReview(localPath, headBranch) {
    return this.getLocalBranchScopeReview(localPath, headBranch);
  }

  /**
   * Get an existing branch-scope local review by path and head branch.
   * Branch-scope sessions persist across HEAD changes but are scoped to a specific branch.
   * @param {string} localPath - Absolute path to the local repository
   * @param {string} headBranch - Current branch name
   * @returns {Promise<Object|null>} Most recent branch-scope review or null
   */
  async getLocalBranchScopeReview(localPath, headBranch) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions,
             review_type, local_path, local_head_sha, summary, name,
             local_mode, local_base_branch, local_head_branch, local_scope_start, local_scope_end
      FROM reviews
      WHERE review_type = 'local' AND local_path = ? AND local_scope_start = 'branch' AND local_head_branch = ?
      ORDER BY updated_at DESC
      LIMIT 1
    `, [localPath, headBranch]);
    if (!row) return null;
    return { ...row, review_data: row.review_data ? JSON.parse(row.review_data) : null };
  }

  /**
   * Update the HEAD SHA for a local review.
   * Used when branch-mode sessions persist across commits — the unique index
   * on (local_path, local_head_sha) requires careful handling.
   * @param {number} id - Review ID
   * @param {string} newHeadSha - New HEAD SHA to set
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateLocalHeadSha(id, newHeadSha) {
    const result = await run(this.db, `
      UPDATE reviews
      SET local_head_sha = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [newHeadSha, id]);
    return result.changes > 0;
  }

  /**
   * Update the scope range and optionally the base branch for a local review.
   * @param {number} id - Review ID
   * @param {string} scopeStart - Scope start value (e.g. 'unstaged', 'staged', 'branch')
   * @param {string} scopeEnd - Scope end value (e.g. 'staged', 'untracked', 'branch')
   * @param {string} [baseBranch] - Base branch name (only relevant for branch scope)
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateLocalScope(id, scopeStart, scopeEnd, baseBranch, headBranch) {
    const updates = ['local_scope_start = ?', 'local_scope_end = ?', 'updated_at = CURRENT_TIMESTAMP'];
    const params = [scopeStart, scopeEnd];
    // Also write local_mode for backward compat
    updates.push('local_mode = ?');
    params.push(scopeStart === 'branch' ? 'branch' : 'uncommitted');
    if (baseBranch !== undefined) {
      updates.push('local_base_branch = ?');
      params.push(baseBranch);
    }
    // Store head branch when entering branch scope, clear when leaving
    updates.push('local_head_branch = ?');
    params.push(scopeStart === 'branch' ? (headBranch || null) : null);
    params.push(id);
    const result = await run(this.db, `
      UPDATE reviews
      SET ${updates.join(', ')}
      WHERE id = ?
    `, params);
    return result.changes > 0;
  }

  /**
   * Get a local review by its database ID
   * @param {number} id - Review ID
   * @returns {Promise<Object|null>} Review record or null if not found
   */
  async getLocalReviewById(id) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, status, review_id,
             created_at, updated_at, submitted_at, review_data, custom_instructions,
             review_type, local_path, local_head_sha, summary, name,
             local_mode, local_base_branch, local_head_branch, local_scope_start, local_scope_end
      FROM reviews
      WHERE id = ? AND review_type = 'local'
    `, [id]);

    if (!row) return null;

    return {
      ...row,
      review_data: row.review_data ? JSON.parse(row.review_data) : null
    };
  }

  /**
   * A local review's record of the GitHub PR of one branch (see
   * src/providers/local-pr.js).
   * @param {number} id - Review ID
   * @param {string} branch
   * @returns {Promise<Object|null>}
   */
  async getAssociatedPR(id, branch) {
    return this._readAssociatedPRs(id)[branch] || null;
  }

  /**
   * Replace that record by what `update` makes of the current one, in one step.
   * @param {number} id - Review ID
   * @param {string} branch
   * @param {(current: Object|null) => Object|null} update
   * @returns {Promise<Object|null>} The record now stored
   */
  async updateAssociatedPR(id, branch, update) {
    return this.db.transaction(() => {
      const records = this._readAssociatedPRs(id);
      const next = update(records[branch] || null);
      if (next) records[branch] = next;
      else delete records[branch];
      this.db.prepare("UPDATE reviews SET associated_prs = ? WHERE id = ? AND review_type = 'local'").run(JSON.stringify(records), id);
      return next;
    }).immediate();
  }

  _readAssociatedPRs(id) {
    const json = this.db.prepare('SELECT associated_prs FROM reviews WHERE id = ?').pluck().get(id);
    return json ? JSON.parse(json) : {};
  }

  /**
   * Update the summary for a review
   * @param {number} id - Review ID
   * @param {string} summary - AI analysis summary
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateSummary(id, summary) {
    return this.updateReview(id, { summary });
  }

  /**
   * Upsert summary for a review - creates if not exists, updates if exists
   * @param {number} prNumber - Pull request number
   * @param {string} repository - Repository in owner/repo format
   * @param {string} summary - AI analysis summary to save
   * @returns {Promise<Object>} The updated or created review record
   */
  async upsertSummary(prNumber, repository, summary) {
    const existing = await this.getReviewByPR(prNumber, repository);

    if (existing) {
      await this.updateReview(existing.id, { summary });
      return this.getReview(existing.id);
    }

    return this.createReview({ prNumber, repository, summary });
  }

  /**
   * List local review sessions with cursor-based pagination
   * @param {Object} options - Pagination options
   * @param {number} [options.limit=10] - Maximum number of sessions to return
   * @param {string} [options.before] - ISO timestamp cursor (return sessions updated before this)
   * @returns {Promise<{sessions: Array<Object>, hasMore: boolean}>}
   */
  async listLocalSessions({ limit = 10, before } = {}) {
    const params = [];
    let whereClause = "WHERE review_type = 'local'";

    if (before) {
      whereClause += ' AND updated_at < ?';
      params.push(before);
    }

    // Fetch one extra to determine hasMore
    params.push(limit + 1);

    const rows = await query(this.db, `
      SELECT id, name, repository, local_path, local_head_sha, created_at, updated_at
      FROM reviews
      ${whereClause}
      ORDER BY updated_at DESC
      LIMIT ?
    `, params);

    const hasMore = rows.length > limit;
    const sessions = hasMore ? rows.slice(0, limit) : rows;

    return { sessions, hasMore };
  }

  /**
   * Save or update a local diff snapshot in the database
   * Uses INSERT OR REPLACE for upsert behavior
   * @param {number} reviewId - Review ID
   * @param {Object} diffData - Diff data to persist
   * @param {string} diffData.diff - The diff text content
   * @param {Object} diffData.stats - Stats object (will be JSON-stringified)
   * @param {string} [diffData.digest] - Content digest for staleness detection
   * @returns {Promise<void>}
   */
  async saveLocalDiff(reviewId, { diff, stats, digest }) {
    await run(this.db, `
      INSERT OR REPLACE INTO local_diffs (review_id, diff_text, stats, digest, captured_at)
      VALUES (?, ?, ?, ?, CURRENT_TIMESTAMP)
    `, [reviewId, diff || '', JSON.stringify(stats || {}), digest || null]);
  }

  /**
   * Get a persisted local diff from the database
   * @param {number} reviewId - Review ID
   * @returns {Promise<{diff: string, stats: Object, digest: string|null}|null>}
   */
  async getLocalDiff(reviewId) {
    const row = await queryOne(this.db, `
      SELECT diff_text, stats, digest FROM local_diffs WHERE review_id = ?
    `, [reviewId]);

    if (!row) return null;

    return {
      diff: row.diff_text || '',
      stats: row.stats ? JSON.parse(row.stats) : {},
      digest: row.digest || null
    };
  }

  /**
   * Delete a local review session and all associated data.
   * Only deletes DB records; does NOT remove files on disk.
   *
   * Because the schema uses ON DELETE CASCADE for foreign keys on local_diffs,
   * comments, and analysis_runs, deleting the review row cascades automatically.
   *
   * @param {number} reviewId - Review ID
   * @returns {Promise<boolean>} True if a record was deleted
   */
  async deleteLocalSession(reviewId) {
    const result = await run(this.db, `
      DELETE FROM reviews WHERE id = ? AND review_type = 'local'
    `, [reviewId]);
    return result.changes > 0;
  }

  /**
   * Find reviews older than the given cutoff date (based on updated_at).
   * @param {string} cutoffDate - ISO 8601 date string
   * @returns {Promise<Array<{id: number, pr_number: number|null, repository: string, review_type: string}>>}
   */
  async findStale(cutoffDate) {
    return query(this.db, `
      SELECT id, pr_number, repository, review_type
      FROM reviews
      WHERE updated_at < ?
    `, [cutoffDate]);
  }

  /**
   * Delete a review and all associated data in a single transaction.
   *
   * Cascade-deleted by FK constraints: analysis_runs, local_diffs, github_reviews,
   * chat_sessions (→ chat_messages), context_files, comments.
   *
   * Orphan-cleaned explicitly: pr_metadata, github_pr_cache (only when no other
   * reviews reference the same PR).
   *
   * @param {number} reviewId - Review ID to delete
   * @param {Object} [opts] - Options
   * @param {number|null} [opts.prNumber] - PR number (skips orphan cleanup if null)
   * @param {string|null} [opts.repository] - Repository in owner/repo format
   * @returns {Promise<boolean>} True if review was deleted
   */
  async deleteWithRelatedData(reviewId, { prNumber = null, repository = null } = {}) {
    return withTransaction(this.db, async () => {
      // Delete the review row — FK cascades handle related tables
      const result = await run(this.db, 'DELETE FROM reviews WHERE id = ?', [reviewId]);

      if (result.changes === 0) return false;

      // Clean up orphaned pr_metadata and github_pr_cache if this was a PR review
      if (prNumber != null && repository) {
        const remaining = await queryOne(this.db, `
          SELECT COUNT(*) as cnt FROM reviews
          WHERE pr_number = ? AND repository = ? COLLATE NOCASE
        `, [prNumber, repository]);

        if (remaining.cnt === 0) {
          await run(this.db, `
            DELETE FROM pr_metadata
            WHERE pr_number = ? AND repository = ? COLLATE NOCASE
          `, [prNumber, repository]);

          // Parse owner/repo for github_pr_cache
          const parts = repository.split('/');
          if (parts.length === 2) {
            await run(this.db, `
              DELETE FROM github_pr_cache
              WHERE owner = ? AND repo = ? AND number = ?
            `, [parts[0], parts[1], prNumber]);
          }
        }
      }

      return true;
    });
  }
}

/**
 * Migrate existing worktrees from filesystem to database
 * Scans the worktrees directory and creates records for any worktrees not in the DB
 * @param {Database} db - Database instance
 * @param {string} worktreeBaseDir - Base directory for worktrees
 * @returns {Promise<Object>} Migration result with counts
 */
async function migrateExistingWorktrees(db, worktreeBaseDir) {
  const result = { migrated: 0, skipped: 0, errors: [] };

  try {
    // Check if worktree directory exists
    try {
      await fs.access(worktreeBaseDir);
    } catch (e) {
      // Directory doesn't exist, nothing to migrate
      return result;
    }

    // Get list of existing worktree directories
    const entries = await fs.readdir(worktreeBaseDir, { withFileTypes: true });

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;

      // New format worktrees use short alphanumeric IDs (like 'dfa', 'peh')
      // and are created with proper database records at creation time.
      // Legacy owner-repo-number directories can't be reliably migrated
      // because repos with dashes (like 'pair-review') are ambiguous.
      // Just skip everything - migration is no longer needed.
      result.skipped++;
    }
  } catch (error) {
    result.errors.push({ directory: 'root', error: error.message });
  }

  return result;
}

/**
 * PRMetadataRepository class for managing PR metadata database records
 */
class PRMetadataRepository {
  /**
   * Create a new PRMetadataRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Get PR metadata by PR number and repository
   * Returns the full pr_metadata record with parsed pr_data JSON
   * @param {number} prNumber - Pull request number
   * @param {string} repository - Repository in owner/repo format
   * @returns {Promise<Object|null>} PR metadata record or null if not found
   */
  async getByPR(prNumber, repository) {
    const row = await queryOne(this.db, `
      SELECT id, pr_number, repository, author, base_branch, head_branch,
             title, description, pr_data, last_ai_run_id, created_at, updated_at
      FROM pr_metadata
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);

    if (!row) return null;

    // Parse pr_data JSON and merge base_sha/head_sha into the record
    let prData = {};
    try {
      prData = row.pr_data ? JSON.parse(row.pr_data) : {};
    } catch (error) {
      console.warn('Error parsing PR data JSON:', error);
    }

    return {
      ...row,
      base_sha: prData.base_sha,
      head_sha: prData.head_sha,
      pr_data_parsed: prData
    };
  }

  /**
   * Get the stored host binding for a PR.
   *
   * Distinguishes "no row" from "row says github". Used by per-PR host
   * resolution (dual GitHub + alt-host repos) to decide which system a PR
   * lives on before building a binding.
   *
   * @param {string} repository - Repository in owner/repo format
   * @param {number} prNumber - Pull request number
   * @returns {Promise<string|null|undefined>} The stored api_host URL string,
   *   `null` when the row exists but host is unset (github.com), or `undefined`
   *   when no pr_metadata row exists for the PR.
   */
  async getPRHost(repository, prNumber) {
    const row = await queryOne(this.db, `
      SELECT host FROM pr_metadata
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);

    if (!row) return undefined;
    return row.host;
  }

  /**
   * Get the stored host binding for a PR together with its recorded web URL.
   *
   * A stored `NULL` is ambiguous on its own: it means github.com for anything
   * stamped since schema v50, but "never stamped" for older rows. The recorded
   * `html_url` is the evidence that settles it, so host resolution can read
   * both in one query instead of guessing (see `resolveRecordedHost`).
   *
   * @param {string} repository - Repository in owner/repo format
   * @param {number} prNumber - Pull request number
   * @returns {Promise<{host: string|null, recordedUrl: string|null}|undefined>}
   *   `undefined` when no pr_metadata row exists for the PR.
   */
  async getPRHostWithRecordedUrl(repository, prNumber) {
    const row = await queryOne(this.db, `
      SELECT host, json_extract(pr_data, '$.html_url') AS recorded_url
      FROM pr_metadata
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [prNumber, repository]);

    if (!row) return undefined;
    return { host: row.host, recordedUrl: row.recorded_url || null };
  }

  /**
   * Update ONLY the host binding for a PR's metadata row.
   *
   * Used to persist an explicit host correction (e.g. a `?host` query param on
   * the /pr fast path) without re-running full setup. Leaves every other column
   * untouched.
   *
   * @param {string} repository - Repository in owner/repo format
   * @param {number} prNumber - Pull request number
   * @param {string|null} host - api_host URL string, or null for github.com
   * @returns {Promise<boolean>} True if a matching row was updated, false when
   *   no pr_metadata row exists for the PR.
   */
  async updatePRHost(repository, prNumber, host) {
    const result = await run(this.db, `
      UPDATE pr_metadata
      SET host = ?, updated_at = CURRENT_TIMESTAMP
      WHERE pr_number = ? AND repository = ? COLLATE NOCASE
    `, [host, prNumber, repository]);

    return result.changes > 0;
  }

  /**
   * Update the last_ai_run_id for a PR metadata record
   * @param {number} id - PR metadata record ID
   * @param {string} runId - Analysis run ID
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateLastAiRunId(id, runId) {
    const result = await run(this.db, `
      UPDATE pr_metadata SET last_ai_run_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [runId, id]);

    return result.changes > 0;
  }
}

/**
 * AnalysisRunRepository class for managing AI analysis run records
 */
class AnalysisRunRepository {
  /**
   * Create a new AnalysisRunRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a new analysis run record
   * @param {Object} runInfo - Run information
   * @param {string} runInfo.id - Unique run ID (UUID)
   * @param {number} runInfo.reviewId - Review ID (references reviews.id, works for both PR and local modes)
   * @param {string} [runInfo.provider] - AI provider (claude, antigravity, etc.)
   * @param {string} [runInfo.model] - AI model name
   * @param {string} [runInfo.customInstructions] - Merged custom instructions (kept for backward compatibility)
   * @param {string} [runInfo.globalInstructions] - Global instructions from ~/.pair-review/global-instructions.md
   * @param {string} [runInfo.repoInstructions] - Repository-level instructions from repo_settings
   * @param {string} [runInfo.requestInstructions] - Request-level instructions from the analyze request
   * @param {string} [runInfo.headSha] - Git HEAD SHA at the time of analysis (PR head commit or local HEAD)
   * @param {string} [runInfo.diff] - Unified diff snapshot at the time of analysis
   * @param {string} [runInfo.status='running'] - Initial status (default 'running'; pass 'completed' for externally-produced results)
   * @returns {Promise<Object>} Created analysis run record
   */
  async create({ id, reviewId, provider = null, model = null, tier = null, customInstructions = null, globalInstructions = null, repoInstructions = null, requestInstructions = null, headSha = null, diff = null, status = 'running', parentRunId = null, configType = 'single', levelsConfig = null, scopeStart = null, scopeEnd = null }) {
    const isTerminal = ['completed', 'failed', 'cancelled'].includes(status);
    const completedAt = isTerminal ? 'CURRENT_TIMESTAMP' : 'NULL';
    const levelsConfigJson = levelsConfig ? JSON.stringify(levelsConfig) : null;
    await run(this.db, `
      INSERT INTO analysis_runs (id, review_id, provider, model, tier, custom_instructions, global_instructions, repo_instructions, request_instructions, head_sha, diff, status, completed_at, parent_run_id, config_type, levels_config, scope_start, scope_end)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ${completedAt}, ?, ?, ?, ?, ?)
    `, [id, reviewId, provider, model, tier, customInstructions, globalInstructions, repoInstructions, requestInstructions, headSha, diff, status, parentRunId, configType, levelsConfigJson, scopeStart, scopeEnd]);

    // Query back the inserted row to return actual database values (including timestamps)
    return await this.getById(id);
  }

  /**
   * Update an analysis run with completion data
   * @param {string} id - Analysis run ID
   * @param {Object} updates - Fields to update
   * @param {string} [updates.status] - New status
   * @param {string} [updates.summary] - Analysis summary
   * @param {number} [updates.totalSuggestions] - Total suggestions count
   * @param {number} [updates.filesAnalyzed] - Files analyzed count
   * @param {string} [updates.diff] - Unified diff snapshot to store
   * @param {Object} [options] - Update options
   * @param {string} [options.skipIfStatus] - Skip the update if the record already has this status (prevents redundant writes)
   * @returns {Promise<boolean>} True if record was updated
   */
  async update(id, updates, options = {}) {
    const setClauses = [];
    const params = [];

    if (updates.status !== undefined) {
      setClauses.push('status = ?');
      params.push(updates.status);

      // Set completed_at when status becomes terminal
      if (['completed', 'failed', 'cancelled'].includes(updates.status)) {
        setClauses.push('completed_at = CURRENT_TIMESTAMP');
      }
    }

    if (updates.summary !== undefined) {
      setClauses.push('summary = ?');
      params.push(updates.summary);
    }

    if (updates.totalSuggestions !== undefined) {
      setClauses.push('total_suggestions = ?');
      params.push(updates.totalSuggestions);
    }

    if (updates.filesAnalyzed !== undefined) {
      setClauses.push('files_analyzed = ?');
      params.push(updates.filesAnalyzed);
    }

    if (updates.diff !== undefined) {
      setClauses.push('diff = ?');
      params.push(updates.diff);
    }

    if (updates.levelOutcomes !== undefined) {
      setClauses.push('level_outcomes = ?');
      params.push(updates.levelOutcomes === null ? null : JSON.stringify(updates.levelOutcomes));
    }

    if (setClauses.length === 0) {
      return false;
    }

    params.push(id);

    let whereClause = 'WHERE id = ?';
    if (options.skipIfStatus) {
      whereClause += ' AND status != ?';
      params.push(options.skipIfStatus);
    }

    const result = await run(this.db, `
      UPDATE analysis_runs
      SET ${setClauses.join(', ')}
      ${whereClause}
    `, params);

    return result.changes > 0;
  }

  /**
   * Get an analysis run by ID
   * @param {string} id - Analysis run ID
   * @param {Object} [options] - Optional query options
   * @param {boolean} [options.includeDiff=false] - Include the diff column (can be large)
   * @returns {Promise<Object|null>} Analysis run record or null
   */
  async getById(id, { includeDiff = false } = {}) {
    const columns = [
      'id', 'review_id', 'provider', 'model', 'tier', 'custom_instructions', 'global_instructions', 'repo_instructions', 'request_instructions',
      'head_sha', 'summary', 'status', 'total_suggestions', 'files_analyzed', 'started_at', 'completed_at',
      'parent_run_id', 'config_type', 'levels_config', 'level_outcomes'
    ];
    if (includeDiff) {
      columns.splice(columns.indexOf('head_sha') + 1, 0, 'diff'); // Insert diff after head_sha
    }
    const row = await queryOne(this.db, `
      SELECT ${columns.join(', ')}
      FROM analysis_runs
      WHERE id = ?
    `, [id]);

    if (!row) return null;
    return row;
  }

  /**
   * Get analysis runs for a review, ordered by most recent first
   * @param {number} reviewId - Review ID (works for both PR and local modes)
   * @param {Object} [options] - Optional query options
   * @param {number} [options.limit] - Maximum number of runs to return
   * @param {boolean} [options.includeDiff=false] - Include the diff column (can be large)
   * @returns {Promise<Array<Object>>} Array of analysis run records
   */
  async getByReviewId(reviewId, { limit, includeDiff = false } = {}) {
    const params = [reviewId];
    const columns = [
      'id', 'review_id', 'provider', 'model', 'tier', 'custom_instructions', 'global_instructions', 'repo_instructions', 'request_instructions',
      'head_sha', 'summary', 'status', 'total_suggestions', 'files_analyzed', 'started_at', 'completed_at',
      'parent_run_id', 'config_type', 'levels_config', 'level_outcomes'
    ];
    if (includeDiff) {
      columns.splice(columns.indexOf('head_sha') + 1, 0, 'diff'); // Insert diff after head_sha
    }
    let sql = `
      SELECT ${columns.join(', ')}
      FROM analysis_runs
      WHERE review_id = ?
      ORDER BY COALESCE(completed_at, started_at) DESC, CASE WHEN parent_run_id IS NULL THEN 0 ELSE 1 END, started_at DESC, id DESC`;
    if (limit) {
      sql += `\n      LIMIT ?`;
      params.push(limit);
    }
    return query(this.db, sql, params);
  }

  /**
   * Get the most recent analysis run for a review
   * @param {number} reviewId - Review ID (works for both PR and local modes)
   * @returns {Promise<Object|null>} Most recent analysis run or null
   */
  async getLatestByReviewId(reviewId) {
    const rows = await this.getByReviewId(reviewId, { limit: 1 });
    return rows.length > 0 ? rows[0] : null;
  }

  /**
   * Get the most recently completed analysis run for a review
   * @param {number} reviewId - Review ID (works for both PR and local modes)
   * @param {Object} [options] - Optional query options
   * @param {boolean} [options.includeDiff=false] - Include the diff column (can be large)
   * @returns {Promise<Object|null>} Most recently completed analysis run or null
   */
  async getLatestCompletedByReviewId(reviewId, { includeDiff = false } = {}) {
    const columns = [
      'id', 'review_id', 'provider', 'model', 'tier', 'custom_instructions', 'global_instructions', 'repo_instructions', 'request_instructions',
      'head_sha', 'summary', 'status', 'total_suggestions', 'files_analyzed', 'started_at', 'completed_at',
      'parent_run_id', 'config_type', 'levels_config', 'level_outcomes'
    ];
    if (includeDiff) {
      columns.splice(columns.indexOf('head_sha') + 1, 0, 'diff'); // Insert diff after head_sha
    }
    const row = await queryOne(this.db, `
      SELECT ${columns.join(', ')}
      FROM analysis_runs
      WHERE review_id = ? AND status = 'completed'
      ORDER BY completed_at DESC
      LIMIT 1
    `, [reviewId]);

    return row || null;
  }

  /**
   * Get child runs for a parent council run, ordered by start time ascending
   * @param {string} parentRunId - Parent analysis run ID
   * @returns {Promise<Array<Object>>} Array of child analysis run records
   */
  async getChildRuns(parentRunId) {
    // Note: diff column is intentionally omitted - child runs share the same diff as parent
    // to avoid data duplication. Use the parent run's diff when needed.
    return query(this.db, `
      SELECT id, review_id, provider, model, tier, custom_instructions, global_instructions, repo_instructions, request_instructions,
             head_sha, summary, status, total_suggestions, files_analyzed, started_at, completed_at,
             parent_run_id, config_type, levels_config, level_outcomes
      FROM analysis_runs
      WHERE parent_run_id = ?
      ORDER BY started_at ASC
    `, [parentRunId]);
  }

  /**
   * Delete an analysis run by ID
   * @param {string} id - Analysis run ID
   * @returns {Promise<boolean>} True if record was deleted
   */
  async delete(id) {
    const result = await run(this.db, `
      DELETE FROM analysis_runs WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * Delete all analysis runs for a review
   * @param {number} reviewId - Review ID (works for both PR and local modes)
   * @returns {Promise<number>} Number of records deleted
   */
  async deleteByReviewId(reviewId) {
    const result = await run(this.db, `
      DELETE FROM analysis_runs WHERE review_id = ?
    `, [reviewId]);

    return result.changes;
  }
}

/**
 * GitHubReviewRepository class for managing GitHub review submission records
 */
class CommentPostingRepository {
  constructor(db) { this.db = db; }

  async insertMany(postings) {
    this.insertManySync(postings);
  }

  insertManySync(postings) {
    for (const p of postings) {
      this.db.prepare(`INSERT INTO comment_postings
        (comment_id, github_review_row_id, comment_body, body, file, line_start,
         line_end, side, is_file_level, github_comment_id, github_comment_node_id,
         github_comment_url, backfilled, kind, posted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`).run(
      p.comment_id, p.github_review_row_id ?? null, p.comment_body ?? null, p.body,
        p.file ?? null, p.line_start ?? null, p.line_end ?? null, p.side ?? null,
        p.is_file_level ? 1 : 0, p.github_comment_id == null ? null : String(p.github_comment_id),
        p.github_comment_node_id ?? null, p.github_comment_url ?? null,
        p.backfilled ? 1 : 0, p.kind ?? 'post', p.posted_at ?? null);
    }
  }

  async listByComment(commentId) {
    return query(this.db, 'SELECT * FROM comment_postings WHERE comment_id = ? ORDER BY id', [commentId]);
  }

  async listByGitHubReviewRow(rowId) {
    return query(this.db, 'SELECT * FROM comment_postings WHERE github_review_row_id = ? ORDER BY id', [rowId]);
  }
}

/** An id column's value: a missing id is NULL, not the text of `String(null)`. */
function githubReviewIdOrNull(value) {
  const text = value == null ? '' : String(value).trim();
  return ['', 'null', 'undefined'].includes(text) ? null : text;
}

class GitHubReviewRepository {
  /**
   * Create a new GitHubReviewRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Store what GitHub says about one review: one row per review, found by either
   * identifier, because a host may report only one of them. Rows that turn out
   * to be the same review are folded together. A submitted review never becomes
   * a draft again: a draft answer that arrives after the submission is old.
   *
   * Without awaits and in one transaction (a savepoint inside the caller's), so
   * no other sync or process can write in between.
   *
   * @param {number} reviewId - Review ID (from reviews table)
   * @param {Object} data - Same fields as `create`
   * @returns {Promise<Object>} The stored record
   */
  async upsertFromGitHub(reviewId, data) {
    return this.getById(this.upsertFromGitHubSync(reviewId, data));
  }

  /** @returns {number} Row id, valid until the next await: a later sync may fold the row */
  upsertFromGitHubSync(reviewId, data) {
    return this.db.transaction(() => {
      const nodeId = githubReviewIdOrNull(data.github_node_id);
      const databaseId = githubReviewIdOrNull(data.github_review_id);
      const rows = this.db.prepare(`SELECT id FROM github_reviews WHERE review_id = ?
        AND (github_node_id = ? OR github_review_id = ?) ORDER BY id DESC`).all(reviewId, nodeId, databaseId);
      if (rows.length === 0) return this._insert(reviewId, data);
      const [{ id: keepId }, ...older] = rows;
      for (const row of older) foldGitHubReviewRow(this.db, row.id, keepId);

      const stored = this.db.prepare('SELECT * FROM github_reviews WHERE id = ?').get(keepId);
      const outdated = stored.state === 'submitted' && data.state === 'pending';
      this._update(keepId, {
        ...(outdated ? {} : data),
        github_node_id: preferredNodeId(stored.github_node_id, nodeId),
        github_review_id: databaseId ?? stored.github_review_id,
        github_url: data.github_url || undefined
      });
      return keepId;
    }).immediate();
  }

  /**
   * Create a new github_review record
   * @param {number} reviewId - Review ID (from reviews table)
   * @param {Object} data - GitHub review data
   * @param {string} [data.github_review_id] - GitHub's review ID
   * @param {string} [data.github_node_id] - GraphQL node ID
   * @param {string} [data.state='local'] - State: 'local', 'pending', or 'submitted'
   * @param {string} [data.event] - Event type: 'APPROVE', 'COMMENT', or 'REQUEST_CHANGES'
   * @param {string} [data.body] - Review body/summary
   * @param {Date|string} [data.submitted_at] - Submission timestamp
   * @param {string} [data.github_url] - GitHub URL for the review
   * @returns {Promise<Object>} Created github_review record
   */
  async create(reviewId, data = {}) {
    return this.getById(this._insert(reviewId, data));
  }

  /** The synchronous insert behind `create`. @returns {number} Row id */
  _insert(reviewId, data) {
    const {
      state = 'local',
      event = null,
      body = null,
      submitted_at = null,
      github_url = null
    } = data;

    const submittedAtStr = submitted_at instanceof Date
      ? submitted_at.toISOString()
      : submitted_at;

    return Number(this.db.prepare(`
      INSERT INTO github_reviews (review_id, github_review_id, github_node_id, state, event, body, submitted_at, github_url)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(reviewId, githubReviewIdOrNull(data.github_review_id), githubReviewIdOrNull(data.github_node_id), state, event, body, submittedAtStr, github_url).lastInsertRowid);
  }

  /**
   * Get a single github_review record by ID
   * @param {number} id - GitHub review record ID
   * @returns {Promise<Object|null>} GitHub review record or null if not found
   */
  async getById(id) {
    const row = await queryOne(this.db, `
      SELECT id, review_id, github_review_id, github_node_id, state, event, body, submitted_at, github_url, created_at
      FROM github_reviews
      WHERE id = ?
    `, [id]);

    return row || null;
  }

  /**
   * Get all github_reviews for a local review
   * @param {number} reviewId - Review ID (from reviews table)
   * @returns {Promise<Array<Object>>} Array of github_review records
   */
  async findByReviewId(reviewId) {
    return query(this.db, `
      SELECT id, review_id, github_review_id, github_node_id, state, event, body, submitted_at, github_url, created_at
      FROM github_reviews
      WHERE review_id = ?
      ORDER BY created_at DESC
    `, [reviewId]);
  }

  /**
   * Get pending drafts for a review
   * @param {number} reviewId - Review ID (from reviews table)
   * @returns {Promise<Array<Object>>} Array of pending github_review records
   */
  async findPendingByReviewId(reviewId) {
    return query(this.db, `
      SELECT id, review_id, github_review_id, github_node_id, state, event, body, submitted_at, github_url, created_at
      FROM github_reviews
      WHERE review_id = ? AND state = 'pending'
      ORDER BY created_at DESC
    `, [reviewId]);
  }

  /**
   * Update a github_review record
   * @param {number} id - GitHub review record ID
   * @param {Object} data - Fields to update
   * @param {string} [data.github_review_id] - GitHub's review ID
   * @param {string} [data.github_node_id] - GraphQL node ID
   * @param {string} [data.state] - State: 'local', 'pending', or 'submitted'
   * @param {string} [data.event] - Event type: 'APPROVE', 'COMMENT', or 'REQUEST_CHANGES'
   * @param {string} [data.body] - Review body/summary
   * @param {Date|string} [data.submitted_at] - Submission timestamp
   * @param {string} [data.github_url] - GitHub URL for the review
   * @returns {Promise<boolean>} True if record was updated
   */
  async update(id, data) {
    return this._update(id, data);
  }

  /** The synchronous write behind `update`. */
  _update(id, data) {
    const setClauses = [];
    const params = [];

    if (data.github_review_id !== undefined) {
      setClauses.push('github_review_id = ?');
      params.push(githubReviewIdOrNull(data.github_review_id));
    }

    if (data.github_node_id !== undefined) {
      setClauses.push('github_node_id = ?');
      params.push(githubReviewIdOrNull(data.github_node_id));
    }

    if (data.state !== undefined) {
      setClauses.push('state = ?');
      params.push(data.state);
    }

    if (data.event !== undefined) {
      setClauses.push('event = ?');
      params.push(data.event);
    }

    if (data.body !== undefined) {
      setClauses.push('body = ?');
      params.push(data.body);
    }

    if (data.submitted_at !== undefined) {
      setClauses.push('submitted_at = ?');
      const submittedAtStr = data.submitted_at instanceof Date
        ? data.submitted_at.toISOString()
        : data.submitted_at;
      params.push(submittedAtStr);
    }

    if (data.github_url !== undefined) {
      setClauses.push('github_url = ?');
      params.push(data.github_url);
    }

    if (setClauses.length === 0) {
      return false;
    }

    params.push(id);

    const result = this.db.prepare(`
      UPDATE github_reviews
      SET ${setClauses.join(', ')}
      WHERE id = ?
    `).run(...params);

    return result.changes > 0;
  }
}

/**
 * CouncilRepository class for managing council configurations
 */
class CouncilRepository {
  /**
   * Create a new CouncilRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a new council
   * @param {Object} councilData - Council data
   * @param {string} councilData.id - Unique ID (UUID)
   * @param {string} councilData.name - Council name
   * @param {Object} councilData.config - Council configuration JSON
   * @param {string} [councilData.type='advanced'] - Council type ('council' for voice-centric, 'advanced' for level-centric)
   * @returns {Promise<Object>} Created council record
   */
  async create({ id, name, config, type = 'advanced' }) {
    if (!id || !name || !config) {
      throw new Error('Missing required fields: id, name, config');
    }

    const configJson = typeof config === 'string' ? config : JSON.stringify(config);

    await run(this.db, `
      INSERT INTO councils (id, name, type, config)
      VALUES (?, ?, ?, ?)
    `, [id, name, type, configJson]);

    return this.getById(id);
  }

  /**
   * Get a council by ID
   * @param {string} id - Council ID
   * @returns {Promise<Object|null>} Council record with parsed config, or null
   */
  async getById(id) {
    if (isFileCouncilId(id)) {
      const fileId = id.normalize('NFC');
      return (await readCouncilFiles()).find(council => council.id === fileId) || null;
    }

    const row = await queryOne(this.db, `
      SELECT id, name, type, config, last_used_at, created_at, updated_at
      FROM councils
      WHERE id = ?
    `, [id]);

    if (!row) return null;
    return this._parseRow(row);
  }

  /**
   * List all councils: the saved ones, then those from files
   * @returns {Promise<Array<Object>>} Array of council records with parsed configs
   */
  async list() {
    const rows = await query(this.db, `
      SELECT id, name, type, config, last_used_at, created_at, updated_at
      FROM councils
      ORDER BY last_used_at DESC NULLS LAST, updated_at DESC
    `);

    return [...rows.map(row => this._parseRow(row)), ...await readCouncilFiles()];
  }

  /**
   * The council a review last ran with
   * @param {number} reviewId - Review ID
   * @returns {Promise<Object|null>} Council record, or null when there was none or it is gone
   */
  async getLastUsedForReview(reviewId) {
    const run = await queryOne(this.db, `
      SELECT model FROM analysis_runs
      WHERE review_id = ? AND provider = 'council' AND model != 'inline-config'
      ORDER BY started_at DESC LIMIT 1
    `, [reviewId]);
    return run ? this.getById(run.model) : null;
  }

  /**
   * Update the last_used_at timestamp for a council (for MRU tracking)
   * @param {string} id - Council ID
   * @returns {Promise<boolean>} True if record was updated (council exists)
   */
  async touchLastUsedAt(id) {
    const result = await run(this.db, `
      UPDATE councils SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * Update a council
   * @param {string} id - Council ID
   * @param {Object} updates - Fields to update
   * @param {string} [updates.name] - New name
   * @param {Object} [updates.config] - New configuration
   * @param {string} [updates.type] - New type ('council' or 'advanced')
   * @returns {Promise<boolean>} True if record was updated
   */
  async update(id, updates) {
    const setClauses = ['updated_at = CURRENT_TIMESTAMP'];
    const params = [];

    if (updates.name !== undefined) {
      setClauses.push('name = ?');
      params.push(updates.name);
    }

    if (updates.type !== undefined) {
      setClauses.push('type = ?');
      params.push(updates.type);
    }

    if (updates.config !== undefined) {
      setClauses.push('config = ?');
      const configJson = typeof updates.config === 'string' ? updates.config : JSON.stringify(updates.config);
      params.push(configJson);
    }

    params.push(id);

    const result = await run(this.db, `
      UPDATE councils
      SET ${setClauses.join(', ')}
      WHERE id = ?
    `, params);

    return result.changes > 0;
  }

  /**
   * Delete a council
   * @param {string} id - Council ID
   * @returns {Promise<boolean>} True if record was deleted
   */
  async delete(id) {
    const result = await run(this.db, `
      DELETE FROM councils WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * Parse a database row, converting JSON config string to object
   * @param {Object} row - Raw database row
   * @returns {Object} Row with parsed config
   * @private
   */
  _parseRow(row) {
    try {
      return {
        ...row,
        config: typeof row.config === 'string' ? JSON.parse(row.config) : row.config
      };
    } catch (e) {
      return { ...row, config: {} };
    }
  }
}

/**
 * ChatSnippetRepository class for managing reusable chat prompt snippets.
 *
 * Snippets are global (user-level) body-only prompts inserted into the chat
 * input. Modeled on CouncilRepository: MRU ordering via last_used_at and a
 * touchLastUsedAt() bump on every insert.
 */
class ChatSnippetRepository {
  /**
   * Create a new ChatSnippetRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Create a new snippet
   * @param {Object} snippetData - Snippet data
   * @param {string} snippetData.body - Snippet body text (non-empty)
   * @returns {Promise<Object>} Created snippet record
   */
  async create({ body }) {
    if (typeof body !== 'string' || !body.trim()) {
      throw new Error('body is required and must be a non-empty string');
    }

    const result = await run(this.db, `
      INSERT INTO chat_snippets (body)
      VALUES (?)
    `, [body]);

    return this.getById(result.lastID);
  }

  /**
   * Get a snippet by ID
   * @param {number} id - Snippet ID
   * @returns {Promise<Object|null>} Snippet record or null
   */
  async getById(id) {
    const row = await queryOne(this.db, `
      SELECT id, body, last_used_at, created_at, updated_at
      FROM chat_snippets
      WHERE id = ?
    `, [id]);

    return row || null;
  }

  /**
   * List all snippets in MRU order (most recently used first)
   * @returns {Promise<Array<Object>>} Array of snippet records
   */
  async list() {
    return query(this.db, `
      SELECT id, body, last_used_at, created_at, updated_at
      FROM chat_snippets
      ORDER BY last_used_at DESC NULLS LAST, updated_at DESC
    `);
  }

  /**
   * Update a snippet's body
   * @param {number} id - Snippet ID
   * @param {Object} updates - Fields to update
   * @param {string} updates.body - New body text (non-empty)
   * @returns {Promise<boolean>} True if record was updated (snippet exists)
   */
  async update(id, { body }) {
    if (typeof body !== 'string' || !body.trim()) {
      throw new Error('body is required and must be a non-empty string');
    }

    const result = await run(this.db, `
      UPDATE chat_snippets
      SET body = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `, [body, id]);

    return result.changes > 0;
  }

  /**
   * Update the last_used_at timestamp for a snippet (for MRU tracking)
   * @param {number} id - Snippet ID
   * @returns {Promise<boolean>} True if record was updated (snippet exists)
   */
  async touchLastUsedAt(id) {
    const result = await run(this.db, `
      UPDATE chat_snippets SET last_used_at = CURRENT_TIMESTAMP WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }

  /**
   * Delete a snippet
   * @param {number} id - Snippet ID
   * @returns {Promise<boolean>} True if record was deleted (snippet existed)
   */
  async delete(id) {
    const result = await run(this.db, `
      DELETE FROM chat_snippets WHERE id = ?
    `, [id]);

    return result.changes > 0;
  }
}

/**
 * ContextFileRepository class for managing context file range records.
 * Context files allow pinning specific line ranges from non-diff files
 * into the diff panel for review.
 */
class ContextFileRepository {
  /**
   * Create a new ContextFileRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Add a context file range for a review
   * @param {number} reviewId - Review ID
   * @param {string} file - File path
   * @param {number} lineStart - Start line number
   * @param {number} lineEnd - End line number
   * @param {string|null} [label=null] - Optional label for the range
   * @returns {Promise<Object>} The newly created context file record
   */
  async add(reviewId, file, lineStart, lineEnd, label = null) {
    const result = await run(this.db, `
      INSERT INTO context_files (review_id, file, line_start, line_end, label)
      VALUES (?, ?, ?, ?, ?)
    `, [reviewId, file, lineStart, lineEnd, label]);

    return queryOne(this.db, `
      SELECT id, review_id, file, line_start, line_end, label, created_at
      FROM context_files
      WHERE id = ?
    `, [result.lastID]);
  }

  /**
   * Get all context file ranges for a review, ordered by id
   * @param {number} reviewId - Review ID
   * @returns {Promise<Array<Object>>} Array of context file records
   */
  async getByReviewId(reviewId) {
    return query(this.db, `
      SELECT id, review_id, file, line_start, line_end, label, created_at
      FROM context_files
      WHERE review_id = ?
      ORDER BY id
    `, [reviewId]);
  }

  /**
   * Get context file ranges for a specific file within a review, ordered by line_start
   * Exact-path lookup: it misses rows stored as `./src/a.js` before paths were
   * normalized, so do not use it to find a file's rows (no production caller;
   * auto-context filters getByReviewId by normalized path, #647).
   * @param {number} reviewId - Review ID
   * @param {string} file - File path
   * @returns {Promise<Array<Object>>} Array of context file records
   */
  async getByReviewIdAndFile(reviewId, file) {
    return query(this.db, `
      SELECT id, review_id, file, line_start, line_end, label, created_at
      FROM context_files
      WHERE review_id = ? AND file = ?
      ORDER BY line_start
    `, [reviewId, file]);
  }

  /**
   * Update the line range of an existing context file record
   * @param {number} id - Context file record ID
   * @param {number} reviewId - Review ID (ensures update is scoped to the correct review)
   * @param {number} lineStart - New start line number
   * @param {number} lineEnd - New end line number
   * @returns {Promise<boolean>} True if record was updated
   */
  async updateRange(id, reviewId, lineStart, lineEnd) {
    const result = await run(this.db, `
      UPDATE context_files SET line_start = ?, line_end = ? WHERE id = ? AND review_id = ?
    `, [lineStart, lineEnd, id, reviewId]);

    return result.changes > 0;
  }

  /**
   * Remove a context file range by ID, scoped to a specific review
   * @param {number} id - Context file record ID
   * @param {number} reviewId - Review ID (ensures deletion is scoped to the correct review)
   * @returns {Promise<boolean>} True if record was deleted
   */
  async remove(id, reviewId) {
    const result = await run(this.db, `
      DELETE FROM context_files WHERE id = ? AND review_id = ?
    `, [id, reviewId]);

    return result.changes > 0;
  }

  /**
   * Remove all context file ranges for a review
   * @param {number} reviewId - Review ID
   * @returns {Promise<number>} Number of records deleted
   */
  async removeAll(reviewId) {
    const result = await run(this.db, `
      DELETE FROM context_files WHERE review_id = ?
    `, [reviewId]);

    return result.changes;
  }
}

/**
 * HunkSummaryRepository class for managing per-hunk natural-language summary
 * records. Summaries are generated by background AI jobs and keyed by content
 * hash so that unchanged hunks don't get re-enqueued across reloads.
 *
 * Trivial hunks (whitespace, imports, version bumps, etc.) are persisted with
 * `summary_text = NULL` and a non-null `trivial_reason` so the missing-hash
 * lookup treats them as "already known, don't re-enqueue". The frontend hides
 * trivial rows.
 */
class HunkSummaryRepository {
  /**
   * Create a new HunkSummaryRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Get all hunk summary rows for a review, ordered by file_path then id
   * @param {number} reviewId - Review ID
   * @returns {Promise<Array<Object>>} Array of hunk summary rows
   */
  async getByReview(reviewId) {
    return query(
      this.db,
      'SELECT * FROM hunk_summaries WHERE review_id = ? ORDER BY file_path, id',
      [reviewId]
    );
  }

  /**
   * Get all hunk summary rows for a review scoped to a single file path,
   * ordered by id.
   * @param {number} reviewId - Review ID
   * @param {string} filePath - File path to scope to
   * @returns {Promise<Array<Object>>} Array of hunk summary rows
   */
  async getByReviewAndFile(reviewId, filePath) {
    return query(
      this.db,
      'SELECT * FROM hunk_summaries WHERE review_id = ? AND file_path = ? ORDER BY id',
      [reviewId, filePath]
    );
  }

  /**
   * Get hunk summary rows for a specific set of content hashes within a review.
   * Used to identify which hashes already have persisted summaries and which
   * still need to be enqueued.
   * @param {number} reviewId - Review ID
   * @param {Array<string>} hashes - Content hashes to look up
   * @returns {Promise<Array<Object>>} Array of matching hunk summary rows
   */
  async getByHashes(reviewId, hashes) {
    if (!Array.isArray(hashes) || hashes.length === 0) {
      return [];
    }
    const placeholders = hashes.map(() => '?').join(',');
    return query(
      this.db,
      `SELECT * FROM hunk_summaries WHERE review_id = ? AND content_hash IN (${placeholders})`,
      [reviewId, ...hashes]
    );
  }

  /**
   * Insert or update many hunk summary rows in a single transaction.
   * On conflict by (review_id, content_hash), the existing row's mutable
   * fields are overwritten.
   * @param {Array<Object>} rows - Rows to upsert. Each row should have
   *   {review_id, file_path, content_hash, summary_text?, trivial_reason?, provider?, model?}
   * @returns {Promise<number>} Number of rows processed
   */
  async upsertMany(rows) {
    if (!Array.isArray(rows) || rows.length === 0) {
      return 0;
    }
    return withTransaction(this.db, () => {
      const stmt = this.db.prepare(`
        INSERT INTO hunk_summaries (
          review_id, file_path, content_hash, summary_text, trivial_reason, provider, model
        ) VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(review_id, content_hash) DO UPDATE SET
          file_path = excluded.file_path,
          summary_text = excluded.summary_text,
          trivial_reason = excluded.trivial_reason,
          provider = excluded.provider,
          model = excluded.model
      `);
      let count = 0;
      for (const row of rows) {
        if (row.summary_text == null && row.trivial_reason == null) {
          throw new Error(
            `HunkSummaryRepository.upsertMany: row must set summary_text or trivial_reason ` +
            `(review_id=${row.review_id}, content_hash=${row.content_hash})`
          );
        }
        stmt.run(
          row.review_id,
          row.file_path,
          row.content_hash,
          row.summary_text ?? null,
          row.trivial_reason ?? null,
          row.provider ?? null,
          row.model ?? null
        );
        count++;
      }
      return count;
    });
  }

  /**
   * Delete all hunk summary rows for a review
   * @param {number} reviewId - Review ID
   * @returns {Promise<Object>} Run result with `changes` count
   */
  async deleteByReview(reviewId) {
    return run(this.db, 'DELETE FROM hunk_summaries WHERE review_id = ?', [reviewId]);
  }
}

/**
 * TourRepository class for managing per-review guided-tour records. A tour is
 * a single ordered narrative walkthrough (a JSON array of stops). `diff_hash`
 * is a 16-char SHA-256 prefix of the diff text; the tour-generator uses it to
 * detect staleness (when the diff changes, the tour is regenerated).
 *
 * One row per review (review_id is UNIQUE). On regeneration, upsert replaces
 * the existing row.
 */
class TourRepository {
  /**
   * Create a new TourRepository instance
   * @param {Database} db - Database instance
   */
  constructor(db) {
    this.db = db;
  }

  /**
   * Get the tour row for a review.
   * `stops` is returned as a raw JSON string; the caller parses.
   * @param {number} reviewId - Review ID
   * @returns {Promise<Object|undefined>} The tour row or undefined if none
   */
  async get(reviewId) {
    return queryOne(
      this.db,
      'SELECT * FROM tours WHERE review_id = ?',
      [reviewId]
    );
  }

  /**
   * Insert or replace the tour row for a review. `stops` is stored verbatim;
   * the caller is responsible for JSON.stringify.
   * @param {Object} row - { review_id, stops, diff_hash, provider?, model? }
   * @returns {Promise<Object>} Run result with `changes` count
   */
  async upsert(row) {
    if (row.review_id == null) {
      throw new Error('TourRepository.upsert: row.review_id is required');
    }
    return run(
      this.db,
      `
        INSERT INTO tours (review_id, stops, diff_hash, provider, model)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(review_id) DO UPDATE SET
          stops = excluded.stops,
          diff_hash = excluded.diff_hash,
          provider = excluded.provider,
          model = excluded.model,
          created_at = CURRENT_TIMESTAMP
      `,
      [
        row.review_id,
        row.stops,
        row.diff_hash,
        row.provider ?? null,
        row.model ?? null,
      ]
    );
  }

  /**
   * Delete the tour row for a review.
   * @param {number} reviewId - Review ID
   * @returns {Promise<Object>} Run result with `changes` count
   */
  async deleteByReview(reviewId) {
    return run(this.db, 'DELETE FROM tours WHERE review_id = ?', [reviewId]);
  }
}

module.exports = {
  canonicalCommentRow,
  initializeDatabase,
  closeDatabase,
  query,
  queryOne,
  run,
  beginTransaction,
  commit,
  rollback,
  withTransaction,
  getDatabaseStatus,
  getSchemaVersion,
  CURRENT_SCHEMA_VERSION,
  runVersionedMigrations,
  getDbPath,
  WorktreeRepository,
  WorktreePoolRepository,
  RepoSettingsRepository,
  GlobalSettingsRepository,
  ReviewRepository,
  CommentRepository,
  ExternalCommentRepository,
  PRMetadataRepository,
  AnalysisRunRepository,
  GitHubReviewRepository,
  CouncilRepository,
  ChatSnippetRepository,
  ContextFileRepository,
  HunkSummaryRepository,
  TourRepository,
  generateWorktreeId,
  migrateExistingWorktrees,
  shapePublication,
  CommentPostingRepository,
  // Exported for testing only
  _setupSchema: setupSchema,
  _MIGRATIONS: MIGRATIONS,
  MIGRATIONS
};
