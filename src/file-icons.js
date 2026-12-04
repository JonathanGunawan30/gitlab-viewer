/**
 * Resolves a semantic technology/file-type icon key from a repository file path.
 * @param {string} filePath
 * @returns {string}
 */
export function getFileIconKey(filePath) {
  if (!filePath || typeof filePath !== 'string') return 'default';

  const baseName = filePath.split('/').pop()?.toLowerCase() || '';
  if (!baseName) return 'default';

  if (
    baseName === 'dockerfile' ||
    baseName.startsWith('dockerfile.') ||
    baseName === 'containerfile' ||
    baseName === 'docker-compose.yml' ||
    baseName === 'docker-compose.yaml' ||
    baseName === 'compose.yml' ||
    baseName === 'compose.yaml' ||
    baseName === '.dockerignore'
  ) {
    return 'docker';
  }

  if (
    baseName === '.gitignore' ||
    baseName === '.gitattributes' ||
    baseName === '.gitmodules' ||
    baseName === '.gitkeep'
  ) {
    return 'git';
  }

  if (
    baseName === 'package-lock.json' ||
    baseName === 'pnpm-lock.yaml' ||
    baseName === 'yarn.lock' ||
    baseName === 'composer.lock' ||
    baseName === 'cargo.lock' ||
    baseName === 'gemfile.lock' ||
    baseName === 'poetry.lock' ||
    baseName === 'go.sum' ||
    baseName.endsWith('.lock')
  ) {
    return 'lock';
  }

  if (
    baseName === 'makefile' ||
    baseName === 'gnumakefile' ||
    baseName === 'justfile'
  ) {
    return 'shell';
  }

  if (baseName === 'gemfile' || baseName === 'rakefile') {
    return 'ruby';
  }

  if (
    baseName === '.env' ||
    baseName.startsWith('.env.') ||
    baseName === '.editorconfig' ||
    baseName === '.npmrc' ||
    baseName === '.nvmrc' ||
    baseName.startsWith('.eslintrc') ||
    baseName.startsWith('.prettierrc') ||
    baseName.startsWith('.babelrc')
  ) {
    return 'config';
  }

  if (baseName.endsWith('.blade.php')) {
    return 'blade';
  }

  if (baseName.endsWith('.d.ts') || baseName.endsWith('.d.mts') || baseName.endsWith('.d.cts')) {
    return 'ts';
  }

  const dotIdx = baseName.lastIndexOf('.');
  if (dotIdx <= 0) return 'default';
  const ext = baseName.slice(dotIdx + 1);

  switch (ext) {
    case 'php':
    case 'phtml':
    case 'inc':
    case 'phar':
      return 'php';
    case 'js':
    case 'mjs':
    case 'cjs':
      return 'js';
    case 'ts':
    case 'mts':
    case 'cts':
      return 'ts';
    case 'jsx':
      return 'jsx';
    case 'tsx':
      return 'tsx';
    case 'vue':
      return 'vue';
    case 'svelte':
      return 'svelte';
    case 'html':
    case 'htm':
    case 'xhtml':
    case 'ejs':
    case 'hbs':
    case 'handlebars':
    case 'twig':
      return 'html';
    case 'css':
      return 'css';
    case 'scss':
    case 'sass':
    case 'less':
    case 'styl':
      return 'scss';
    case 'json':
    case 'jsonc':
    case 'json5':
    case 'geojson':
      return 'json';
    case 'yml':
    case 'yaml':
      return 'yaml';
    case 'toml':
    case 'ini':
    case 'cfg':
    case 'conf':
    case 'properties':
      return 'config';
    case 'xml':
    case 'xsd':
    case 'xsl':
    case 'xslt':
    case 'plist':
    case 'csproj':
      return 'xml';
    case 'md':
    case 'mdx':
    case 'markdown':
    case 'rst':
      return 'markdown';
    case 'py':
    case 'pyi':
    case 'pyx':
    case 'ipynb':
      return 'python';
    case 'go':
    case 'mod':
      return 'go';
    case 'rs':
      return 'rust';
    case 'java':
    case 'jar':
    case 'jsp':
      return 'java';
    case 'kt':
    case 'kts':
      return 'kotlin';
    case 'rb':
    case 'erb':
    case 'gemspec':
    case 'rake':
      return 'ruby';
    case 'c':
    case 'h':
      return 'c';
    case 'cpp':
    case 'cc':
    case 'cxx':
    case 'hpp':
    case 'hh':
    case 'hxx':
      return 'cpp';
    case 'cs':
      return 'csharp';
    case 'sql':
    case 'sqlite':
    case 'db':
    case 'prisma':
      return 'sql';
    case 'sh':
    case 'bash':
    case 'zsh':
    case 'fish':
    case 'ksh':
    case 'ps1':
    case 'psm1':
    case 'bat':
    case 'cmd':
      return 'shell';
    case 'svg':
      return 'svg';
    case 'png':
    case 'jpg':
    case 'jpeg':
    case 'gif':
    case 'webp':
    case 'ico':
    case 'bmp':
    case 'avif':
    case 'tiff':
      return 'image';
    case 'txt':
    case 'log':
    case 'csv':
    case 'tsv':
      return 'text';
    default:
      return 'default';
  }
}

