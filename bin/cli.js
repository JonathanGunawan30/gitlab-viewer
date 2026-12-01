#!/usr/bin/env node

import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';
import readline from 'node:readline/promises';
import { Command } from 'commander';
import chalk from 'chalk';
import ora from 'ora';
import open from 'open';

import { resolveToken, resolveHost, saveConfig, getConfig } from '../src/config.js';
import { parseGitLabInput } from '../src/parser.js';
import { fetchMergeRequestData } from '../src/gitlab.js';
import { generateViewerHtml, resolveMergeabilityStatus } from '../src/generator.js';

const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'));

/**
 * Prompts for a sensitive value (PAT) while masking typed characters on TTY terminals.
 * Falls back to standard readline on non-TTY streams.
 * @param {string} promptText
 * @returns {Promise<string>}
 */
async function promptSecret(promptText) {
  if (!process.stdin.isTTY || !process.stdout.isTTY || typeof process.stdin.setRawMode !== 'function') {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    try {
      return await rl.question(promptText);
    } finally {
      rl.close();
    }
  }

  return new Promise((resolve, reject) => {
    const stdin = process.stdin;
    const stdout = process.stdout;
    let value = '';
    const wasRaw = stdin.isRaw;

    stdout.write(promptText);
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding('utf8');

    const cleanup = () => {
      stdin.removeListener('data', onData);
      stdin.setRawMode(Boolean(wasRaw));
      stdin.pause();
    };

    const onData = (chunk) => {
      for (const ch of chunk) {
        if (ch === '\r' || ch === '\n') {
          cleanup();
          stdout.write('\n');
          resolve(value);
          return;
        }
        if (ch === '\u0003') {
          cleanup();
          stdout.write('\n');
          reject(new Error('Prompt cancelled by user.'));
          return;
        }
        if (ch === '\u007f' || ch === '\b') {
          if (value.length > 0) {
            value = value.slice(0, -1);
            stdout.write('\b \b');
          }
          continue;
        }
        if (ch >= ' ') {
          value += ch;
          stdout.write('*');
        }
      }
    };

    stdin.on('data', onData);
  });
}

const program = new Command();

program
  .name('mr-view')
  .description('Ultra-lightweight private GitLab MR diff viewer CLI with zero server overhead')
  .version(pkg.version);

// ==========================================
// Config Subcommands
// ==========================================
const configCmd = program.command('config').description('Manage CLI configuration (token, default host)');

configCmd
  .command('set-token <token>')
  .description('Save your GitLab Personal Access Token (PAT)')
  .action((token) => {
    const cleanToken = token.trim();
    if (!cleanToken) {
      console.error(chalk.red('✖ Token cannot be empty.'));
      process.exit(1);
    }
    saveConfig({ token: cleanToken });
    console.log(chalk.green('✔ GitLab Personal Access Token saved successfully!'));
  });

configCmd
  .command('set-host <host>')
  .description('Set default GitLab host (e.g. https://gitlab.mycompany.com)')
  .action((host) => {
    const cleanHost = host.trim().replace(/\/+$/, '');
    if (!cleanHost) {
      console.error(chalk.red('✖ Host cannot be empty.'));
      process.exit(1);
    }
    saveConfig({ host: cleanHost });
    console.log(chalk.green(`✔ Default GitLab Host saved: ${chalk.bold(cleanHost)}`));
  });

configCmd
  .command('show')
  .description('View current configuration')
  .action(() => {
    const conf = getConfig();
    const token = conf.token || '';
    const masked = token.length > 8
      ? token.slice(0, 4) + '****' + token.slice(-4)
      : (token ? '****' : '(not set)');

    console.log(chalk.bold('\nGitLab Viewer Configuration:'));
    console.log(`  Token:        ${chalk.cyan(masked)}`);
    console.log(`  Default Host: ${chalk.cyan(conf.host || 'https://gitlab.com (default)')}\n`);
  });

