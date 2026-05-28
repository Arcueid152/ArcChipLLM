// ====================================================================
// app.js —— 主入口：初始化、事件绑定、编排各模块
// ====================================================================

import { state, loadSettings, saveSettings, clearSettings, saveDesignInput, DEFAULT_SYSTEM_PROMPT, TEMPLATES, getTheme } from './state.js';
import { $, $$, showToast, showLoading, hideLoading, escapeHTML, getRandomItem, setupNavTabs, setupThemeToggle, renderTemplates } from './ui.js';
import { callDeepSeek } from './api.js';
import { setupFileImport } from './files.js';
import { renderResults, hideResults, showRawOutput, setupCopyButton, setupDownloadButton, setupDiffModal, addToHistory, setupHistoryPanel, renderKB } from './results.js';
import { parseAllFiles, findTopModule, buildHierarchy, flattenHierarchy, buildConnections } from './parser.js';
import { SchematicEngine } from './schematic.js';
import { parseVCD, formatTime, cmdInfo, cmdList, cmdDump, cmdSummary, cmdSnapshot, cmdCompare, cmdSearch } from './vcd-parser.js';
import { WaveformViewer } from './vcd-waveform.js';

// ==================== 编辑器 Tab 管理 ====================
function renderEditorTabs() {
  const container = $('#editorTabs');
  if (!container) return;

  if (!state.editableFiles.length) {
    container.innerHTML = '<span style="font-size:0.75rem;color:var(--text-secondary);padding:4px 8px;">（无文件，点击「+ 新建」或「导入」）</span>';
    $('#codeEditor').value = '';
    state.activeEditorIdx = -1;
    return;
  }

  container.innerHTML = state.editableFiles.map((f, i) => `
    <div class="editor-tab${i === state.activeEditorIdx ? ' active' : ''}${f.modified ? ' modified' : ''}" data-idx="${i}">
      ${escapeHTML(f.name)}
      <span class="tab-close" data-idx="${i}">&times;</span>
    </div>
  `).join('');

  // 点击切换
  $$('.editor-tab', container).forEach(tab => {
    tab.addEventListener('click', e => {
      if (e.target.classList.contains('tab-close')) return;
      switchEditorTab(parseInt(tab.dataset.idx));
    });
  });
  // 关闭按钮
  $$('.tab-close', container).forEach(btn => {
    btn.addEventListener('click', e => {
      e.stopPropagation();
      closeEditorTab(parseInt(btn.dataset.idx));
    });
  });
}

function switchEditorTab(idx) {
  if (idx < 0 || idx >= state.editableFiles.length) return;
  // 保存当前编辑内容
  if (state.activeEditorIdx >= 0 && state.activeEditorIdx < state.editableFiles.length) {
    state.editableFiles[state.activeEditorIdx].content = $('#codeEditor').value;
  }
  state.activeEditorIdx = idx;
  $('#codeEditor').value = state.editableFiles[idx].content || '';
  renderEditorTabs();
  $('#codeEditor').focus();
}

function addNewFile(name) {
  const fname = name || `new_file_${state.editableFiles.length + 1}.v`;
  state.editableFiles.push({ name: fname, content: '', modified: false });
  state.activeEditorIdx = state.editableFiles.length - 1;
  $('#codeEditor').value = '';
  renderEditorTabs();
  $('#codeEditor').focus();
}

function closeEditorTab(idx) {
  if (idx < 0 || idx >= state.editableFiles.length) return;
  state.editableFiles.splice(idx, 1);
  if (state.editableFiles.length === 0) {
    state.activeEditorIdx = -1;
    $('#codeEditor').value = '';
  } else {
    state.activeEditorIdx = Math.min(state.activeEditorIdx, state.editableFiles.length - 1);
    $('#codeEditor').value = state.editableFiles[state.activeEditorIdx]?.content || '';
  }
  renderEditorTabs();
}

function importFilesToEditor(files) {
  files.forEach(f => {
    // 避免重复
    if (!state.editableFiles.find(ef => ef.name === f.name)) {
      state.editableFiles.push({ name: f.name, content: f.content, modified: false });
    }
  });
  if (state.editableFiles.length > 0 && state.activeEditorIdx < 0) {
    state.activeEditorIdx = 0;
    $('#codeEditor').value = state.editableFiles[0].content || '';
  }
  renderEditorTabs();
}

