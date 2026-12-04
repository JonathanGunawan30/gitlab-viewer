import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { renderMarkdown, calculateStats, generateViewerHtml, resolveMergeabilityStatus } from '../src/generator.js';
import { buildFileTree, splitFilePath } from '../src/file-tree.js';
import { getFileIconKey, renderFileIconSvg } from '../src/file-icons.js';
import { parseGitLabInput } from '../src/parser.js';
import {
  convertChangesToUnifiedDiff,
  fetchDiffsData,
  fetchAllDiscussions,
  isImageFile,
  fetchRawFile,
  fetchImageDiffs,
  embedMarkdownImages
} from '../src/gitlab.js';

describe('Markdown Sanitization & XSS Prevention', () => {
  test('strips dangerous <script> tags from markdown', () => {
    const malicious = 'Hello <script>alert("pwned")</script> World';
    const clean = renderMarkdown(malicious);
    assert.doesNotMatch(clean, /<script>/i);
    assert.doesNotMatch(clean, /alert/i);
    assert.match(clean, /Hello/);
    assert.match(clean, /World/);
  });

  test('strips inline event handlers like onerror and onload', () => {
    const malicious = '<img src="invalid" onerror="alert(1)">\n<a href="javascript:alert(1)">Click</a>';
    const clean = renderMarkdown(malicious);
    assert.doesNotMatch(clean, /onerror/i);
    assert.doesNotMatch(clean, /javascript:/i);
  });

  test('disallows data: scheme on links', () => {
    const malicious = '[Phish](data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==)';
    const clean = renderMarkdown(malicious);
    assert.doesNotMatch(clean, /href="data:/i);
  });

  test('resolves relative /uploads/ image paths to absolute GitLab URL', () => {
    const md = '![Screenshot](/uploads/abcd1234ef/image.png)';
    const clean = renderMarkdown(md, 'https://gitlab.example.com/org/project/-/merge_requests/42');
    assert.match(clean, /src="https:\/\/gitlab\.example\.com\/org\/project\/uploads\/abcd1234ef\/image\.png"/);
  });

  test('resolves relative uploads/ without leading slash to absolute GitLab URL', () => {
    const md = '![Screenshot](uploads/abcd1234ef/image.png)';
    const clean = renderMarkdown(md, 'https://gitlab.example.com/org/project/-/merge_requests/42');
    assert.match(clean, /src="https:\/\/gitlab\.example\.com\/org\/project\/uploads\/abcd1234ef\/image\.png"/);
  });

  test('preserves data: image URIs in rendered markdown', () => {
    const md = '![Embedded](data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=)';
    const clean = renderMarkdown(md);
    assert.match(clean, /src="data:image\/png;base64,/);
  });

  test('forces rel="noopener noreferrer" and target="_blank" on links', () => {
    const md = '[GitLab](https://gitlab.com)';
    const clean = renderMarkdown(md);
    assert.match(clean, /rel="noopener noreferrer"/);
    assert.match(clean, /target="_blank"/);
  });

  test('renders standard markdown elements safely', () => {
    const md = '# Title\n\n**bold** and `code`\n\n- item 1\n- item 2';
    const clean = renderMarkdown(md);
    assert.match(clean, /<h1>Title<\/h1>/);
    assert.match(clean, /<strong>bold<\/strong>/);
    assert.match(clean, /<code>code<\/code>/);
    assert.match(clean, /<li>item 1<\/li>/);
  });

  test('strips unsafe CSS styles on span while allowing safe text styles', () => {
    const md = '<span style="position:fixed;inset:0;background:url(https://evil.com/px);color:#ff0000">Alert</span>';
    const clean = renderMarkdown(md);
    assert.doesNotMatch(clean, /position/i);
    assert.doesNotMatch(clean, /background\s*:/i);
    assert.doesNotMatch(clean, /evil\.com/i);
    assert.match(clean, /color:#ff0000/i);
  });

  test('does not rewrite protocol-relative image URLs as GitLab origin assets', () => {
    const md = '![External](//cdn.example.com/pic.png)';
    const clean = renderMarkdown(md, 'https://gitlab.example.com/org/project/-/merge_requests/42');
    assert.doesNotMatch(clean, /gitlab\.example\.com/);
  });
});

describe('parseGitLabInput', () => {
  test('parses standard GitLab MR URL', () => {
    const parsed = parseGitLabInput('https://gitlab.com/my-org/my-repo/-/merge_requests/42');
    assert.equal(parsed.host, 'https://gitlab.com');
    assert.equal(parsed.projectPath, 'my-org/my-repo');
    assert.equal(parsed.projectEncoded, 'my-org%2Fmy-repo');
    assert.equal(parsed.mrIid, 42);
  });

  test('parses nested subgroup MR URL', () => {
    const parsed = parseGitLabInput('https://gitlab.example.com/team/subgroup/app/-/merge_requests/105');
    assert.equal(parsed.host, 'https://gitlab.example.com');
    assert.equal(parsed.projectPath, 'team/subgroup/app');
    assert.equal(parsed.mrIid, 105);
  });

  test('parses short reference group/repo!123 with default host', () => {
    const parsed = parseGitLabInput('org/backend!99', 'https://gitlab.mycorp.com');
    assert.equal(parsed.host, 'https://gitlab.mycorp.com');
    assert.equal(parsed.projectPath, 'org/backend');
    assert.equal(parsed.mrIid, 99);
  });

  test('throws descriptive error on invalid input', () => {
    assert.throws(() => parseGitLabInput(''), /Please provide a valid/);
    assert.throws(() => parseGitLabInput('https://google.com'), /Could not recognize a GitLab Merge Request/);
    assert.throws(() => parseGitLabInput('org/backend#12'), /refers to a GitLab Issue/);
    assert.throws(() => parseGitLabInput('https://gitlab.com/org/repo/-/merge_requests/0'), /Invalid Merge Request IID/);
  });

  test('parses subpath GitLab URL when defaultHost includes relative root', () => {
    const parsed = parseGitLabInput(
      'https://company.com/gitlab/org/repo/-/merge_requests/77',
      'https://company.com/gitlab'
    );
    assert.equal(parsed.host, 'https://company.com/gitlab');
    assert.equal(parsed.projectPath, 'org/repo');
    assert.equal(parsed.projectEncoded, 'org%2Frepo');
    assert.equal(parsed.mrIid, 77);
  });

  test('parses host:port MR URL without scheme', () => {
    const parsed = parseGitLabInput('localhost:8080/org/repo/-/merge_requests/5');
    assert.equal(parsed.host, 'http://localhost:8080');
    assert.equal(parsed.projectPath, 'org/repo');
    assert.equal(parsed.mrIid, 5);
  });
});

describe('convertChangesToUnifiedDiff', () => {
  test('converts modified file changes to unified diff format', () => {
    const changes = [{
      old_path: 'src/index.js',
      new_path: 'src/index.js',
      diff: '@@ -1,2 +1,3 @@\n-old\n+new\n+extra\n'
    }];
    const diff = convertChangesToUnifiedDiff(changes);
    assert.match(diff, /diff --git a\/src\/index\.js b\/src\/index\.js/);
    assert.match(diff, /--- a\/src\/index\.js/);
    assert.match(diff, /\+\+\+ b\/src\/index\.js/);
    assert.match(diff, /\+new/);
  });

  test('handles new files correctly', () => {
    const changes = [{
      new_file: true,
      new_path: 'src/new.js',
      diff: '@@ -0,0 +1 @@\n+console.log("hi");\n'
    }];
    const diff = convertChangesToUnifiedDiff(changes);
    assert.match(diff, /--- \/dev\/null/);
    assert.match(diff, /\+\+\+ b\/src\/new\.js/);
  });

  test('handles deleted files correctly', () => {
    const changes = [{
      deleted_file: true,
      old_path: 'src/old.js',
      diff: '@@ -1 +0,0 @@\n-deprecated\n'
    }];
    const diff = convertChangesToUnifiedDiff(changes);
    assert.match(diff, /--- a\/src\/old\.js/);
    assert.match(diff, /\+\+\+ \/dev\/null/);
  });
});

describe('calculateStats & generateViewerHtml', () => {
  test('calculates correct file counts and stats', () => {
    const rawDiff = `diff --git a/test.js b/test.js
index 1111111..2222222 100644
--- a/test.js
+++ b/test.js
@@ -1,2 +1,3 @@
-remove
+added 1
+added 2
`;
    const stats = calculateStats(rawDiff);
    assert.equal(stats.totalFiles, 1);
    assert.equal(stats.totalAdditions, 2);
    assert.equal(stats.totalDeletions, 1);
  });

  test('resolves deleted file name to oldName instead of /dev/null', () => {
    const rawDiff = `diff --git a/assets/old-logo.png b/assets/old-logo.png
deleted file mode 100644
--- a/assets/old-logo.png
+++ /dev/null
Binary files a/assets/old-logo.png and /dev/null differ
`;
    const stats = calculateStats(rawDiff);
    assert.equal(stats.totalFiles, 1);
    assert.equal(stats.files[0].status, 'D');
    assert.equal(stats.files[0].name, 'assets/old-logo.png');

    const fallbackStats = calculateStats('', [
      { deleted_file: true, old_path: 'src/legacy.js', new_path: '/dev/null' }
    ]);
    assert.equal(fallbackStats.files[0].name, 'src/legacy.js');
  });

  test('sanitizes unsafe mr.web_url and renders discussion metadata and warnings', () => {
    const html = generateViewerHtml({
      mr: {
        iid: 20,
        title: 'Security & Discussions',
        state: 'opened',
        web_url: 'javascript:alert(1)',
        source_branch: 'feat/sec',
        target_branch: 'main'
      },
      rawDiff: '',
      changes: [],
      hasOverflow: true,
      hasPartialDiscussions: true,
      skippedImageCount: 3,
      discussions: [
        {
          id: 'd1',
          notes: [{
            id: 'n1',
            author: { name: 'Alice', username: 'alice', avatar_url: 'https://gitlab.com/alice.png' },
            body: 'Please check line 10',
            created_at: '2026-01-01T00:00:00Z',
            resolvable: true,
            resolved: false,
            system: false,
            position: { new_path: 'src/app.js', new_line: 10 }
          }]
        },
        {
          id: 'd2',
          notes: [{
            id: 'n2',
            author: { name: 'System', username: 'bot' },
            body: 'marked as draft',
            created_at: '2026-01-01T01:00:00Z',
            resolvable: false,
            resolved: false,
            system: true
          }]
        }
      ]
    });

    assert.doesNotMatch(html, /href="javascript:/i);
    assert.match(html, /src\/app\.js:10/);
    assert.match(html, /! Unresolved/);
    assert.match(html, /Unresolved \(1\)/);
    assert.match(html, /Hide system notes/);
    assert.match(html, /truncated or collapsed/);
    assert.match(html, /3 image preview\(s\) were skipped/);
  });

  test('generates HTML containing draft badge when mr is draft', () => {
    const html = generateViewerHtml({
      mr: {
        iid: 1,
        title: 'Draft Feature',
        draft: true,
        state: 'opened',
        source_branch: 'feat',
        target_branch: 'main',
        description: 'WIP description'
      },
      rawDiff: '',
      changes: [],
      discussions: []
    });

    assert.match(html, /badge-status badge-draft/);
    assert.match(html, /DRAFT/);
    assert.match(html, /Content-Security-Policy/);
  });

  test('renders Mergeable badge for open MR with detailed_merge_status=mergeable', () => {
    const html = generateViewerHtml({
      mr: {
        iid: 12,
        title: 'Ready Feature',
        state: 'opened',
        detailed_merge_status: 'mergeable',
        merge_status: 'can_be_merged',
        source_branch: 'feat/ready',
        target_branch: 'main'
      },
      rawDiff: '',
      changes: [],
      discussions: []
    });

    assert.match(html, /badge-mergeability badge-merge-mergeable/);
    assert.match(html, /data-merge-status="mergeable"/);
    assert.match(html, /Mergeable/);
  });

  test('renders blocked reason badge for open MR with conflicts or unresolved discussions', () => {
    const conflictHtml = generateViewerHtml({
      mr: {
        iid: 13,
        title: 'Conflicting Feature',
        state: 'opened',
        detailed_merge_status: 'conflict',
        has_conflicts: true,
        source_branch: 'feat/conflict',
        target_branch: 'main'
      },
      rawDiff: '',
      changes: [],
      discussions: []
    });

    assert.match(conflictHtml, /badge-mergeability badge-merge-blocked/);
    assert.match(conflictHtml, /data-merge-status="conflict"/);
    assert.match(conflictHtml, /Merge Conflicts/);

    const discussionsHtml = generateViewerHtml({
      mr: {
        iid: 14,
        title: 'Pending Discussion Feature',
        state: 'opened',
        detailed_merge_status: 'discussions_not_resolved',
        blocking_discussions_resolved: false,
        source_branch: 'feat/disc',
        target_branch: 'main'
      },
      rawDiff: '',
      changes: [],
      discussions: []
    });

    assert.match(discussionsHtml, /badge-mergeability badge-merge-warning/);
    assert.match(discussionsHtml, /data-merge-status="discussions_not_resolved"/);
    assert.match(discussionsHtml, /Unresolved Discussions/);
  });

  test('does not render mergeability badge for merged, closed, or locked MRs', () => {
    for (const state of ['merged', 'closed', 'locked']) {
      const html = generateViewerHtml({
        mr: {
          iid: 15,
          title: `MR in ${state}`,
          state,
          detailed_merge_status: 'mergeable',
          merge_status: 'can_be_merged',
          source_branch: 'feat/x',
          target_branch: 'main'
        },
        rawDiff: '',
        changes: [],
        discussions: []
      });

      assert.doesNotMatch(html, /<span class="badge-mergeability/);
    }
  });
});

describe('resolveMergeabilityStatus', () => {
  test('supports detailed_merge_status values and legacy merge_status fallbacks', () => {
    assert.deepEqual(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'ci_must_pass' }),
      {
        status: 'ci_must_pass',
        tone: 'blocked',
        label: 'Pipeline Must Pass',
        title: 'CI/CD pipeline must succeed before merging'
      }
    );

    assert.deepEqual(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'ci_still_running' }),
      {
        status: 'ci_still_running',
        tone: 'checking',
        label: 'Pipeline Running',
        title: 'CI/CD pipeline is still running'
      }
    );

    assert.deepEqual(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'not_approved' }),
      {
        status: 'not_approved',
        tone: 'warning',
        label: 'Approvals Required',
        title: 'Required approvals have not been met'
      }
    );

    assert.deepEqual(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'checking' }),
      {
        status: 'checking',
        tone: 'checking',
        label: 'Checking Mergeability',
        title: 'GitLab is checking whether this merge request can be merged'
      }
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', merge_status: 'can_be_merged' })?.tone,
      'mergeable'
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', draft: true, merge_status: 'can_be_merged' })?.status,
      'draft_status'
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', merge_status: 'cannot_be_merged', has_conflicts: true })?.status,
      'conflict'
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'mergeable', blocking_discussions_resolved: false })?.status,
      'discussions_not_resolved'
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'custom_policy_gate' })?.label,
      'Blocked: Custom Policy Gate'
    );

    assert.deepEqual(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'preparing' }),
      {
        status: 'preparing',
        tone: 'checking',
        label: 'Preparing Mergeability',
        title: 'GitLab is preparing mergeability checks for this merge request'
      }
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', detailed_merge_status: 'locked_paths' })?.tone,
      'blocked'
    );

    assert.equal(
      resolveMergeabilityStatus({ state: 'opened', draft: true, detailed_merge_status: 'mergeable' })?.status,
      'draft_status'
    );

    assert.equal(resolveMergeabilityStatus({ state: 'opened' }), null);
    assert.equal(resolveMergeabilityStatus({ state: 'merged', detailed_merge_status: 'mergeable' }), null);
  });
});

