import { ExternalLink, Loader2, Lock, ShieldAlert } from 'lucide-react';
import { getStandaloneBrowserUrl } from '../lib/firebase';

export interface SignInErrorState {
  message: string;
  rejectedEmail?: string;
  showExternalLink?: boolean;
}

interface SignInPageProps {
  status: 'checking' | 'signed_out' | 'verifying';
  signingIn: boolean;
  error: SignInErrorState | null;
  onSignIn: () => Promise<boolean>;
}

function BrandMark({ size = 34 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      aria-hidden="true"
    >
      <rect width="36" height="36" rx="10" fill="url(#gv-mark-grad)" />
      <path
        d="M12.5 11.5V24.5"
        stroke="#FFF8F3"
        strokeWidth="2.4"
        strokeLinecap="round"
      />
      <path
        d="M23.5 24.5V19C23.5 15.8 21.1 13.5 17.5 13.5H13.2"
        stroke="#FFF8F3"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="12.5" cy="11" r="2.75" fill="#FFF8F3" />
      <circle cx="12.5" cy="25" r="2.75" fill="#FFF8F3" />
      <circle cx="23.5" cy="25" r="2.75" fill="#FFF8F3" />
      <defs>
        <linearGradient
          id="gv-mark-grad"
          x1="2"
          y1="2"
          x2="34"
          y2="34"
          gradientUnits="userSpaceOnUse"
        >
          <stop stopColor="#E05A2B" />
          <stop offset="1" stopColor="#F2994A" />
        </linearGradient>
      </defs>
    </svg>
  );
}

function GoogleGlyph() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}