// 编辑器内容变更监听
function setupEditorListeners() {
  $('#codeEditor').addEventListener('input', () => {
    if (state.activeEditorIdx >= 0 && state.activeEditorIdx < state.editableFiles.length) {
      state.editableFiles[state.activeEditorIdx].content = $('#codeEditor').value;
      state.editableFiles[state.activeEditorIdx].modified = true;
    }
  });

  $('#addFileBtn').addEventListener('click', () => addNewFile());
  $('#importFileBtn').addEventListener('click', () => $('#fileInput').click());
}

// ==================== 主生成流程（AI 设计 Tab） ====================
async function handleGenerate() {
  const design = $('#designPrompt').value.trim();

  if (!state.apiKey) {
    showToast('请先在「设置」中填写 DeepSeek API Key', 'error');
    return;
  }
  if (!design) {
    showToast('请输入电路设计需求描述', 'error');
    return;
  }

  saveDesignInput(design);
  showLoading();
  hideResults();
  $('#resultsPlaceholder').style.display = 'none';

  try {
    const files = await callDeepSeek();
    renderResults(files);
    addToHistory(design, files);
    showToast(`生成成功！共 ${files.length} 个文件`, 'success');
  } catch (err) {
    if (err.rawContent) showRawOutput(err.rawContent);
    showToast(err.message, 'error');
    console.error('ChipLLM Error:', err);
  } finally {
    hideLoading();
  }
}

// ==================== 初始化设置 Tab 的 DOM 值 ====================
function populateSettingsForm() {
  $('#apiKey').value = state.apiKey;
  $('#baseUrl').value = state.baseUrl;
  $('#systemPrompt').value = state.systemPrompt;
  const schemToggle = $('#schemToggle');
  if (schemToggle) schemToggle.checked = state.schematicEnabled;
  updateSchemNavVisibility();
}

/** 根据开关状态显示/隐藏连线图导航 Tab */
function updateSchemNavVisibility() {
  const tab = $('#schemNavTab');
  if (tab) tab.style.display = state.schematicEnabled ? '' : 'none';
}

// ==================== 绑定设置 Tab 事件 ====================
function setupSettingsTab() {
  $('#apiKey').addEventListener('input', e => { state.apiKey = e.target.value.trim(); });
  $('#baseUrl').addEventListener('input', e => { state.baseUrl = e.target.value.trim(); });
  $('#systemPrompt').addEventListener('input', e => { state.systemPrompt = e.target.value; });

  // 连线图开关
  const schemToggle = $('#schemToggle');
  if (schemToggle) {
    schemToggle.addEventListener('change', () => {
      state.schematicEnabled = schemToggle.checked;
      updateSchemNavVisibility();
      // 如果关闭连线图且当前在连线图 Tab，自动切回设计 Tab
      if (!state.schematicEnabled) {
        const schemTab = $('#schematicTab');
        if (schemTab && schemTab.classList.contains('active')) {
          $$('.nav-tab').forEach(t => t.classList.toggle('active', t.dataset.tab === 'design'));
          $$('.tab-content').forEach(c => c.classList.toggle('active', c.id === 'designTab'));
        }
      }
    });
  }

  $('#saveConfigBtn').addEventListener('click', () => {
    state.apiKey = $('#apiKey').value.trim();
    state.baseUrl = $('#baseUrl').value.trim();
    state.systemPrompt = $('#systemPrompt').value;
    saveSettings();
    showToast('设置已保存', 'success');
  });

  $('#clearConfigBtn').addEventListener('click', () => {
    clearSettings();
    $('#apiKey').value = '';
    $('#baseUrl').value = 'https://api.deepseek.com/v1';
    $('#systemPrompt').value = DEFAULT_SYSTEM_PROMPT;
    const schemToggle = $('#schemToggle');
    if (schemToggle) schemToggle.checked = false;
    state.schematicEnabled = false;
    updateSchemNavVisibility();
    showToast('所有配置已清除', 'info');
  });

  $('#resetPromptBtn').addEventListener('click', () => {
    $('#systemPrompt').value = DEFAULT_SYSTEM_PROMPT;
    state.systemPrompt = DEFAULT_SYSTEM_PROMPT;
    showToast('System Prompt 已恢复为默认', 'info');
  });
}

