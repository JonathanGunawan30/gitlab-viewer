import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fetchMergeRequestData } from '../src/gitlab.js';
import { buildFileTree } from '../src/file-tree.js';

const execFileAsync = promisify(execFile);

function createMockServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer(handler);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({
        server,
        url: `http://127.0.0.1:${addr.port}`
      });
    });
  });
}

describe('Integration: fetchMergeRequestData & Redirect Security', () => {
  test('fetches MR, protects PRIVATE-TOKEN on cross-origin redirect, and deduplicates shared image downloads', async () => {
    const origNoProxy = process.env.NO_PROXY;
    const origNoProxyLower = process.env.no_proxy;
    process.env.NO_PROXY = '127.0.0.1,localhost';
    process.env.no_proxy = '127.0.0.1,localhost';

    let externalHeaders = null;
    let uploadHits = 0;

    const externalSrv = await createMockServer((req, res) => {
      externalHeaders = req.headers;
      res.writeHead(200, { 'Content-Type': 'image/png' });
      res.end(Buffer.from('external-png-bytes'));
    });

    const gitlabSrv = await createMockServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/api/v4/projects/org%2Frepo/merge_requests/42') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          iid: 42,
          title: 'Integration MR',
          state: 'opened',
          detailed_merge_status: 'mergeable',
          source_branch: 'feat/x',
          target_branch: 'main',
          description: 'Desc ![Shot](/uploads/1/shot.png) and ![Redirect](/uploads/1/redirect.png)',
          web_url: `http://127.0.0.1:${gitlabSrv.server.address().port}/org/repo/-/merge_requests/42`
        }));
        return;
      }
      if (u.pathname.endsWith('/raw_diffs')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('diff --git a/src/a.js b/src/a.js\n--- a/src/a.js\n+++ b/src/a.js\n@@ -1 +1 @@\n-a\n+b\n');
        return;
      }
      if (u.pathname.endsWith('/discussions')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'x-next-page': '' });
        res.end(JSON.stringify([
          {
            id: 'd1',
            notes: [
              { id: 'n1', body: 'Note 1 ![Shot](/uploads/1/shot.png)', created_at: '2026-01-01T00:00:00Z' },
              { id: 'n2', body: 'Note 2 ![Shot](/uploads/1/shot.png)', created_at: '2026-01-01T00:01:00Z' }
            ]
          }
        ]));
        return;
      }
      if (u.pathname === '/org/repo/uploads/1/shot.png') {
        uploadHits++;
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from('shot-bytes'));
        return;
      }
      if (u.pathname === '/org/repo/uploads/1/redirect.png') {
        res.writeHead(302, { Location: `${externalSrv.url}/cdn/asset.png` });
        res.end();
        return;
      }
      res.writeHead(404);
      res.end('Not found');
    });

    try {
      const data = await fetchMergeRequestData({
        host: gitlabSrv.url,
        projectEncoded: 'org%2Frepo',
        mrIid: 42,
        token: 'glpat-secret-token'
      });

      assert.equal(data.stats.totalFiles, 1);
      assert.equal(data.stats.totalAdditions, 1);
      assert.equal(data.stats.totalDeletions, 1);
      assert.equal(uploadHits, 1); // Shared cache prevented re-downloading across description + 2 notes
      assert.ok(externalHeaders);
      assert.equal(externalHeaders['private-token'], undefined);
      assert.match(data.mr.description, /data:image\/png;base64,/);
      assert.match(data.discussions[0].notes[0].body, /data:image\/png;base64,/);

      // Verify --no-images mode (includeImages: false) skips image downloads & emits placeholders
      const hitsBeforeNoImages = uploadHits;
      const noImgData = await fetchMergeRequestData({
        host: gitlabSrv.url,
        projectEncoded: 'org%2Frepo',
        mrIid: 42,
        token: 'glpat-secret-token',
        includeImages: false
      });
      assert.equal(uploadHits, hitsBeforeNoImages);
      assert.match(noImgData.mr.description, /\/uploads\/1\/shot\.png/);
    } finally {
      if (origNoProxy === undefined) delete process.env.NO_PROXY;
      else process.env.NO_PROXY = origNoProxy;
      if (origNoProxyLower === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = origNoProxyLower;
      gitlabSrv.server.close();
      externalSrv.server.close();
    }
  });
});

