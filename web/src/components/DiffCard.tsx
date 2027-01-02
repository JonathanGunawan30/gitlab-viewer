import { useEffect, useMemo, useRef, useState } from 'react';
import * as Diff2Html from 'diff2html';
import hljs from 'highlight.js';
import { Check, ChevronDown, ChevronRight, Copy, CheckCheck } from 'lucide-react';
import { ImageDiffViewer } from './ImageDiffViewer';
import { copyToClipboard, isImageFilePath } from '../lib/format';
import type { DiffFileStat, ImageDiffDescriptor } from '../types';

interface DiffCardProps {
  index: number;
  file: DiffFileStat;
  diffChunk: string;
  outputFormat: 'side-by-side' | 'line-by-line';
  connectionId?: string;
  imageDescriptor?: ImageDiffDescriptor;
  isReviewed: boolean;
  isUpdated: boolean;
  collapsed: boolean;
  eager: boolean;
  onToggleCollapse: () => void;
  onToggleReviewed: () => void;
}

const LARGE_FILE_LINES = 500;
const LARGE_FILE_BYTES = 100 * 1024;
const WORD_MATCH_MAX_LINES = 1200;

function detectLanguage(fileName: string): string | undefined {
  const ext = fileName.split('.').pop()?.toLowerCase() || '';
  const map: Record<string, string> = {
    ts: 'typescript',
    tsx: 'typescript',
    js: 'javascript',
    jsx: 'javascript',
    mjs: 'javascript',
    cjs: 'javascript',
    json: 'json',
    css: 'css',
    scss: 'scss',
    html: 'xml',
    vue: 'xml',
    php: 'php',
    py: 'python',
    go: 'go',
    rs: 'rust',
    java: 'java',
    kt: 'kotlin',
    rb: 'ruby',
    sh: 'bash',
    bash: 'bash',
    yml: 'yaml',
    yaml: 'yaml',
    md: 'markdown',
    sql: 'sql',
    xml: 'xml',
    toml: 'ini'
  };
  return map[ext];
}