// ==================== 连线图 Tab ====================
let schematicEngine = null;

function getVerilogFiles() {
  return state.importedFiles.filter(f =>
    ['code'].includes(f.type) &&
    /\.(v|sv|vh)$/i.test(f.name)
  );
}

function updateSchemStatus() {
  if (!schematicEngine) {
    $('#schemStatus').textContent = '模块: 0 | 连线: 0 | 缩放: 100%';
    return;
  }
  const stats = schematicEngine.getStats();
  $('#schemStatus').textContent =
    `模块: ${stats.moduleCount} | 连线: ${stats.connCount} | 缩放: ${stats.zoomPct}%`;
}

function handleAnalyzeSchematic() {
  const vFiles = getVerilogFiles();
  if (vFiles.length === 0) {
    showToast('请先导入 .v / .sv / .vh 格式的 Verilog 文件', 'error');
    return;
  }

  try {
    // 1. 解析所有文件
    const modules = parseAllFiles(vFiles);
    if (modules.size === 0) {
      showToast('未在文件中找到任何 module 定义，请检查文件内容', 'error');
      return;
    }

    // 2. 检测顶层模块
    const topName = findTopModule(modules);

    // 3. 递归构建层级
    const root = buildHierarchy(modules, topName);
    if (!root) {
      showToast('无法构建模块层级树', 'error');
      return;
    }

    // 4. 扁平化
    const flatNodes = flattenHierarchy(root);

    // 5. 构建连线
    const connections = buildConnections(modules, topName, flatNodes);

    // 6. 初始化引擎（如果还没创建），设置 tooltip
    if (!schematicEngine) {
      const canvas = $('#schematicCanvas');
      schematicEngine = new SchematicEngine(canvas);
      schematicEngine.setTooltip($('#wireTooltip'));
    }

    // 7. 加载数据并渲染
    schematicEngine.loadData(root, flatNodes, connections);
    $('#schemPlaceholder').style.display = 'none';
    updateSchemStatus();

    showToast(`解析完成：${modules.size} 个模块，${flatNodes.length} 个节点，${connections.length} 条连线`, 'success');
  } catch (err) {
    showToast('分析失败：' + err.message, 'error');
    console.error('Schematic analysis error:', err);
  }
}

// ==================== VCD 分析 Tab ====================
let waveformViewer = null;
let vcdData = null;
let tbFileContent = '';

