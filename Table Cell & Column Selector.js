// ==UserScript==
// @name         Table Cell & Column Selector
// @namespace    local.table-selector
// @version      1.0.1
// @description  Select and copy individual table cells or whole columns on any web page.
// @match        *://*/*
// @grant        GM_registerMenuCommand
// @grant        GM_setClipboard
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';

  const CLASS = {
    active: 'tm-table-selector-active',
    selected: 'tm-table-selector-selected',
    toolbar: 'tm-table-selector-toolbar',
  };

  const selectedCells = new Set();
  let enabled = false;
  let mode = 'cell';
  let dragging = false;
  let dragShouldSelect = true;
  let statusTimer = 0;
  const isMac = /Mac|iPhone|iPad|iPod/.test(navigator.platform);
  const toggleShortcut = isMac ? 'Control–Shift–S' : 'Alt+S';
  const copyShortcut = isMac ? 'Command–Shift–C' : 'Ctrl+Shift+C';

  const style = document.createElement('style');
  style.textContent = `
    html.${CLASS.active} td,
    html.${CLASS.active} th {
      cursor: cell !important;
    }

    .${CLASS.selected} {
      background: rgba(37, 99, 235, 0.24) !important;
      box-shadow: inset 0 0 0 2px #2563eb !important;
    }

    .${CLASS.toolbar} {
      all: initial;
      position: fixed;
      z-index: 2147483647;
      right: 16px;
      bottom: 16px;
      display: none;
      align-items: center;
      gap: 6px;
      padding: 8px;
      border: 1px solid #cbd5e1;
      border-radius: 10px;
      background: #fff;
      color: #0f172a;
      box-shadow: 0 8px 28px rgba(15, 23, 42, .24);
      font: 13px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    html.${CLASS.active} .${CLASS.toolbar} {
      display: flex;
    }

    .${CLASS.toolbar} button {
      all: unset;
      box-sizing: border-box;
      cursor: pointer;
      padding: 7px 9px;
      border: 1px solid #cbd5e1;
      border-radius: 7px;
      background: #f8fafc;
      color: #0f172a;
      font: 600 12px/1 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }

    .${CLASS.toolbar} button:hover {
      background: #e2e8f0;
    }

    .${CLASS.toolbar} button[aria-pressed="true"] {
      border-color: #2563eb;
      background: #2563eb;
      color: #fff;
    }

    .${CLASS.toolbar} [data-role="status"] {
      min-width: 62px;
      color: #475569;
      text-align: center;
      font: 12px/1.2 system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
    }
  `;
  (document.head || document.documentElement).appendChild(style);

  const toolbar = document.createElement('div');
  toolbar.className = CLASS.toolbar;
  toolbar.setAttribute('role', 'toolbar');
  toolbar.setAttribute('aria-label', 'Table selector');
  toolbar.innerHTML = `
    <button type="button" data-mode="cell" aria-pressed="true" title="Select individual cells">Cells</button>
    <button type="button" data-mode="column" aria-pressed="false" title="Select whole columns">Columns</button>
    <button type="button" data-action="copy" title="Copy selection as tab-separated text (${copyShortcut})">Copy</button>
    <button type="button" data-action="clear" title="Clear the current selection">Clear</button>
    <span data-role="status" aria-live="polite">0 selected</span>
    <button type="button" data-action="close" title="Exit selection mode (${toggleShortcut})">Close</button>
  `;
  (document.body || document.documentElement).appendChild(toolbar);

  function getCell(target) {
    if (!(target instanceof Element) || target.closest(`.${CLASS.toolbar}`)) return null;
    const cell = target.closest('td, th');
    if (!cell || !cell.closest('table')) return null;
    return cell;
  }

  function setCellSelected(cell, shouldSelect) {
    if (shouldSelect) {
      selectedCells.add(cell);
      cell.classList.add(CLASS.selected);
    } else {
      selectedCells.delete(cell);
      cell.classList.remove(CLASS.selected);
    }
  }

  function visualColumnStart(cell) {
    let position = 0;
    for (const sibling of cell.parentElement?.cells || []) {
      if (sibling === cell) return position;
      position += Math.max(1, Number(sibling.colSpan) || 1);
    }
    return cell.cellIndex;
  }

  function cellsAtColumn(cell) {
    const table = cell.closest('table');
    const column = visualColumnStart(cell);
    const result = [];

    for (const row of table.rows) {
      // Ignore rows belonging to a table nested inside this table.
      if (row.closest('table') !== table) continue;
      let start = 0;
      for (const candidate of row.cells) {
        const span = Math.max(1, Number(candidate.colSpan) || 1);
        if (start <= column && column < start + span) {
          result.push(candidate);
          break;
        }
        start += span;
      }
    }
    return result;
  }

  function targetCells(cell) {
    return mode === 'column' ? cellsAtColumn(cell) : [cell];
  }

  function updateStatus(message) {
    const status = toolbar.querySelector('[data-role="status"]');
    status.textContent = message || `${selectedCells.size} selected`;
    window.clearTimeout(statusTimer);
    if (message) {
      statusTimer = window.setTimeout(() => updateStatus(), 1600);
    }
  }

  function applySelection(cell, shouldSelect) {
    for (const target of targetCells(cell)) setCellSelected(target, shouldSelect);
    updateStatus();
  }

  function clearSelection() {
    for (const cell of selectedCells) cell.classList.remove(CLASS.selected);
    selectedCells.clear();
    updateStatus();
  }

  function setMode(nextMode) {
    mode = nextMode;
    for (const button of toolbar.querySelectorAll('[data-mode]')) {
      button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    }
  }

  function setEnabled(nextEnabled) {
    enabled = nextEnabled;
    document.documentElement.classList.toggle(CLASS.active, enabled);
    dragging = false;
  }

  function cleanText(cell) {
    return cell.innerText.replace(/\r?\n+/g, ' ').replace(/\s+/g, ' ').trim();
  }

  function selectionAsTsv() {
    // Remove detached cells left behind by pages that dynamically redraw tables.
    for (const cell of selectedCells) {
      if (!cell.isConnected) selectedCells.delete(cell);
    }

    const tables = [];
    for (const cell of selectedCells) {
      const table = cell.closest('table');
      if (table && !tables.includes(table)) tables.push(table);
    }

    return tables.map((table) => {
      const lines = [];
      for (const row of table.rows) {
        if (row.closest('table') !== table) continue;
        const chosen = Array.from(row.cells).filter((cell) => selectedCells.has(cell));
        if (chosen.length) lines.push(chosen.map(cleanText).join('\t'));
      }
      return lines.join('\n');
    }).filter(Boolean).join('\n\n');
  }

  async function copySelection() {
    const text = selectionAsTsv();
    if (!text) {
      updateStatus('Nothing selected');
      return;
    }

    try {
      if (typeof GM_setClipboard === 'function') {
        GM_setClipboard(text, 'text');
      } else {
        await navigator.clipboard.writeText(text);
      }
      updateStatus('Copied!');
    } catch (error) {
      console.error('Table selector could not copy to the clipboard:', error);
      updateStatus('Copy failed');
    }
  }

  document.addEventListener('pointerdown', (event) => {
    if (!enabled || event.button !== 0) return;
    const cell = getCell(event.target);
    if (!cell) return;

    event.preventDefault();
    event.stopPropagation();
    dragging = true;
    const targets = targetCells(cell);
    dragShouldSelect = !targets.every((target) => selectedCells.has(target));
    applySelection(cell, dragShouldSelect);
  }, true);

  document.addEventListener('pointerover', (event) => {
    if (!enabled || !dragging) return;
    const cell = getCell(event.target);
    if (!cell) return;
    event.preventDefault();
    applySelection(cell, dragShouldSelect);
  }, true);

  document.addEventListener('pointerup', () => {
    dragging = false;
  }, true);

  document.addEventListener('click', (event) => {
    if (!enabled || !getCell(event.target)) return;
    // Suppress links, controls, and page click handlers inside a selected cell.
    event.preventDefault();
    event.stopPropagation();
  }, true);

  document.addEventListener('keydown', (event) => {
    const key = event.key.toLowerCase();
    const isSKey = event.code === 'KeyS' || key === 's';
    const isCKey = event.code === 'KeyC' || key === 'c';
    const togglePressed = isMac
      ? event.ctrlKey && event.shiftKey && isSKey
      : event.altKey && isSKey;

    if (togglePressed) {
      event.preventDefault();
      setEnabled(!enabled);
      return;
    }
    if (!enabled) return;
    if (event.key === 'Escape') clearSelection();
    if ((event.ctrlKey || event.metaKey) && event.shiftKey && isCKey) {
      event.preventDefault();
      copySelection();
    }
  }, true);

  toolbar.addEventListener('click', (event) => {
    const button = event.target.closest('button');
    if (!button) return;
    if (button.dataset.mode) setMode(button.dataset.mode);
    if (button.dataset.action === 'copy') copySelection();
    if (button.dataset.action === 'clear') clearSelection();
    if (button.dataset.action === 'close') setEnabled(false);
  });

  if (typeof GM_registerMenuCommand === 'function') {
    GM_registerMenuCommand('Toggle table selector', () => setEnabled(!enabled));
    GM_registerMenuCommand('Clear table selection', clearSelection);
  }
})();
