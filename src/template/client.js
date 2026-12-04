(function () {
  const viewerData = window.__GITLAB_VIEWER_DATA__ || {};
  const defaultRawDiff = viewerData.rawDiff || '';
  const filesMeta = Array.isArray(viewerData.filesMeta) ? viewerData.filesMeta : [];
  const imageDiffs = viewerData.imageDiffs || {};
  const mrKey = viewerData.mrKey || 'default';
  const mrUrl = viewerData.mrUrl || '#';

  const LARGE_FILE_LINES = 500;
  const LARGE_FILE_BYTES = 100 * 1024;
  const WORD_MATCH_MAX_LINES = 3000;
  const WORD_MATCH_MAX_BYTES = 250 * 1024;
  const LINE_MATCH_MAX_LINES = 15000;
  const LINE_MATCH_MAX_BYTES = 1500 * 1024;
  const HIGHLIGHT_MAX_FILE_LINES = 1500;
  const HIGHLIGHT_MAX_FILE_BYTES = 150 * 1024;
  const LAZY_RENDER_FILE_THRESHOLD = 15;
  const LAZY_RENDER_LINE_THRESHOLD = 2500;
  const LAZY_RENDER_BYTES_THRESHOLD = 300 * 1024;
  const INITIAL_EAGER_FILES = 5;

  let currentOutputFormat = 'side-by-side';
  let renderGeneration = 0;
  let activeObserver = null;
  let pendingQueue = [];
  let isQueueScheduled = false;
  let fileWrapperMap = [];
  let fileDiffChunks = [];
  let usePerFileMode = false;

  const collapsedFileIndices = new Set();
  const forceLoadedFiles = new Set();
  const renderedFiles = new Set();
  const imageViewModes = new Map();

  // Keep --sticky-header-height in sync with actual header+tabs height
  const stickyChrome = document.getElementById('top-sticky-wrapper');
  function syncStickyHeight() {
    if (!stickyChrome) return;
    const height = Math.ceil(stickyChrome.getBoundingClientRect().height);
    if (height > 0) {
      document.documentElement.style.setProperty('--sticky-header-height', height + 'px');
    }
  }
  syncStickyHeight();
  if (typeof ResizeObserver !== 'undefined' && stickyChrome) {
    new ResizeObserver(syncStickyHeight).observe(stickyChrome);
  } else {
    window.addEventListener('resize', syncStickyHeight);
  }

  function copyTextToClipboard(text) {
    if (!text) return Promise.reject(new Error('Nothing to copy'));
    if (navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      return navigator.clipboard.writeText(text).catch(() => fallbackCopyText(text));
    }
    return fallbackCopyText(text);
  }

  function fallbackCopyText(text) {
    return new Promise((resolve, reject) => {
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
        if (ok) resolve();
        else reject(new Error('Copy failed'));
      } catch (err) {
        reject(err);
      }
    });
  }

  function splitUnifiedDiffByFile(rawDiff) {
    if (!rawDiff || typeof rawDiff !== 'string') return [];
    const normalized = rawDiff.replace(/\r\n/g, '\n');
    const parts = normalized.split(/^(?=diff --git )/m).filter(part => part.trim().length > 0);
    if (parts.length === 0) return [];
    if (!parts[0].startsWith('diff --git ')) return [];
    return parts;
  }

  function getDiffMetrics() {
    const totalChangedLines = filesMeta.reduce((sum, f) => sum + (f.added || 0) + (f.deleted || 0), 0);
    const totalBytes = defaultRawDiff.length;
    const fileCount = filesMeta.length || fileDiffChunks.length;
    const isLargeDiff = (
      fileCount > LAZY_RENDER_FILE_THRESHOLD ||
      totalChangedLines > LAZY_RENDER_LINE_THRESHOLD ||
      totalBytes > LAZY_RENDER_BYTES_THRESHOLD
    );
    return { totalChangedLines, totalBytes, fileCount, isLargeDiff };
  }

  function isOversizedFile(index) {
    const meta = filesMeta[index];
    const chunk = fileDiffChunks[index] || '';
    const lineCount = (meta?.added || 0) + (meta?.deleted || 0);
    return lineCount > LARGE_FILE_LINES || chunk.length > LARGE_FILE_BYTES;
  }

  function resolveMatchingAlgorithm(metrics, fileMeta, chunk) {
    const fileLines = (fileMeta?.added || 0) + (fileMeta?.deleted || 0);
    const fileBytes = chunk ? chunk.length : 0;
    if (
      metrics.totalChangedLines > LINE_MATCH_MAX_LINES ||
      metrics.totalBytes > LINE_MATCH_MAX_BYTES ||
      fileLines > HIGHLIGHT_MAX_FILE_LINES ||
      fileBytes > HIGHLIGHT_MAX_FILE_BYTES
    ) {
      return 'none';
    }
    if (
      metrics.totalChangedLines > WORD_MATCH_MAX_LINES ||
      metrics.totalBytes > WORD_MATCH_MAX_BYTES ||
      fileLines > LARGE_FILE_LINES ||
      fileBytes > LARGE_FILE_BYTES
    ) {
      return 'lines';
    }
    return 'words';
  }

  function setWrapperCollapsed(wrapper, index, collapsed) {
    if (collapsed) {
      collapsedFileIndices.add(index);
    } else {
      collapsedFileIndices.delete(index);
      if (usePerFileMode && !renderedFiles.has(index)) {
        forceLoadedFiles.add(index);
        renderSingleFileDiff(index, renderGeneration);
      }
    }

    const diffContent = wrapper.querySelector('.d2h-files-diff, .d2h-file-diff, .diff-lazy-placeholder');
    const collapseBtn = wrapper.querySelector('.btn-collapse-file');
    if (diffContent) {
      diffContent.style.display = collapsed ? 'none' : '';
    }
    if (collapseBtn) {
      collapseBtn.textContent = collapsed ? 'Expand' : 'Collapse';
      collapseBtn.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    }
    updateCollapseAllButton();
  }

  function updateCollapseAllButton() {
    const toggleAllBtn = document.getElementById('btn-toggle-all-files');
    if (!toggleAllBtn) return;
    const total = fileWrapperMap.length || document.querySelectorAll('.d2h-file-wrapper').length;
    if (total === 0) {
      toggleAllBtn.style.display = 'none';
      return;
    }
    toggleAllBtn.style.display = '';
    const allCollapsed = collapsedFileIndices.size >= total;
    toggleAllBtn.textContent = allCollapsed ? 'Expand All' : 'Collapse All';
  }

  function attachHeaderActions(wrapper, index) {
    wrapper.setAttribute('data-file-index', String(index));
    const header = wrapper.querySelector('.d2h-file-header');
    if (!header) return;
    if (header.querySelector('.file-actions-container')) return;

    const fileNameEl = wrapper.querySelector('.d2h-file-name');
    const fileName = filesMeta[index]?.name || (fileNameEl ? fileNameEl.innerText.trim() : '');

    const actionContainer = document.createElement('div');
    actionContainer.className = 'file-actions-container';
    actionContainer.style.display = 'flex';
    actionContainer.style.gap = '8px';
    actionContainer.style.alignItems = 'center';

    const copyPathBtn = document.createElement('button');
    copyPathBtn.type = 'button';
    copyPathBtn.className = 'file-actions-btn';
    copyPathBtn.textContent = 'Copy Path';
    copyPathBtn.onclick = function (e) {
      e.stopPropagation();
      if (!fileName) return;
      copyTextToClipboard(fileName).then(() => {
        copyPathBtn.textContent = 'Copied!';
        setTimeout(() => { copyPathBtn.textContent = 'Copy Path'; }, 1500);
      }).catch(() => {
        copyPathBtn.textContent = 'Copy failed';
        setTimeout(() => { copyPathBtn.textContent = 'Copy Path'; }, 1500);
      });
    };

    const isCollapsed = collapsedFileIndices.has(index);
    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'file-actions-btn btn-collapse-file';
    collapseBtn.textContent = isCollapsed ? 'Expand' : 'Collapse';
    collapseBtn.setAttribute('aria-expanded', isCollapsed ? 'false' : 'true');
    collapseBtn.onclick = function (e) {
      e.stopPropagation();
      const currentlyCollapsed = collapsedFileIndices.has(index);
      setWrapperCollapsed(wrapper, index, !currentlyCollapsed);
    };

    actionContainer.appendChild(copyPathBtn);
    actionContainer.appendChild(collapseBtn);
    header.appendChild(actionContainer);
  }

  function enhanceFileHeaders() {
    const fileWrappers = document.querySelectorAll('.d2h-file-wrapper');
    fileWrappers.forEach((wrapper, index) => {
      attachHeaderActions(wrapper, index);
    });
  }

  function renderImageDiffForWrapper(wrapper, index) {
    const fileMeta = filesMeta[index];
    const fileName = fileMeta?.name;
    if (!fileName || !imageDiffs[fileName]) return;

    const imgData = imageDiffs[fileName];
    const diffContainer = wrapper.querySelector('.d2h-files-diff, .d2h-file-diff');
    if (!diffContainer) return;

    diffContainer.innerHTML = '';
    const imageDiffEl = createImageDiffElement(imgData, fileName);
    diffContainer.appendChild(imageDiffEl);
  }

  function renderImageDiffs() {
    const fileWrappers = document.querySelectorAll('.d2h-file-wrapper');
    fileWrappers.forEach((wrapper, index) => {
      renderImageDiffForWrapper(wrapper, index);
    });
  }

  function createSkeletonWrapper(index, metrics, autoCollapsed) {
    const meta = filesMeta[index] || {};
    const chunk = fileDiffChunks[index] || '';
    const wrapper = document.createElement('div');
    wrapper.className = 'd2h-file-wrapper';
    wrapper.setAttribute('data-file-index', String(index));

    const header = document.createElement('div');
    header.className = 'd2h-file-header';

    const nameWrap = document.createElement('span');
    nameWrap.className = 'd2h-file-name-wrapper';

    const nameSpan = document.createElement('span');
    nameSpan.className = 'd2h-file-name';
    nameSpan.textContent = meta.name || `File #${index + 1}`;
    nameWrap.appendChild(nameSpan);

    const statusLabels = { A: 'ADDED', D: 'DELETED', M: 'MODIFIED', R: 'RENAMED' };
    const statusClasses = { A: 'd2h-added', D: 'd2h-deleted', M: 'd2h-changed', R: 'd2h-moved' };
    if (meta.status && statusLabels[meta.status]) {
      const tag = document.createElement('span');
      tag.className = 'd2h-tag ' + statusClasses[meta.status];
      tag.textContent = statusLabels[meta.status];
      nameWrap.appendChild(tag);
    }

    header.appendChild(nameWrap);
    wrapper.appendChild(header);

    const placeholder = document.createElement('div');
    placeholder.className = 'diff-lazy-placeholder';

    const info = document.createElement('div');
    const sizeKb = Math.max(1, Math.round(chunk.length / 1024));
    const lines = (meta.added || 0) + (meta.deleted || 0);
    const textSpan = document.createElement('span');
    textSpan.textContent = autoCollapsed
      ? `Large diff auto-collapsed for performance (+${meta.added || 0} / -${meta.deleted || 0}, ${sizeKb} KB). `
      : `Diff deferred for smooth scrolling (+${meta.added || 0} / -${meta.deleted || 0}, ${sizeKb} KB). `;
    info.appendChild(textSpan);

    if (lines > HIGHLIGHT_MAX_FILE_LINES || chunk.length > HIGHLIGHT_MAX_FILE_BYTES) {
      const note = document.createElement('span');
      note.className = 'diff-lazy-meta';
      note.textContent = '(syntax highlighting disabled for oversized file)';
      info.appendChild(note);
    }

    const loadBtn = document.createElement('button');
    loadBtn.type = 'button';
    loadBtn.className = 'btn';
    loadBtn.textContent = autoCollapsed ? 'Load Large Diff' : 'Load Diff Now';
    loadBtn.onclick = () => {
      forceLoadedFiles.add(index);
      collapsedFileIndices.delete(index);
      renderSingleFileDiff(index, renderGeneration);
    };

    placeholder.appendChild(info);
    placeholder.appendChild(loadBtn);
    wrapper.appendChild(placeholder);

    if (autoCollapsed) {
      collapsedFileIndices.add(index);
    }
    attachHeaderActions(wrapper, index);

    return wrapper;
  }

  function renderSingleFileDiff(index, generation) {
    if (generation !== renderGeneration) return;
    if (renderedFiles.has(index)) return;
    const wrapper = fileWrapperMap[index];
    const chunk = fileDiffChunks[index];
    if (!wrapper || !chunk) return;

    const metrics = getDiffMetrics();
    const meta = filesMeta[index] || {};
    const fileLines = (meta.added || 0) + (meta.deleted || 0);
    const shouldHighlight = fileLines <= HIGHLIGHT_MAX_FILE_LINES && chunk.length <= HIGHLIGHT_MAX_FILE_BYTES;
    const fileMatching = resolveMatchingAlgorithm(metrics, meta, chunk);

    const tempDiv = document.createElement('div');
    const ui = new Diff2HtmlUI(tempDiv, chunk, {
      drawFileList: false,
      matching: fileMatching,
      outputFormat: currentOutputFormat,
      colorScheme: 'dark',
      highlight: shouldHighlight,
      renderNothingWhenEmpty: false,
      highlightLanguages: {
        php: 'php',
        phtml: 'php',
        'blade.php': 'php',
        inc: 'php'
      }
    });

    ui.draw();
    if (shouldHighlight) {
      ui.highlightCode();
    }

    const renderedWrapper = tempDiv.querySelector('.d2h-file-wrapper');
    if (renderedWrapper) {
      wrapper.innerHTML = '';
      while (renderedWrapper.firstChild) {
        wrapper.appendChild(renderedWrapper.firstChild);
      }
      const dataLang = renderedWrapper.getAttribute('data-lang');
      if (dataLang) wrapper.setAttribute('data-lang', dataLang);
    } else {
      const placeholder = wrapper.querySelector('.diff-lazy-placeholder');
      if (placeholder) {
        placeholder.className = 'd2h-files-diff';
      }
    }

    renderedFiles.add(index);
    attachHeaderActions(wrapper, index);
    renderImageDiffForWrapper(wrapper, index);

    if (collapsedFileIndices.has(index)) {
      setWrapperCollapsed(wrapper, index, true);
    }
    updateCollapseAllButton();
  }

  function enqueueLazyRender(index, generation) {
    if (generation !== renderGeneration) return;
    if (renderedFiles.has(index)) return;
    if (isOversizedFile(index) && !forceLoadedFiles.has(index)) return;
    if (pendingQueue.includes(index)) return;

    pendingQueue.push(index);
    if (!isQueueScheduled) {
      isQueueScheduled = true;
      const schedule = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 0);
      schedule(() => processRenderQueue(generation));
    }
  }

  function processRenderQueue(generation) {
    isQueueScheduled = false;
    if (generation !== renderGeneration) return;
    if (pendingQueue.length === 0) return;

    const nextIdx = pendingQueue.shift();
    if (nextIdx !== undefined) {
      renderSingleFileDiff(nextIdx, generation);
    }

    if (pendingQueue.length > 0) {
      isQueueScheduled = true;
      const schedule = typeof requestAnimationFrame === 'function'
        ? requestAnimationFrame
        : (fn) => setTimeout(fn, 0);
      schedule(() => processRenderQueue(generation));
    }
  }

  function setupLazyObserver(generation) {
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }

    if (typeof IntersectionObserver === 'function') {
      activeObserver = new IntersectionObserver((entries) => {
        if (generation !== renderGeneration) return;
        entries.forEach(entry => {
          if (!entry.isIntersecting) return;
          const idx = parseInt(entry.target.getAttribute('data-file-index'), 10);
          if (Number.isNaN(idx)) return;
          if (!isOversizedFile(idx) || forceLoadedFiles.has(idx)) {
            activeObserver?.unobserve(entry.target);
            enqueueLazyRender(idx, generation);
          }
        });
      }, { rootMargin: '400px 0px' });

      fileWrapperMap.forEach((wrapper, idx) => {
        if (!renderedFiles.has(idx) && (!isOversizedFile(idx) || forceLoadedFiles.has(idx))) {
          activeObserver.observe(wrapper);
        }
      });
    } else {
      // Fallback when IntersectionObserver is unavailable
      fileWrapperMap.forEach((_wrapper, idx) => {
        if (!renderedFiles.has(idx) && (!isOversizedFile(idx) || forceLoadedFiles.has(idx))) {
          enqueueLazyRender(idx, generation);
        }
      });
    }
  }

  function renderDiffs(format) {
    const container = document.getElementById('diff-output-container');
    if (!container) return;

    renderGeneration++;
    const generation = renderGeneration;
    pendingQueue = [];
    isQueueScheduled = false;
    renderedFiles.clear();
    fileWrapperMap = [];
    if (activeObserver) {
      activeObserver.disconnect();
      activeObserver = null;
    }

    container.innerHTML = '';

    if (!defaultRawDiff || defaultRawDiff.trim().length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.style.padding = '40px';
      emptyEl.style.textAlign = 'center';
      emptyEl.style.color = 'var(--text-dim)';
      emptyEl.textContent = 'No changes found in this Merge Request.';
      container.appendChild(emptyEl);
      updateCollapseAllButton();
      return;
    }

    fileDiffChunks = splitUnifiedDiffByFile(defaultRawDiff);
    usePerFileMode = fileDiffChunks.length > 0 && (filesMeta.length === 0 || fileDiffChunks.length === filesMeta.length);

    if (!usePerFileMode) {
      const metrics = getDiffMetrics();
      const matching = resolveMatchingAlgorithm(metrics, null, defaultRawDiff);
      const diffUiInstance = new Diff2HtmlUI(container, defaultRawDiff, {
        drawFileList: false,
        matching,
        outputFormat: format,
        colorScheme: 'dark',
        highlight: !metrics.isLargeDiff,
        renderNothingWhenEmpty: false,
        highlightLanguages: {
          php: 'php',
          phtml: 'php',
          'blade.php': 'php',
          inc: 'php'
        }
      });

      diffUiInstance.draw();
      if (!metrics.isLargeDiff) {
        diffUiInstance.highlightCode();
      }
      enhanceFileHeaders();
      renderImageDiffs();
      const fileWrappers = document.querySelectorAll('.d2h-file-wrapper');
      fileWrappers.forEach((wrapper, index) => {
        if (collapsedFileIndices.has(index)) {
          setWrapperCollapsed(wrapper, index, true);
        }
      });
      updateCollapseAllButton();
      return;
    }

    const metrics = getDiffMetrics();
    const hasAnyOversized = fileDiffChunks.some((_, i) => isOversizedFile(i));

    if (metrics.isLargeDiff || hasAnyOversized) {
      const matchingMode = resolveMatchingAlgorithm(metrics, null, '');
      const perfBanner = document.createElement('div');
      perfBanner.className = 'diff-perf-banner';

      const perfText = document.createElement('span');
      perfText.textContent =
        `⚡ Large diff optimizations active (${metrics.fileCount} files, ${metrics.totalChangedLines} lines, matching: ${matchingMode}): ` +
        'files render on-demand as you scroll and large files (>500 lines / >100 KB) start collapsed.';
      perfBanner.appendChild(perfText);

      const loadAllBtn = document.createElement('button');
      loadAllBtn.type = 'button';
      loadAllBtn.className = 'btn';
      loadAllBtn.textContent = 'Render All Files';
      loadAllBtn.onclick = () => {
        fileDiffChunks.forEach((_, idx) => {
          forceLoadedFiles.add(idx);
          collapsedFileIndices.delete(idx);
          enqueueLazyRender(idx, generation);
        });
      };
      perfBanner.appendChild(loadAllBtn);
      container.appendChild(perfBanner);
    }

    const d2hWrapper = document.createElement('div');
    d2hWrapper.className = 'd2h-wrapper d2h-dark-color-scheme';
    container.appendChild(d2hWrapper);

    let eagerCount = 0;
    for (let i = 0; i < fileDiffChunks.length; i++) {
      const oversized = isOversizedFile(i) && !forceLoadedFiles.has(i);
      const skeleton = createSkeletonWrapper(i, metrics, oversized);
      fileWrapperMap.push(skeleton);
      d2hWrapper.appendChild(skeleton);

      const shouldEagerRender = !oversized && (
        !metrics.isLargeDiff ||
        eagerCount < INITIAL_EAGER_FILES ||
        forceLoadedFiles.has(i)
      );

      if (shouldEagerRender) {
        eagerCount++;
        renderSingleFileDiff(i, generation);
      }
    }

    if (metrics.isLargeDiff) {
      setupLazyObserver(generation);
    }

    enhanceFileHeaders();
    updateCollapseAllButton();
  }

  function createImageDiffElement(imgData, fileName) {
    const root = document.createElement('div');
    root.className = 'image-diff-wrapper';

    const toolbar = document.createElement('div');
    toolbar.className = 'image-diff-toolbar';

    const statusMap = {
      A: { label: 'Added Image', cls: 'added' },
      D: { label: 'Deleted Image', cls: 'deleted' },
      M: { label: 'Modified Image', cls: 'modified' },
      R: { label: 'Renamed Image', cls: 'modified' }
    };
    const statusInfo = statusMap[imgData.status] || { label: 'Image Diff', cls: 'modified' };

    const leftMeta = document.createElement('div');
    leftMeta.style.display = 'flex';
    leftMeta.style.alignItems = 'center';
    leftMeta.style.gap = '8px';

    const badgeEl = document.createElement('span');
    badgeEl.className = 'image-diff-badge-status ' + statusInfo.cls;
    badgeEl.textContent = statusInfo.label;

    const nameEl = document.createElement('span');
    nameEl.style.fontFamily = 'ui-monospace, monospace';
    nameEl.style.fontSize = '12px';
    nameEl.style.color = 'var(--text-muted)';
    nameEl.textContent = fileName || '';

    leftMeta.appendChild(badgeEl);
    leftMeta.appendChild(nameEl);
    toolbar.appendChild(leftMeta);

    const content = document.createElement('div');
    content.className = 'image-diff-content';

    function createPreviewCard(src, labelText, labelClass, isDeleted, errorReason) {
      const pane = document.createElement('div');
      pane.className = 'image-diff-pane';
      if (labelText) {
        const title = document.createElement('div');
        title.className = 'image-pane-title';
        const titleLabel = document.createElement('span');
        if (labelClass) titleLabel.className = labelClass;
        titleLabel.textContent = labelText;
        title.appendChild(titleLabel);
        pane.appendChild(title);
      }

      const canvas = document.createElement('div');
      canvas.className = 'image-canvas-checkerboard';

      if (src) {
        const img = document.createElement('img');
        img.className = 'image-diff-preview' + (isDeleted ? ' image-deleted' : '');
        img.src = src;
        img.alt = fileName || 'Image preview';
        img.title = 'Click to toggle zoom (1:1)';
        img.onclick = () => img.classList.toggle('zoomed');

        const meta = document.createElement('div');
        meta.className = 'image-diff-meta';
        meta.textContent = 'Calculating dimensions...';
        img.onload = () => {
          meta.textContent = img.naturalWidth + ' × ' + img.naturalHeight + ' px';
        };
        img.onerror = () => {
          meta.textContent = 'Failed to load image preview';
        };

        canvas.appendChild(img);
        pane.appendChild(canvas);
        pane.appendChild(meta);
      } else {
        canvas.style.flexDirection = 'column';
        canvas.style.gap = '4px';
        const emptyMsg = document.createElement('span');
        emptyMsg.style.color = 'var(--text-dim)';
        emptyMsg.style.fontSize = '12px';
        emptyMsg.textContent = imgData.skippedPlaceholder
          ? 'Image preview skipped (--no-images mode)'
          : '(No image preview available)';
        canvas.appendChild(emptyMsg);

        if (errorReason) {
          const reasonEl = document.createElement('span');
          reasonEl.style.color = '#d29922';
          reasonEl.style.fontSize = '11px';
          reasonEl.style.fontFamily = 'ui-monospace, monospace';
          reasonEl.textContent = errorReason;
          canvas.appendChild(reasonEl);
        }

        if (imgData.skippedPlaceholder && mrUrl && mrUrl !== '#') {
          const actions = document.createElement('div');
          actions.className = 'image-placeholder-actions';
          const openLink = document.createElement('a');
          openLink.href = mrUrl + '/diffs';
          openLink.target = '_blank';
          openLink.rel = 'noopener noreferrer';
          openLink.className = 'btn';
          openLink.textContent = 'View in GitLab ↗';
          actions.appendChild(openLink);
          canvas.appendChild(actions);
        }

        pane.appendChild(canvas);
      }

      return pane;
    }

    if (imgData.status === 'A') {
      content.appendChild(createPreviewCard(imgData.afterUrl, '', '', false, imgData.afterError));
    } else if (imgData.status === 'D') {
      content.appendChild(createPreviewCard(imgData.beforeUrl, '', '', true, imgData.beforeError));
    } else if (imgData.beforeUrl && imgData.afterUrl) {
      const initialView = imageViewModes.get(fileName) || '2up';
      const viewModes = document.createElement('div');
      viewModes.className = 'image-diff-view-modes';

      const modes = [
        { id: '2up', label: '2-Up' },
        { id: 'swipe', label: 'Swipe' },
        { id: 'onion', label: 'Onion Skin' }
      ];
      modes.forEach(m => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'image-diff-view-btn' + (m.id === initialView ? ' active' : '');
        btn.setAttribute('data-view', m.id);
        btn.textContent = m.label;
        viewModes.appendChild(btn);
      });
      toolbar.appendChild(viewModes);

      const displayContainer = document.createElement('div');
      content.appendChild(displayContainer);

      function showView(viewType) {
        imageViewModes.set(fileName, viewType);
        displayContainer.innerHTML = '';

        if (viewType === '2up') {
          const grid = document.createElement('div');
          grid.className = 'image-diff-2up';
          grid.appendChild(createPreviewCard(imgData.beforeUrl, '− Before', 'status-D', true));
          grid.appendChild(createPreviewCard(imgData.afterUrl, '+ After', 'status-A', false));
          displayContainer.appendChild(grid);
        } else if (viewType === 'swipe') {
          const swipeContainer = document.createElement('div');
          swipeContainer.className = 'image-canvas-checkerboard';
          swipeContainer.style.flexDirection = 'column';

          const wrapper = document.createElement('div');
          wrapper.className = 'image-diff-swipe-wrapper';

          const afterPane = document.createElement('div');
          afterPane.className = 'image-diff-swipe-after';
          const afterImg = document.createElement('img');
          afterImg.src = imgData.afterUrl;
          afterImg.alt = 'After';
          afterPane.appendChild(afterImg);

          const beforePane = document.createElement('div');
          beforePane.className = 'image-diff-swipe-before';
          beforePane.style.width = '50%';
          const beforeImg = document.createElement('img');
          beforeImg.src = imgData.beforeUrl;
          beforeImg.alt = 'Before';
          beforePane.appendChild(beforeImg);

          const syncSwipeWidth = () => {
            const w = afterImg.getBoundingClientRect().width;
            if (w > 0) {
              beforeImg.style.width = w + 'px';
            }
          };
          afterImg.onload = syncSwipeWidth;
          if (afterImg.complete) syncSwipeWidth();

          wrapper.appendChild(afterPane);
          wrapper.appendChild(beforePane);

          const range = document.createElement('input');
          range.type = 'range';
          range.min = '0';
          range.max = '100';
          range.value = '50';
          range.className = 'image-diff-slider-input';
          range.setAttribute('aria-label', 'Swipe before and after comparison');
          range.oninput = () => {
            beforePane.style.width = range.value + '%';
          };

          swipeContainer.appendChild(wrapper);
          swipeContainer.appendChild(range);
          displayContainer.appendChild(swipeContainer);
        } else if (viewType === 'onion') {
          const onionContainer = document.createElement('div');
          onionContainer.className = 'image-canvas-checkerboard';
          onionContainer.style.flexDirection = 'column';

          const wrapper = document.createElement('div');
          wrapper.className = 'image-diff-onion-wrapper';

          const beforeImg = document.createElement('img');
          beforeImg.className = 'image-diff-onion-base';
          beforeImg.src = imgData.beforeUrl;
          beforeImg.alt = 'Before';

          const afterPane = document.createElement('div');
          afterPane.className = 'image-diff-onion-after';
          afterPane.style.opacity = '0.5';
          const afterImg = document.createElement('img');
          afterImg.src = imgData.afterUrl;
          afterImg.alt = 'After';
          afterPane.appendChild(afterImg);

          wrapper.appendChild(beforeImg);
          wrapper.appendChild(afterPane);

          const range = document.createElement('input');
          range.type = 'range';
          range.min = '0';
          range.max = '100';
          range.value = '50';
          range.className = 'image-diff-onion-slider';
          range.setAttribute('aria-label', 'Onion skin opacity slider');
          range.oninput = () => {
            afterPane.style.opacity = String(Number(range.value) / 100);
          };

          onionContainer.appendChild(wrapper);
          onionContainer.appendChild(range);
          displayContainer.appendChild(onionContainer);
        }
      }

      viewModes.querySelectorAll('.image-diff-view-btn').forEach(btn => {
        btn.onclick = () => {
          viewModes.querySelectorAll('.image-diff-view-btn').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          showView(btn.getAttribute('data-view'));
        };
      });

      showView(initialView);
    } else if (imgData.beforeUrl || imgData.afterUrl) {
      const grid = document.createElement('div');
      grid.className = 'image-diff-2up';
      grid.appendChild(createPreviewCard(imgData.beforeUrl, '− Before', 'status-D', true, imgData.beforeError));
      grid.appendChild(createPreviewCard(imgData.afterUrl, '+ After', 'status-A', false, imgData.afterError));
      content.appendChild(grid);
    } else {
      content.appendChild(createPreviewCard(null, '', '', false, imgData.afterError || imgData.beforeError));
    }

    root.appendChild(toolbar);
    root.appendChild(content);
    return root;
  }

  // Format toggling (Split vs Unified)
  const btnSideBySide = document.getElementById('btn-side-by-side');
  const btnLineByLine = document.getElementById('btn-line-by-line');

  if (btnSideBySide && btnLineByLine) {
    btnSideBySide.onclick = () => {
      if (currentOutputFormat === 'side-by-side') return;
      currentOutputFormat = 'side-by-side';
      btnSideBySide.classList.add('active');
      btnLineByLine.classList.remove('active');
      requestAnimationFrame(() => renderDiffs('side-by-side'));
    };

    btnLineByLine.onclick = () => {
      if (currentOutputFormat === 'line-by-line') return;
      currentOutputFormat = 'line-by-line';
      btnLineByLine.classList.add('active');
      btnSideBySide.classList.remove('active');
      requestAnimationFrame(() => renderDiffs('line-by-line'));
    };
  }

  // Collapse All / Expand All
  const btnToggleAllFiles = document.getElementById('btn-toggle-all-files');
  if (btnToggleAllFiles) {
    btnToggleAllFiles.onclick = () => {
      const wrappers = fileWrapperMap.length > 0
        ? fileWrapperMap
        : Array.from(document.querySelectorAll('.d2h-file-wrapper'));
      if (wrappers.length === 0) return;
      const shouldCollapse = collapsedFileIndices.size < wrappers.length;
      wrappers.forEach((wrapper, index) => {
        setWrapperCollapsed(wrapper, index, shouldCollapse);
      });
    };
  }

  // Resizable Sidebar Controller
  const sidebar = document.getElementById('file-sidebar');
  const resizer = document.getElementById('sidebar-resizer');
  const DEFAULT_SIDEBAR_WIDTH = 320;

  if (sidebar && resizer) {
    try {
      const savedWidth = parseInt(localStorage.getItem('mr-viewer-sidebar-width'), 10);
      if (savedWidth && savedWidth >= 200 && savedWidth <= window.innerWidth * 0.75) {
        sidebar.style.width = savedWidth + 'px';
      }
    } catch {}

    let isDragging = false;
    let startX = 0;
    let startWidth = 0;

    resizer.addEventListener('mousedown', (e) => {
      isDragging = true;
      startX = e.clientX;
      startWidth = sidebar.getBoundingClientRect().width;
      document.body.classList.add('is-resizing');
      resizer.classList.add('is-resizing');
      e.preventDefault();
    });

    document.addEventListener('mousemove', (e) => {
      if (!isDragging) return;
      const diff = e.clientX - startX;
      let newWidth = startWidth + diff;
      const minW = 200;
      const maxW = Math.floor(window.innerWidth * 0.75);
      if (newWidth < minW) newWidth = minW;
      if (newWidth > maxW) newWidth = maxW;
      sidebar.style.width = newWidth + 'px';
    });

    document.addEventListener('mouseup', () => {
      if (!isDragging) return;
      isDragging = false;
      document.body.classList.remove('is-resizing');
      resizer.classList.remove('is-resizing');
      try {
        const currentW = parseInt(sidebar.style.width, 10);
        if (currentW) {
          localStorage.setItem('mr-viewer-sidebar-width', String(currentW));
        }
      } catch {}
    });

    resizer.addEventListener('dblclick', () => {
      sidebar.style.width = DEFAULT_SIDEBAR_WIDTH + 'px';
      try {
        localStorage.setItem('mr-viewer-sidebar-width', String(DEFAULT_SIDEBAR_WIDTH));
      } catch {}
    });
  }

  // Toggle Sidebar
  const btnToggleSidebar = document.getElementById('btn-toggle-sidebar');
  if (btnToggleSidebar && sidebar) {
    btnToggleSidebar.onclick = () => {
      const collapsed = sidebar.classList.toggle('collapsed');
      btnToggleSidebar.setAttribute('aria-expanded', collapsed ? 'false' : 'true');
    };
  }

  // Tab Switching
  const tabItems = document.querySelectorAll('.tab-item');
  function switchTab(tabName) {
    tabItems.forEach(t => {
      const isActive = t.getAttribute('data-tab') === tabName;
      t.classList.toggle('active', isActive);
      t.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    const changesEl = document.getElementById('tab-content-changes');
    const overviewEl = document.getElementById('tab-content-overview');
    const discEl = document.getElementById('tab-content-discussions');

    if (changesEl) changesEl.style.display = tabName === 'changes' ? '' : 'none';
    if (overviewEl) overviewEl.style.display = tabName === 'overview' ? '' : 'none';
    if (discEl) discEl.style.display = tabName === 'discussions' ? '' : 'none';
  }

  tabItems.forEach(tab => {
    tab.onclick = () => switchTab(tab.getAttribute('data-tab'));
  });

  // Sidebar jumping to diff (auto-switches tab, force-renders lazy/oversized file, and syncs collapse button)
  const fileTreeList = document.getElementById('file-tree-list');
  const fileTreeEmpty = document.getElementById('file-tree-empty');
  const fileTreeItems = document.querySelectorAll('.file-tree-item');
  const fileTreeFolders = document.querySelectorAll('.file-tree-folder');
  const btnViewTree = document.getElementById('btn-view-tree');
  const btnViewFlat = document.getElementById('btn-view-flat');
  const btnToggleAllFolders = document.getElementById('btn-toggle-all-folders');
  const searchInput = document.getElementById('file-filter-input');

  function findDirectChildByClass(el, className) {
    if (!el || !el.children) return null;
    for (let i = 0; i < el.children.length; i++) {
      const child = el.children[i];
      if (child.classList && child.classList.contains(className)) return child;
    }
    return null;
  }

  function setFolderExpanded(folder, expanded) {
    folder.setAttribute('data-expanded', expanded ? 'true' : 'false');
    const row = findDirectChildByClass(folder, 'file-tree-folder-row');
    if (row) {
      row.setAttribute('aria-expanded', expanded ? 'true' : 'false');
    }
  }

  const treeSnapshots = [];
  if (fileTreeList && fileTreeFolders.length > 0) {
    treeSnapshots.push({ parent: fileTreeList, children: Array.from(fileTreeList.children) });
    document.querySelectorAll('.file-tree-children').forEach(ul => {
      treeSnapshots.push({ parent: ul, children: Array.from(ul.children) });
    });
  }

  const VIEW_MODE_STORAGE_KEY = 'mr-viewer-file-view-mode';
  let currentFileViewMode = 'tree';

  function updateToggleAllFoldersButton() {
    if (!btnToggleAllFolders) return;
    if (fileTreeFolders.length === 0 || currentFileViewMode !== 'tree') {
      btnToggleAllFolders.style.display = 'none';
      return;
    }
    btnToggleAllFolders.style.display = '';
    const anyExpanded = Array.from(fileTreeFolders).some(
      f => f.classList.contains('search-expanded') || f.getAttribute('data-expanded') !== 'false'
    );
    btnToggleAllFolders.setAttribute('title', anyExpanded ? 'Collapse all folders' : 'Expand all folders');
    btnToggleAllFolders.setAttribute('aria-label', anyExpanded ? 'Collapse all folders' : 'Expand all folders');
    btnToggleAllFolders.classList.toggle('is-all-collapsed', !anyExpanded);
  }

  function applyFileFilter() {
    const query = searchInput ? searchInput.value.toLowerCase().trim() : '';
    let visibleCount = 0;

    fileTreeItems.forEach(item => {
      const filename = (item.getAttribute('data-filename') || '').toLowerCase();
      const matches = !query || filename.includes(query);
      item.style.display = matches ? '' : 'none';
      if (matches) visibleCount++;
    });

    if (currentFileViewMode === 'tree') {
      if (!query) {
        fileTreeFolders.forEach(folder => {
          folder.style.display = '';
          folder.classList.remove('search-expanded');
        });
      } else {
        for (let i = fileTreeFolders.length - 1; i >= 0; i--) {
          const folder = fileTreeFolders[i];
          const childrenUl = findDirectChildByClass(folder, 'file-tree-children');
          let hasVisibleChild = false;
          if (childrenUl && childrenUl.children) {
            for (let j = 0; j < childrenUl.children.length; j++) {
              const child = childrenUl.children[j];
              if (
                child.classList &&
                (child.classList.contains('file-tree-item') || child.classList.contains('file-tree-folder')) &&
                child.style.display !== 'none'
              ) {
                hasVisibleChild = true;
                break;
              }
            }
          }
          folder.style.display = hasVisibleChild ? '' : 'none';
          folder.classList.toggle('search-expanded', hasVisibleChild);
        }
      }
    } else {
      fileTreeFolders.forEach(folder => {
        folder.style.display = 'none';
        folder.classList.remove('search-expanded');
      });
    }

    if (fileTreeEmpty) {
      if (fileTreeItems.length === 0) {
        fileTreeEmpty.textContent = 'No changed files.';
        fileTreeEmpty.style.display = '';
      } else if (visibleCount === 0) {
        fileTreeEmpty.textContent = 'No files match your filter.';
        fileTreeEmpty.style.display = '';
      } else {
        fileTreeEmpty.style.display = 'none';
      }
    }
  }

  function setFileViewMode(mode, shouldPersist = true) {
    const nextMode = mode === 'flat' ? 'flat' : 'tree';
    currentFileViewMode = nextMode;

    if (fileTreeList) {
      fileTreeList.classList.toggle('view-tree', nextMode === 'tree');
      fileTreeList.classList.toggle('view-flat', nextMode === 'flat');

      if (nextMode === 'flat') {
        fileTreeFolders.forEach(folder => {
          folder.style.display = 'none';
          folder.classList.remove('search-expanded');
        });
        const sortedItems = Array.from(fileTreeItems).sort((a, b) => {
          const idxA = parseInt(a.getAttribute('data-file-index'), 10) || 0;
          const idxB = parseInt(b.getAttribute('data-file-index'), 10) || 0;
          return idxA - idxB;
        });
        sortedItems.forEach(item => fileTreeList.appendChild(item));
      } else if (treeSnapshots.length > 0) {
        for (let i = treeSnapshots.length - 1; i >= 0; i--) {
          const snap = treeSnapshots[i];
          snap.children.forEach(child => snap.parent.appendChild(child));
        }
        fileTreeFolders.forEach(folder => {
          folder.style.display = '';
        });
      }
    }

    if (btnViewTree) {
      btnViewTree.classList.toggle('active', nextMode === 'tree');
      btnViewTree.setAttribute('aria-pressed', nextMode === 'tree' ? 'true' : 'false');
    }
    if (btnViewFlat) {
      btnViewFlat.classList.toggle('active', nextMode === 'flat');
      btnViewFlat.setAttribute('aria-pressed', nextMode === 'flat' ? 'true' : 'false');
    }

    updateToggleAllFoldersButton();
    applyFileFilter();

    if (shouldPersist) {
      try {
        localStorage.setItem(VIEW_MODE_STORAGE_KEY, nextMode);
      } catch {}
    }
  }

  fileTreeFolders.forEach(folder => {
    const row = findDirectChildByClass(folder, 'file-tree-folder-row');
    if (!row) return;

    function toggleFolder() {
      const isExpanded = folder.classList.contains('search-expanded') || folder.getAttribute('data-expanded') !== 'false';
      folder.classList.remove('search-expanded');
      setFolderExpanded(folder, !isExpanded);
      updateToggleAllFoldersButton();
    }

    row.onclick = () => toggleFolder();
    row.onkeydown = (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        toggleFolder();
      } else if (e.key === 'ArrowRight') {
        const isExpanded = folder.classList.contains('search-expanded') || folder.getAttribute('data-expanded') !== 'false';
        if (!isExpanded) {
          e.preventDefault();
          setFolderExpanded(folder, true);
          updateToggleAllFoldersButton();
        }
      } else if (e.key === 'ArrowLeft') {
        const isExpanded = folder.classList.contains('search-expanded') || folder.getAttribute('data-expanded') !== 'false';
        if (isExpanded) {
          e.preventDefault();
          folder.classList.remove('search-expanded');
          setFolderExpanded(folder, false);
          updateToggleAllFoldersButton();
        }
      }
    };
  });

  if (btnViewTree) {
    btnViewTree.onclick = () => {
      if (currentFileViewMode !== 'tree') setFileViewMode('tree', true);
    };
  }
  if (btnViewFlat) {
    btnViewFlat.onclick = () => {
      if (currentFileViewMode !== 'flat') setFileViewMode('flat', true);
    };
  }
  if (btnToggleAllFolders) {
    btnToggleAllFolders.onclick = () => {
      if (fileTreeFolders.length === 0 || currentFileViewMode !== 'tree') return;
      const anyExpanded = Array.from(fileTreeFolders).some(
        f => f.classList.contains('search-expanded') || f.getAttribute('data-expanded') !== 'false'
      );
      const targetExpanded = !anyExpanded;
      fileTreeFolders.forEach(f => {
        f.classList.remove('search-expanded');
        setFolderExpanded(f, targetExpanded);
      });
      updateToggleAllFoldersButton();
    };
  }

  let savedFileViewMode = 'tree';
  try {
    const storedMode = localStorage.getItem(VIEW_MODE_STORAGE_KEY);
    if (storedMode === 'flat') savedFileViewMode = 'flat';
  } catch {}
  if (savedFileViewMode === 'flat') {
    setFileViewMode('flat', false);
  } else {
    updateToggleAllFoldersButton();
  }

  function navigateToFileItem(item) {
    const index = parseInt(item.getAttribute('data-file-index'), 10);
    switchTab('changes');

    const wrappers = fileWrapperMap.length > 0
      ? fileWrapperMap
      : document.querySelectorAll('.d2h-file-wrapper');
    const targetWrapper = wrappers[index];
    if (!targetWrapper) return;

    let parentNode = item.parentNode;
    while (parentNode && parentNode !== fileTreeList) {
      if (parentNode.classList && parentNode.classList.contains('file-tree-folder') && parentNode.getAttribute('data-expanded') === 'false') {
        setFolderExpanded(parentNode, true);
      }
      parentNode = parentNode.parentNode;
    }

    fileTreeItems.forEach(f => f.classList.remove('active'));
    item.classList.add('active');

    if (collapsedFileIndices.has(index)) {
      setWrapperCollapsed(targetWrapper, index, false);
    } else if (usePerFileMode && !renderedFiles.has(index)) {
      forceLoadedFiles.add(index);
      renderSingleFileDiff(index, renderGeneration);
    }

    targetWrapper.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  fileTreeItems.forEach(item => {
    item.onclick = (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      navigateToFileItem(item);
    };
    item.onkeydown = (e) => {
      if (e.target && e.target.tagName === 'INPUT') return;
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        navigateToFileItem(item);
      }
    };
  });

  // File Search Filter
  if (searchInput) {
    searchInput.oninput = () => applyFileFilter();
  }

  // Reviewed Checkboxes with localStorage persistence
  const checkboxes = document.querySelectorAll('.file-reviewed-checkbox');
  const progressCount = document.getElementById('reviewed-count');
  const progressFill = document.getElementById('progress-bar-fill');
  const reviewedStorageKey = 'mr-viewer-reviewed:' + mrKey;

  function loadReviewedSet() {
    try {
      const raw = localStorage.getItem(reviewedStorageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) return new Set(parsed);
      }
    } catch {}
    return new Set();
  }

  function saveReviewedSet() {
    try {
      const checkedNames = [];
      checkboxes.forEach((cb, i) => {
        if (cb.checked) {
          const fname = fileTreeItems[i]?.getAttribute('data-filename');
          if (fname) checkedNames.push(fname);
        }
      });
      localStorage.setItem(reviewedStorageKey, JSON.stringify(checkedNames));
    } catch {}
  }

  function updateProgress(shouldPersist = true) {
    let count = 0;
    checkboxes.forEach((cb, i) => {
      if (cb.checked) {
        count++;
        fileTreeItems[i]?.classList.add('reviewed');
      } else {
        fileTreeItems[i]?.classList.remove('reviewed');
      }
    });
    if (progressCount) {
      progressCount.textContent = count + ' / ' + checkboxes.length;
    }
    if (progressFill) {
      const pct = checkboxes.length > 0 ? (count / checkboxes.length) * 100 : 0;
      progressFill.style.width = pct + '%';
    }
    if (shouldPersist) {
      saveReviewedSet();
    }
  }

  const savedReviewed = loadReviewedSet();
  checkboxes.forEach((cb, i) => {
    const fname = fileTreeItems[i]?.getAttribute('data-filename');
    if (fname && savedReviewed.has(fname)) {
      cb.checked = true;
    }
    cb.onchange = () => updateProgress(true);
  });
  updateProgress(false);

  // Format Discussion timestamps in user's browser locale & wire discussion filters
  document.querySelectorAll('.discussion-timestamp[data-timestamp]').forEach(el => {
    const ts = el.getAttribute('data-timestamp');
    if (!ts) return;
    const d = new Date(ts);
    if (!Number.isNaN(d.getTime())) {
      el.textContent = d.toLocaleString();
    }
  });

  const discussionFilterBtns = document.querySelectorAll('.discussion-filter-btn');
  const hideSystemCheckbox = document.getElementById('toggle-hide-system-notes');
  const discussionCards = document.querySelectorAll('.discussion-card');
  let activeDiscussionFilter = 'all';

  function applyDiscussionFilters() {
    const hideSystem = hideSystemCheckbox ? hideSystemCheckbox.checked : false;
    discussionCards.forEach(card => {
      const isSystem = card.getAttribute('data-system') === 'true';
      const isResolvable = card.getAttribute('data-resolvable') === 'true';
      const isResolved = card.getAttribute('data-resolved') === 'true';

      let visible = true;
      if (hideSystem && isSystem) visible = false;
      if (activeDiscussionFilter === 'unresolved' && (!isResolvable || isResolved)) visible = false;

      card.style.display = visible ? '' : 'none';
    });
  }

  discussionFilterBtns.forEach(btn => {
    btn.onclick = () => {
      discussionFilterBtns.forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      activeDiscussionFilter = btn.getAttribute('data-filter') || 'all';
      applyDiscussionFilters();
    };
  });
  if (hideSystemCheckbox) {
    hideSystemCheckbox.onchange = applyDiscussionFilters;
  }

  // Keyboard shortcuts ('/' search, 'Escape' clear search, 'b' toggle sidebar)
  document.addEventListener('keydown', (e) => {
    const activeTag = document.activeElement ? document.activeElement.tagName : '';
    const isTyping = activeTag === 'INPUT' || activeTag === 'TEXTAREA' || document.activeElement?.isContentEditable;

    if (e.key === '/' && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
      if (searchInput) {
        e.preventDefault();
        if (sidebar && sidebar.classList.contains('collapsed')) {
          sidebar.classList.remove('collapsed');
          btnToggleSidebar?.setAttribute('aria-expanded', 'true');
        }
        searchInput.focus();
      }
    } else if (e.key === 'Escape' && document.activeElement === searchInput) {
      searchInput.value = '';
      searchInput.oninput();
      searchInput.blur();
    } else if ((e.key === 'b' || e.key === 'B') && !isTyping && !e.ctrlKey && !e.metaKey && !e.altKey) {
      btnToggleSidebar?.click();
    }
  });

  // Initial Render
  renderDiffs(currentOutputFormat);
})();
