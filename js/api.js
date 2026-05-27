// ====================================================================
// api.js —— DeepSeek API 调用 & Prompt 构建 & JSON 解析
// ====================================================================

import { state } from './state.js';

// ==================== JSON 提取 ====================
// 处理模型在 markdown 代码块中输出 JSON，或在 JSON 前加说明文字的情况
export function extractJSON(text) {
  let t = text.trim();
  // 去除 ```json ... ``` 包裹
  const m = t.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m) t = m[1].trim();
  // 如果前面有说明文字，从第一个 { 截取
  const braceIdx = t.indexOf('{');
  if (braceIdx > 0) t = t.slice(braceIdx);
  return t;
}

// ==================== 兼容旧格式 ====================
// {verilog_code, synthesizability_report} → files[] 数组
export function normalizeResponse(parsed) {
  if (parsed.files && Array.isArray(parsed.files)) return parsed.files;
  if (parsed.verilog_code) {
    return [{
      filename: 'generated.v',
      content: parsed.verilog_code,
      description: '生成的 Verilog 模块',
      synthesizability_report: parsed.synthesizability_report || {
        is_synthesizable: true, issues: [], suggestions: []
      }
    }];
  }
  return [];
}

// ==================== 构建用户 Prompt ====================
export function buildUserPrompt(designInput) {
  let prompt = '';

  const codeFiles = state.editableFiles.filter(f => f.content.trim());
  if (codeFiles.length > 0) {
    prompt += '用户提供了以下代码文件作为参考上下文（可在编辑器中修改）：\n\n';
    codeFiles.forEach((f, i) => {
      prompt += `【文件 ${i + 1}: ${f.name}】\n${f.content}\n\n`;
    });
    prompt += '---\n\n用户的请求：\n' + designInput;
  } else {
    prompt += '请根据以下需求生成 Verilog 代码并进行可综合性诊断：\n' + designInput;
  }

  if (state.generateTestbench) {
    prompt += '\n\n[额外要求] 同时生成一个完整的、自检性 Testbench 仿真文件（_tb.v），'
      + '包含时钟生成、复位序列、典型输入激励、结果比对和 $finish 结束仿真。'
      + 'Testbench 作为 files 数组的独立一项输出，filename 以 _tb.v 结尾，'
      + 'synthesizability_report 中 is_synthesizable 设为 false（仿真文件不可综合）。';
  }

  return prompt;
}

// ==================== 解释 API（诊断 ? 按钮用） ====================
const explainCache = new Map();

export async function fetchExplanation(text) {
  if (explainCache.has(text)) return explainCache.get(text);

  const prompt = `你是一个微电子设计和Verilog专家。请用中文简要解释以下综合诊断问题或建议，说明"为什么这是问题"以及"正确的做法"，控制在100字以内。\n\n问题：${text}`;

  const resp = await fetch(state.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${state.apiKey}` },
    body: JSON.stringify({
      model: 'deepseek-chat', temperature: 0.3, max_tokens: 300,
      messages: [{ role: 'user', content: prompt }]
    })
  });

  if (!resp.ok) throw new Error(`解释请求失败 (HTTP ${resp.status})`);
  const data = await resp.json();
  const result = data.choices?.[0]?.message?.content || '无法获取解释';
  explainCache.set(text, result);
  return result;
}

// ==================== 调用 DeepSeek API ====================
// 返回：解析并标准化后的 files[] 数组
// 失败时抛出 Error（已包含友好信息）
export async function callDeepSeek() {
  const endpoint = state.baseUrl.replace(/\/+$/, '') + '/chat/completions';
  const userMessage = buildUserPrompt(state.designInput);

  const response = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Authorization': `Bearer ${state.apiKey}`
    },
    body: JSON.stringify({
      model: 'deepseek-chat',
      temperature: 0.3,
      max_tokens: 4000,
      messages: [
        { role: 'system', content: state.systemPrompt },
        { role: 'user', content: userMessage }
      ]
    })
  });

  if (!response.ok) {
    let errInfo = '';
    try {
      const eb = await response.json();
      errInfo = eb.error?.message || JSON.stringify(eb);
    } catch {
      errInfo = await response.text();
    }
    throw new Error(`请求失败 (HTTP ${response.status}): ${errInfo}`);
  }

  const data = await response.json();
  const content = data.choices?.[0]?.message?.content || '';
  if (!content) throw new Error('API 返回内容为空，请检查请求参数。');

  const jsonStr = extractJSON(content);
  let parsed;
  try {
    parsed = JSON.parse(jsonStr);
  } catch {
    // 解析失败时抛出原始内容供上层处理
    const err = new Error('模型输出格式异常，请重试或检查 API Key 余额');
    err.rawContent = content;
    throw err;
  }

  const files = normalizeResponse(parsed);
  if (files.length === 0) {
    const err = new Error('模型返回的数据中没有有效文件，请重试');
    err.rawContent = content;
    throw err;
  }

  return files;
}

// ==================== 知识库提交 ====================
export async function submitToKnowledgeBase(issueText, codeSnippet) {
  const cats = state.kbCategories.join('、');
  const prompt = [
    '你是微电子知识库整理专家。请将以下综合诊断问题整理成知识库条目。',
    '',
    `现有分类：${cats}`,
    `诊断条目：${issueText}`,
    `相关代码片段：\n${codeSnippet.slice(0, 600)}`,
    '',
    '返回严格JSON（无额外文字）：',
    '{',
    '  "category": "最合适的分类名",',
    '  "title": "知识条目标题（15字以内）",',
    '  "content": "核心知识点解释（150字以内，讲清楚为什么和怎么做）",',
    '  "isNewCategory": false',
    '}',
    '如果现有分类都不合适，isNewCategory=true，category为新分类名。'
  ].join('\n');

  const resp = await fetch(state.baseUrl.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'Authorization': `Bearer ${state.apiKey}` },
    body: JSON.stringify({ model: 'deepseek-chat', temperature: 0.3, max_tokens: 500,
      messages: [{ role: 'user', content: prompt }] })
  });

  if (!resp.ok) throw new Error(`KB提交失败 (HTTP ${resp.status})`);
  const data = await resp.json();
  const raw = data.choices?.[0]?.message?.content || '';

  // 解析 JSON
  let jsonStr = raw.trim();
  const m = jsonStr.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (m) jsonStr = m[1].trim();
  const bi = jsonStr.indexOf('{');
  if (bi > 0) jsonStr = jsonStr.slice(bi);
  const parsed = JSON.parse(jsonStr);

  // 处理新分类
  if (parsed.isNewCategory && parsed.category && !state.kbCategories.includes(parsed.category)) {
    state.kbCategories.push(parsed.category);
    localStorage.setItem('chipllm_kb_cats', JSON.stringify(state.kbCategories));
  }

  // 添加条目
  const entry = {
    id: Date.now(),
    category: parsed.category || '未分类',
    title: parsed.title || issueText.slice(0, 20),
    content: parsed.content || '',
    source: issueText,
    codeSnippet: codeSnippet.slice(0, 600),
    time: new Date().toLocaleString('zh-CN'),
    mastered: false
  };
  state.kbEntries.unshift(entry);
  localStorage.setItem('chipllm_kb', JSON.stringify(state.kbEntries));

  // 触发知识库渲染（如果当前在知识库 Tab）
  if (typeof window !== 'undefined' && window.renderKB) window.renderKB(entry.category);

  return entry;
}
