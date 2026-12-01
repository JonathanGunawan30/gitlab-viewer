import { marked } from 'marked';
import sanitizeHtml from 'sanitize-html';

// Configure marked globally for GFM and line breaks
marked.setOptions({
  gfm: true,
  breaks: true
});

/**
 * Validates that a URL uses http: or https: and returns a normalized string or fallback.
 * @param {string} url
 * @param {string} [fallback='#']
 * @returns {string}
 */
export function sanitizeExternalUrl(url, fallback = '#') {
  if (!url || typeof url !== 'string') return fallback;
  const trimmed = url.trim();
  if (!trimmed) return fallback;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.href;
    }
  } catch {
    // Invalid URL
  }
  return fallback;
}

/**
 * Builds sanitize-html options tailored to a GitLab MR context.
 * @param {string} [baseUrl='']
 */
function createSanitizeOptions(baseUrl = '') {
  let projectBase = '';
  let origin = '';
  if (baseUrl) {
    try {
      const u = new URL(baseUrl);
      origin = u.origin;
      const mrIndex = u.pathname.indexOf('/-/merge_requests/');
      if (mrIndex !== -1) {
        projectBase = u.origin + u.pathname.slice(0, mrIndex) + '/';
      } else {
        const altIndex = u.pathname.indexOf('/merge_requests/');
        if (altIndex !== -1) {
          projectBase = u.origin + u.pathname.slice(0, altIndex) + '/';
        } else {
          projectBase = baseUrl.endsWith('/') ? baseUrl : baseUrl + '/';
        }
      }
    } catch {
      // Invalid baseUrl, leave relative resolver empty
    }
  }

  return {
    allowedTags: [
      'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'blockquote', 'p', 'a', 'ul', 'ol',
      'nl', 'li', 'b', 'i', 'strong', 'em', 'strike', 'code', 'hr', 'br', 'div',
      'table', 'thead', 'caption', 'tbody', 'tr', 'th', 'td', 'pre', 'span',
      'img', 'del', 'sup', 'sub', 'details', 'summary', 'input'
    ],
    allowedAttributes: {
      a: ['href', 'name', 'target', 'rel'],
      img: ['src', 'alt', 'title', 'width', 'height', 'loading'],
      input: ['type', 'checked', 'disabled'],
      span: ['class', 'style'],
      div: ['class'],
      code: ['class'],
      pre: ['class'],
      th: ['align', 'colspan', 'rowspan'],
      td: ['align', 'colspan', 'rowspan']
    },
    allowedStyles: {
      span: {
        color: [/^#(0x)?[0-9a-f]+$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i],
        'background-color': [/^#(0x)?[0-9a-f]+$/i, /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/i],
        'font-weight': [/^(bold|normal|[1-9]00)$/i],
        'font-style': [/^(italic|normal|oblique)$/i],
        'text-decoration': [/^(none|underline|line-through)$/i]
      }
    },
    allowedSchemes: ['http', 'https', 'mailto', 'data'],
    allowedSchemesByTag: {
      img: ['http', 'https', 'data']
    },
    transformTags: {
      a: (tagName, attribs) => {
        const cleanHref = (attribs.href || '').trim();
        if (/^(javascript|vbscript|data):/i.test(cleanHref)) {
          delete attribs.href;
        }
        return {
          tagName: 'a',
          attribs: {
            ...attribs,
            target: '_blank',
            rel: 'noopener noreferrer'
          }
        };
      },
      img: (tagName, attribs) => {
        let src = (attribs.src || '').trim();
        if (src.startsWith('data:')) {
          return {
            tagName: 'img',
            attribs: { ...attribs, src }
          };
        }
        if ((src.startsWith('/uploads/') || src.startsWith('uploads/')) && projectBase) {
          try {
            const cleanSub = src.replace(/^\/?uploads\//, 'uploads/');
            src = new URL(cleanSub, projectBase).href;
          } catch {
            // Keep original src
          }
        } else if (src.startsWith('/') && !src.startsWith('//') && origin) {
          try {
            src = new URL(src, origin).href;
          } catch {
            // Keep original src
          }
        }
        return {
          tagName: 'img',
          attribs: { ...attribs, src }
        };
      },
      input: (tagName, attribs) => {
        if (attribs.type === 'checkbox') {
          return {
            tagName: 'input',
            attribs: {
              type: 'checkbox',
              disabled: 'disabled',
              ...(attribs.checked !== undefined ? { checked: attribs.checked } : {})
            }
          };
        }
        return { tagName: 'span', attribs: {} };
      }
    }
  };
}

/**
 * Parses and sanitizes Markdown to prevent XSS attacks.
 * @param {string} markdownText
 * @param {string} [baseUrl=''] - Base URL (e.g. MR web_url) to resolve relative GitLab assets
 * @returns {string}
 */
export function renderMarkdown(markdownText, baseUrl = '') {
  if (!markdownText || typeof markdownText !== 'string') return '';
  const rawHtml = marked.parse(markdownText);
  return sanitizeHtml(rawHtml, createSanitizeOptions(baseUrl));
}
