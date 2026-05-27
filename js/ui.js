// ====================================================================
// ui.js —— 纯 UI 工具（Toast、加载、导航、主题、模板、HTML 转义）
// ====================================================================

import { TEMPLATES, LS_KEYS } from './state.js';

// ==================== DOM 快捷函数 ====================
export const $  = (sel, ctx) => (ctx || document).querySelector(sel);
export const $$ = (sel, ctx) => [...(ctx || document).querySelectorAll(sel)];

// ==================== Toast 通知 ====================
export function showToast(msg, type = 'info') {
  const t = document.createElement('div');
  t.className = `toast toast-${type}`;
  t.textContent = msg;
  document.body.appendChild(t);
  setTimeout(() => t.remove(), 2800);
}

// ==================== 加载遮罩 ====================
export function showLoading() {
  $('#loadingOverlay').classList.add('active');
}

export function hideLoading() {
  $('#loadingOverlay').classList.remove('active');
}

// ==================== HTML 转义 ====================
export function escapeHTML(str) {
  const d = document.createElement('div');
  d.textContent = str;
  return d.innerHTML;
}

// ==================== 随机工具 ====================
export function getRandomItem(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

// ==================== 导航 Tab 切换 ====================
export function setupNavTabs() {
  $$('.nav-tab').forEach(tab => {
    tab.addEventListener('click', () => {
      const tabName = tab.dataset.tab;
      $$('.nav-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === tabName));
      $$('.tab-content').forEach(c => c.classList.toggle('active', c.id === tabName + 'Tab'));
    });
  });
}

// ==================== 主题切换 ====================
export function setupThemeToggle() {
  $('#themeToggle').addEventListener('click', () => {
    const isLight = document.body.classList.toggle('light');
    localStorage.setItem(LS_KEYS.THEME, isLight ? 'light' : 'dark');
  });
}

// ==================== 快速模板标签 ====================
export function renderTemplates(containerEl, onSelect) {
  containerEl.innerHTML = TEMPLATES.map(t =>
    `<span class="template-tag" title="${escapeHTML(t)}">${escapeHTML(t.length > 50 ? t.slice(0, 50) + '…' : t)}</span>`
  ).join('');

  $$('.template-tag', containerEl).forEach((tag, i) => {
    tag.addEventListener('click', () => {
      onSelect(TEMPLATES[i]);
    });
  });
}

// ==================== 文件 Chip 列表渲染 ====================
export function renderFileList(containerEl, files, onRemove) {
  if (files.length === 0) {
    containerEl.innerHTML = '';
    return;
  }
  containerEl.innerHTML = files.map((f, i) => {
    const cls = (f.type === 'vcd' || f.type === 'binary-waveform') ? 'waveform' : '';
    const icon = f.type === 'vcd' ? '〰️' : f.type === 'binary-waveform' ? '📊' : '📄';
    return `<span class="file-chip ${cls}">
      ${icon} <span class="file-name" title="${escapeHTML(f.name)}">${escapeHTML(f.name)}</span>
      <span class="file-remove" data-idx="${i}">&times;</span>
    </span>`;
  }).join('');

  $$('.file-remove', containerEl).forEach(el => {
    el.addEventListener('click', e => {
      e.stopPropagation();
      onRemove(parseInt(el.dataset.idx));
    });
  });
}