function setupWaveformTab() {
  const canvas = $('#vcdCanvas');
  waveformViewer = new WaveformViewer(canvas);

  // 加载 VCD
  $('#loadVcdBtn').addEventListener('click', () => $('#vcdFileInput').click());
  $('#vcdFileInput').addEventListener('change', async () => {
    const file = $('#vcdFileInput').files[0];
    if (!file) return;
    try {
      const text = await file.text();
      vcdData = parseVCD(text);
      waveformViewer.load(vcdData);
      $('#vcdCanvasCard').style.display = 'block';
      $('#vcdStatus').textContent = `${file.name} | ${vcdData.signalCount} 信号 | 解析 ${vcdData.parseTimeMs}ms`;
      showToast(`VCD 加载完成: ${vcdData.signalCount} 个信号`, 'success');
      runVcdCmd('info');
    } catch (err) {
      showToast('VCD 加载失败: ' + err.message, 'error');
    }
    $('#vcdFileInput').value = '';
  });

  // 加载 TB
  $('#loadTbBtn').addEventListener('click', () => $('#tbFileInput').click());
  $('#tbFileInput').addEventListener('change', async () => {
    const file = $('#tbFileInput').files[0];
    if (!file) return;
    tbFileContent = await file.text();
    $('#vcdStatus').textContent = (vcdData ? $('#vcdStatus').textContent + ' | ' : '') + `TB: ${file.name}`;
    importFilesToEditor([{ name: file.name, content: tbFileContent }]);
    showToast('Testbench 已加载并添加到编辑器', 'success');
    $('#tbFileInput').value = '';
  });

  // 命令按钮
  $$('.cmd-btn', $('#cmdButtons')).forEach(btn => {
    btn.addEventListener('click', () => runVcdCmd(btn.dataset.cmd));
  });

  function runVcdCmd(cmd) {
    if (!vcdData) { showToast('请先加载 VCD 文件', 'error'); return; }
    try {
      const opts = {
        filter: $('#cmdFilter').value.trim(),
        begin: $('#cmdBegin').value.trim(),
        end: $('#cmdEnd').value.trim(),
        at: $('#cmdAt').value.trim(),
        condition: $('#cmdCondition').value.trim(),
        show: $('#cmdShow').value.trim(),
        limit: 500,
      };
      const cmds = { info:cmdInfo, list:cmdList, dump:cmdDump, summary:cmdSummary, snapshot:cmdSnapshot, compare:cmdCompare, search:cmdSearch };
      const result = cmds[cmd](vcdData, opts);
      $('#vcdResultContent').textContent = JSON.stringify(result, null, 2);
      $('#cmdResultTime').textContent = new Date().toLocaleTimeString();
      window._lastVcdResult = { cmd, result, opts };
    } catch (err) {
      $('#vcdResultContent').textContent = 'Error: ' + err.message;
      showToast('命令失败: ' + err.message, 'error');
    }
  }

  // 发送给 AI
  $('#sendToAI').addEventListener('click', () => {
    if (!window._lastVcdResult) { showToast('请先执行 VCD 分析命令', 'error'); return; }
    const { cmd, result } = window._lastVcdResult;
    const summary = JSON.stringify(result).slice(0, 2000);
    let prompt = `请分析以下 VCD ${cmd} 命令的结果：\n\`\`\`json\n${summary}\n\`\`\`\n`;
    if (tbFileContent) prompt += `\n相关 Testbench：\n\`\`\`verilog\n${tbFileContent.slice(0, 2000)}\n\`\`\`\n`;
    prompt += '\n请根据以上波形数据，分析可能的设计问题并给出优化建议。';
    $('#designPrompt').value = prompt;
    state.designInput = prompt;
    document.querySelector('[data-tab="design"]').click();
    showToast('VCD 结果已发送到设计 Tab，点击生成让 AI 分析', 'success');
  });

  // 波形缩放
  $('#vcdZoomInBtn').addEventListener('click', () => waveformViewer?.zoomIn());
  $('#vcdZoomOutBtn').addEventListener('click', () => waveformViewer?.zoomOut());
  $('#vcdFitBtn').addEventListener('click', () => waveformViewer?.fitAll());

  // 光标快照
  $('#vcdCursorBtn').addEventListener('click', () => {
    if (!waveformViewer || waveformViewer.cursorTick < 0) { showToast('请先点击波形放置光标', 'error'); return; }
    const snap = waveformViewer.getCursorSnapshot();
    const out = snap.map(s => `${s.path}: ${s.value}`).join('\n');
    $('#vcdResultContent').textContent = `@ ${formatTime(waveformViewer.cursorTick, vcdData.timescale)}\n${out}`;
    $('#cmdResultTime').textContent = '光标快照';
  });

  new MutationObserver(() => {
    if ($('#waveformTab').classList.contains('active') && waveformViewer) setTimeout(() => waveformViewer.render(), 50);
  }).observe($('#waveformTab'), { attributes: true, attributeFilter: ['class'] });
}

