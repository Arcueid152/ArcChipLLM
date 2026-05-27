// ====================================================================
// results.js —— 结果展示：文件 Tab、代码块、诊断报告、Diff 对比
// ====================================================================

import { state, saveHistory } from './state.js';
import { $, $$, escapeHTML, showToast } from './ui.js';
import { getFileByName } from './files.js';
import { fetchExplanation, submitToKnowledgeBase } from './api.js';

// 声明全局 CDN 库（避免 linter 报错）
/* global Prism, Diff, Diff2Html */

// ==================== 渲染单个文件的诊断报告 ====================
export function renderDiagnosis(report) {
  const synthBadge = $('#synthBadge');
  const issuesSection = $('#issuesSection');
  const suggestionsSection = $('#suggestionsSection');

  if (!report) {
    synthBadge.innerHTML = '';
    issuesSection.innerHTML = '';
    suggestionsSection.innerHTML = '';
    return;
  }

  const isSynth = report.is_synthesizable === true;
  synthBadge.innerHTML = isSynth
    ? '<span class="badge badge-pass">✅ 可综合</span>'
    : '<span class="badge badge-fail">❌ 不可综合</span>';

  const makeItem = (text, idx, type) => `
    <li class="diag-item">
      <div class="diag-item-row">
        <span class="diag-item-text">${escapeHTML(text)}</span>
        <button class="star-btn" data-text="${escapeHTML(text)}" data-type="${type}" title="收藏到知识库">⭐</button>
        <button class="accordion-toggle" data-text="${escapeHTML(text)}" data-idx="${idx}">?</button>
      </div>
      <div class="accordion-body" id="accordion-${type}-${idx}" style="display:none;"></div>
    </li>`;

  if (report.issues && report.issues.length > 0) {
    issuesSection.innerHTML = `
      <div class="diag-section-title">⚠️ 发现的问题 <span class="count">${report.issues.length}</span></div>
      <ul class="issue-list">${report.issues.map((t,i) => makeItem(t,i,'issue')).join('')}</ul>`;
  } else {
    issuesSection.innerHTML =
      '<div class="diag-section-title">⚠️ 发现的问题 <span class="count">0</span></div>' +
      '<p style="font-size:0.82rem;color:var(--success);padding:8px 0;">未发现可综合性问题</p>';
  }

  if (report.suggestions && report.suggestions.length > 0) {
    suggestionsSection.innerHTML = `
      <div class="diag-section-title">💡 修改建议 <span class="count">${report.suggestions.length}</span></div>
      <ul class="suggestion-list">${report.suggestions.map((t,i) => makeItem(t,i,'sugg')).join('')}</ul>`;
  } else {
    suggestionsSection.innerHTML = '';
  }

  // 折叠/展开解释
  $$('.accordion-toggle').forEach(btn => {
    btn.addEventListener('click', async function(e) {
      e.stopPropagation();
      const text = this.dataset.text;
      const bodyId = `accordion-${this.dataset.type || 'issue'}-${this.dataset.idx}`;
      const body = document.getElementById(bodyId);
      if (!body) return;

      if (body.style.display === 'block') {
        body.style.display = 'none';
        this.textContent = '?';
        return;
      }

      body.style.display = 'block';
      body.innerHTML = '<div class="accordion-loading">⏳ 正在请求 AI 解释…</div>';
      this.textContent = '▲';

      try {
        const explanation = await fetchExplanation(text);
        body.innerHTML = `<div class="accordion-content">${escapeHTML(explanation)}</div>`;
      } catch {
        body.innerHTML = '<div class="accordion-content" style="color:var(--danger);">❌ 获取解释失败，请检查网络或 API Key</div>';
      }
    });
  });

  // 星标收藏
  $$('.star-btn').forEach(btn => {
    btn.addEventListener('click', async function(e) {
      e.stopPropagation();
      this.textContent = '⏳';
      this.disabled = true;
      const text = this.dataset.text;
      const file = state.currentResults?.[state.activeResultIdx];
      const codeSnippet = file?.content?.slice(0, 800) || '';

      try {
        await submitToKnowledgeBase(text, codeSnippet);
        showToast('✅ 已整理到知识库', 'success');
        this.textContent = '★';
      } catch {
        showToast('收藏失败，请检查 API Key', 'error');
        this.textContent = '⭐';
      } finally {
        this.disabled = false;
      }
    });
  });
}