export function DiffCard({
  index,
  file,
  diffChunk,
  outputFormat,
  connectionId,
  imageDescriptor,
  isReviewed,
  isUpdated,
  collapsed,
  eager,
  onToggleCollapse,
  onToggleReviewed
}: DiffCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  const diffHostRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(eager);
  const [copied, setCopied] = useState(false);

  const isImage = isImageFilePath(file.name);
  const totalLines = (file.added || 0) + (file.deleted || 0);
  const isLarge = totalLines > LARGE_FILE_LINES || diffChunk.length > LARGE_FILE_BYTES;

  useEffect(() => {
    if (visible || !cardRef.current || typeof IntersectionObserver === 'undefined') {
      if (!visible) setVisible(true);
      return;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((e) => e.isIntersecting)) {
          setVisible(true);
          observer.disconnect();
        }
      },
      { rootMargin: '400px 0px' }
    );
    observer.observe(cardRef.current);
    return () => observer.disconnect();
  }, [visible]);

  const renderedHtml = useMemo(() => {
    if (isImage || collapsed || !visible || !diffChunk.trim()) return '';
    try {
      const matching =
        totalLines > 2000
          ? 'none'
          : totalLines > WORD_MATCH_MAX_LINES || isLarge
            ? 'lines'
            : 'words';
      return Diff2Html.html(diffChunk, {
        drawFileList: false,
        matching,
        outputFormat,
        renderNothingWhenEmpty: false
      });
    } catch {
      return '';
    }
  }, [isImage, collapsed, visible, diffChunk, outputFormat, totalLines, isLarge]);

  // Apply syntax highlighting asynchronously after diff table renders
  useEffect(() => {
    const el = diffHostRef.current;
    if (!el || !renderedHtml || totalLines > 1500) return;

    const lang = detectLanguage(file.name);
    const codeLines = el.querySelectorAll<HTMLElement>('.d2h-code-line-ctn');
    const raf = requestAnimationFrame(() => {
      for (const node of Array.from(codeLines)) {
        if (node.dataset.highlighted === '1') continue;
        // Skip lines with nested word-diff <ins>/<del> to avoid stripping highlight tags
        if (node.querySelector('ins, del')) {
          node.dataset.highlighted = '1';
          continue;
        }
        const text = node.textContent || '';
        if (!text.trim()) continue;
        try {
          if (lang && hljs.getLanguage(lang)) {
            node.innerHTML = hljs.highlight(text, { language: lang, ignoreIllegals: true }).value;
          }
        } catch {
          // Leave plain text
        }
        node.dataset.highlighted = '1';
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [renderedHtml, file.name, totalLines]);

  const handleCopy = async () => {
    const ok = await copyToClipboard(file.name);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    }
  };

  return (
    <section
      ref={cardRef}
      id={`diff-file-${index}`}
      data-file-name={file.name}
      className="mb-4 overflow-hidden rounded-lg border border-[#30363d] bg-[#0d1117]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#21262d] bg-[#161b22] px-2.5 py-2 sm:px-3">
        <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={onToggleCollapse}
            className="shrink-0 rounded p-1 text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc] sm:p-0.5"
            aria-label={collapsed ? 'Expand file diff' : 'Collapse file diff'}
          >
            {collapsed ? <ChevronRight className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
          </button>

          <span className="min-w-0 truncate font-mono text-[11px] font-medium text-[#f0f6fc] sm:text-xs" title={file.name}>
            {file.status === 'R' && file.oldName && file.oldName !== file.name
              ? `${file.oldName} → ${file.name}`
              : file.name}
          </span>

          {isUpdated && (
            <span className="shrink-0 rounded-full border border-[#58a6ff]/40 bg-[#58a6ff]/15 px-1.5 py-0.5 text-[9px] font-semibold text-[#58a6ff] sm:px-2 sm:text-[10px]">
              Updated
            </span>
          )}

          {isLarge && (
            <span className="hidden shrink-0 rounded border border-[#d29922]/40 bg-[#d29922]/15 px-1.5 py-0.5 text-[10px] text-[#e3b341] sm:inline">
              Large file
            </span>
          )}

          <span className="flex shrink-0 items-center gap-1 font-mono text-[10px] sm:gap-1.5 sm:text-[11px]">
            {file.added > 0 && <span className="text-[#3fb950]">+{file.added}</span>}
            {file.deleted > 0 && <span className="text-[#f85149]">-{file.deleted}</span>}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
          <button
            type="button"
            onClick={handleCopy}
            aria-label="Copy file path"
            className="inline-flex items-center gap-1 rounded border border-[#30363d] bg-[#0d1117] px-2 py-1 text-[11px] text-[#c9d1d9] hover:bg-[#21262d]"
          >
            {copied ? <CheckCheck className="h-3.5 w-3.5 text-[#3fb950] sm:h-3 sm:w-3" /> : <Copy className="h-3.5 w-3.5 sm:h-3 sm:w-3" />}
            <span className="hidden sm:inline">{copied ? 'Copied' : 'Copy Path'}</span>
          </button>

          <button
            type="button"
            onClick={onToggleReviewed}
            className={`inline-flex items-center gap-1 rounded border px-2 py-1 text-[11px] font-medium transition-colors ${
              isReviewed
                ? 'border-[#2ea043]/50 bg-[#2ea043]/20 text-[#3fb950]'
                : 'border-[#30363d] bg-[#0d1117] text-[#c9d1d9] hover:border-[#58a6ff] hover:text-[#f0f6fc]'
            }`}
          >
            <Check className="h-3 w-3" />
            <span className="hidden sm:inline">{isReviewed ? 'Reviewed' : 'Mark Reviewed'}</span>
            <span className="sm:hidden">{isReviewed ? 'Done' : 'Mark'}</span>
          </button>
        </div>
      </div>

      {!collapsed && (
        <div>
          {isImage && imageDescriptor ? (
            <ImageDiffViewer descriptor={imageDescriptor} connectionId={connectionId} />
          ) : !visible ? (
            <div className="p-6 text-center text-xs text-[#6e7681]">Loading diff...</div>
          ) : renderedHtml ? (
            <div ref={diffHostRef} dangerouslySetInnerHTML={{ __html: renderedHtml }} />
          ) : (
            <div className="p-5 text-center text-xs text-[#8b949e]">
              No textual diff available for this file.
            </div>
          )}
        </div>
      )}
    </section>
  );
}