function setupSchematicTab() {
  // 文件导入
  setupFileImport(
    $('#schematicDropZone'),
    $('#schematicFileInput'),
    $('#schematicFileList'),
    { maxFiles: 20 }
  );

  // 分析按钮
  $('#analyzeSchematicBtn').addEventListener('click', handleAnalyzeSchematic);

  // 缩放按钮
  $('#schemZoomInBtn').addEventListener('click', () => {
    if (schematicEngine) { schematicEngine.zoomIn(); updateSchemStatus(); }
  });
  $('#schemZoomOutBtn').addEventListener('click', () => {
    if (schematicEngine) { schematicEngine.zoomOut(); updateSchemStatus(); }
  });
  $('#schemFitBtn').addEventListener('click', () => {
    if (schematicEngine) { schematicEngine.fitToScreen(); updateSchemStatus(); }
  });

  // 自动布局
  $('#autoLayoutBtn').addEventListener('click', () => {
    if (schematicEngine) { schematicEngine.redoLayout(); updateSchemStatus(); }
  });

  // 导出 PNG
  $('#schemExportBtn').addEventListener('click', () => {
    if (schematicEngine) { schematicEngine.exportPNG(); showToast('已导出 schematic.png', 'success'); }
    else showToast('请先生成连接图', 'error');
  });

  // 侧边栏 - 应用按钮
  $('#sbApplyBtn').addEventListener('click', () => {
    if (schematicEngine) {
      schematicEngine.applySidebar();
      updateSchemStatus();
      showToast('模块属性已更新', 'success');
    }
  });

  // 侧边栏 - 关闭按钮
  const closeSidebar = () => {
    if (schematicEngine) {
      schematicEngine._hideSidebar();
      schematicEngine.nodes.forEach(n => n.selected = false);
      const hint = document.getElementById('schemEditHint');
      if (hint) hint.classList.remove('visible');
      schematicEngine.render();
    }
  };
  $('#sbCloseBtn').addEventListener('click', closeSidebar);
  $('#sbCloseBtn2').addEventListener('click', closeSidebar);

  // 窗口尺寸变化时重新渲染
  window.addEventListener('resize', () => {
    if (schematicEngine && $('#schematicTab').classList.contains('active')) {
      schematicEngine.render();
    }
  });

  // 切换到连线图 Tab 时刷新渲染（Canvas 可能在隐藏时有尺寸变化）
  const observer = new MutationObserver(() => {
    if ($('#schematicTab').classList.contains('active') && schematicEngine) {
      setTimeout(() => schematicEngine.render(), 50);
    }
  });
  const tabEl = $('#schematicTab');
  if (tabEl) observer.observe(tabEl, { attributes: true, attributeFilter: ['class'] });
}

// ==================== 应用入口 ====================
function init() {
  loadSettings();

  if (getTheme() === 'light') {
    document.body.classList.add('light');
  }

  setupNavTabs();
  setupThemeToggle();

  // 设置 Tab
  populateSettingsForm();
  setupSettingsTab();

  // 设计 Tab
  const templateContainer = $('#templateTags');
  renderTemplates(templateContainer, (text) => {
    $('#designPrompt').value = text;
    $('#designPrompt').focus();
  });

  const designEl = $('#designPrompt');
  designEl.value = state.designInput;
  designEl.placeholder = getRandomItem(TEMPLATES);

  // 编辑器
  setupEditorListeners();
  renderEditorTabs();

  // 文件导入按钮
  $('#fileInput').addEventListener('change', () => {
    const files = Array.from($('#fileInput').files);
    const readers = [];
    files.forEach(file => {
      const reader = new FileReader();
      readers.push(new Promise(resolve => {
        reader.onload = () => {
          state.importedFiles.push({ name: file.name, content: reader.result, size: file.size, type: 'code' });
          importFilesToEditor([{ name: file.name, content: reader.result }]);
          resolve();
        };
        reader.readAsText(file);
      }));
    });
    Promise.all(readers).then(() => { $('#fileInput').value = ''; });
  });

  $('#generateBtn').addEventListener('click', handleGenerate);

  designEl.addEventListener('keydown', e => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      handleGenerate();
    }
  });

  setupCopyButton();
  setupDownloadButton();
  setupDiffModal();
  setupHistoryPanel();

  // 知识库 Tab
  renderKB(window._kbActiveCat);

  // 知识库 Tab 切换时刷新
  const kbNavTab = document.querySelector('[data-tab="knowledge"]');
  if (kbNavTab) {
    kbNavTab.addEventListener('click', () => setTimeout(() => renderKB(window._kbActiveCat), 50));
  }

  // Testbench 复选框
  const tbCheck = $('#tbCheckbox');
  if (tbCheck) {
    tbCheck.checked = state.generateTestbench;
    tbCheck.addEventListener('change', () => {
      state.generateTestbench = tbCheck.checked;
      localStorage.setItem('chipllm_gen_testbench', state.generateTestbench ? 'true' : 'false');
    });
  }

  // 连线图 Tab
  setupSchematicTab();

  // 波形 Tab
  setupWaveformTab();

  console.log('ChipLLM 初始化完成');
}

init();
