import { useEffect, useState } from 'react';
import { fetchProxiedImageBlobUrl } from '../lib/api';

interface AuthenticatedImageProps {
  proxyUrl: string;
  alt: string;
  className?: string;
  onErrorText?: string;
}

export function AuthenticatedImage({
  proxyUrl,
  alt,
  className = '',
  onErrorText = 'Unable to load private image'
}: AuthenticatedImageProps) {
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    const controller = new AbortController();
    let createdUrl: string | null = null;
    setLoading(true);
    setError(null);
    setObjectUrl(null);

    fetchProxiedImageBlobUrl(proxyUrl, controller.signal)
      .then((url) => {
        createdUrl = url;
        setObjectUrl(url);
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : onErrorText);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [proxyUrl, onErrorText]);

  if (loading) {
    return (
      <div className="flex h-36 w-full items-center justify-center rounded border border-[#30363d] bg-[#161b22] text-xs text-[#8b949e]">
        Loading image...
      </div>
    );
  }

  if (error || !objectUrl) {
    return (
      <div className="flex h-28 w-full flex-col items-center justify-center gap-1 rounded border border-[#f85149]/30 bg-[#f85149]/10 px-3 text-center text-xs text-[#f85149]">
        <span>{onErrorText}</span>
        {error && <span className="text-[11px] text-[#8b949e]">{error}</span>}
      </div>
    );
  }

  return <img src={objectUrl} alt={alt} className={className} />;
}
