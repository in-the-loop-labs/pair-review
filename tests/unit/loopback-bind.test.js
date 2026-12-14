// Copyright 2026 Tim Perkins (tjwp) | SPDX-License-Identifier: Apache-2.0
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
const http = require('http');
const fs = require('fs').promises;
const os = require('os');
const path = require('path');
const express = require('express');

const { DEFAULT_CONFIG, validateHost, loadConfig } = require('../../src/config');
const { getEntry } = require('../../src/settings/registry');
const { findAvailablePort } = require('../../src/server');
const { detectRunningServer } = require('../../src/single-port');
const { GlobalSettingsService } = require('../../src/settings/global-settings-service');
const { createTestDatabase, closeTestDatabase } = require('../utils/schema');

describe('loopback bind configuration', () => {
  it('defaults host to 127.0.0.1 in DEFAULT_CONFIG and settings registry', () => {
    expect(DEFAULT_CONFIG.host).toBe('127.0.0.1');
    const entry = getEntry('host');
    expect(entry).not.toBeNull();
    expect(entry.default).toBe('127.0.0.1');
    expect(entry.editable).toBe(false);
    expect(entry.group).toBe('readonly');
    expect(entry.envVar).toBe('PAIR_REVIEW_HOST');
  });

  it('validates bind hosts', () => {
    expect(validateHost('127.0.0.1')).toBe(true);
    expect(validateHost('::1')).toBe(true);
    expect(validateHost('localhost')).toBe(true);
    expect(validateHost('0.0.0.0')).toBe(true);

    expect(validateHost('')).toBe(false);
    expect(validateHost('   ')).toBe(false);
    expect(validateHost('127.0.0.1 8080')).toBe(false);
    expect(validateHost('127.0.0.1\n')).toBe(false);
    expect(validateHost('127.0.0.1\x00')).toBe(false);
    expect(validateHost(null)).toBe(false);
    expect(validateHost(undefined)).toBe(false);
    expect(validateHost(127)).toBe(false);
  });

  describe('loadConfig host resolution', () => {
    let originalHostEnv;
    let readFileSpy;
    let mkdirSpy;
    let exitSpy;

    beforeEach(() => {
      originalHostEnv = process.env.PAIR_REVIEW_HOST;
      delete process.env.PAIR_REVIEW_HOST;
      mkdirSpy = vi.spyOn(fs, 'mkdir').mockResolvedValue(undefined);
      exitSpy = vi.spyOn(process, 'exit').mockImplementation((code) => {
        throw new Error(`process.exit(${code})`);
      });
    });

    afterEach(() => {
      if (originalHostEnv === undefined) {
        delete process.env.PAIR_REVIEW_HOST;
      } else {
        process.env.PAIR_REVIEW_HOST = originalHostEnv;
      }
      readFileSpy?.mockRestore();
      mkdirSpy.mockRestore();
      exitSpy.mockRestore();
    });

    function mockGlobalConfig(globalObj, localObj = null) {
      const configDir = path.join(os.homedir(), '.pair-review');
      const globalFile = path.join(configDir, 'config.json');
      const localFile = path.join(configDir, 'config.local.json');
      readFileSpy = vi.spyOn(fs, 'readFile').mockImplementation(async (filePath) => {
        const p = String(filePath);
        if (localObj && p === localFile) {
          return JSON.stringify(localObj);
        }
        if (p === globalFile) {
          return JSON.stringify(globalObj);
        }
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      });
    }

    it('defaults to 127.0.0.1 when config omits host', async () => {
      mockGlobalConfig({ port: 7247 });
      const { config } = await loadConfig();
      expect(config.host).toBe('127.0.0.1');
    });

    it('reads host from config files', async () => {
      mockGlobalConfig({ port: 7247 }, { host: '::1' });
      const { config } = await loadConfig();
      expect(config.host).toBe('::1');
    });

    it('lets PAIR_REVIEW_HOST override config layers', async () => {
      process.env.PAIR_REVIEW_HOST = '0.0.0.0';
      mockGlobalConfig({ port: 7247, host: '127.0.0.1' }, { host: '::1' });
      const { config } = await loadConfig();
      expect(config.host).toBe('0.0.0.0');
    });

    it('exits on invalid PAIR_REVIEW_HOST', async () => {
      process.env.PAIR_REVIEW_HOST = '127.0.0.1 bad';
      mockGlobalConfig({ port: 7247 });
      await expect(loadConfig()).rejects.toThrow('process.exit(1)');
    });

    it('exits on invalid host in config', async () => {
      mockGlobalConfig({ port: 7247, host: ' ' });
      await expect(loadConfig()).rejects.toThrow('process.exit(1)');
    });

    it('exits on an invalid host in config even when PAIR_REVIEW_HOST is valid', async () => {
      // A final host ignores the env var, so the file value must be valid on its own.
      process.env.PAIR_REVIEW_HOST = '127.0.0.1';
      mockGlobalConfig({ port: 7247, host: '', final: ['host'] });
      await expect(loadConfig()).rejects.toThrow('process.exit(1)');
    });
  });

  // startServer binds globalSettings.resolve('host'), so these pin the host it binds.
  describe('effective host (GlobalSettingsService.resolve)', () => {
    let db;
    let originalHostEnv;

    beforeEach(() => {
      db = createTestDatabase();
      originalHostEnv = process.env.PAIR_REVIEW_HOST;
      delete process.env.PAIR_REVIEW_HOST;
    });

    afterEach(() => {
      if (originalHostEnv === undefined) delete process.env.PAIR_REVIEW_HOST;
      else process.env.PAIR_REVIEW_HOST = originalHostEnv;
      closeTestDatabase(db);
    });

    function resolveHost(layerData) {
      const layers = [
        { name: 'default', data: { ...DEFAULT_CONFIG } },
        { name: 'managed', data: layerData }
      ];
      const svc = new GlobalSettingsService({ db, baseConfig: { ...DEFAULT_CONFIG, ...layerData }, layers });
      return svc.resolve('host');
    }

    it('lets PAIR_REVIEW_HOST override the config files', () => {
      process.env.PAIR_REVIEW_HOST = '0.0.0.0';
      expect(resolveHost({ host: '::1' })).toEqual({ value: '0.0.0.0', source: 'env' });
    });

    it('ignores PAIR_REVIEW_HOST when host is locked as final', () => {
      process.env.PAIR_REVIEW_HOST = '0.0.0.0';
      expect(resolveHost({ host: '127.0.0.1', final: ['host'] })).toEqual({ value: '127.0.0.1', source: 'managed' });
      expect(resolveHost({ host: '127.0.0.1', final: ['readonly'] })).toEqual({ value: '127.0.0.1', source: 'managed' });
    });
  });

  describe('loopback binding behavior', () => {
    it('findAvailablePort skips a port occupied on 127.0.0.1 and binds loopback', async () => {
      const blocker = http.createServer((req, res) => res.end('busy'));
      await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
      const busyPort = blocker.address().port;

      try {
        const app = express();
        const foundPort = await findAvailablePort(app, busyPort, 10, '127.0.0.1');
        expect(foundPort).toBeGreaterThan(busyPort);
      } finally {
        await new Promise((resolve) => blocker.close(resolve));
      }
    });

    it('a 127.0.0.1-bound server listens on 127.0.0.1 and answers detectRunningServer on localhost', async () => {
      const app = express();
      app.get('/health', (_req, res) => res.json({ service: 'pair-review', version: '5.6.2' }));

      const srv = await new Promise((resolve) => {
        const s = app.listen(0, '127.0.0.1', () => resolve(s));
      });

      try {
        const addr = srv.address();
        expect(addr.address).toBe('127.0.0.1');
        const detected = await detectRunningServer(addr.port);
        expect(detected).toEqual({ running: true, isPairReview: true, version: '5.6.2' });
      } finally {
        await new Promise((resolve) => srv.close(resolve));
      }
    });
  });
});
