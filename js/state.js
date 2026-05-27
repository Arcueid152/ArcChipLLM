// ====================================================================
// state.js —— 全局状态管理 & localStorage 持久化
// ====================================================================

// localStorage 键名
export const LS_KEYS = {
  API_KEY:      'chipllm_api_key',
  BASE_URL:     'chipllm_base_url',
  PROMPT:       'chipllm_system_prompt',
  DESIGN:       'chipllm_last_design',
  THEME:        'chipllm_theme',
  SCHEM_ENABLED:'chipllm_schematic_enabled',
  HISTORY:     'chipllm_history',
  GEN_TB:      'chipllm_gen_testbench'
};

// 文件导入限制
export const MAX_FILES = 10;
export const MAX_FILE_SIZE = 2 * 1024 * 1024; // 2MB

// 二进制波形文件扩展名（浏览器无法读取内容）
export const BINARY_WAVEFORM_EXTS = new Set(['fst', 'ghw', 'wlf', 'vpd', 'evcd']);

// 8 个预设模板
export const TEMPLATES = [
  '设计一个支持异步复位的 8 位计数器，带使能端和进位输出',
  '设计一个 I2C 从机控制器，支持 7 位地址和 100kHz 标准模式',
  '设计一个参数化的同步 FIFO，深度 16，数据位宽 8 位，带满空标志',
  '设计一个带优先级仲裁的 4 路仲裁器，channel[0] 优先级最高',
  '设计一个 SPI 主控制器，支持 CPOL=0/1 和 CPHA=0/1 四种模式',
  '设计一个 4 位 Booth 乘法器，使用移位相加算法',
  '设计一个上升沿检测电路，输出一个时钟周期的脉冲信号',
  '分析以下 Verilog 代码中的所有可综合性问题并给出修复版本'
];

// 默认 System Prompt —— 支持多文件输出
export const DEFAULT_SYSTEM_PROMPT = [
  '你是一个世界级的微电子设计专家和 Verilog 代码审查员。你的任务是：',
  '',
  '根据用户自然语言描述（可能包含用户导入的代码文件上下文），生成完整的、可综合的 Verilog 模块代码。',
  '',
  '输出格式必须严格遵循以下 JSON 结构：',
  '{',
  '  "files": [',
  '    {',
  '      "filename": "模块名.v",',
  '      "content": "Verilog 代码内容（完整可综合代码，带必要注释）",',
  '      "description": "该文件的简要说明（一句话）",',
  '      "synthesizability_report": {',
  '        "is_synthesizable": true,',
  '        "issues": ["问题1", "问题2"],',
  '        "suggestions": ["建议1", "建议2"]',
  '      }',
  '    }',
  '  ]',
  '}',
  '',
  '说明：',
  '- 可以输出多个文件（如主模块 + testbench），每个文件是 files 数组的一项',
  '## 代码生成规范',
  '',
  '### 命名与风格',
  '- 模块名使用大写驼峰或下划线分隔（如 ALU_Controller 或 alu_ctrl），同一设计保持一致',
  '- 端口名使用小写下划线（snake_case），如 instr_addr_in、reg_write_en',
  '- 内部 wire/reg 使用描述性名称，避免单字母（循环变量除外）',
  '- 位宽使用 [MSB:LSB] 格式，MSB 在前',
  '- 每个 module 开头用 2-3 行注释说明功能、接口、时序约定',
  '',
  '### 可综合编码规范',
  '- 组合逻辑用 always @(*) + 阻塞赋值（=），确保所有输出在所有分支都被赋值，避免 latch',
  '- 时序逻辑用 always @(posedge clk or posedge rst) + 非阻塞赋值（<=）',
  '- 不得使用 initial、# 延时、$display/$monitor/$finish、fork/join、wait 等仿真语句（testbench 文件除外）',
  '- 不得在多个 always 块中对同一 reg 赋值（多驱动）',
  '- 复位策略：推荐异步复位同步释放；复位值需明确赋给所有时序 reg',
  '- 状态机使用三段式写法：组合逻辑次态 + 时序逻辑现态 + 组合逻辑输出',
  '- 参数化设计：使用 parameter 定义位宽、深度等可配置量，提高代码复用性',
  '',
  '### 时钟与复位',
  '- 单时钟域设计，避免使用门控时钟（用时钟使能替代）',
  '- 复位信号命名清晰：rst_n 表示低有效，rst 表示高有效',
  '- 跨时钟域信号需使用双触发器同步器（2-FF synchronizer）',
  '',
  '### 综合诊断标准',
  '- 检查所有 always 块：组合逻辑是否完整赋值、时序逻辑是否用非阻塞赋值',
  '- 检查多驱动：同一信号不可在多个 always 块赋值',
  '- 检查位宽匹配：赋值左右两侧位宽是否一致，截断是否预期',
  '- 检查 case 语句：是否缺少 default 分支导致 latch',
  '- 检查 if-else 链：组合逻辑中是否缺少 else 导致 latch',
  '- 检查异步复位：rst 信号是否在敏感列表中，复位值是否完整',
  '',
  '### 输出要求',
  '- is_synthesizable 为 true 表示代码可直接综合；存在不可综合构造则设为 false',
  '- issues 列出具体问题（指明行号或信号名），suggestions 给出具体修改方案',
  '- 如生成 testbench，文件名以 _tb 结尾，并在 description 中注明为仿真文件',
  '- 如果用户提供了原始代码，优先基于原始代码进行修改和优化，保留正确的设计意图',
  '- 确保输出是合法的 JSON，不要有任何额外解释，不要包含 markdown 代码块标记'
].join('\n');