const FILE_TECH_SVGS = {
  php: '<svg viewBox="0 0 16 16" width="15" height="15"><ellipse cx="8" cy="8" rx="7.2" ry="4.8" fill="#777bb4"/><path d="M3.3 6.6v3.7M3.3 6.9h1.1a1 1 0 0 1 0 1.9H3.3M6.9 5.5v3.3M6.9 7.2a1.1 1.1 0 0 1 2.2 0v1.6M10.7 6.6v3.7M10.7 6.9h1.1a1 1 0 0 1 0 1.9h-1.1" fill="none" stroke="#fff" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  blade: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.5 4.2 6 2.2l3.5 2v4l3.5-2 1.5.9v3.6l-5 2.9-3.5-2-3.5 2V4.2Z" fill="none" stroke="#ff2d20" stroke-width="1.35" stroke-linejoin="round"/><path d="M6 2.2v7.4l3.5 2M2.5 4.2 6 6.2l3.5-2" fill="none" stroke="#ff2d20" stroke-width="1.15" stroke-linejoin="round"/></svg>',
  js: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1" y="1" width="14" height="14" rx="2.5" fill="#f1e05a"/><path d="M7.2 7.2v4c0 .9-.4 1.4-1.2 1.4-.5 0-.9-.2-1.2-.6M12.3 8.1c-.2-.6-.7-.9-1.4-.9-.8 0-1.3.4-1.3 1.1 0 .6.4.9 1.3 1.1 1 .2 1.5.5 1.5 1.4 0 .9-.6 1.4-1.6 1.4-.8 0-1.4-.3-1.7-.9" fill="none" stroke="#161b22" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  ts: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1" y="1" width="14" height="14" rx="2.5" fill="#3178c6"/><path d="M4.1 7.4h3.7M6 7.4v4.9M12.3 8.1c-.2-.6-.7-.9-1.4-.9-.8 0-1.3.4-1.3 1.1 0 .6.4.9 1.3 1.1 1 .2 1.5.5 1.5 1.4 0 .9-.6 1.4-1.6 1.4-.8 0-1.4-.3-1.7-.9" fill="none" stroke="#fff" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  jsx: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="1.3" fill="#61dafb"/><g fill="none" stroke="#61dafb" stroke-width="1.1"><ellipse cx="8" cy="8" rx="6.5" ry="2.5"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(120 8 8)"/></g></svg>',
  tsx: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="1.3" fill="#38bdf8"/><g fill="none" stroke="#38bdf8" stroke-width="1.1"><ellipse cx="8" cy="8" rx="6.5" ry="2.5"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(60 8 8)"/><ellipse cx="8" cy="8" rx="6.5" ry="2.5" transform="rotate(120 8 8)"/></g></svg>',
  vue: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M1.2 2.5h3L8 9.2l3.8-6.7h3L8 14 1.2 2.5Z" fill="#41b883"/><path d="M4.2 2.5h2.2L8 5.4l1.6-2.9h2.2L8 9.2 4.2 2.5Z" fill="#35495e"/></svg>',
  svelte: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M12.2 4.2c-.8-1.4-2.6-2-4.1-1.3L4.4 4.6a3 3 0 0 0-1.6 3.5c.2.6.6 1.1 1.1 1.4-.4.6-.5 1.4-.2 2.2.6 1.4 2.4 2.1 3.9 1.4l3.7-1.7a3 3 0 0 0 1.6-3.5c-.2-.6-.6-1.1-1.1-1.4.4-.6.6-1.5.4-2.3Z" fill="none" stroke="#ff3e00" stroke-width="1.4" stroke-linejoin="round"/><path d="M6.2 7.2 9.8 5.6M6.2 10.4l3.6-1.6" stroke="#ff3e00" stroke-width="1.2" stroke-linecap="round"/></svg>',
  html: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M5 4.4 1.6 8 5 11.6M11 4.4 14.4 8 11 11.6M9.1 3.3 6.9 12.7" fill="none" stroke="#e44d26" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  css: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M6 2.8 4.6 13.2M11.4 2.8 10 13.2M2.8 6h10.8M2.4 10h10.8" fill="none" stroke="#42a5f5" stroke-width="1.4" stroke-linecap="round"/></svg>',
  scss: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M6 2.8 4.6 13.2M11.4 2.8 10 13.2M2.8 6h10.8M2.4 10h10.8" fill="none" stroke="#cf649a" stroke-width="1.4" stroke-linecap="round"/></svg>',
  json: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M5.8 2.8c-1.3 0-1.8.7-1.8 1.9v1.7c0 .8-.5 1.4-1.3 1.6.8.2 1.3.8 1.3 1.6v1.7c0 1.2.5 1.9 1.8 1.9M10.2 2.8c1.3 0 1.8.7 1.8 1.9v1.7c0 .8.5 1.4 1.3 1.6-.8.2-1.3.8-1.3 1.6v1.7c0 1.2-.5 1.9-1.8 1.9" fill="none" stroke="#eab308" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  yaml: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="3.5" cy="4" r="1.3" fill="#c084fc"/><circle cx="3.5" cy="8" r="1.3" fill="#c084fc"/><circle cx="3.5" cy="12" r="1.3" fill="#c084fc"/><path d="M6.8 4h6.7M6.8 8h5M6.8 12h6.7" stroke="#c084fc" stroke-width="1.4" stroke-linecap="round"/></svg>',
  config: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.5 4.5h11M2.5 8h11M2.5 11.5h11" stroke="#94a3b8" stroke-width="1.3" stroke-linecap="round"/><circle cx="5.5" cy="4.5" r="1.4" fill="#0d1117" stroke="#94a3b8" stroke-width="1.3"/><circle cx="10.5" cy="8" r="1.4" fill="#0d1117" stroke="#94a3b8" stroke-width="1.3"/><circle cx="6.5" cy="11.5" r="1.4" fill="#0d1117" stroke="#94a3b8" stroke-width="1.3"/></svg>',
  xml: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M5 4.4 1.6 8 5 11.6M11 4.4 14.4 8 11 11.6M9.1 3.3 6.9 12.7" fill="none" stroke="#f97316" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  markdown: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.2" y="2.8" width="13.6" height="10.4" rx="1.8" fill="none" stroke="#79c0ff" stroke-width="1.3"/><path d="M3.8 10.4V5.6l2 2.4 2-2.4v4.8M11.3 5.6v4.6m-1.5-1.4 1.5 1.6 1.5-1.6" fill="none" stroke="#79c0ff" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  python: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M7.9 1.6c-2.6 0-2.5 1.1-2.5 2.3v1.6h4.2v.6H4.2c-1.4 0-2.6.9-2.6 2.8s1 2.9 2.4 2.9h1.3v-1.7c0-1.3 1.1-2.3 2.5-2.3h2.9c1.1 0 2-.9 2-2V3.9c0-1.3-1.2-2.3-4.8-2.3Z" fill="#3776ab"/><path d="M8.1 14.4c2.6 0 2.5-1.1 2.5-2.3v-1.6H6.4v-.6h5.4c1.4 0 2.6-.9 2.6-2.8s-1-2.9-2.4-2.9h-1.3v1.7c0 1.3-1.1 2.3-2.5 2.3H5.3c-1.1 0-2 .9-2 2v1.9c0 1.3 1.2 2.3 4.8 2.3Z" fill="#ffd43b"/><circle cx="6.7" cy="3.3" r=".7" fill="#fff"/><circle cx="9.3" cy="12.7" r=".7" fill="#161b22"/></svg>',
  go: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M7 6.2a2.4 2.4 0 1 0 0 3.6V8.2H5.6M11.6 5.6a2.4 2.4 0 1 1 0 4.8 2.4 2.4 0 0 1 0-4.8ZM1.5 6.8h1.8M1.1 8.4h1.6M2 10h1.4" fill="none" stroke="#00add8" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  rust: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="8" cy="8" r="4.3" fill="none" stroke="#dea584" stroke-width="1.4"/><circle cx="8" cy="8" r="1.4" fill="#dea584"/><path d="M8 1.5v2M8 12.5v2M1.5 8h2M12.5 8h2M3.4 3.4l1.4 1.4M11.2 11.2l1.4 1.4M12.6 3.4l-1.4 1.4M4.8 11.2l-1.4 1.4" stroke="#dea584" stroke-width="1.3" stroke-linecap="round"/></svg>',
  java: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3.5 7.5h7v2.8a3.2 3.2 0 0 1-3.2 3.2h-.6a3.2 3.2 0 0 1-3.2-3.2V7.5ZM10.5 8h1.4a1.3 1.3 0 0 1 0 2.6h-1.4M5.6 5.2c0-.9.8-1.2.8-2M8.3 5.2c0-.9.8-1.2.8-2" fill="none" stroke="#f89820" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  kotlin: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2.2 2.2h11.6L8 8l5.8 5.8H2.2V2.2Z" fill="#7f52ff"/></svg>',
  ruby: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M4.5 2.8h7l2.8 3.6L8 13.6 1.7 6.4 4.5 2.8Z" fill="none" stroke="#e11d48" stroke-width="1.35" stroke-linejoin="round"/><path d="M1.7 6.4h12.6M4.5 2.8 6 6.4 8 13.6 10 6.4l1.5-3.6" fill="none" stroke="#e11d48" stroke-width="1.05" stroke-linejoin="round"/></svg>',
  c: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M11.5 5.2a4.3 4.3 0 1 0 0 5.6" fill="none" stroke="#5e97d0" stroke-width="2" stroke-linecap="round"/></svg>',
  cpp: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8.8 5.2a4 4 0 1 0 0 5.6M10.5 8h2.6M11.8 6.7v2.6M13.6 8h1.6M14.4 7.2v1.6" fill="none" stroke="#659ad2" stroke-width="1.4" stroke-linecap="round"/></svg>',
  csharp: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M8.6 5.2a4 4 0 1 0 0 5.6M11.2 5.4l-.6 5.2M13.6 5.4 13 10.6M10 7.1h4.6M9.8 9h4.6" fill="none" stroke="#a855f7" stroke-width="1.35" stroke-linecap="round"/></svg>',
  sql: '<svg viewBox="0 0 16 16" width="15" height="15"><ellipse cx="8" cy="4" rx="5" ry="1.9" fill="none" stroke="#38bdf8" stroke-width="1.3"/><path d="M3 4v8c0 1.1 2.2 2 5 2s5-.9 5-2V4M3 8c0 1.1 2.2 2 5 2s5-.9 5-2" fill="none" stroke="#38bdf8" stroke-width="1.3"/></svg>',
  shell: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.5" y="2.5" width="13" height="11" rx="2" fill="none" stroke="#4ade80" stroke-width="1.3"/><path d="M4.2 6.2 6.6 8l-2.4 1.8M7.8 10h3.6" fill="none" stroke="#4ade80" stroke-width="1.35" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  docker: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M2 8.5h11.5c.3 1.7-.7 4.2-3.5 4.8-2.8.6-6.2.1-7.4-2.1A4.8 4.8 0 0 1 2 8.5ZM4.5 6h2v2h-2zM7 6h2v2H7zM9.5 6h2v2h-2zM7 3.5h2v2H7z" fill="none" stroke="#2496ed" stroke-width="1.2" stroke-linejoin="round"/></svg>',
  git: '<svg viewBox="0 0 16 16" width="15" height="15"><circle cx="4.5" cy="4" r="1.5" fill="none" stroke="#f05032" stroke-width="1.3"/><circle cx="4.5" cy="12" r="1.5" fill="none" stroke="#f05032" stroke-width="1.3"/><circle cx="11.5" cy="6" r="1.5" fill="none" stroke="#f05032" stroke-width="1.3"/><path d="M4.5 5.5v5M4.5 9c0-2 5.5-1 7-1.5" fill="none" stroke="#f05032" stroke-width="1.3" stroke-linecap="round"/></svg>',
  svg: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 12.5 8 2.5l5 10-5-2.5-5 2.5Z" fill="none" stroke="#ffb13b" stroke-width="1.3" stroke-linejoin="round"/><circle cx="8" cy="2.5" r="1" fill="#ffb13b"/><circle cx="3" cy="12.5" r="1" fill="#ffb13b"/><circle cx="13" cy="12.5" r="1" fill="#ffb13b"/></svg>',
  image: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="1.8" y="2.5" width="12.4" height="11" rx="1.6" fill="none" stroke="#c084fc" stroke-width="1.3"/><circle cx="5.5" cy="6" r="1.1" fill="#c084fc"/><path d="M2.5 11.8 6 8.3l2.6 2.5 2-1.8 2.9 2.8" fill="none" stroke="#c084fc" stroke-width="1.2" stroke-linecap="round" stroke-linejoin="round"/></svg>',
  lock: '<svg viewBox="0 0 16 16" width="15" height="15"><rect x="3.5" y="7" width="9" height="6.5" rx="1.4" fill="none" stroke="#6e7681" stroke-width="1.3"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2" fill="none" stroke="#6e7681" stroke-width="1.3" stroke-linecap="round"/></svg>',
  text: '<svg viewBox="0 0 16 16" width="15" height="15"><path d="M3 3h10v10H3z" fill="none" stroke="#8b949e" stroke-width="1.25" stroke-linejoin="round"/><path d="M5.2 6h5.6M5.2 8.2h5.6M5.2 10.4h3.5" stroke="#8b949e" stroke-width="1.2" stroke-linecap="round"/></svg>',
  default: '<svg viewBox="0 0 16 16" width="15" height="15" fill="currentColor"><path d="M2 1.75C2 .784 2.784 0 3.75 0h6.586c.464 0 .909.184 1.237.513l2.914 2.914c.329.328.513.773.513 1.237v9.586A1.75 1.75 0 0 1 13.25 16h-9.5A1.75 1.75 0 0 1 2 14.25Zm1.75-.25a.25.25 0 0 0-.25.25v12.5c0 .138.112.25.25.25h9.5a.25.25 0 0 0 .25-.25V6h-2.75A1.75 1.75 0 0 1 9 4.25V1.5Zm6.75.062V4.25c0 .138.112.25.25.25h2.688l-.011-.013-2.914-2.914-.013-.011Z"/></svg>'
};

/**
 * Returns a crisp inline SVG icon corresponding to the file's technology/extension.
 * @param {string} filePath
 * @returns {string}
 */
export function renderFileIconSvg(filePath) {
  const key = getFileIconKey(filePath);
  return FILE_TECH_SVGS[key] || FILE_TECH_SVGS.default;
}
