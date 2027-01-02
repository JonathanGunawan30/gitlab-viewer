import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {
  validateGitLabHostUrl,
  computePerFileDiffHashes,
  rewriteMarkdownImagesForProxy,
  listMergeRequests,
  fetchMergeRequestSnapshot,
  listGitLabIssues,
  fetchGitLabUploadBinary
} from '../src/gitlab.js';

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

describe('Web API: SSRF validation', () => {
  test('allows standard https GitLab hosts and strips trailing slashes', () => {
    assert.equal(validateGitLabHostUrl('https://gitlab.com/'), 'https://gitlab.com');
    assert.equal(validateGitLabHostUrl('https://git.corp.example/gitlab///'), 'https://git.corp.example/gitlab');
  });

  test('blocks cloud metadata addresses unconditionally', () => {
    assert.throws(() => validateGitLabHostUrl('http://169.254.169.254'), /metadata/i);
    assert.throws(() => validateGitLabHostUrl('http://metadata.google.internal'), /metadata/i);
  });

  test('blocks embedded credentials, non-http protocols, and private hosts when K_SERVICE is set', () => {
    assert.throws(() => validateGitLabHostUrl('https://user:pass@gitlab.com'), /credentials/i);
    assert.throws(() => validateGitLabHostUrl('ftp://gitlab.com'), /http:\/\/ or https:\/\//i);

    const prev = process.env.K_SERVICE;
    process.env.K_SERVICE = 'gitlab-viewer';
    try {
      assert.throws(() => validateGitLabHostUrl('http://127.0.0.1:8080'), /not allowed in hosted mode/i);
      assert.throws(() => validateGitLabHostUrl('http://10.0.0.5'), /not allowed in hosted mode/i);
      assert.throws(() => validateGitLabHostUrl('http://localhost:3000'), /not allowed in hosted mode/i);
      assert.equal(validateGitLabHostUrl('https://gitlab.com'), 'https://gitlab.com');
    } finally {
      if (prev === undefined) delete process.env.K_SERVICE;
      else process.env.K_SERVICE = prev;
    }
  });
});

describe('Web API: diff hashes & proxy image rewriting', () => {
  test('computePerFileDiffHashes produces stable per-file hashes and detects changes', () => {
    const diffA = [
      'diff --git a/src/a.js b/src/a.js',
      '--- a/src/a.js',
      '+++ b/src/a.js',
      '@@ -1 +1 @@',
      '-old',
      '+new',
      'diff --git a/src/b.js b/src/b.js',
      '--- a/src/b.js',
      '+++ b/src/b.js',
      '@@ -1 +1 @@',
      '-x',
      '+y'
    ].join('\n');

    const diffB = diffA.replace('+y', '+z');
    const hashesA = computePerFileDiffHashes(diffA).hashByName;
    const hashesB = computePerFileDiffHashes(diffB).hashByName;

    assert.equal(hashesA['src/a.js'], hashesB['src/a.js']);
    assert.notEqual(hashesA['src/b.js'], hashesB['src/b.js']);
    assert.match(hashesA['src/a.js'], /^[a-f0-9]{16}$/);
  });

  test('rewriteMarkdownImagesForProxy rewrites only same-origin GitLab images', () => {
    const html = [
      '<p><img src="https://gitlab.example.com/org/app/uploads/abc/shot.png" alt="Shot"></p>',
      '<p><img src="https://cdn.other.com/public.png" alt="External"></p>',
      '<p><img src="data:image/png;base64,AAAA" alt="Inline"></p>'
    ].join('\n');
    const out = rewriteMarkdownImagesForProxy(html, 'https://gitlab.example.com');
    assert.match(out, /data-gitlab-proxy-path="\/org\/app\/uploads\/abc\/shot\.png"/);
    assert.match(out, /src="https:\/\/cdn\.other\.com\/public\.png"/);
    assert.match(out, /src="data:image\/png;base64,AAAA"/);
  });
});

describe('Web API: MR listing, ETag snapshots, Issues listing & upload guard', () => {
  test('lists MRs with filters, supports 304 Not Modified snapshots, and lists issues', async () => {
    const origNoProxy = process.env.NO_PROXY;
    const origNoProxyLower = process.env.no_proxy;
    process.env.NO_PROXY = '127.0.0.1,localhost';
    process.env.no_proxy = '127.0.0.1,localhost';

    let seenMrQuery = '';
    const srv = await createMockServer((req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname === '/api/v4/projects/org%2Frepo/merge_requests') {
        seenMrQuery = u.search;
        res.writeHead(200, {
          'Content-Type': 'application/json',
          'x-page': '1',
          'x-per-page': '20',
          'x-total': '1',
          'x-total-pages': '1'
        });
        res.end(JSON.stringify([{
          id: 100,
          iid: 7,
          project_id: 5,
          title: 'Merged historical MR',
          state: 'merged',
          source_branch: 'feat/old',
          target_branch: 'main',
          author: { id: 1, name: 'Ana', username: 'ana' },
          references: { full: 'org/repo!7' },
          updated_at: '2026-12-01T10:00:00Z'
        }]));
        return;
      }
      if (u.pathname === '/api/v4/projects/org%2Frepo/merge_requests/42') {
        if (req.headers['if-none-match'] === '"etag-v1"') {
          res.writeHead(304);
          res.end();
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json', ETag: '"etag-v1"' });
        res.end(JSON.stringify({
          iid: 42,
          title: 'Live MR',
          state: 'opened',
          detailed_merge_status: 'mergeable',
          diff_refs: { head_sha: 'abc12345def67890' },
          updated_at: '2027-01-02T00:00:00Z',
          user_notes_count: 3
        }));
        return;
      }
      if (u.pathname === '/api/v4/issues') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'x-page': '1', 'x-total': '1' });
        res.end(JSON.stringify([{
          id: 201,
          iid: 19,
          project_id: 5,
          title: 'Open bug issue',
          state: 'opened',
          labels: ['bug'],
          references: { full: 'org/repo#19' },
          merge_requests_count: 1
        }]));
        return;
      }
      res.writeHead(404);
      res.end();
    });

    try {
      const mrs = await listMergeRequests({
        host: srv.url,
        token: 'glpat-test',
        projectPath: 'org/repo',
        state: 'merged',
        scope: 'assigned_to_me',
        draft: false
      });
      assert.equal(mrs.items.length, 1);
      assert.equal(mrs.items[0].reference, 'org/repo!7');
      assert.equal(mrs.items[0].state, 'merged');
      assert.match(seenMrQuery, /state=merged/);
      assert.match(seenMrQuery, /scope=assigned_to_me/);
      assert.match(seenMrQuery, /wip=no/);

      const snap1 = await fetchMergeRequestSnapshot({
        host: srv.url,
        projectEncoded: 'org%2Frepo',
        mrIid: 42,
        token: 'glpat-test'
      });
      assert.equal(snap1.notModified, false);
      assert.equal(snap1.etag, '"etag-v1"');
      assert.equal(snap1.headSha, 'abc12345def67890');

      const snap2 = await fetchMergeRequestSnapshot({
        host: srv.url,
        projectEncoded: 'org%2Frepo',
        mrIid: 42,
        token: 'glpat-test',
        etag: '"etag-v1"'
      });
      assert.equal(snap2.notModified, true);

      const issues = await listGitLabIssues({
        host: srv.url,
        token: 'glpat-test',
        state: 'opened'
      });
      assert.equal(issues.items.length, 1);
      assert.equal(issues.items[0].reference, 'org/repo#19');

      const badUpload = await fetchGitLabUploadBinary({
        host: srv.url,
        uploadPath: '//evil.example.com/steal.png',
        token: 'glpat-test'
      });
      assert.equal(badUpload.buffer, null);
      assert.equal(badUpload.status, 400);
    } finally {
      srv.server.closeAllConnections?.();
      await new Promise((resolve) => srv.server.close(resolve));
      if (origNoProxy === undefined) delete process.env.NO_PROXY;
      else process.env.NO_PROXY = origNoProxy;
      if (origNoProxyLower === undefined) delete process.env.no_proxy;
      else process.env.no_proxy = origNoProxyLower;
    }
  });
});