export function SignInPage({ status, signingIn, error, onSignIn }: SignInPageProps) {
  const isBusy = signingIn || status === 'checking' || status === 'verifying';

  return (
    <div className="signin-shell grid min-h-[100dvh] w-full lg:grid-cols-[1.08fr_1fr]">
      {/* Left Architectural Editorial Panel (desktop) */}
      <aside className="signin-panel hidden flex-col justify-between p-12 text-[#fafaf9] xl:p-16 lg:flex">
        <div className="flex items-center gap-3">
          <BrandMark size={38} />
          <span className="text-[15px] font-semibold tracking-tight text-[#fafaf9]">
            GitLab Viewer
          </span>
        </div>

        <div className="my-12 max-w-lg space-y-8">
          <div className="space-y-4">
            <h2 className="text-[2.6rem] font-semibold leading-[1.1] tracking-[-0.03em] text-[#fafaf9]">
              Code review, always in sync with every push.
            </h2>
            <p className="text-[15px] leading-relaxed text-[#a8a29e]">
              A focused workspace for inspecting Merge Request diffs, tracking earlier push
              versions, and browsing project issues from any device.
            </p>
          </div>

          <div className="rounded-2xl border border-[#292524] bg-[#24201d]/85 p-5 shadow-2xl">
            <div className="flex items-center justify-between gap-3 text-[12px]">
              <span className="signin-mono truncate text-[#f5f0e8]">
                feat/interactive-web-app → main
              </span>
              <span className="signin-mono shrink-0 text-[#f2994a]">HEAD a93154d</span>
            </div>

            <div className="mt-4 flex items-baseline gap-3">
              <span className="signin-mono text-[13px] font-medium text-[#6ee7b7]">+418</span>
              <span className="signin-mono text-[13px] font-medium text-[#fca5a5]">-96</span>
              <span className="text-[12px] text-[#a8a29e]">11 files updated</span>
            </div>

            <div className="mt-4 space-y-1.5 border-t border-[#36312d] pt-3.5 text-[11.5px] text-[#d6d3d1]">
              <div className="signin-mono flex items-center justify-between">
                <span>Live push watcher</span>
                <span className="text-[#f2994a]">Connected</span>
              </div>
              <div className="signin-mono flex items-center justify-between">
                <span>Review checkpoints</span>
                <span className="text-[#a8a29e]">Synced across devices</span>
              </div>
            </div>
          </div>
        </div>

        <p className="text-[12.5px] tracking-wide text-[#a8a29e]">
          Private Workspace &middot; Authorized owner only
        </p>
      </aside>

      {/* Right Sign-In Canvas */}
      <main className="flex min-h-[100dvh] flex-col items-center justify-center px-5 py-10 pb-[calc(2.5rem+env(safe-area-inset-bottom))] sm:px-8 lg:px-14">
        <div className="w-full max-w-[420px]">
          {/* Mobile Compact Brand Header */}
          <div className="mb-7 flex items-center justify-center gap-2.5 lg:hidden">
            <BrandMark size={34} />
            <span className="text-[15px] font-semibold tracking-tight text-[#1c1917]">
              GitLab Viewer
            </span>
          </div>

          <section className="signin-card rounded-2xl p-7 sm:p-9">
            <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#78716c]">
              Private Access
            </p>
            <h1 className="mt-2.5 text-[1.75rem] font-semibold leading-tight tracking-[-0.025em] text-[#1c1917]">
              Sign in to continue
            </h1>
            <p className="mt-2 text-[14px] leading-relaxed text-[#57534e]">
              Use the authorized Google account to open your Merge Requests, diff history, and saved
              connections.
            </p>

            {/* Session checking / verification state */}
            {(status === 'checking' || status === 'verifying') && (
              <div className="mt-6 flex items-center gap-3 rounded-xl border border-[#e7e2da] bg-[#faf8f5] px-4 py-3 text-[13px] text-[#44403c]">
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-[#e05a2b]" />
                <span>
                  {status === 'checking' ? 'Checking session...' : 'Verifying workspace access...'}
                </span>
              </div>
            )}

            {/* Authorization / sign-in error */}
            {error && (
              <div
                role="alert"
                className="mt-6 rounded-xl border border-[#f5c2c0] bg-[#fef2f2] p-4 text-[13px] text-[#991b1b]"
              >
                <div className="flex items-start gap-2.5">
                  <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#b91c1c]" />
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <p className="font-medium leading-snug">{error.message}</p>
                    {error.rejectedEmail && (
                      <p className="signin-mono break-all text-[11.5px] text-[#7f1d1d]">
                        Account: {error.rejectedEmail}
                      </p>
                    )}
                    {error.showExternalLink && (
                      <a
                        href={getStandaloneBrowserUrl()}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="mt-2 inline-flex items-center gap-1.5 rounded-lg border border-[#e5c1be] bg-white px-3 py-1.5 text-[12px] font-semibold text-[#7f1d1d] hover:bg-[#fff5f5]"
                      >
                        Open in Browser to Sign In
                        <ExternalLink className="h-3.5 w-3.5" />
                      </a>
                    )}
                  </div>
                </div>
              </div>
            )}

            <button
              id="google-signin-button"
              type="button"
              onClick={onSignIn}
              disabled={isBusy}
              className="signin-primary-btn mt-7 flex min-h-[48px] w-full items-center justify-center gap-3 rounded-xl px-5 py-3 text-[14px] font-semibold disabled:cursor-not-allowed disabled:opacity-65"
            >
              {isBusy ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin text-[#f2994a]" />
                  <span>{signingIn ? 'Signing in...' : 'Please wait...'}</span>
                </>
              ) : (
                <>
                  <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-white shadow-sm">
                    <GoogleGlyph />
                  </span>
                  <span>Continue with Google</span>
                </>
              )}
            </button>

            <div className="mt-6 flex items-start gap-2.5 border-t border-[#efebe4] pt-5 text-[12px] leading-relaxed text-[#78716c]">
              <Lock className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[#a8a29e]" />
              <span>
                Single-owner access enforced. Access tokens remain on the server and are never
                exposed to the browser.
              </span>
            </div>
          </section>
        </div>
      </main>
    </div>
  );
}