describe('Integration: CLI Execution', () => {
  test('supports config commands and generates HTML file into nested --out directory', async () => {
    const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'glv-cli-test-'));
    const cliPath = path.resolve(process.cwd(), 'bin/cli.js');
    const outHtml = path.join(tempDir, 'nested', 'reports', 'mr-7.html');

    const gitlabSrv = await createMockServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/api/v4/projects/org%2Fapp/merge_requests/7') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          iid: 7,
          title: 'CLI End-to-End MR',
          state: 'opened',
          detailed_merge_status: 'mergeable',
          source_branch: 'feat/cli',
          target_branch: 'main',
          web_url: `${gitlabSrv.url}/org/app/-/merge_requests/7`
        }));
        return;
      }
      if (u.pathname.endsWith('/raw_diffs')) {
        res.writeHead(200, { 'Content-Type': 'text/plain' });
        res.end('diff --git a/index.js b/index.js\n--- a/index.js\n+++ b/index.js\n@@ -1 +1 @@\n-old\n+new\n');
        return;
      }
      if (u.pathname.endsWith('/discussions')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'x-next-page': '' });
        res.end('[]');
        return;
      }
      res.writeHead(404);
      res.end();
    });

    const env = {
      ...process.env,
      GITLAB_VIEWER_CONFIG_DIR: tempDir,
      NO_PROXY: '127.0.0.1,localhost',
      no_proxy: '127.0.0.1,localhost'
    };
    try {
      await execFileAsync(process.execPath, [cliPath, 'config', 'set-token', 'glpat-test-123456'], { env });
      await execFileAsync(process.execPath, [cliPath, 'config', 'set-host', gitlabSrv.url], { env });
      const showRes = await execFileAsync(process.execPath, [cliPath, 'config', 'show'], { env });
      assert.match(showRes.stdout, /glpa\*\*\*\*3456/);

      const runRes = await execFileAsync(
        process.execPath,
        [cliPath, 'org/app!7', '--no-open', '-o', outHtml],
        { env }
      );
      assert.match(runRes.stderr, /MR !7 loaded successfully/);
      assert.match(runRes.stdout, /Status:\s+Mergeable/);
      assert.ok(fs.existsSync(outHtml));
      const html = fs.readFileSync(outHtml, 'utf8');
      assert.match(html, /CLI End-to-End MR/);
    } finally {
      gitlabSrv.server.close();
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });
});

