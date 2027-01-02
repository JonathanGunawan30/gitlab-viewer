export interface UserSummary {
  id: number | null;
  name: string;
  username: string;
  avatarUrl: string;
  webUrl: string;
}

export interface MergeabilityStatus {
  status: string;
  tone: 'mergeable' | 'blocked' | 'warning' | 'checking';
  label: string;
  title: string;
}

export interface GitLabConnection {
  id: string;
  label: string;
  host: string;
  defaultProject: string;
  gitlabUsername: string;
  gitlabName: string;
  gitlabAvatarUrl: string;
  tokenMasked: string;
  isDefault: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GitLabProject {
  id: number;
  name: string;
  nameWithNamespace: string;
  pathWithNamespace: string;
  webUrl: string;
  avatarUrl: string;
  defaultBranch: string;
  lastActivityAt: string;
}

export interface MrListItem {
  id: number;
  iid: number;
  projectId: number;
  projectPath: string;
  title: string;
  state: 'opened' | 'merged' | 'closed' | 'locked' | string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  author: UserSummary | null;
  assignees: UserSummary[];
  reviewers: UserSummary[];
  labels: string[];
  sha: string;
  createdAt: string;
  updatedAt: string;
  mergedAt: string;
  closedAt: string;
  webUrl: string;
  userNotesCount: number;
  upvotes: number;
  mergeability: MergeabilityStatus | null;
  reference: string;
}

export interface PaginationMeta {
  page: number;
  perPage: number;
  nextPage: number | null;
  prevPage: number | null;
  total: number;
  totalPages: number | null;
}

export interface DiffFileStat {
  name: string;
  oldName: string;
  newName: string;
  status: 'A' | 'D' | 'M' | 'R' | string;
  added: number;
  deleted: number;
}

export interface FileTreeFolderNode {
  type: 'folder';
  name: string;
  path: string;
  children: FileTreeNode[];
}

export interface FileTreeFileNode {
  type: 'file';
  fileIndex: number;
  name: string;
  dirName: string;
  fullPath: string;
  oldName: string;
  status: string;
  added: number;
  deleted: number;
}

export type FileTreeNode = FileTreeFolderNode | FileTreeFileNode;

export interface ImageDiffDescriptor {
  name: string;
  status: string;
  oldName: string;
  newName: string;
  beforeRef: string | null;
  afterRef: string | null;
  sourceProjectId: number | string;
  targetProjectId: number | string;
  mergeCommitSha: string | null;
}

export interface DiscussionNote {
  id: number;
  author: UserSummary | null;
  body: string;
  bodyHtml: string;
  createdAt: string;
  updatedAt: string;
  resolvable: boolean;
  resolved: boolean;
  system: boolean;
  location: string;
  filePath: string;
  line: number | null;
}

export interface DiscussionThread {
  id: string;
  notes: DiscussionNote[];
  isSystem: boolean;
  isResolvable: boolean;
  isResolved: boolean;
}

export interface MrVersion {
  id: number;
  headSha: string;
  baseSha: string;
  startSha: string;
  createdAt: string;
  state: string;
}

export interface MrCommit {
  id: string;
  shortId: string;
  title: string;
  message: string;
  authorName: string;
  authorEmail: string;
  authoredDate: string;
  webUrl: string;
}

export interface MrPipeline {
  id: number;
  status: string;
  ref: string;
  sha: string;
  source?: string;
  createdAt: string;
  updatedAt: string;
  webUrl: string;
}

export interface ClosingIssue {
  id: number;
  iid: number;
  projectId: number;
  projectPath: string;
  title: string;
  state: string;
  labels: string[];
  webUrl: string;
  author: UserSummary | null;
}

export interface MrDetailPayload {
  isDemo?: boolean;
  connectionId?: string;
  host?: string;
  etag: string | null;
  projectPath: string;
  selectedVersionId: string;
  mr: {
    id: number;
    iid: number;
    projectId: number;
    projectPath: string;
    title: string;
    description: string;
    descriptionHtml: string;
    state: string;
    draft: boolean;
    sourceBranch: string;
    targetBranch: string;
    author: UserSummary | null;
    assignees: UserSummary[];
    reviewers: UserSummary[];
    labels: string[];
    sha: string;
    baseSha: string;
    createdAt: string;
    updatedAt: string;
    mergedAt: string;
    closedAt: string;
    webUrl: string;
    userNotesCount: number;
    mergeability: MergeabilityStatus | null;
    pipeline: MrPipeline | null;
    changesCount: number | string;
  };
  rawDiff: string;
  stats: {
    totalFiles: number;
    totalAdditions: number;
    totalDeletions: number;
    files: DiffFileStat[];
  };
  fileTree: FileTreeNode[];
  diffHashes: Record<string, string>;
  imageDiffs: Record<string, ImageDiffDescriptor>;
  hasOverflow: boolean;
  discussions: DiscussionThread[];
  unresolvedCount: number;
  hasPartialDiscussions: boolean;
  versions: MrVersion[];
  commits: MrCommit[];
  pipelines: MrPipeline[];
  closingIssues: ClosingIssue[];
}

export interface IssueListItem {
  id: number;
  iid: number;
  projectId: number;
  projectPath: string;
  title: string;
  state: string;
  labels: string[];
  author: UserSummary | null;
  assignees: UserSummary[];
  createdAt: string;
  updatedAt: string;
  closedAt: string;
  webUrl: string;
  userNotesCount: number;
  mergeRequestsCount: number;
  reference: string;
}

export interface IssueDetailPayload {
  issue: {
    id: number;
    iid: number;
    projectId: number;
    projectPath: string;
    title: string;
    description: string;
    descriptionHtml: string;
    state: string;
    labels: string[];
    author: UserSummary | null;
    assignees: UserSummary[];
    createdAt: string;
    updatedAt: string;
    closedAt: string;
    webUrl: string;
    milestone: { title: string; state: string } | null;
  };
  notes: Array<{
    id: number;
    author: UserSummary | null;
    body: string;
    bodyHtml: string;
    createdAt: string;
    system: boolean;
  }>;
  relatedMergeRequests: Array<{
    id: number;
    iid: number;
    projectPath: string;
    title: string;
    state: string;
    draft: boolean;
    author: UserSummary | null;
    updatedAt: string;
    webUrl: string;
    reference: string;
  }>;
}

export interface MrHistoryEntry {
  id: string;
  ownerId: string;
  connectionId: string;
  host: string;
  projectPath: string;
  iid: number;
  title: string;
  state: string;
  draft: boolean;
  sourceBranch: string;
  targetBranch: string;
  authorName: string;
  webUrl: string;
  pinned: boolean;
  lastViewedAtMs: number;
}

export interface UserPreferences {
  autoApplyUpdates: boolean;
  pollIntervalSec: 15 | 30 | 60;
  defaultDiffLayout: 'side-by-side' | 'line-by-line';
  defaultMrScope: 'all' | 'assigned_to_me' | 'created_by_me' | 'reviews_for_me';
}

export interface ActiveMrTarget {
  connectionId?: string;
  projectPath: string;
  iid: number;
  isDemo?: boolean;
}

export interface LiveUpdateEvent {
  reason: 'new_push' | 'state_change' | 'new_comment' | 'pipeline_change' | 'mergeability_change' | 'updated';
  prevHeadSha: string;
  headSha: string;
  state: string;
  draft: boolean;
  updatedAt: string;
  userNotesCount: number;
  mergeability: MergeabilityStatus | null;
  pipelineStatus: string | null;
  etag: string | null;
  checkedAt: string;
}