describe('GitLab API Client & Pagination', () => {
  test('fetchDiffsData uses /raw_diffs endpoint on success', async () => {
    const mockClient = {
      get: async (url) => {
        if (url.endsWith('/raw_diffs')) {
          return { data: 'diff --git a/a b/b\n+hello' };
        }
        throw new Error('Unexpected call: ' + url);
      }
    };

    const res = await fetchDiffsData(mockClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1', {});
    assert.equal(res.rawDiff, 'diff --git a/a b/b\n+hello');
    assert.equal(res.hasOverflow, false);
  });

  test('fetchDiffsData falls back to paginated /diffs when /raw_diffs fails', async () => {
    const mockClient = {
      get: async (url, opts) => {
        if (url.endsWith('/raw_diffs')) {
          throw new Error('404 Not Found');
        }
        if (url.endsWith('/diffs')) {
          const page = opts.params.page;
          if (page === 1) {
            return {
              data: [{ old_path: 'a.js', new_path: 'a.js', diff: '+1' }],
              headers: { 'x-next-page': '2' }
            };
          }
          if (page === 2) {
            return {
              data: [{ old_path: 'b.js', new_path: 'b.js', diff: '+2' }],
              headers: { 'x-next-page': '' }
            };
          }
        }
        throw new Error('Unexpected call');
      }
    };

    const res = await fetchDiffsData(mockClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1', {});
    assert.match(res.rawDiff, /diff --git a\/a\.js/);
    assert.match(res.rawDiff, /diff --git a\/b\.js/);
    assert.equal(res.changes.length, 2);
  });

  test('fetchDiffsData flags overflow when changes_count contains +', async () => {
    const mockClient = {
      get: async (url) => {
        if (url.endsWith('/raw_diffs')) {
          return { data: 'diff --git a/a b/b\n+hello' };
        }
        throw new Error('404');
      }
    };

    const res = await fetchDiffsData(mockClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1', {
      changes_count: '1000+'
    });
    assert.equal(res.hasOverflow, true);
  });

  test('fetchAllDiscussions paginates across multiple pages and handles partial failure', async () => {
    const mockClient = {
      get: async (url, opts) => {
        const page = opts.params.page;
        if (page === 1) {
          return {
            data: [{ id: 'd1', notes: [] }],
            headers: { 'x-next-page': '2' }
          };
        }
        if (page === 2) {
          throw new Error('Network timeout on page 2');
        }
      }
    };

    const res = await fetchAllDiscussions(mockClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1');
    assert.equal(res.discussions.length, 1);
    assert.equal(res.hasPartialDiscussions, true);
  });

  test('fetchAllDiscussions flags hasPartialDiscussions even when page 1 fails', async () => {
    const mockClient = {
      get: async () => {
        throw new Error('500 Internal Server Error');
      }
    };

    const res = await fetchAllDiscussions(mockClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1');
    assert.equal(res.discussions.length, 0);
    assert.equal(res.hasPartialDiscussions, true);
  });

  test('fetchDiffsData does not false-positive overflow on code containing "diff too large" and throws if all endpoints fail', async () => {
    const codeClient = {
      get: async () => ({
        data: 'diff --git a/a.js b/a.js\n+const msg = "diff too large";\n'
      })
    };
    const okRes = await fetchDiffsData(codeClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1', {});
    assert.equal(okRes.hasOverflow, false);

    const failingClient = {
      get: async () => {
        throw new Error('503 Service Unavailable');
      }
    };
    await assert.rejects(
      () => fetchDiffsData(failingClient, 'https://gitlab.com/api/v4/projects/1/merge_requests/1', {}),
      /Failed to fetch merge request diffs/
    );
  });
});

describe('Image Diffs & Asset Embedding', () => {
  test('isImageFile correctly identifies image formats', () => {
    assert.equal(isImageFile('logo.png'), true);
    assert.equal(isImageFile('photo.JPG'), true);
    assert.equal(isImageFile('banner.jpeg'), true);
    assert.equal(isImageFile('anim.gif'), true);
    assert.equal(isImageFile('image.webp'), true);
    assert.equal(isImageFile('icon.svg'), true);
    assert.equal(isImageFile('favicon.ico'), true);
    assert.equal(isImageFile('path/to/nested/asset.png?v=123'), true);

    assert.equal(isImageFile('index.js'), false);
    assert.equal(isImageFile('style.css'), false);
    assert.equal(isImageFile('README.md'), false);
    assert.equal(isImageFile(''), false);
    assert.equal(isImageFile(null), false);
  });

  test('fetchRawFile retrieves repository file and converts to data URI', async () => {
    const mockClient = {
      get: async (url, opts) => {
        assert.match(url, /\/repository\/files\/public%2Fimage%2Epng\/raw/);
        assert.equal(opts.params.ref, 'main');
        return {
          data: Buffer.from('fake-png-binary-content'),
          headers: { 'content-type': 'image/png' }
        };
      }
    };

    const dataUri = await fetchRawFile(mockClient, 'https://gitlab.com', 'group%2Frepo', 'public/image.png', 'main');
    assert.match(dataUri, /^data:image\/png;base64,/);
    assert.equal(Buffer.from(dataUri.split(',')[1], 'base64').toString(), 'fake-png-binary-content');
  });

  test('fetchRawFile returns null when ref is missing or path is /dev/null', async () => {
    const resNullPath = await fetchRawFile({}, 'https://gitlab.com', '1', '/dev/null', 'main');
    assert.equal(resNullPath, null);

    const resNoRef = await fetchRawFile({}, 'https://gitlab.com', '1', 'logo.png', '');
    assert.equal(resNoRef, null);
  });

  test('fetchImageDiffs fetches before and after previews based on status', async () => {
    const mockClient = {
      get: async (url, opts) => {
        if (url.includes('new-logo%2Epng')) {
          return {
            data: Buffer.from('new-image-bytes'),
            headers: { 'content-type': 'image/png' }
          };
        }
        if (url.includes('old-icon%2Epng')) {
          return {
            data: Buffer.from('old-image-bytes'),
            headers: { 'content-type': 'image/png' }
          };
        }
        throw new Error('Unexpected URL: ' + url);
      }
    };

    const mrData = {
      diff_refs: { head_sha: 'head123', base_sha: 'base123' },
      source_project_id: 10,
      target_project_id: 10
    };

    const files = [
      { name: 'new-logo.png', status: 'A', oldName: '/dev/null', newName: 'new-logo.png' },
      { name: 'old-icon.png', status: 'D', oldName: 'old-icon.png', newName: '/dev/null' },
      { name: 'app.js', status: 'M', oldName: 'app.js', newName: 'app.js' }
    ];

    const diffs = await fetchImageDiffs(mockClient, 'https://gitlab.com', '10', mrData, files);
    assert.ok(diffs['new-logo.png']);
    assert.equal(diffs['new-logo.png'].status, 'A');
    assert.match(diffs['new-logo.png'].afterUrl, /^data:image\/png;base64,/);
    assert.equal(diffs['new-logo.png'].beforeUrl, null);

    assert.ok(diffs['old-icon.png']);
    assert.equal(diffs['old-icon.png'].status, 'D');
    assert.match(diffs['old-icon.png'].beforeUrl, /^data:image\/png;base64,/);
    assert.equal(diffs['old-icon.png'].afterUrl, null);

    assert.equal(diffs['app.js'], undefined);
  });

  test('embedMarkdownImages inlines image URLs as Base64 data URIs', async () => {
    const mockClient = {
      get: async (url) => {
        if (url.includes('test-upload.png')) {
          return {
            data: Buffer.from('fake-upload-bytes'),
            headers: { 'content-type': 'image/png' }
          };
        }
        throw new Error('Unexpected URL: ' + url);
      }
    };

    const markdown = 'Here is a screenshot:\n![My Screenshot](/uploads/abc1234/test-upload.png)\nand inline <img src="/uploads/abc1234/test-upload.png" width="300" />';
    const embedded = await embedMarkdownImages(mockClient, 'https://gitlab.com', 'group%2Fproject', markdown);

    assert.match(embedded, /!\[My Screenshot\]\(data:image\/png;base64,/);
    assert.match(embedded, /<img src="data:image\/png;base64,/);
    assert.doesNotMatch(embedded, /\/uploads\/abc1234\/test-upload\.png/);
  });

  test('fetchRawFile rejects HTML login pages and uses extension MIME fallback for generic content types', async () => {
    const htmlClient = {
      get: async () => ({
        data: Buffer.from('<html><body>Login</body></html>'),
        headers: { 'content-type': 'text/html; charset=utf-8' }
      })
    };
    const rejected = await fetchRawFile(htmlClient, 'https://gitlab.com', '1', 'logo.png', 'main');
    assert.equal(rejected, null);

    const svgClient = {
      get: async () => ({
        data: Buffer.from('<svg></svg>'),
        headers: { 'content-type': 'text/plain; charset=utf-8' }
      })
    };
    const svgUri = await fetchRawFile(svgClient, 'https://gitlab.com', '1', 'icon.svg', 'main');
    assert.match(svgUri, /^data:image\/svg\+xml;base64,/);
  });

  test('fetchRawFile detects Git LFS pointers, retries with lfs=true, and falls back to tree+blob on 404/WAF 403', async () => {
    const lfsOnlyClient = {
      get: async () => ({
        data: Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:abc123\nsize 1024\n'),
        headers: { 'content-type': 'text/plain' }
      })
    };
    const lfsResult = await fetchRawFile(lfsOnlyClient, 'https://gitlab.com', '1', 'logo.png', 'main');
    assert.equal(lfsResult, null);

    const lfsResolvedClient = {
      get: async (url, opts) => {
        if (opts.params?.lfs === true) {
          return {
            data: Buffer.from('real-lfs-png'),
            headers: { 'content-type': 'image/png' }
          };
        }
        return {
          data: Buffer.from('version https://git-lfs.github.com/spec/v1\noid sha256:abc123\nsize 1024\n'),
          headers: { 'content-type': 'text/plain' }
        };
      }
    };
    const lfsResolved = await fetchRawFile(lfsResolvedClient, 'https://gitlab.com', '1', 'logo.png', 'main');
    assert.match(lfsResolved, /^data:image\/png;base64,/);
    assert.equal(Buffer.from(lfsResolved.split(',')[1], 'base64').toString(), 'real-lfs-png');

    const treeFallbackClient = {
      get: async (url, opts) => {
        if (url.includes('/repository/files/')) {
          const err = new Error('404');
          err.response = { status: 404 };
          throw err;
        }
        if (url.endsWith('/repository/tree')) {
          assert.equal(opts.params.path, 'public/image/icon/pradipa');
          return {
            data: [{ id: 'blobsha40chars00000000000000000000000000', name: 'letterhead-left-mark.png', type: 'blob' }],
            headers: {}
          };
        }
        if (url.endsWith('/repository/blobs/blobsha40chars00000000000000000000000000/raw')) {
          return {
            data: Buffer.from('real-png-from-blob'),
            headers: { 'content-type': 'image/png' }
          };
        }
        throw new Error('Unexpected URL: ' + url);
      }
    };

    const blobUri = await fetchRawFile(
      treeFallbackClient,
      'https://gitlab.com',
      '1',
      'public/image/icon/pradipa/letterhead-left-mark.png',
      'main'
    );
    assert.match(blobUri, /^data:image\/png;base64,/);
    assert.equal(Buffer.from(blobUri.split(',')[1], 'base64').toString(), 'real-png-from-blob');
  });

  test('fetchImageDiffs falls back to merge_commit_sha and surfaces diagnostic error on failure', async () => {
    const mergedClient = {
      get: async (url, opts) => {
        if (opts.params?.ref === 'merge-sha-999') {
          return {
            data: Buffer.from('merged-png-bytes'),
            headers: { 'content-type': 'image/png' }
          };
        }
        const err = new Error('404');
        err.response = { status: 404 };
        throw err;
      }
    };

    const mergedDiffs = await fetchImageDiffs(
      mergedClient,
      'https://gitlab.com',
      'org%2Frepo',
      {
        state: 'merged',
        diff_refs: { head_sha: 'deleted-branch-sha' },
        merge_commit_sha: 'merge-sha-999',
        source_project_id: 99,
        target_project_id: 10
      },
      [{ name: 'logo.png', status: 'A', newName: 'logo.png' }]
    );
    assert.match(mergedDiffs['logo.png'].afterUrl, /^data:image\/png;base64,/);

    const forbiddenClient = {
      get: async () => {
        const err = new Error('403');
        err.response = {
          status: 403,
          data: Buffer.from(JSON.stringify({
            error: 'insufficient_granular_scope',
            error_description: 'Access denied: This operation requires [Repository: Read].'
          }))
        };
        throw err;
      }
    };

    const forbiddenDiffs = await fetchImageDiffs(
      forbiddenClient,
      'https://gitlab.com',
      '10',
      { diff_refs: { head_sha: 'h1' } },
      [{ name: 'logo.png', status: 'A', newName: 'logo.png' }]
    );
    assert.equal(forbiddenDiffs['logo.png'].afterUrl, null);
    assert.match(forbiddenDiffs['logo.png'].afterError, /HTTP 403 Forbidden/);
    assert.match(forbiddenDiffs['logo.png'].afterError, /insufficient_granular_scope/);
    assert.match(forbiddenDiffs['logo.png'].afterError, /Repository: Read/);
  });

  test('fetchImageDiffs fetches deleted image previews using calculateStats output', async () => {
    const rawDiff = `diff --git a/old-icon.png b/old-icon.png
deleted file mode 100644
--- a/old-icon.png
+++ /dev/null
Binary files a/old-icon.png and /dev/null differ
`;
    const stats = calculateStats(rawDiff);
    const mockClient = {
      get: async (url) => {
        if (url.includes('old-icon%2Epng')) {
          return {
            data: Buffer.from('deleted-png-bytes'),
            headers: { 'content-type': 'image/png' }
          };
        }
        throw new Error('Unexpected URL: ' + url);
      }
    };

    const diffs = await fetchImageDiffs(
      mockClient,
      'https://gitlab.com',
      '10',
      { diff_refs: { head_sha: 'h1', base_sha: 'b1' } },
      stats.files
    );
    assert.ok(diffs['old-icon.png']);
    assert.match(diffs['old-icon.png'].beforeUrl, /^data:image\/png;base64,/);
  });

  test('embedMarkdownImages protects token on prefix-spoofed hosts, skips code blocks & HTML responses, and shares cache', async () => {
    const calls = [];
    const mockClient = {
      get: async (url, opts) => {
        calls.push({ url, headers: opts.headers });
        if (url === 'https://gitlab.com.evil.com/steal.png') {
          return {
            data: Buffer.from('evil'),
            headers: { 'content-type': 'image/png' }
          };
        }
        if (url.includes('login-redirect.png')) {
          return {
            data: Buffer.from('<html>Sign in</html>'),
            headers: { 'content-type': 'text/html' }
          };
        }
        return {
          data: Buffer.from('ok-img'),
          headers: { 'content-type': 'image/png' }
        };
      }
    };

    const md = [
      '![Evil](https://gitlab.com.evil.com/steal.png)',
      '![Login](https://gitlab.com/org/repo/uploads/1/login-redirect.png)',
      '![Valid](/uploads/1/a.png)',
      '[Link](/uploads/1/a.png)',
      '`![Code](/uploads/1/a.png)`',
      '```md\n![Fenced](/uploads/1/b.png)\n```'
    ].join('\n');

    const cache = new Map();
    const result = await embedMarkdownImages(mockClient, 'https://gitlab.com', 'org%2Frepo', md, undefined, cache);

    const evilCall = calls.find(c => c.url === 'https://gitlab.com.evil.com/steal.png');
    assert.ok(evilCall);
    assert.equal(evilCall.headers?.['PRIVATE-TOKEN'], undefined);
    assert.ok('PRIVATE-TOKEN' in (evilCall.headers || {}));

    // HTML response must NOT replace original URL
    assert.match(result, /!\[Login\]\(https:\/\/gitlab\.com\/org\/repo\/uploads\/1\/login-redirect\.png\)/);
    // Valid image replaced, but link, inline code, and fenced code untouched
    assert.match(result, /!\[Valid\]\(data:image\/png;base64,/);
    assert.match(result, /\[Link\]\(\/uploads\/1\/a\.png\)/);
    assert.match(result, /`!\[Code\]\(\/uploads\/1\/a\.png\)`/);
    assert.match(result, /!\[Fenced\]\(\/uploads\/1\/b\.png\)/);

    // Calling again with same cache makes zero additional requests for a.png
    const countBefore = calls.length;
    await embedMarkdownImages(mockClient, 'https://gitlab.com', 'org%2Frepo', '![Valid2](/uploads/1/a.png)', undefined, cache);
    assert.equal(calls.length, countBefore);
  });

  test('generateViewerHtml renders imageDiffs and image-canvas-checkerboard elements', () => {
    const html = generateViewerHtml({
      mr: {
        iid: 10,
        title: 'Add Assets',
        source_branch: 'feat/assets',
        target_branch: 'main',
        description: 'Updated illustrations'
      },
      rawDiff: 'diff --git a/logo.png b/logo.png\nnew file mode 100644\nBinary files /dev/null and b/logo.png differ\n',
      changes: [{ new_file: true, new_path: 'logo.png', old_path: '/dev/null' }],
      discussions: [],
      imageDiffs: {
        'logo.png': {
          name: 'logo.png',
          status: 'A',
          beforeUrl: null,
          afterUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
        }
      }
    });

    assert.match(html, /image-canvas-checkerboard/);
    assert.match(html, /renderImageDiffs/);
    assert.match(html, /imageDiffs/);
  });
});

describe('File Tree Sidebar Layout', () => {
  test('splitFilePath separates directory path and basename cleanly', () => {
    assert.deepEqual(splitFilePath('src/template/client.js'), {
      segments: ['src', 'template', 'client.js'],
      dirName: 'src/template',
      baseName: 'client.js'
    });
    assert.deepEqual(splitFilePath('README.md'), {
      segments: ['README.md'],
      dirName: '',
      baseName: 'README.md'
    });
    assert.deepEqual(splitFilePath('/a//b/file.ts'), {
      segments: ['a', 'b', 'file.ts'],
      dirName: 'a/b',
      baseName: 'file.ts'
    });
    assert.deepEqual(splitFilePath(''), {
      segments: [],
      dirName: '',
      baseName: ''
    });
  });

  test('buildFileTree compacts single-child folders, sorts folders before files, and preserves original fileIndex', () => {
    const files = [
      { name: 'README.md', status: 'M', added: 2, deleted: 1 },
      { name: 'src/template/styles.css', status: 'M', added: 10, deleted: 3 },
      { name: 'app/Http/Controllers/UserController.php', status: 'M', added: 5, deleted: 0 },
      { name: 'app/Http/Controllers/AuthController.php', status: 'A', added: 20, deleted: 0 },
      { name: 'app/Models/User.php', status: 'M', added: 1, deleted: 1 },
      { name: 'src/generator.js', status: 'M', added: 4, deleted: 2 },
      { name: 'src/template/client.js', status: 'M', added: 8, deleted: 4 }
    ];

    const tree = buildFileTree(files);

    // Root level: folders ('app', 'src') sorted alphabetically before root file ('README.md')
    assert.equal(tree.length, 3);
    assert.equal(tree[0].type, 'folder');
    assert.equal(tree[0].name, 'app');
    assert.equal(tree[1].type, 'folder');
    assert.equal(tree[1].name, 'src');
    assert.equal(tree[2].type, 'file');
    assert.equal(tree[2].name, 'README.md');
    assert.equal(tree[2].fileIndex, 0);

    // 'app/Http/Controllers' compacted while 'app' stays uncompacted (has 'Http' and 'Models')
    const appFolder = tree[0];
    assert.equal(appFolder.children.length, 2);
    assert.equal(appFolder.children[0].name, 'Http/Controllers');
    assert.equal(appFolder.children[0].path, 'app/Http/Controllers');
    assert.deepEqual(
      appFolder.children[0].children.map(f => [f.name, f.fileIndex]),
      [['AuthController.php', 3], ['UserController.php', 2]]
    );
    assert.equal(appFolder.children[1].name, 'Models');
    assert.equal(appFolder.children[1].children[0].name, 'User.php');
    assert.equal(appFolder.children[1].children[0].fileIndex, 4);

    // 'src' has both 'template' folder and direct file 'generator.js' -> does NOT compact 'src' with 'template'
    const srcFolder = tree[1];
    assert.equal(srcFolder.children.length, 2);
    assert.equal(srcFolder.children[0].type, 'folder');
    assert.equal(srcFolder.children[0].name, 'template');
    assert.deepEqual(
      srcFolder.children[0].children.map(f => [f.name, f.fileIndex]),
      [['client.js', 6], ['styles.css', 1]]
    );
    assert.equal(srcFolder.children[1].type, 'file');
    assert.equal(srcFolder.children[1].name, 'generator.js');
    assert.equal(srcFolder.children[1].fileIndex, 5);
  });

  test('generateViewerHtml renders GitLab-style nested folder tree and escapes special characters', () => {
    const rawDiff = [
      'diff --git a/src/utils/helper.js b/src/utils/helper.js\n--- a/src/utils/helper.js\n+++ b/src/utils/helper.js\n@@ -1 +1 @@\n-a\n+b\n',
      'diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1 @@\n-old\n+new\n'
    ].join('');

    const html = generateViewerHtml({
      mr: { iid: 55, title: 'Tree Layout', state: 'opened', source_branch: 'feat/tree', target_branch: 'main' },
      rawDiff,
      changes: [],
      discussions: []
    });

    assert.match(html, /id="btn-view-tree"/);
    assert.match(html, /id="btn-view-flat"/);
    assert.match(html, /id="btn-toggle-all-folders"/);
    assert.match(html, /class="file-tree-folder" data-folder-path="src\/utils" data-expanded="true"/);
    assert.match(html, /class="file-tree-folder-name">src\/utils<\/span>/);
    assert.match(html, /data-file-index="0" data-filename="src\/utils\/helper\.js" data-file-type="js"/);
    assert.match(html, /<span class="file-tree-dirpath">src\/utils\/<\/span><span class="file-tree-basename">helper\.js<\/span>/);
    assert.match(html, /data-file-index="1" data-filename="README\.md" data-file-type="markdown"/);
    assert.doesNotMatch(html, /\.file-tree-item\.active\s*\{[^}]*border-left-color/);
  });

  test('getFileIconKey and renderFileIconSvg resolve tech-specific icons dynamically', () => {
    assert.equal(getFileIconKey('app/Http/Controllers/UserController.php'), 'php');
    assert.equal(getFileIconKey('resources/views/home.blade.php'), 'blade');
    assert.equal(getFileIconKey('src/index.js'), 'js');
    assert.equal(getFileIconKey('src/types/user.d.ts'), 'ts');
    assert.equal(getFileIconKey('src/App.tsx'), 'tsx');
    assert.equal(getFileIconKey('src/App.vue'), 'vue');
    assert.equal(getFileIconKey('styles/main.css'), 'css');
    assert.equal(getFileIconKey('styles/theme.scss'), 'scss');
    assert.equal(getFileIconKey('public/index.html'), 'html');
    assert.equal(getFileIconKey('package.json'), 'json');
    assert.equal(getFileIconKey('package-lock.json'), 'lock');
    assert.equal(getFileIconKey('.github/workflows/ci.yml'), 'yaml');
    assert.equal(getFileIconKey('scripts/deploy.sh'), 'shell');
    assert.equal(getFileIconKey('migrations/001_init.sql'), 'sql');
    assert.equal(getFileIconKey('Dockerfile'), 'docker');
    assert.equal(getFileIconKey('.gitignore'), 'git');
    assert.equal(getFileIconKey('assets/logo.png'), 'image');
    assert.equal(getFileIconKey('assets/icon.svg'), 'svg');
    assert.equal(getFileIconKey('unknown.xyzabc'), 'default');

    assert.match(renderFileIconSvg('index.php'), /#777bb4/);
    assert.match(renderFileIconSvg('app.js'), /#f1e05a/);
    assert.match(renderFileIconSvg('app.ts'), /#3178c6/);
  });
});