// ==========================================
// Main View Action
// ==========================================
program
  .argument('[url]', 'GitLab Merge Request URL or ref (e.g. https://gitlab.com/group/repo/-/merge_requests/42)')
  .option('-t, --token <token>', 'GitLab Personal Access Token (overrides saved config)')
  .option('-H, --host <host>', 'GitLab host (defaults to URL origin or saved config)')
  .option('-o, --out <path>', 'Output custom file path instead of temp preview file')
  .option('--no-open', 'Generate HTML file without automatically opening browser')
  .option('--no-images', 'Skip downloading images and render fast lightweight placeholders')
  .action(async (inputUrl, options) => {
    let spinner = null;
    try {
      // 1. Check or prompt for URL if omitted
      let targetUrl = inputUrl;
      if (!targetUrl) {
        const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
        try {
          targetUrl = await rl.question(chalk.yellow('? Paste GitLab Merge Request URL: '));
        } finally {
          rl.close();
        }
        if (!targetUrl || !targetUrl.trim()) {
          console.log(chalk.red('✖ URL is required. Exiting.'));
          process.exit(1);
        }
      }

      // 2. Resolve Host & Parse URL
      const defaultHost = resolveHost(options.host);
      const parsed = parseGitLabInput(targetUrl, defaultHost);

      // 3. Resolve Token
      let token = resolveToken(options.token);
      if (!token) {
        console.log(chalk.yellow('\nGitLab Personal Access Token not found.'));
        token = await promptSecret(chalk.cyan('? Enter your GitLab Personal Access Token (PAT): '));

        if (!token || !token.trim()) {
          console.log(chalk.red('✖ Token is required to access private repositories. Exiting.'));
          process.exit(1);
        }
        token = token.trim();
        saveConfig({ token });
        console.log(chalk.green('✔ Token saved to config for future use.\n'));
      }

      // 4. Fetch MR Data with Loading Spinner
      spinner = ora({
        text: `Fetching MR !${parsed.mrIid} from ${parsed.host} (${parsed.projectPath})...`,
        color: 'cyan'
      }).start();

      const mrData = await fetchMergeRequestData({
        host: parsed.host,
        projectEncoded: parsed.projectEncoded,
        mrIid: parsed.mrIid,
        token,
        includeImages: options.images !== false,
        onProgress: (msg) => {
          spinner.text = msg;
        }
      });

      spinner.text = 'Compiling diffs and generating high-contrast viewer...';

      // 5. Generate Standalone HTML Viewer (reusing precomputed stats)
      const html = generateViewerHtml(mrData);
      const stats = mrData.stats;

      // 6. Write File (Auto-overwrite single temp file to avoid junk accumulation)
      const outputPath = options.out
        ? path.resolve(process.cwd(), options.out)
        : path.join(os.tmpdir(), 'gitlab-viewer-preview.html');

      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, html, 'utf8');

      spinner.succeed(
        chalk.green(`MR !${parsed.mrIid} loaded successfully: `) +
        chalk.bold(`"${mrData.mr.title}"`)
      );

      if (mrData.hasOverflow) {
        console.log(chalk.yellow('   ⚠ Warning: Some changes or files were truncated or collapsed by GitLab limits.'));
      }
      if (mrData.hasPartialDiscussions) {
        console.log(chalk.yellow('   ⚠ Warning: Could not fetch all discussion comments (some comments may be missing).'));
      }
      if (mrData.skippedImageCount > 0) {
        console.log(chalk.yellow(`   ⚠ Warning: ${mrData.skippedImageCount} image preview(s) skipped (40-image limit).`));
      }
      const failedImageErrors = Object.values(mrData.imageDiffs || {})
        .flatMap(d => [d.afterError, d.beforeError])
        .filter(Boolean);
      if (failedImageErrors.length > 0) {
        console.log(chalk.yellow(`   ⚠ Warning: Some image previews failed to load (${failedImageErrors[0]}).`));
      }

      const mergeability = resolveMergeabilityStatus(mrData.mr);
      const mergeabilityLine = mergeability
        ? `   Status:   ${chalk.bold(mergeability.label)}\n`
        : '';

      // Print quick summary stats
      console.log(
        mergeabilityLine +
        `   Branch:   ${chalk.cyan(mrData.mr.source_branch)} → ${chalk.cyan(mrData.mr.target_branch)}\n` +
        `   Changes:  ${chalk.bold(stats.totalFiles)} files (${chalk.green('+' + stats.totalAdditions)} / ${chalk.red('-' + stats.totalDeletions)})\n` +
        `   Preview:  ${chalk.dim(outputPath)}`
      );

      // 7. Auto-open in Browser
      if (options.open !== false) {
        try {
          await open(outputPath);
          console.log(chalk.green('✔ Opened in default browser.\n'));
        } catch (openErr) {
          console.log(chalk.yellow(`   ⚠ Could not launch browser automatically (${openErr.message}). Open the preview file manually.\n`));
        }
      }

      // 8. Immediate Exit (Zero lingering process, Zero RAM usage)
      process.exit(0);
    } catch (err) {
      if (spinner && spinner.isSpinning) {
        spinner.fail(chalk.red('Failed to load Merge Request'));
      }
      console.error(chalk.red(`\n✖ Error: ${err.message}\n`));
      process.exit(1);
    }
  });

program.parse(process.argv);
