import { calculateStats } from '../src/diff-stats.js';
import { buildFileTree } from '../src/file-tree.js';
import { computePerFileDiffHashes } from '../src/gitlab.js';
import { resolveMergeabilityStatus } from '../src/mergeability.js';
import { renderMarkdown } from '../src/markdown.js';

const DEMO_RAW_DIFF = `diff --git a/src/cache/etag-store.ts b/src/cache/etag-store.ts
new file mode 100644
index 0000000..8f2c11a
--- /dev/null
+++ b/src/cache/etag-store.ts
@@ -0,0 +1,28 @@
+export interface CachedSnapshot {
+  etag: string | null;
+  headSha: string;
+  updatedAt: string;
+  checkedAt: number;
+}
+
+const snapshotCache = new Map<string, CachedSnapshot>();
+
+export function getCachedSnapshot(key: string): CachedSnapshot | undefined {
+  return snapshotCache.get(key);
+}
+
+export function setCachedSnapshot(key: string, entry: CachedSnapshot): void {
+  snapshotCache.set(key, entry);
+  if (snapshotCache.size > 200) {
+    const oldestKey = snapshotCache.keys().next().value;
+    if (oldestKey) snapshotCache.delete(oldestKey);
+  }
+}
+
+export function hasSnapshotChanged(prev: CachedSnapshot | undefined, nextSha: string, nextUpdated: string): boolean {
+  if (!prev) return false;
+  return prev.headSha !== nextSha || prev.updatedAt !== nextUpdated;
+}
diff --git a/src/poller/watch-mr.ts b/src/poller/watch-mr.ts
index 4b120e1..a91cd20 100644
--- a/src/poller/watch-mr.ts
+++ b/src/poller/watch-mr.ts
@@ -1,18 +1,32 @@
-export async function pollMergeRequest(url: string, intervalMs = 30000) {
-  const res = await fetch(url);
-  return res.json();
+import { getCachedSnapshot, setCachedSnapshot, hasSnapshotChanged } from '../cache/etag-store';
+
+export interface WatchOptions {
+  key: string;
+  url: string;
+  intervalMs?: number;
+  onUpdate: (payload: { headSha: string; updatedAt: string }) => void;
+}
+
+export async function pollMergeRequest(options: WatchOptions) {
+  const previous = getCachedSnapshot(options.key);
+  const headers: Record<string, string> = {};
+  if (previous?.etag) {
+    headers['If-None-Match'] = previous.etag;
+  }
+
+  const res = await fetch(options.url, { headers });
+  if (res.status === 304) {
+    return { notModified: true };
+  }
+
+  const data = await res.json();
+  const nextSha = data.diff_refs?.head_sha ?? data.sha ?? '';
+  const updatedAt = data.updated_at ?? '';
+
+  setCachedSnapshot(options.key, {
+    etag: res.headers.get('etag'),
+    headSha: nextSha,
+    updatedAt,
+    checkedAt: Date.now(),
+  });
+
+  if (hasSnapshotChanged(previous, nextSha, updatedAt)) {
+    options.onUpdate({ headSha: nextSha, updatedAt });
+  }
+  return { notModified: false, headSha: nextSha };
 }
diff --git a/src/ui/live-badge.css b/src/ui/live-badge.css
index 119f200..e8b9210 100644
--- a/src/ui/live-badge.css
+++ b/src/ui/live-badge.css
@@ -2,8 +2,16 @@
   display: inline-flex;
   align-items: center;
   gap: 6px;
-  padding: 2px 10px;
+  padding: 3px 10px;
   border-radius: 999px;
   font-size: 11px;
+  font-weight: 600;
   background: rgba(46, 160, 67, 0.14);
   color: #3fb950;
+  border: 1px solid rgba(46, 160, 67, 0.35);
+}
+
+.live-pill-dot {
+  width: 6px;
+  height: 6px;
+  border-radius: 50%;
+  background: #3fb950;
+  animation: pulse 2s infinite;
 }
`;

