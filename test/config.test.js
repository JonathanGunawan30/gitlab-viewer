import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { getConfig, saveConfig, resolveToken, resolveHost } from '../src/config.js';

describe('Config Management', () => {
  let tempDir;
  let origConfigDir;
  let origToken;
  let origHost;

  beforeEach(() => {
    origConfigDir = process.env.GITLAB_VIEWER_CONFIG_DIR;
    origToken = process.env.GITLAB_TOKEN;
    origHost = process.env.GITLAB_HOST;

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glv-config-test-'));
    process.env.GITLAB_VIEWER_CONFIG_DIR = tempDir;
    delete process.env.GITLAB_TOKEN;
    delete process.env.GITLAB_HOST;
  });

  afterEach(() => {
    if (origConfigDir === undefined) delete process.env.GITLAB_VIEWER_CONFIG_DIR;
    else process.env.GITLAB_VIEWER_CONFIG_DIR = origConfigDir;

    if (origToken === undefined) delete process.env.GITLAB_TOKEN;
    else process.env.GITLAB_TOKEN = origToken;

    if (origHost === undefined) delete process.env.GITLAB_HOST;
    else process.env.GITLAB_HOST = origHost;

    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  test('saves and merges config values cleanly', () => {
    assert.deepEqual(getConfig(), {});
    saveConfig({ token: 'glpat-12345' });
    saveConfig({ host: 'https://gitlab.internal.local' });

    const conf = getConfig();
    assert.equal(conf.token, 'glpat-12345');
    assert.equal(conf.host, 'https://gitlab.internal.local');
  });

  test('resolves token by precedence: CLI > env > config > null', () => {
    assert.equal(resolveToken(), null);

    saveConfig({ token: 'from-config' });
    assert.equal(resolveToken(), 'from-config');

    process.env.GITLAB_TOKEN = 'from-env';
    assert.equal(resolveToken(), 'from-env');

    assert.equal(resolveToken('  from-cli  '), 'from-cli');
  });

  test('resolves host by precedence and strips trailing slashes', () => {
    assert.equal(resolveHost(), 'https://gitlab.com');

    saveConfig({ host: 'https://git.corp.local///' });
    assert.equal(resolveHost(), 'https://git.corp.local');

    process.env.GITLAB_HOST = 'https://env.corp.local/';
    assert.equal(resolveHost(), 'https://env.corp.local');

    assert.equal(resolveHost('https://cli.corp.local/'), 'https://cli.corp.local');
  });
});