// ==================== 渲染当前激活的文件 ====================
function renderActiveFile() {
  const file = state.currentResults?.[state.activeResultIdx];
  if (!file) return;

  // 更新文件 Tab 高亮
  $$('.file-tab', $('#fileTabs')).forEach((t, i) =>
    t.classList.toggle('active', i === state.activeResultIdx)
  );

  // 代码块
  const codeBlock = $('#codeBlock');
  const pre = codeBlock.parentElement;
  codeBlock.textContent = file.content || '';
  Prism.highlightElement(codeBlock);
  // 刷新行号
  if (pre.classList.contains('line-numbers') && Prism.plugins?.lineNumbers) {
    Prism.plugins.lineNumbers.resize(pre);
  }

  // 文件描述
  $('#fileDesc').textContent = file.description ? `📎 ${file.description}` : '';

  // 诊断报告
  renderDiagnosis(file.synthesizability_report);

  // Diff 按钮：仅当存在同名导入文件时显示
  const diffBtn = $('#diffBtn');
  const matched = getFileByName(file.filename);
  diffBtn.style.display = matched ? 'inline-flex' : 'none';
  diffBtn.dataset.matchedName = matched ? matched.name : '';
}

// ==================== 文件 Tab 切换 ====================
export function switchResultFile(index) {
  if (!state.currentResults || index < 0 || index >= state.currentResults.length) return;
  state.activeResultIdx = index;
  renderActiveFile();
}

// ==================== 构建文件 Tab 导航 ====================
function renderFileTabs() {
  const files = state.currentResults;
  if (!files || files.length === 0) return;

  const fileTabs = $('#fileTabs');
  fileTabs.innerHTML = files.map((f, i) =>
    `<button class="file-tab${i === 0 ? ' active' : ''}" data-idx="${i}">📄 ${escapeHTML(f.filename || `文件${i + 1}`)}</button>`
  ).join('');

  $$('.file-tab', fileTabs).forEach(tab => {
    tab.addEventListener('click', () => switchResultFile(parseInt(tab.dataset.idx)));
  });

  state.activeResultIdx = 0;
  renderActiveFile();
}

// ==================== 入口：渲染全部结果 ====================
export function renderResults(files) {
  state.currentResults = files;
  $('#resultsArea').style.display = 'block';
  $('#rawCard').style.display = 'none';
  renderFileTabs();
}

// ==================== 隐藏结果 ====================
export function hideResults() {
  $('#resultsArea').style.display = 'none';
  $('#rawCard').style.display = 'none';
  state.currentResults = null;
}

// ==================== 显示原始输出（JSON 解析失败时） ====================
export function showRawOutput(rawText) {
  $('#rawContent').textContent = rawText;
  $('#rawCard').style.display = 'block';
  $('#resultsArea').style.display = 'none';
}

// ==================== 下载代码 ====================
export function setupDownloadButton() {
  $('#downloadCodeBtn').addEventListener('click', () => {
    const code = $('#codeBlock').textContent;
    if (!code) return;
    const activeFile = state.currentResults?.[state.activeResultIdx];
    const filename = activeFile?.filename || 'generated.v';
    const blob = new Blob([code], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename; a.click();
    URL.revokeObjectURL(url);
  });
}

// ==================== 复制代码 ====================
export function setupCopyButton() {
  const copyBtn = $('#copyCodeBtn');
  copyBtn.addEventListener('click', () => {
    const code = $('#codeBlock').textContent;
    if (!code) return;
    navigator.clipboard.writeText(code).then(() => {
      copyBtn.textContent = '✅ 已复制';
      copyBtn.classList.add('copied');
      setTimeout(() => {
        copyBtn.textContent = '📋 复制';
        copyBtn.classList.remove('copied');
      }, 1800);
    }).catch(() => {
      const ta = document.createElement('textarea');
      ta.value = code;
      ta.style.cssText = 'position:fixed;left:-9999px;';
      document.body.appendChild(ta);
      ta.select();
      document.execCommand('copy');
      document.body.removeChild(ta);
    });
  });
}

// ==================== 历史记录 ====================
export function addToHistory(designInput, files) {
  const entry = {
    id: Date.now(),
    time: new Date().toLocaleString('zh-CN'),
    design: designInput.slice(0, 100),
    tb: state.generateTestbench,
    files: files.map(f => ({ filename: f.filename, content: f.content, description: f.description, synthesizability_report: f.synthesizability_report }))
  };
  state.history.unshift(entry);
  if (state.history.length > 20) state.history.pop();
  saveHistory();
  renderHistoryPanel();
}

function renderHistoryPanel() {
  const panel = $('#historyPanel');
  const list = $('#historyList');
  if (!panel || !list) return;
  if (state.history.length === 0) { panel.style.display = 'none'; return; }
  panel.style.display = 'block';
  list.innerHTML = state.history.map((h, i) => `
    <div class="history-item" data-idx="${i}">
      <div class="history-item-time">${h.time} ${h.tb ? '🧪' : ''}</div>
      <div class="history-item-desc">${escapeHTML(h.design)}</div>
      <div class="history-item-meta">${h.files.length} 个文件</div>
    </div>
  `).join('');
  $$('.history-item', list).forEach(item => {
    item.addEventListener('click', () => {
      const idx = parseInt(item.dataset.idx);
      const entry = state.history[idx];
      if (entry && entry.files) {
        renderResults(entry.files);
        $('#designPrompt').value = entry.design;
        state.designInput = entry.design;
      }
    });
  });
}

export function setupHistoryPanel() {
  renderHistoryPanel();
  $('#clearHistoryBtn').addEventListener('click', () => {
    state.history = [];
    saveHistory();
    renderHistoryPanel();
  });
}

// ==================== Diff 对比弹窗 ====================
export function setupDiffModal() {
  const diffBtn  = $('#diffBtn');
  const modal    = $('#diffModal');
  const body     = $('#diffBody');
  const nameEl   = $('#diffFileName');
  const closeBtn = $('#diffClose');

  function openDiff() {
    const matchedName = diffBtn.dataset.matchedName;
    const origFile = getFileByName(matchedName);
    const newFile  = state.currentResults?.[state.activeResultIdx];
    if (!origFile || !newFile) return;

    nameEl.textContent = origFile.name;

    try {
      const patch = Diff.createPatch(origFile.name, origFile.content, newFile.content || '', '', '');
      const html = Diff2Html.html(patch, {
        drawFileList: false,
        matching: 'lines',
        outputFormat: 'side-by-side',
        diffStyle: 'word'
      });
      body.innerHTML = html;
    } catch (e) {
      body.innerHTML = '<p style="color:var(--danger);padding:20px;">生成 Diff 失败：' + escapeHTML(e.message) + '</p>';
    }

    modal.classList.add('active');
    document.body.style.overflow = 'hidden';
  }

  function closeDiff() {
    modal.classList.remove('active');
    document.body.style.overflow = '';
    body.innerHTML = '';
  }

  diffBtn.addEventListener('click', openDiff);
  closeBtn.addEventListener('click', closeDiff);
  modal.addEventListener('click', e => { if (e.target === modal) closeDiff(); });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeDiff(); });
}