describe('Integration: Client Script Behavior (DOM Stub)', () => {
  function buildDomHarness({ rawDiff, filesMeta, imageDiffs = {}, mrKey = 'test-mr', mrUrl = '#', Diff2HtmlUIClass, IntersectionObserverClass, useFolderTree = false }) {
    const store = new Map();
    let copiedText = '';

    function createMockEl(tag, id = '') {
      const classes = new Set();
      const attrs = {};
      const children = [];
      const el = {
        tagName: tag.toUpperCase(),
        id,
        style: {},
        children,
        checked: false,
        value: '',
        textContent: '',
        innerText: '',
        _innerHTML: '',
        classList: {
          add: (...c) => c.forEach(x => classes.add(x)),
          remove: (...c) => c.forEach(x => classes.delete(x)),
          toggle: (c, force) => {
            if (force === undefined) {
              if (classes.has(c)) { classes.delete(c); return false; }
              classes.add(c); return true;
            }
            if (force) classes.add(c); else classes.delete(c);
            return Boolean(force);
          },
          contains: (c) => classes.has(c)
        },
        setAttribute: (k, v) => { attrs[k] = String(v); },
        getAttribute: (k) => (k in attrs ? attrs[k] : null),
        parentNode: null,
        appendChild: (c) => {
          if (c.parentNode && Array.isArray(c.parentNode.children)) {
            const idx = c.parentNode.children.indexOf(c);
            if (idx !== -1) c.parentNode.children.splice(idx, 1);
          }
          c.parentNode = el;
          children.push(c);
          return c;
        },
        addEventListener: () => {},
        scrollIntoView: () => {},
        getBoundingClientRect: () => ({ width: 320, height: 120 }),
        querySelector: (sel) => queryAllIn(el, sel)[0] || null,
        querySelectorAll: (sel) => queryAllIn(el, sel)
      };
      Object.defineProperty(el, 'firstChild', {
        get: () => children[0] || null
      });
      Object.defineProperty(el, 'innerHTML', {
        get: () => el._innerHTML,
        set: (v) => { el._innerHTML = v; el.children.length = 0; }
      });
      Object.defineProperty(el, 'className', {
        get: () => Array.from(classes).join(' '),
        set: (v) => {
          classes.clear();
          String(v).split(/\s+/).filter(Boolean).forEach(c => classes.add(c));
        }
      });
      return el;
    }

    function matchesSingleSelector(el, sel) {
      if (sel.startsWith('.')) return el.classList.contains(sel.slice(1));
      return false;
    }

    function queryAllIn(root, selector) {
      const selectors = selector.split(',').map(s => s.trim()).filter(Boolean);
      const out = [];
      function walk(node) {
        for (const child of node.children) {
          if (selectors.some(s => matchesSingleSelector(child, s))) {
            out.push(child);
          }
          walk(child);
        }
      }
      walk(root);
      return out;
    }

    const tabChangesBtn = createMockEl('button');
    tabChangesBtn.className = 'tab-item active';
    tabChangesBtn.setAttribute('data-tab', 'changes');
    const tabOverviewBtn = createMockEl('button');
    tabOverviewBtn.className = 'tab-item';
    tabOverviewBtn.setAttribute('data-tab', 'overview');

    const tabChangesContent = createMockEl('div', 'tab-content-changes');
    const diffOutputContainer = createMockEl('div', 'diff-output-container');
    tabChangesContent.appendChild(diffOutputContainer);
    const tabOverviewContent = createMockEl('div', 'tab-content-overview');
    tabOverviewContent.style.display = 'none';

    const sidebarList = createMockEl('ul', 'file-tree-list');
    sidebarList.className = 'file-tree-list view-tree';

    const sidebarItemsByIndex = new Array(filesMeta.length);
    if (useFolderTree) {
      function appendTreeNodes(parentUl, nodes) {
        for (const node of nodes) {
          if (node.type === 'folder') {
            const folderLi = createMockEl('li');
            folderLi.className = 'file-tree-folder';
            folderLi.setAttribute('data-folder-path', node.path);
            folderLi.setAttribute('data-expanded', 'true');

            const row = createMockEl('div');
            row.className = 'file-tree-folder-row';
            row.setAttribute('aria-expanded', 'true');
            folderLi.appendChild(row);

            const childUl = createMockEl('ul');
            childUl.className = 'file-tree-children';
            appendTreeNodes(childUl, node.children);
            folderLi.appendChild(childUl);

            parentUl.appendChild(folderLi);
          } else {
            const li = createMockEl('li');
            li.className = 'file-tree-item';
            li.setAttribute('data-file-index', String(node.fileIndex));
            li.setAttribute('data-filename', node.fullPath);
            const cb = createMockEl('input');
            cb.className = 'file-reviewed-checkbox';
            li.appendChild(cb);
            parentUl.appendChild(li);
            sidebarItemsByIndex[node.fileIndex] = li;
          }
        }
      }
      appendTreeNodes(sidebarList, buildFileTree(filesMeta));
    } else {
      filesMeta.forEach((f, idx) => {
        const li = createMockEl('li');
        li.className = 'file-tree-item';
        li.setAttribute('data-file-index', String(idx));
        li.setAttribute('data-filename', f.name);
        const cb = createMockEl('input');
        cb.className = 'file-reviewed-checkbox';
        li.appendChild(cb);
        sidebarList.appendChild(li);
        sidebarItemsByIndex[idx] = li;
      });
    }
    const sidebarItems = sidebarItemsByIndex;

    const btnViewTree = createMockEl('button', 'btn-view-tree');
    btnViewTree.className = 'btn sidebar-icon-btn active';
    const btnViewFlat = createMockEl('button', 'btn-view-flat');
    btnViewFlat.className = 'btn sidebar-icon-btn';
    const btnToggleAllFolders = createMockEl('button', 'btn-toggle-all-folders');
    btnToggleAllFolders.className = 'btn sidebar-icon-btn';
    const fileTreeEmpty = createMockEl('div', 'file-tree-empty');
    fileTreeEmpty.style.display = 'none';

    const byId = {
      'top-sticky-wrapper': createMockEl('div', 'top-sticky-wrapper'),
      'diff-output-container': diffOutputContainer,
      'btn-side-by-side': createMockEl('button', 'btn-side-by-side'),
      'btn-line-by-line': createMockEl('button', 'btn-line-by-line'),
      'btn-toggle-all-files': createMockEl('button', 'btn-toggle-all-files'),
      'btn-toggle-sidebar': createMockEl('button', 'btn-toggle-sidebar'),
      'btn-view-tree': btnViewTree,
      'btn-view-flat': btnViewFlat,
      'btn-toggle-all-folders': btnToggleAllFolders,
      'file-sidebar': createMockEl('aside', 'file-sidebar'),
      'sidebar-resizer': createMockEl('div', 'sidebar-resizer'),
      'file-filter-input': createMockEl('input', 'file-filter-input'),
      'file-tree-list': sidebarList,
      'file-tree-empty': fileTreeEmpty,
      'reviewed-count': createMockEl('span', 'reviewed-count'),
      'progress-bar-fill': createMockEl('div', 'progress-bar-fill'),
      'tab-content-changes': tabChangesContent,
      'tab-content-overview': tabOverviewContent
    };

    const body = createMockEl('body');
    body.appendChild(tabChangesBtn);
    body.appendChild(tabOverviewBtn);
    body.appendChild(sidebarList);
    body.appendChild(tabChangesContent);
    body.appendChild(tabOverviewContent);

    const mockDocument = {
      documentElement: { style: { setProperty: () => {} } },
      body,
      getElementById: (id) => byId[id] || null,
      createElement: (tag) => createMockEl(tag),
      addEventListener: () => {},
      querySelectorAll: (sel) => queryAllIn(body, sel)
    };

    const clientCode = fs.readFileSync(path.resolve(process.cwd(), 'src/template/client.js'), 'utf8');
    const context = {
      window: {
        innerWidth: 1440,
        addEventListener: () => {},
        __GITLAB_VIEWER_DATA__: { rawDiff, filesMeta, imageDiffs, mrKey, mrUrl }
      },
      document: mockDocument,
      localStorage: {
        getItem: (k) => (store.has(k) ? store.get(k) : null),
        setItem: (k, v) => store.set(k, String(v))
      },
      navigator: {
        clipboard: {
          writeText: async (text) => { copiedText = text; }
        }
      },
      requestAnimationFrame: (fn) => fn(),
      setTimeout,
      ...(IntersectionObserverClass ? { IntersectionObserver: IntersectionObserverClass } : {}),
      Diff2HtmlUI: Diff2HtmlUIClass(mockDocument)
    };

    vm.runInNewContext(clientCode, context);
    return {
      mockDocument,
      byId,
      store,
      sidebarItems,
      tabOverviewBtn,
      tabChangesContent,
      tabOverviewContent,
      getCopiedText: () => copiedText,
      queryAllIn
    };
  }

  test('auto-switches to Changes tab on sidebar click, syncs collapse state, copies clean renamed path, and persists reviewed state', async () => {
    const createMockDiff2Html = (doc) => class {
      constructor(el, diffText) {
        this.el = el;
        this.diffText = diffText;
      }
      draw() {
        const w = doc.createElement('div');
        w.className = 'd2h-file-wrapper';
        w.setAttribute('data-lang', 'js');

        const hdr = doc.createElement('div');
        hdr.className = 'd2h-file-header';
        const nameSpan = doc.createElement('span');
        nameSpan.className = 'd2h-file-name';
        nameSpan.innerText = 'old/name.js → new/renamed.js';
        hdr.appendChild(nameSpan);

        const bodyDiv = doc.createElement('div');
        bodyDiv.className = 'd2h-files-diff';
        w.appendChild(hdr);
        w.appendChild(bodyDiv);
        this.el.appendChild(w);
      }
      highlightCode() {}
    };

    const h = buildDomHarness({
      rawDiff: 'diff --git a/old/name.js b/new/renamed.js\n--- a/old/name.js\n+++ b/new/renamed.js\n@@ -1 +1 @@\n-a\n+b\n',
      filesMeta: [{ name: 'new/renamed.js', oldName: 'old/name.js', newName: 'new/renamed.js', status: 'R', added: 1, deleted: 1 }],
      mrKey: 'https://gitlab.com/org/repo/-/merge_requests/1:abc',
      Diff2HtmlUIClass: createMockDiff2Html
    });

    const [wrapper] = h.mockDocument.querySelectorAll('.d2h-file-wrapper');
    const copyBtn = wrapper.querySelector('.file-actions-container').children[0];
    const collapseBtn = wrapper.querySelector('.btn-collapse-file');
    const diffBody = wrapper.querySelector('.d2h-files-diff');

    await copyBtn.onclick({ stopPropagation: () => {} });
    assert.equal(h.getCopiedText(), 'new/renamed.js');

    collapseBtn.onclick({ stopPropagation: () => {} });
    assert.equal(diffBody.style.display, 'none');
    assert.equal(collapseBtn.textContent, 'Expand');

    h.tabOverviewBtn.onclick();
    assert.equal(h.tabChangesContent.style.display, 'none');
    assert.equal(h.tabOverviewContent.style.display, '');

    h.sidebarItems[0].onclick({ target: { tagName: 'LI' } });
    assert.equal(h.tabChangesContent.style.display, '');
    assert.equal(h.tabOverviewContent.style.display, 'none');
    assert.equal(diffBody.style.display, '');
    assert.equal(collapseBtn.textContent, 'Collapse');

    const cb = h.mockDocument.querySelectorAll('.file-reviewed-checkbox')[0];
    cb.checked = true;
    cb.onchange();
    assert.equal(h.byId['reviewed-count'].textContent, '1 / 1');
    assert.equal(h.store.get('mr-viewer-reviewed:https://gitlab.com/org/repo/-/merge_requests/1:abc'), '["new/renamed.js"]');
  });

  test('large diff mode defers off-screen files, downgrades matching, auto-collapses oversized files, and renders on demand', () => {
    const drawCalls = [];
    const createRecordingDiff2Html = (doc) => class {
      constructor(el, diffText, opts) {
        this.el = el;
        this.diffText = diffText;
        this.opts = opts;
      }
      draw() {
        drawCalls.push({ matching: this.opts.matching, highlight: this.opts.highlight, length: this.diffText.length });
        const w = doc.createElement('div');
        w.className = 'd2h-file-wrapper';
        w.setAttribute('data-lang', 'js');

        const hdr = doc.createElement('div');
        hdr.className = 'd2h-file-header';
        const bodyDiv = doc.createElement('div');
        bodyDiv.className = 'd2h-files-diff';
        w.appendChild(hdr);
        w.appendChild(bodyDiv);
        this.el.appendChild(w);
      }
      highlightCode() {}
    };

    // Build 20 files where file #19 is oversized (>500 lines) -> triggers large diff mode & auto-collapse
    const filesMeta = [];
    const chunks = [];
    for (let i = 0; i < 20; i++) {
      const isOversized = i === 19;
      const added = isOversized ? 600 : 200;
      filesMeta.push({ name: `src/file-${i}.js`, status: 'M', added, deleted: 0 });
      chunks.push(`diff --git a/src/file-${i}.js b/src/file-${i}.js\n--- a/src/file-${i}.js\n+++ b/src/file-${i}.js\n@@ -1 +1 @@\n+line\n`);
    }

    const observedTargets = [];
    let ioCallback = null;
    class MockIntersectionObserver {
      constructor(cb) {
        ioCallback = cb;
      }
      observe(target) { observedTargets.push(target); }
      unobserve() {}
      disconnect() {}
    }

    const h = buildDomHarness({
      rawDiff: chunks.join(''),
      filesMeta,
      Diff2HtmlUIClass: createRecordingDiff2Html
    });
    assert.equal(h.mockDocument.querySelectorAll('.diff-perf-banner').length, 1);
    const wrappers = h.mockDocument.querySelectorAll('.d2h-file-wrapper');
    assert.equal(wrappers.length, 20);
    assert.equal(drawCalls.length, 19);
    assert.ok(drawCalls.every(c => c.matching === 'lines'));

    // Also verify true IntersectionObserver deferral when IntersectionObserver is available
    drawCalls.length = 0;
    const h2 = buildDomHarness({
      rawDiff: chunks.join(''),
      filesMeta,
      Diff2HtmlUIClass: createRecordingDiff2Html,
      IntersectionObserverClass: MockIntersectionObserver
    });
    // Only first 5 non-oversized files rendered eagerly; remaining 14 deferred to IntersectionObserver
    assert.equal(drawCalls.length, 5);
    assert.equal(observedTargets.length, 14);

    // Simulate scrolling file #8 into view
    const target8 = h2.mockDocument.querySelectorAll('.d2h-file-wrapper')[8];
    ioCallback([{ isIntersecting: true, target: target8 }]);
    assert.equal(drawCalls.length, 6);

    // Clicking sidebar item #19 force-renders & expands the oversized file on demand
    h2.sidebarItems[19].onclick({ target: { tagName: 'LI' } });
    assert.equal(drawCalls.length, 7);
    assert.equal(drawCalls[6].matching, 'lines');
  });

  test('folder tree supports collapsing/expanding, search auto-expansion, and switching between tree and flat list views', () => {
    const createSimpleDiff2Html = (doc) => class {
      constructor(el) { this.el = el; }
      draw() {
        const w = doc.createElement('div');
        w.className = 'd2h-file-wrapper';
        const hdr = doc.createElement('div');
        hdr.className = 'd2h-file-header';
        const bodyDiv = doc.createElement('div');
        bodyDiv.className = 'd2h-files-diff';
        w.appendChild(hdr);
        w.appendChild(bodyDiv);
        this.el.appendChild(w);
      }
      highlightCode() {}
    };

    const filesMeta = [
      { name: 'README.md', status: 'M', added: 1, deleted: 0 },
      { name: 'src/template/client.js', status: 'M', added: 5, deleted: 2 },
      { name: 'src/generator.js', status: 'M', added: 3, deleted: 1 }
    ];
    const rawDiff = filesMeta
      .map(f => `diff --git a/${f.name} b/${f.name}\n--- a/${f.name}\n+++ b/${f.name}\n@@ -1 +1 @@\n-a\n+b\n`)
      .join('');

    const h = buildDomHarness({
      rawDiff,
      filesMeta,
      Diff2HtmlUIClass: createSimpleDiff2Html,
      useFolderTree: true
    });

    const folders = h.mockDocument.querySelectorAll('.file-tree-folder');
    assert.equal(folders.length, 2); // 'src' and 'src/template'
    const srcFolder = folders[0];
    const templateFolder = folders[1];
    const templateRow = templateFolder.querySelector('.file-tree-folder-row');

    // Toggle individual folder collapse/expand
    templateRow.onclick();
    assert.equal(templateFolder.getAttribute('data-expanded'), 'false');
    assert.equal(templateRow.getAttribute('aria-expanded'), 'false');

    // Collapse all folders button collapses remaining expanded folder ('src')
    const toggleAllBtn = h.byId['btn-toggle-all-folders'];
    toggleAllBtn.onclick();
    assert.equal(srcFolder.getAttribute('data-expanded'), 'false');
    assert.equal(templateFolder.getAttribute('data-expanded'), 'false');
    assert.equal(toggleAllBtn.classList.contains('is-all-collapsed'), true);

    // Search for 'client' auto-expands ancestor folders without clobbering manual collapsed state after clear
    const searchInput = h.byId['file-filter-input'];
    searchInput.value = 'client';
    searchInput.oninput();
    assert.equal(srcFolder.style.display, '');
    assert.equal(templateFolder.style.display, '');
    assert.equal(srcFolder.classList.contains('search-expanded'), true);
    assert.equal(templateFolder.classList.contains('search-expanded'), true);
    assert.equal(h.sidebarItems[1].style.display, '');
    assert.equal(h.sidebarItems[0].style.display, 'none');
    assert.equal(h.sidebarItems[2].style.display, 'none');

    // Unmatched search shows empty message
    searchInput.value = 'nonexistent-xyz';
    searchInput.oninput();
    assert.equal(h.byId['file-tree-empty'].style.display, '');
    assert.equal(srcFolder.style.display, 'none');

    // Clearing search restores prior manual collapsed state
    searchInput.value = '';
    searchInput.oninput();
    assert.equal(h.byId['file-tree-empty'].style.display, 'none');
    assert.equal(srcFolder.classList.contains('search-expanded'), false);
    assert.equal(srcFolder.getAttribute('data-expanded'), 'false');

    // Expand all folders via toggle button
    toggleAllBtn.onclick();
    assert.equal(srcFolder.getAttribute('data-expanded'), 'true');
    assert.equal(templateFolder.getAttribute('data-expanded'), 'true');
    assert.equal(toggleAllBtn.classList.contains('is-all-collapsed'), false);

    // Switch to Flat view and verify order & localStorage persistence
    h.byId['btn-view-flat'].onclick();
    assert.equal(h.store.get('mr-viewer-file-view-mode'), 'flat');
    assert.equal(h.byId['file-tree-list'].classList.contains('view-flat'), true);
    assert.equal(toggleAllBtn.style.display, 'none');
    const flatFileChildren = h.byId['file-tree-list'].children.filter(c => c.classList.contains('file-tree-item'));
    assert.deepEqual(flatFileChildren.map(c => c.getAttribute('data-file-index')), ['0', '1', '2']);

    // Switch back to Tree view and verify original nested hierarchy is restored
    h.byId['btn-view-tree'].onclick();
    assert.equal(h.store.get('mr-viewer-file-view-mode'), 'tree');
    assert.equal(h.byId['file-tree-list'].classList.contains('view-tree'), true);
    assert.equal(toggleAllBtn.style.display, '');
    assert.equal(srcFolder.parentNode, h.byId['file-tree-list']);
    assert.equal(h.sidebarItems[0].parentNode, h.byId['file-tree-list']);
    assert.equal(h.sidebarItems[1].parentNode, templateFolder.querySelector('.file-tree-children'));
    assert.equal(h.sidebarItems[2].parentNode, srcFolder.querySelector('.file-tree-children'));

    // Clicking file item inside collapsed folder expands ancestor folder and sets active
    toggleAllBtn.onclick(); // collapse all
    assert.equal(templateFolder.getAttribute('data-expanded'), 'false');
    h.sidebarItems[1].onclick({ target: { tagName: 'LI' } });
    assert.equal(srcFolder.getAttribute('data-expanded'), 'true');
    assert.equal(templateFolder.getAttribute('data-expanded'), 'true');
    assert.equal(h.sidebarItems[1].classList.contains('active'), true);
  });
});
