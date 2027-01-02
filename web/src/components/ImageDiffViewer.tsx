import { useState } from 'react';
import { AuthenticatedImage } from './AuthenticatedImage';
import type { ImageDiffDescriptor } from '../types';

type ImageDiffMode = '2up' | 'swipe' | 'onion';

interface ImageDiffViewerProps {
  descriptor: ImageDiffDescriptor;
  connectionId?: string;
}

function buildRepoProxyUrl(
  connectionId: string,
  projectId: number | string,
  filePath: string,
  ref: string
): string {
  const qs = new URLSearchParams({
    connectionId,
    projectId: String(projectId),
    path: filePath,
    ref
  });
  return `/api/proxy/repo-file?${qs.toString()}`;
}

export function ImageDiffViewer({ descriptor, connectionId }: ImageDiffViewerProps) {
  const [mode, setMode] = useState<ImageDiffMode>('2up');
  const [swipePos, setSwipePos] = useState(50);
  const [onionOpacity, setOnionOpacity] = useState(50);

  if (!connectionId) {
    return (
      <div className="p-6 text-center text-xs text-[#8b949e]">
        Connect a GitLab account to load image previews.
      </div>
    );
  }

  const beforeUrl = descriptor.beforeRef
    ? buildRepoProxyUrl(connectionId, descriptor.targetProjectId, descriptor.oldName || descriptor.name, descriptor.beforeRef)
    : null;
  const afterUrl = descriptor.afterRef
    ? buildRepoProxyUrl(connectionId, descriptor.sourceProjectId, descriptor.newName || descriptor.name, descriptor.afterRef)
    : null;

  const canCompareBoth = Boolean(beforeUrl && afterUrl);

  return (
    <div className="p-4">
      {canCompareBoth && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div className="inline-flex overflow-hidden rounded-md border border-[#30363d] bg-[#161b22] text-xs">
            {(
              [
                ['2up', '2-Up'],
                ['swipe', 'Swipe'],
                ['onion', 'Onion Skin']
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setMode(id)}
                className={`px-3 py-1.5 font-medium transition-colors ${
                  mode === id
                    ? 'bg-[#1f6feb] text-white'
                    : 'text-[#8b949e] hover:bg-[#21262d] hover:text-[#f0f6fc]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {mode === 'swipe' && (
            <label className="flex items-center gap-2 text-xs text-[#8b949e]">
              <span>Split</span>
              <input
                type="range"
                min={0}
                max={100}
                value={swipePos}
                onChange={(e) => setSwipePos(Number(e.target.value))}
                className="w-36 accent-[#58a6ff]"
              />
              <span className="w-8 text-right font-mono text-[#f0f6fc]">{swipePos}%</span>
            </label>
          )}
          {mode === 'onion' && (
            <label className="flex items-center gap-2 text-xs text-[#8b949e]">
              <span>Opacity</span>
              <input
                type="range"
                min={0}
                max={100}
                value={onionOpacity}
                onChange={(e) => setOnionOpacity(Number(e.target.value))}
                className="w-36 accent-[#58a6ff]"
              />
              <span className="w-8 text-right font-mono text-[#f0f6fc]">{onionOpacity}%</span>
            </label>
          )}
        </div>
      )}

      {!canCompareBoth && (
        <div className="image-checkerboard flex flex-col items-center justify-center rounded-lg border border-[#30363d] p-4">
          <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#8b949e]">
            {descriptor.status === 'A' ? 'Added Image' : 'Deleted Image'}
          </div>
          {afterUrl && (
            <AuthenticatedImage
              proxyUrl={afterUrl}
              alt={descriptor.name}
              className="max-h-[420px] max-w-full rounded border border-[#2ea043]/50 object-contain"
            />
          )}
          {beforeUrl && (
            <AuthenticatedImage
              proxyUrl={beforeUrl}
              alt={descriptor.oldName || descriptor.name}
              className="max-h-[420px] max-w-full rounded border border-[#f85149]/50 object-contain"
            />
          )}
        </div>
      )}

      {canCompareBoth && mode === '2up' && (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-lg border border-[#f85149]/40 bg-[#0d1117] p-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#f85149]">
              Before
            </div>
            <div className="image-checkerboard flex min-h-[160px] items-center justify-center rounded p-2">
              <AuthenticatedImage
                proxyUrl={beforeUrl!}
                alt={`Before: ${descriptor.oldName}`}
                className="max-h-[380px] max-w-full object-contain"
              />
            </div>
          </div>
          <div className="rounded-lg border border-[#2ea043]/40 bg-[#0d1117] p-3">
            <div className="mb-2 text-[11px] font-semibold uppercase tracking-wide text-[#3fb950]">
              After
            </div>
            <div className="image-checkerboard flex min-h-[160px] items-center justify-center rounded p-2">
              <AuthenticatedImage
                proxyUrl={afterUrl!}
                alt={`After: ${descriptor.newName}`}
                className="max-h-[380px] max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}

      {canCompareBoth && mode === 'swipe' && (
        <div className="image-checkerboard relative mx-auto flex min-h-[220px] max-w-3xl items-center justify-center overflow-hidden rounded-lg border border-[#30363d] p-2">
          <div className="relative w-full">
            <AuthenticatedImage
              proxyUrl={afterUrl!}
              alt={`After: ${descriptor.newName}`}
              className="mx-auto block max-h-[440px] max-w-full object-contain"
            />
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center overflow-hidden"
              style={{ clipPath: `inset(0 ${100 - swipePos}% 0 0)` }}
            >
              <AuthenticatedImage
                proxyUrl={beforeUrl!}
                alt={`Before: ${descriptor.oldName}`}
                className="mx-auto block max-h-[440px] max-w-full object-contain"
              />
            </div>
            <div
              className="pointer-events-none absolute bottom-0 top-0 w-0.5 bg-[#58a6ff] shadow-[0_0_8px_rgba(88,166,255,0.8)]"
              style={{ left: `${swipePos}%` }}
            />
          </div>
        </div>
      )}

      {canCompareBoth && mode === 'onion' && (
        <div className="image-checkerboard relative mx-auto flex min-h-[220px] max-w-3xl items-center justify-center overflow-hidden rounded-lg border border-[#30363d] p-2">
          <div className="relative w-full">
            <AuthenticatedImage
              proxyUrl={beforeUrl!}
              alt={`Before: ${descriptor.oldName}`}
              className="mx-auto block max-h-[440px] max-w-full object-contain"
            />
            <div
              className="pointer-events-none absolute inset-0 flex items-center justify-center"
              style={{ opacity: onionOpacity / 100 }}
            >
              <AuthenticatedImage
                proxyUrl={afterUrl!}
                alt={`After: ${descriptor.newName}`}
                className="mx-auto block max-h-[440px] max-w-full object-contain"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