// ==================== 全局状态对象 ====================
// 各模块通过 import { state } from './state.js' 共享同一份引用
export const state = {
  apiKey: '',
  baseUrl: 'https://api.deepseek.com/v1',
  systemPrompt: DEFAULT_SYSTEM_PROMPT,
  designInput: '',

  importedFiles: [],       // { name, content, size, type }
  editableFiles: [],       // [{name, content, modified}] 编辑器中的文件
  activeEditorIdx: -1,     // 当前编辑的文件索引
  currentResults: null,    // AI 返回的 files[] 数组，null 表示无结果
  activeResultIdx: 0,      // 当前展示的文件索引
  schematicEnabled: false, // 连线图模块开关（默认关闭）
  generateTestbench: false,// 是否同时生成 testbench
  history: [],             // [{id,time,design,tb, files:[{filename,content,...}]}]
  kbCategories: [          // 知识库预设分类
    '时序逻辑设计','组合逻辑设计','复位策略','状态机设计',
    '时钟域处理','代码风格与可读性','仿真与综合差异',
    '总线与接口','参数化设计','Latch避免','多驱动与竞争'
  ],
  kbEntries: []            // [{id,category,title,content,source,time}]
};

// ==================== localStorage 操作 ====================

/** 从 localStorage 加载所有配置到 state */
export function loadSettings() {
  state.apiKey       = localStorage.getItem(LS_KEYS.API_KEY) || '';
  state.baseUrl      = localStorage.getItem(LS_KEYS.BASE_URL) || 'https://api.deepseek.com/v1';
  state.designInput  = localStorage.getItem(LS_KEYS.DESIGN) || '';
  state.schematicEnabled  = localStorage.getItem(LS_KEYS.SCHEM_ENABLED) === 'true';
  state.generateTestbench = localStorage.getItem(LS_KEYS.GEN_TB) === 'true';
  try { state.history = JSON.parse(localStorage.getItem(LS_KEYS.HISTORY) || '[]'); } catch { state.history = []; }
  try { state.kbEntries = JSON.parse(localStorage.getItem('chipllm_kb') || '[]'); } catch { state.kbEntries = []; }
  try { const sc = JSON.parse(localStorage.getItem('chipllm_kb_cats') || '[]'); if (sc.length) state.kbCategories = sc; } catch {}

  // System Prompt：自动升级旧版本
  const saved = localStorage.getItem(LS_KEYS.PROMPT);
  if (saved && !saved.includes('## 代码生成规范')) {
    state.systemPrompt = DEFAULT_SYSTEM_PROMPT;
    localStorage.setItem(LS_KEYS.PROMPT, DEFAULT_SYSTEM_PROMPT);
  } else {
    state.systemPrompt = saved || DEFAULT_SYSTEM_PROMPT;
  }
}

/** 保存当前配置到 localStorage */
export function saveSettings() {
  localStorage.setItem(LS_KEYS.API_KEY, state.apiKey);
  localStorage.setItem(LS_KEYS.BASE_URL, state.baseUrl);
  localStorage.setItem(LS_KEYS.PROMPT, state.systemPrompt);
  localStorage.setItem(LS_KEYS.SCHEM_ENABLED, state.schematicEnabled ? 'true' : 'false');
  localStorage.setItem(LS_KEYS.GEN_TB, state.generateTestbench ? 'true' : 'false');
}

/** 保存历史记录 */
export function saveHistory() {
  try { localStorage.setItem(LS_KEYS.HISTORY, JSON.stringify(state.history.slice(0, 20))); } catch {}
}

/** 清除所有配置 */
export function clearSettings() {
  state.apiKey = '';
  state.baseUrl = 'https://api.deepseek.com/v1';
  state.systemPrompt = DEFAULT_SYSTEM_PROMPT;
  Object.values(LS_KEYS).forEach(k => localStorage.removeItem(k));
}

/** 保存设计输入 */
export function saveDesignInput(text) {
  state.designInput = text;
  localStorage.setItem(LS_KEYS.DESIGN, text);
}

/** 读取/写入主题 */
export function getTheme() {
  return localStorage.getItem(LS_KEYS.THEME) || 'dark';
}

export function saveTheme(theme) {
  localStorage.setItem(LS_KEYS.THEME, theme);
}
