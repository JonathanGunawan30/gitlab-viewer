import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  Folder,
  FolderOpen,
  List,
  Search,
  FolderTree,
  Check
} from 'lucide-react';
import type { DiffFileStat, FileTreeNode } from '../types';

interface FileTreeSidebarProps {
  files: DiffFileStat[];
  fileTree: FileTreeNode[];
  reviewedSet: Set<string>;
  updatedFileNames: Set<string>;
  activeFileIndex: number | null;
  onSelectFile: (index: number) => void;
  onToggleReviewed: (fileName: string) => void;
}

const STATUS_BADGE_COLORS: Record<string, string> = {
  A: 'text-[#3fb950] border-[#2ea043]/40 bg-[#2ea043]/10',
  D: 'text-[#f85149] border-[#f85149]/40 bg-[#f85149]/10',
  M: 'text-[#e3b341] border-[#d29922]/40 bg-[#d29922]/10',
  R: 'text-[#58a6ff] border-[#388bfd]/40 bg-[#388bfd]/10'
};

export function FileTreeSidebar({
  files,
  fileTree,
  reviewedSet,
  updatedFileNames,
  activeFileIndex,
  onSelectFile,
  onToggleReviewed
}: FileTreeSidebarProps) {
  const [query, setQuery] = useState('');
  const [viewMode, setViewMode] = useState<'tree' | 'flat'>('tree');
  const [collapsedFolders, setCollapsedFolders] = useState<Set<string>>(new Set());
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const isTyping = target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName);
      if (e.key === '/' && !isTyping) {
        e.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const lowerQuery = query.trim().toLowerCase();

  const filteredFlatFiles = useMemo(() => {
    return files
      .map((f, index) => ({ ...f, index }))
      .filter((f) => !lowerQuery || f.name.toLowerCase().includes(lowerQuery));
  }, [files, lowerQuery]);

  const filterTreeNodes = (nodes: FileTreeNode[]): FileTreeNode[] => {
    if (!lowerQuery) return nodes;
    const out: FileTreeNode[] = [];
    for (const node of nodes) {
      if (node.type === 'file') {
        if (node.fullPath.toLowerCase().includes(lowerQuery)) out.push(node);
      } else {
        const children = filterTreeNodes(node.children);
        if (children.length > 0) {
          out.push({ ...node, children });
        }
      }
    }
    return out;
  };

  const visibleTree = useMemo(() => filterTreeNodes(fileTree), [fileTree, lowerQuery]);

  const reviewedCount = files.filter((f) => reviewedSet.has(f.name)).length;
  const progressPct = files.length > 0 ? Math.round((reviewedCount / files.length) * 100) : 0;

  const toggleFolder = (folderPath: string) => {
    setCollapsedFolders((prev) => {
      const next = new Set(prev);
      if (next.has(folderPath)) next.delete(folderPath);
      else next.add(folderPath);
      return next;
    });
  };

  const renderFileRow = (
    fileIndex: number,
    fullPath: string,
    displayName: string,
    status: string,
    added: number,
    deleted: number,
    depth: number
  ) => {
    const isReviewed = reviewedSet.has(fullPath);
    const isUpdated = updatedFileNames.has(fullPath);
    const isActive = activeFileIndex === fileIndex;

    return (
      <div
        key={`${fileIndex}-${fullPath}`}
        style={{ paddingLeft: `${8 + depth * 12}px` }}
        onClick={() => onSelectFile(fileIndex)}
        className={`group flex cursor-pointer items-center gap-1.5 rounded-md py-1.5 pr-2 text-xs transition-colors ${
          isActive
            ? 'bg-[#1f6feb]/20 text-[#f0f6fc]'
            : 'text-[#c9d1d9] hover:bg-[#21262d]'
        } ${isReviewed ? 'opacity-65' : ''}`}
        title={fullPath}
      >
        <button
          type="button"
          onClick={(e) => {
            e.stopPropagation();
            onToggleReviewed(fullPath);
          }}
          aria-label={`Mark ${fullPath} as reviewed`}
          className={`flex h-3.5 w-3.5 shrink-0 items-center justify-center rounded border transition-colors ${
            isReviewed
              ? 'border-[#2ea043] bg-[#2ea043] text-white'
              : 'border-[#484f58] bg-transparent hover:border-[#58a6ff]'
          }`}
        >
          {isReviewed && <Check className="h-2.5 w-2.5 stroke-[3]" />}
        </button>

        <FileCode2 className="h-3.5 w-3.5 shrink-0 text-[#8b949e]" />

        <span className="min-w-0 flex-1 truncate">{displayName}</span>

        {isUpdated && (
          <span className="shrink-0 rounded bg-[#58a6ff]/20 px-1 text-[9px] font-semibold uppercase text-[#58a6ff]">
            New
          </span>
        )}

        <span className="flex shrink-0 items-center gap-1 font-mono text-[10px]">
          {added > 0 && <span className="text-[#3fb950]">+{added}</span>}
          {deleted > 0 && <span className="text-[#f85149]">-{deleted}</span>}
        </span>

        <span
          className={`shrink-0 rounded border px-1 text-[9px] font-bold ${
            STATUS_BADGE_COLORS[status] || STATUS_BADGE_COLORS.M
          }`}
        >
          {status}
        </span>
      </div>
    );
  };

  const renderTree = (nodes: FileTreeNode[], depth = 0) => {
    return nodes.map((node) => {
      if (node.type === 'folder') {
        const isCollapsed = !lowerQuery && collapsedFolders.has(node.path);
        return (
          <div key={node.path}>
            <button
              type="button"
              onClick={() => toggleFolder(node.path)}
              style={{ paddingLeft: `${8 + depth * 12}px` }}
              className="flex w-full items-center gap-1.5 rounded-md py-1 pr-2 text-left text-xs font-medium text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]"
            >
              {isCollapsed ? (
                <ChevronRight className="h-3 w-3 shrink-0" />
              ) : (
                <ChevronDown className="h-3 w-3 shrink-0" />
              )}
              {isCollapsed ? (
                <Folder className="h-3.5 w-3.5 shrink-0 text-[#58a6ff]/80" />
              ) : (
                <FolderOpen className="h-3.5 w-3.5 shrink-0 text-[#58a6ff]" />
              )}
              <span className="truncate">{node.name}</span>
            </button>
            {!isCollapsed && <div>{renderTree(node.children, depth + 1)}</div>}
          </div>
        );
      }

      return renderFileRow(
        node.fileIndex,
        node.fullPath,
        node.name,
        node.status,
        node.added,
        node.deleted,
        depth
      );
    });
  };

  return (
    <aside className="flex h-full w-full flex-col border-r border-[#30363d] bg-[#0d1117]">
      <div className="border-b border-[#21262d] p-3">
        <div className="mb-2 flex items-center justify-between text-[11px] text-[#8b949e]">
          <span className="font-medium text-[#c9d1d9]">
            Files ({files.length})
          </span>
          <span>
            {reviewedCount}/{files.length} reviewed ({progressPct}%)
          </span>
        </div>
        <div className="mb-3 h-1.5 w-full overflow-hidden rounded-full bg-[#21262d]">
          <div
            className="h-full rounded-full bg-[#3fb950] transition-all duration-300"
            style={{ width: `${progressPct}%` }}
          />
        </div>

        <div className="flex items-center gap-1.5">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6e7681]" />
            <input
              ref={searchInputRef}
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Filter files... (/)"
              className="w-full rounded-md border border-[#30363d] bg-[#090d13] py-1.5 pl-7 pr-2 text-xs text-[#f0f6fc] placeholder-[#6e7681] focus:border-[#58a6ff] focus:outline-none"
            />
          </div>
          <button
            type="button"
            onClick={() => setViewMode(viewMode === 'tree' ? 'flat' : 'tree')}
            title={viewMode === 'tree' ? 'Switch to flat list' : 'Switch to folder tree'}
            className="rounded-md border border-[#30363d] bg-[#161b22] p-1.5 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]"
          >
            {viewMode === 'tree' ? <List className="h-3.5 w-3.5" /> : <FolderTree className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto p-1.5">
        {viewMode === 'tree' ? (
          visibleTree.length > 0 ? (
            renderTree(visibleTree)
          ) : (
            <div className="p-4 text-center text-xs text-[#6e7681]">No matching files</div>
          )
        ) : filteredFlatFiles.length > 0 ? (
          filteredFlatFiles.map((f) =>
            renderFileRow(f.index, f.name, f.name, f.status, f.added, f.deleted, 0)
          )
        ) : (
          <div className="p-4 text-center text-xs text-[#6e7681]">No matching files</div>
        )}
      </div>
    </aside>
  );
}
