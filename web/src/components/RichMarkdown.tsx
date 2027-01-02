import { useEffect, useRef } from 'react';
import { fetchProxiedImageBlobUrl } from '../lib/api';

interface RichMarkdownProps {
  html: string;
  connectionId?: string;
  className?: string;
}

/**
 * Renders server-sanitized Markdown HTML and upgrades any
 * [data-gitlab-proxy-path] images through the authenticated proxy endpoint.
 */
export function RichMarkdown({ html, connectionId, className = '' }: RichMarkdownProps) {
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = containerRef.current;
    if (!el || !connectionId) return;

    const imgs = Array.from(el.querySelectorAll<HTMLImageElement>('img[data-gitlab-proxy-path]'));
    if (imgs.length === 0) return;

    const controller = new AbortController();
    const createdUrls: string[] = [];

    for (const img of imgs) {
      const proxyPath = img.getAttribute('data-gitlab-proxy-path');
      if (!proxyPath) continue;
      const qs = new URLSearchParams({ connectionId, uploadPath: proxyPath });
      img.alt = img.alt || 'Attachment';

      fetchProxiedImageBlobUrl(`/api/proxy/upload?${qs.toString()}`, controller.signal)
        .then((blobUrl) => {
          createdUrls.push(blobUrl);
          img.src = blobUrl;
        })
        .catch(() => {
          if (!controller.signal.aborted) {
            img.alt = `${img.alt} (image unavailable)`;
          }
        });
    }

    return () => {
      controller.abort();
      for (const u of createdUrls) {
        URL.revokeObjectURL(u);
      }
    };
  }, [html, connectionId]);

  return (
    <div
      ref={containerRef}
      className={`md-prose ${className}`}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  );
}
