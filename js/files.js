// ====================================================================
// files.js —— 文件导入（拖拽 + 点击）逻辑
// 支持多次调用 setupFileImport() 创建多个独立的导入区域
// ====================================================================

import { state, MAX_FILES, MAX_FILE_SIZE, BINARY_WAVEFORM_EXTS } from './state.js';
import { showToast, renderFileList } from './ui.js';

// ==================== 初始化一个文件导入区域 ====================
// 每个调用创建独立的闭包作用域，互不干扰
export function setupFileImport(dropEl, inputEl, listEl, opts = {}) {
  const maxFiles = opts.maxFiles || MAX_FILES;

  // 移除文件的回调 —— 闭包捕获 listEl
  function removeFile(index) {
    state.importedFiles.splice(index, 1);
    // 更新所有活跃的导入区域
    refreshAllLists();
  }

  // 处理文件列表
  function handleFiles(fileListRaw) {
    const remaining = maxFiles - state.importedFiles.length;
    if (remaining <= 0) {
      showToast(`最多导入 ${maxFiles} 个文件，请先移除一些`, 'error');
      return;
    }

    const toProcess = Array.from(fileListRaw).slice(0, remaining);
    let pendingAsync = 0;

    toProcess.forEach(file => {
      if (file.size > MAX_FILE_SIZE) {
        showToast(`文件 "${file.name}" 超过 2MB 上限，已跳过`, 'error');
        return;
      }
      const ext = file.name.split('.').pop().toLowerCase();
      if (BINARY_WAVEFORM_EXTS.has(ext)) {
        state.importedFiles.push({
          name: file.name,
          content: '[二进制波形文件，无法在浏览器中读取内容]',
          size: file.size,
          type: 'binary-waveform'
        });
        return;
      }
      // 文本文件 —— 异步读取
      pendingAsync++;
      const reader = new FileReader();
      reader.onload = () => {
        state.importedFiles.push({
          name: file.name,
          content: reader.result,
          size: file.size,
          type: ext === 'vcd' ? 'vcd' : 'code'
        });
        pendingAsync--;
        if (pendingAsync === 0) refreshAllLists();
      };
      reader.onerror = () => {
        showToast(`读取文件 "${file.name}" 失败`, 'error');
        pendingAsync--;
        if (pendingAsync === 0) refreshAllLists();
      };
      reader.readAsText(file);
    });

    // 全是二进制文件时（无异步读取），立即刷新
    if (pendingAsync === 0) refreshAllLists();
  }

  // 拖拽事件
  ['dragenter', 'dragover'].forEach(evt => {
    dropEl.addEventListener(evt, e => {
      e.preventDefault();
      dropEl.classList.add('dragover');
    });
  });
  ['dragleave', 'drop'].forEach(evt => {
    dropEl.addEventListener(evt, e => {
      e.preventDefault();
      dropEl.classList.remove('dragover');
    });
  });

  dropEl.addEventListener('drop', e => {
    handleFiles(e.dataTransfer.files);
  });

  // 点击选择
  inputEl.addEventListener('change', () => {
    handleFiles(inputEl.files);
    inputEl.value = ''; // 允许重复选同一文件
  });

  // 注册到全局刷新列表
  _fileListEls.add(listEl);
  // 初始化显示当前文件
  renderFileList(listEl, state.importedFiles, removeFile);
}

// ==================== 全局文件列表刷新 ====================
// 所有活跃的 file-list 容器集合
const _fileListEls = new Set();

function refreshAllLists() {
  _fileListEls.forEach(listEl => {
    renderFileList(listEl, state.importedFiles, (idx) => {
      state.importedFiles.splice(idx, 1);
      refreshAllLists();
    });
  });
}

// 导出用于手动刷新
export { refreshAllLists };

// ==================== 根据文件名查找导入文件 ====================
export function getFileByName(filename) {
  const target = (filename || '').toLowerCase();
  return state.importedFiles.find(f => f.name.toLowerCase() === target) || null;
}