// ==================== 知识库渲染 ====================
export function renderKB(selectedCat) {
  const catList = $('#kbCategoryList');
  const container = $('#kbContent');
  if (!catList || !container) return;

  if (!state.kbEntries.length) {
    catList.innerHTML = '';
    container.innerHTML = '<p style="font-size:0.82rem;color:var(--text-secondary);text-align:center;padding:40px;">📭 知识库为空。<br>在设计 Tab 生成代码后，点击诊断条目旁的 ⭐ 开始积累知识。</p>';
    return;
  }

  // 按分类分组
  const groups = new Map();
  state.kbEntries.forEach(e => {
    if (!groups.has(e.category)) groups.set(e.category, []);
    groups.get(e.category).push(e);
  });

  // 默认选中第一个分类
  const cats = [...groups.keys()];
  const activeCat = (selectedCat && cats.includes(selectedCat)) ? selectedCat : cats[0];

  // 渲染左侧分类列表
  catList.innerHTML = cats.map(cat => `
    <div class="kb-cat-item${cat === activeCat ? ' active' : ''}" data-cat="${escapeHTML(cat)}">
      ${escapeHTML(cat)}
      <span class="cat-count">${groups.get(cat).length}</span>
    </div>
  `).join('');

  // 点击分类
  $$('.kb-cat-item', catList).forEach(item => {
    item.addEventListener('click', () => renderKB(item.dataset.cat));
  });

  // 渲染右侧知识点
  const entries = groups.get(activeCat) || [];
  container.innerHTML = entries.map(e => `
    <div class="kb-card${e.mastered ? ' mastered' : ''}" data-id="${e.id}">
      <div class="kb-card-header">
        <div class="kb-card-title">${e.mastered ? '✅ ' : ''}${escapeHTML(e.title)}</div>
        <button class="master-btn${e.mastered ? ' done' : ''}" data-id="${e.id}">${e.mastered ? '✓ 已掌握' : '标记掌握'}</button>
      </div>
      <div class="kb-card-content">${escapeHTML(e.content)}</div>
      ${e.codeSnippet ? `<pre class="kb-code-snippet"><code>${escapeHTML(e.codeSnippet.slice(0, 400))}</code></pre>` : ''}
      <div class="kb-card-meta">
        <span>🕐 ${e.time}</span>
        <span>📎 ${escapeHTML(e.source.slice(0, 80))}</span>
      </div>
    </div>
  `).join('');

  // 绑定已掌握按钮
  $$('.master-btn', container).forEach(btn => {
    btn.addEventListener('click', () => {
      const id = parseInt(btn.dataset.id);
      const entry = state.kbEntries.find(e => e.id === id);
      if (entry) {
        entry.mastered = !entry.mastered;
        localStorage.setItem('chipllm_kb', JSON.stringify(state.kbEntries));
        renderKB(activeCat);
      }
    });
  });

  window._kbActiveCat = activeCat;
}

window.renderKB = renderKB;
