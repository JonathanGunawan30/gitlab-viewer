export function formatRelativeTime(isoOrMs: string | number | undefined): string {
  if (!isoOrMs) return '';
  const ts = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(isoOrMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.floor((Date.now() - ts) / 1000);
  if (diffSec < 10) return 'just now';
  if (diffSec < 60) return `${diffSec}s ago`;
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString();
}

export function formatShortTime(iso: string | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

export function isImageFilePath(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|svg|ico|bmp|avif)$/i.test(filePath.split('?')[0]);
}

export function getStateBadgeClass(state: string, draft = false): string {
  if (draft) return 'bg-[#484f58]/40 text-[#c9d1d9] border-[#484f58]';
  switch (state?.toLowerCase()) {
    case 'opened':
      return 'bg-[#238636]/20 text-[#3fb950] border-[#2ea043]/40';
    case 'merged':
      return 'bg-[#8957e5]/20 text-[#bc8cff] border-[#8957e5]/40';
    case 'closed':
      return 'bg-[#da3633]/20 text-[#f85149] border-[#f85149]/40';
    case 'locked':
      return 'bg-[#d29922]/20 text-[#e3b341] border-[#d29922]/40';
    default:
      return 'bg-[#30363d]/50 text-[#8b949e] border-[#30363d]';
  }
}

export function getStateLabel(state: string, draft = false): string {
  if (draft) return 'DRAFT';
  switch (state?.toLowerCase()) {
    case 'opened':
      return 'OPEN';
    case 'merged':
      return 'MERGED';
    case 'closed':
      return 'CLOSED';
    case 'locked':
      return 'LOCKED';
    default:
      return (state || 'OPEN').toUpperCase();
  }
}

export function getMergeabilityClass(tone: string): string {
  switch (tone) {
    case 'mergeable':
      return 'bg-[#2ea043]/15 text-[#3fb950] border-[#2ea043]/40';
    case 'blocked':
      return 'bg-[#f85149]/15 text-[#f85149] border-[#f85149]/40';
    case 'warning':
      return 'bg-[#d29922]/15 text-[#e3b341] border-[#d29922]/40';
    default:
      return 'bg-[#388bfd]/15 text-[#58a6ff] border-[#388bfd]/40';
  }
}

export function getPipelineBadgeClass(status: string): string {
  switch (status?.toLowerCase()) {
    case 'success':
      return 'bg-[#2ea043]/15 text-[#3fb950] border-[#2ea043]/40';
    case 'failed':
    case 'canceled':
      return 'bg-[#f85149]/15 text-[#f85149] border-[#f85149]/40';
    case 'running':
    case 'pending':
    case 'preparing':
    case 'created':
      return 'bg-[#388bfd]/15 text-[#58a6ff] border-[#388bfd]/40';
    default:
      return 'bg-[#30363d]/50 text-[#8b949e] border-[#30363d]';
  }
}

export async function copyToClipboard(text: string): Promise<boolean> {
  if (!text) return false;
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      document.body.removeChild(ta);
      return ok;
    } catch {
      return false;
    }
  }
}
