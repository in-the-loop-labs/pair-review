// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
/**
 * Council Routes
 *
 * CRUD endpoints for managing Review Council configurations.
 * Councils define multi-voice, multi-provider analysis configurations
 * that run in parallel and consolidate results.
 */

const express = require('express');
const { v4: uuidv4 } = require('uuid');
const logger = require('../utils/logger');
const { CouncilRepository } = require('../database');
const { COUNCIL_TYPES, validateCouncilConfig } = require('../councils/council-validation');
const { isFileCouncilId, councilFileName } = require('../councils/council-files');

const router = express.Router();

const TYPE_ERROR = 'type must be "council" or "advanced"';

/** Councils from files change only through their file. */
function refuseFileCouncil(req, res, next) {
  const { id } = req.params;
  if (!isFileCouncilId(id)) return next();
  res.status(403).json({ error: `This council comes from the file ${councilFileName(id)}. Change that file instead.` });
}

/**
 * GET /api/councils — List all saved councils
 */
router.get('/api/councils', async (req, res) => {
  try {
    const db = req.app.get('db');
    const councilRepo = new CouncilRepository(db);
    const councils = await councilRepo.list();

    res.json({ councils });
  } catch (error) {
    logger.error('Error listing councils:', error);
    res.status(500).json({ error: 'Failed to list councils' });
  }
});

/**
 * GET /api/councils/:id — Get a specific council
 */
router.get('/api/councils/:id', async (req, res) => {
  try {
    const { id } = req.params;
    const db = req.app.get('db');
    const councilRepo = new CouncilRepository(db);
    const council = await councilRepo.getById(id);

    if (!council) {
      return res.status(404).json({ error: 'Council not found' });
    }

    res.json({ council });
  } catch (error) {
    logger.error('Error fetching council:', error);
    res.status(500).json({ error: 'Failed to fetch council' });
  }
});

/**
 * POST /api/councils — Create a new council
 */
router.post('/api/councils', async (req, res) => {
  try {
    const { name, config, type = 'advanced' } = req.body || {};

    if (typeof name !== 'string' || !name.trim()) {
      return res.status(400).json({ error: 'name is required' });
    }

    if (!config) {
      return res.status(400).json({ error: 'config is required' });
    }

    if (!COUNCIL_TYPES.includes(type)) {
      return res.status(400).json({ error: TYPE_ERROR });
    }
    const validationError = validateCouncilConfig(config, type);
    if (validationError) {
      return res.status(400).json({ error: validationError });
    }

    const db = req.app.get('db');
    const councilRepo = new CouncilRepository(db);
    const id = uuidv4();
    const council = await councilRepo.create({ id, name: name.trim(), config, type });

    res.status(201).json({ council });
  } catch (error) {
    logger.error('Error creating council:', error);
    res.status(500).json({ error: 'Failed to create council' });
  }
});

/**
 * PUT /api/councils/:id — Update a council
 */
router.put('/api/councils/:id', refuseFileCouncil, async (req, res) => {
  try {
    const { id } = req.params;
    const { name, config, type } = req.body || {};

    const db = req.app.get('db');
    const councilRepo = new CouncilRepository(db);

    // Verify council exists
    const existing = await councilRepo.getById(id);
    if (!existing) {
      return res.status(404).json({ error: 'Council not found' });
    }

    if (type !== undefined && !COUNCIL_TYPES.includes(type)) {
      return res.status(400).json({ error: TYPE_ERROR });
    }

    // Validate config if provided
    if (config !== undefined) {
      // A PUT might update config without changing type, so use the effective type:
      // prefer the explicitly provided type, fall back to the existing record's type
      const effectiveType = type !== undefined ? type : existing.type;
      const validationError = validateCouncilConfig(config, effectiveType);
      if (validationError) {
        return res.status(400).json({ error: validationError });
      }
    } else if (type !== undefined && type !== existing.type) {
      // Type is changing without a new config — validate existing config against the new type
      const validationError = validateCouncilConfig(existing.config, type);
      if (validationError) {
        return res.status(400).json({ error: `Existing config is incompatible with type '${type}': ${validationError}` });
      }
    }

    const updates = {};
    if (name !== undefined) {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed) {
        return res.status(400).json({ error: 'name cannot be empty' });
      }
      updates.name = trimmed;
    }
    if (config !== undefined) updates.config = config;
    if (type !== undefined) updates.type = type;

    await councilRepo.update(id, updates);
    const updated = await councilRepo.getById(id);

    res.json({ council: updated });
  } catch (error) {
    logger.error('Error updating council:', error);
    res.status(500).json({ error: 'Failed to update council' });
  }
});

/**
 * DELETE /api/councils/:id — Delete a council
 */
router.delete('/api/councils/:id', refuseFileCouncil, async (req, res) => {
  try {
    const { id } = req.params;
    const db = req.app.get('db');
    const councilRepo = new CouncilRepository(db);

    const existed = await councilRepo.delete(id);
    if (!existed) {
      return res.status(404).json({ error: 'Council not found' });
    }

    res.json({ success: true });
  } catch (error) {
    logger.error('Error deleting council:', error);
    res.status(500).json({ error: 'Failed to delete council' });
  }
});

module.exports = router;