const DEMO_DESCRIPTION = `## Summary
Adds **ETag-aware polling** so open Merge Requests detect new pushes without burning API rate limits.

### What Changed
- Added bounded \`etag-store.ts\` cache for snapshot headers and HEAD commit SHAs
- Updated \`watch-mr.ts\` to send \`If-None-Match\` headers and short-circuit on \`304 Not Modified\`
- Added pulsing status indicator styles in \`live-badge.css\`

### Checklist
- [x] Unit tests for cache eviction and SHA diff detection
- [x] Preserves reviewed state for unchanged files
- [ ] Verify behavior under force-push

Closes #18`;

export function buildDemoMrPayload() {
  const stats = calculateStats(DEMO_RAW_DIFF, []);
  const fileTree = buildFileTree(stats.files);
  const { hashByName: diffHashes } = computePerFileDiffHashes(DEMO_RAW_DIFF);
  const mrMeta = {
    state: 'opened',
    detailed_merge_status: 'mergeable',
    has_conflicts: false,
    blocking_discussions_resolved: true
  };

  return {
    isDemo: true,
    etag: 'demo-etag-v1',
    projectPath: 'acme-labs/mr-watch',
    selectedVersionId: 'latest',
    mr: {
      id: 9042,
      iid: 42,
      projectId: 101,
      projectPath: 'acme-labs/mr-watch',
      title: 'feat(live): add ETag-aware polling and live push status badge',
      description: DEMO_DESCRIPTION,
      descriptionHtml: renderMarkdown(DEMO_DESCRIPTION, 'https://gitlab.example.com/acme-labs/mr-watch/-/merge_requests/42'),
      state: 'opened',
      draft: false,
      sourceBranch: 'feat/etag-live-watch',
      targetBranch: 'main',
      author: { id: 7, name: 'Raka Pratama', username: 'rakap', avatarUrl: '', webUrl: '' },
      assignees: [{ id: 12, name: 'Dina Kusuma', username: 'dinak', avatarUrl: '', webUrl: '' }],
      reviewers: [{ id: 12, name: 'Dina Kusuma', username: 'dinak', avatarUrl: '', webUrl: '' }],
      labels: ['enhancement', 'performance'],
      sha: 'a91cd20f4e81b6324d0c7e90a152f88c3e1092ab',
      baseSha: '4b120e172a61c80f9b114d20389f5140e8b76c11',
      createdAt: '2026-12-30T09:14:00Z',
      updatedAt: '2027-01-02T07:45:00Z',
      mergedAt: '',
      closedAt: '',
      webUrl: '',
      userNotesCount: 2,
      mergeability: resolveMergeabilityStatus(mrMeta),
      pipeline: {
        id: 77421,
        status: 'success',
        ref: 'feat/etag-live-watch',
        sha: 'a91cd20f4e81b6324d0c7e90a152f88c3e1092ab',
        webUrl: '',
        createdAt: '2027-01-02T07:41:00Z',
        updatedAt: '2027-01-02T07:44:12Z'
      },
      changesCount: stats.totalFiles
    },
    rawDiff: DEMO_RAW_DIFF,
    stats,
    fileTree,
    diffHashes,
    imageDiffs: {},
    hasOverflow: false,
    discussions: [
      {
        id: 'demo-disc-1',
        isSystem: false,
        isResolvable: true,
        isResolved: false,
        notes: [
          {
            id: 501,
            author: { id: 12, name: 'Dina Kusuma', username: 'dinak', avatarUrl: '', webUrl: '' },
            body: 'Should we also pause the timer when `document.hidden` is true so background tabs stop polling?',
            bodyHtml: renderMarkdown('Should we also pause the timer when `document.hidden` is true so background tabs stop polling?'),
            createdAt: '2027-01-02T07:32:00Z',
            updatedAt: '2027-01-02T07:32:00Z',
            resolvable: true,
            resolved: false,
            system: false,
            location: 'src/poller/watch-mr.ts:10',
            filePath: 'src/poller/watch-mr.ts',
            line: 10
          }
        ]
      },
      {
        id: 'demo-disc-2',
        isSystem: false,
        isResolvable: true,
        isResolved: true,
        notes: [
          {
            id: 502,
            author: { id: 18, name: 'Budi Santoso', username: 'budis', avatarUrl: '', webUrl: '' },
            body: 'Nice bounded eviction at 200 entries in `etag-store.ts`!',
            bodyHtml: renderMarkdown('Nice bounded eviction at 200 entries in `etag-store.ts`!'),
            createdAt: '2027-01-02T07:20:00Z',
            updatedAt: '2027-01-02T07:20:00Z',
            resolvable: true,
            resolved: true,
            system: false,
            location: 'src/cache/etag-store.ts:16',
            filePath: 'src/cache/etag-store.ts',
            line: 16
          }
        ]
      }
    ],
    unresolvedCount: 1,
    hasPartialDiscussions: false,
    versions: [
      { id: 3, headSha: 'a91cd20f4e81b6324d0c7e90a152f88c3e1092ab', baseSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', startSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', createdAt: '2027-01-02T07:40:00Z', state: 'collected' },
      { id: 2, headSha: '7c4e122aa8021d47e18f093c41e53c6a09551e42', baseSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', startSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', createdAt: '2027-01-01T15:12:00Z', state: 'collected' },
      { id: 1, headSha: '2f990d110ab3451d9e0f4c1a71b88a1c61d83f00', baseSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', startSha: '4b120e172a61c80f9b114d20389f5140e8b76c11', createdAt: '2026-12-30T09:15:00Z', state: 'collected' }
    ],
    commits: [
      { id: 'a91cd20f4e81b6324d0c7e90a152f88c3e1092ab', shortId: 'a91cd20f', title: 'style(badge): refine live indicator dot animation', message: '', authorName: 'Raka Pratama', authorEmail: 'raka@acme.dev', authoredDate: '2027-01-02T07:40:00Z', webUrl: '' },
      { id: '7c4e122aa8021d47e18f093c41e53c6a09551e42', shortId: '7c4e122a', title: 'feat(poller): send If-None-Match header and handle 304', message: '', authorName: 'Raka Pratama', authorEmail: 'raka@acme.dev', authoredDate: '2027-01-01T15:12:00Z', webUrl: '' },
      { id: '2f990d110ab3451d9e0f4c1a71b88a1c61d83f00', shortId: '2f990d11', title: 'feat(cache): add bounded snapshot ETag cache', message: '', authorName: 'Raka Pratama', authorEmail: 'raka@acme.dev', authoredDate: '2026-12-30T09:15:00Z', webUrl: '' }
    ],
    pipelines: [
      { id: 77421, status: 'success', ref: 'feat/etag-live-watch', sha: 'a91cd20f4e81b6324d0c7e90a152f88c3e1092ab', source: 'merge_request_event', createdAt: '2027-01-02T07:41:00Z', updatedAt: '2027-01-02T07:44:12Z', webUrl: '' },
      { id: 77390, status: 'failed', ref: 'feat/etag-live-watch', sha: '7c4e122aa8021d47e18f093c41e53c6a09551e42', source: 'merge_request_event', createdAt: '2027-01-01T15:13:00Z', updatedAt: '2027-01-01T15:15:40Z', webUrl: '' }
    ],
    closingIssues: [
      {
        id: 3018,
        iid: 18,
        projectId: 101,
        projectPath: 'acme-labs/mr-watch',
        title: 'Reduce redundant polling requests on idle open Merge Requests',
        state: 'opened',
        labels: ['performance', 'enhancement'],
        webUrl: '',
        author: { id: 12, name: 'Dina Kusuma', username: 'dinak', avatarUrl: '', webUrl: '' }
      }
    ]
  };
}
