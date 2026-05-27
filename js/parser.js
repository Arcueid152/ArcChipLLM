// ====================================================================
// parser.js —— Verilog 解析器：提取模块定义、实例化关系、递归展开
// 纯逻辑模块，不操作 DOM
// ====================================================================

// ==================== 数据结构 ====================
// ModuleDef:      { name, ports:[{name,dir,width}], instances:[{instName,modType,connections:[{port,expr}]}] }
// ConnectionEdge: { wireName, width, endpoints:[{instName,portName,dir}] }
// HierarchyNode:  { modType, instName, children:[HierarchyNode], ports, connections }

// ==================== 预处理：去除注释、规范化空白 ====================
function preprocess(text) {
  let t = text;
  // 去除块注释 /* ... */
  t = t.replace(/\/\*[\s\S]*?\*\//g, ' ');
  // 去除行注释 //
  t = t.replace(/\/\/.*$/gm, ' ');
  // 合并空白
  t = t.replace(/\s+/g, ' ');
  return t.trim();
}

// ==================== 提取所有 module 定义 ====================
// 返回 [{name, rawBody, startIdx}]
function extractModuleBlocks(text) {
  const blocks = [];
  // module name #(params)? ( ports );
  const modStartRe = /module\s+(\w+)\s*(?:#\s*\([\s\S]*?\)\s*)?\(\s*/gi;
  let m;
  while ((m = modStartRe.exec(text)) !== null) {
    const name = m[1];
    const startIdx = m.index;
    // 找到端口列表结束的 ); —— 需要括号匹配
    let depth = 0;
    let i = m.index + m[0].length - 1; // 从 ( 开始
    let found = false;
    for (; i < text.length; i++) {
      if (text[i] === '(') depth++;
      else if (text[i] === ')') {
        depth--;
        if (depth === 0) { found = true; break; }
      }
    }
    if (found) {
      // 从 ); 到 endmodule
      const portEnd = i + 1;
      const bodyStart = portEnd;
      const endMod = text.indexOf('endmodule', bodyStart);
      const rawBody = endMod !== -1 ? text.substring(startIdx, endMod + 9) : text.substring(startIdx);
      blocks.push({ name, rawBody, startIdx, bodyStart, bodyEnd: portEnd });
    }
  }
  return blocks;
}

// ==================== 推断端口方向（启发式） ====================
function inferDirection(name) {
  const n = name.toLowerCase();
  // 明确输入模式
  if (/(^|_)(in|i)$/.test(n))   return 'input';
  if (/^(clk|clock|rst|reset|stall|flush|hold|en|enable)$/.test(n)) return 'input';
  if (/(^|_)(en|enable)$/.test(n)) return 'input';
  // 明确输出模式
  if (/(^|_)(out|o)$/.test(n))  return 'output';
  if (/^(pred|mispredict)/.test(n)) return 'output';
  // 常见控制信号
  if (/^(pc|jump|branch)/.test(n) && /(addr|target|en)/.test(n)) return 'output';
  // 按后缀判断
  if (/_out$/.test(n) || /_o$/.test(n)) return 'output';
  if (/_in$/.test(n)  || /_i$/.test(n)) return 'input';
  return 'unknown';
}

// ==================== 解析模块端口（支持 ANSI 和非 ANSI 风格） ====================
function parsePorts(rawBlock) {
  const ports = [];

  // 策略1：ANSI 风格 — module 头部内联声明
  const headMatch = rawBlock.match(/module\s+\w+\s*(?:#\s*\([\s\S]*?\)\s*)?\(\s*([\s\S]*?)\s*\)\s*;/i);
  const portListRaw = headMatch ? headMatch[1] : '';

  // 更宽松的正则：input/output/inout [signed] [range] name
  // 例如: input clk / input wire [31:0] addr / output reg [WIDTH-1:0] data
  const ansiRe = /(input|output|inout)\s+(?:wire\s+|reg\s+|logic\s+|signed\s+)*(?:\[([^\]]+)\]\s*)?(\w+)\s*(?:,|$)?/gi;
  let m;
  while ((m = ansiRe.exec(portListRaw)) !== null) {
    ports.push({
      name: m[3],
      direction: m[1],
      width: parseWidth(m[2] || '1')
    });
  }

  // 策略2：非 ANSI 风格 — module 头部仅列端口名，body 中声明方向
  if (ports.length === 0) {
    const nameListMatch = rawBlock.match(/module\s+\w+\s*\(\s*([^)]+)\)\s*;/i);
    if (nameListMatch) {
      const names = nameListMatch[1].split(',').map(s => s.trim()).filter(n => /^\w+$/.test(n));
      const bodyAfterPorts = rawBlock.substring(nameListMatch.index + nameListMatch[0].length);
      names.forEach(name => {
        const declRe = new RegExp(`(input|output|inout)\\s+(?:wire|reg)?\\s*(?:\\[([^\\]]+)\\])?\\s*${name}\\b`, 'i');
        const dm = bodyAfterPorts.match(declRe);
        if (dm) {
          ports.push({ name, direction: dm[1], width: parseWidth(dm[2] || '1') });
        }
      });
    }
  }

  // 策略3：从 body 中搜索所有 input/output/inout 声明
  // 这捕获一些头部正则遗漏的情况（如参数化位宽、多行端口等）
  if (ports.length === 0) {
    const bodyStart = rawBlock.indexOf(');');
    const endMod = rawBlock.indexOf('endmodule');
    const body = bodyStart < endMod ? rawBlock.substring(bodyStart, endMod) : rawBlock;
    const bodyRe = /(input|output|inout)\s+(?:wire\s+|reg\s+|logic\s+)*(?:\[([^\]]+)\]\s*)?(\w+)\s*;/gi;
    let bm;
    while ((bm = bodyRe.exec(body)) !== null) {
      ports.push({
        name: bm[3],
        direction: bm[1],
        width: parseWidth(bm[2] || '1')
      });
    }
  }

  // 后处理：对 direction='unknown' 的端口尝试推断方向
  ports.forEach(p => {
    if (p.direction === 'unknown') {
      p.direction = inferDirection(p.name);
    }
  });

  return ports;
}

// ==================== 位宽解析 ====================
function parseWidth(wStr) {
  if (!wStr || wStr === '1') return 1;
  // [31:0] → 32, [7:0] → 8, [WIDTH-1:0] → 32 (default guess)
  const simple = wStr.match(/^(\d+)\s*:\s*(\d+)$/);
  if (simple) {
    const hi = parseInt(simple[1]), lo = parseInt(simple[2]);
    return Math.abs(hi - lo) + 1;
  }
  // Parameterized, guess 32
  if (wStr.match(/WIDTH|width|SIZE|size|DEPTH|depth|BITS|bits/i)) return 32;
  return 32; // default guess
}

// ==================== 解析模块体内的实例化 ====================
function parseInstances(rawBlock) {
  const instances = [];
  // 找到 body 部分（端口列表 ; 之后到 endmodule）
  const bodyStart = rawBlock.indexOf(');') + 2;
  const endMod = rawBlock.indexOf('endmodule');
  const body = bodyStart < endMod ? rawBlock.substring(bodyStart, endMod) : '';

  // 匹配实例化：MODULE_TYPE #(params) INST_NAME (connections);
  // 使用更健壮的方法：找到 模块名 + 实例名 + ( 的模式
  const instRe = /(\w+)\s+(?:#\s*\([\s\S]*?\)\s*)?(\w+)\s*\(\s*/g;
  let m;
  const seenPositions = new Set();

  while ((m = instRe.exec(body)) !== null) {
    // 跳过 module/endmodule/input/output/wire/reg/assign/always/if/else/begin/end/for/integer/localparam/function/endfunction 等关键字
    const kw = m[1].toLowerCase();
    if (['module','endmodule','input','output','inout','wire','reg','assign','always',
         'if','else','begin','end','for','integer','localparam','parameter',
         'function','endfunction','case','endcase','default','posedge','negedge',
         'or','and','generate','endgenerate','genvar'].includes(kw)) continue;

    const modType = m[1];
    const instName = m[2];
    const connStart = m.index + m[0].length;

    // 提取连接列表（括号匹配）
    const raw = body.substring(connStart);
    let depth = 1;
    let connEnd = 0;
    for (let i = 0; i < raw.length && depth > 0; i++) {
      if (raw[i] === '(') depth++;
      else if (raw[i] === ')') depth--;
      if (depth === 0) { connEnd = i; break; }
    }
    const connRaw = body.substring(connStart, connStart + connEnd);

    // 解析端口连接 .port_name(expression)
    const connections = [];
    const connRe = /\.(\w+)\s*\(\s*([^)]*?)\s*\)/g;
    let cm;
    while ((cm = connRe.exec(connRaw)) !== null) {
      connections.push({ port: cm[1], expr: cm[2].trim() });
    }

    if (connections.length > 0 || connRaw.trim().length > 0) {
      instances.push({ instName, modType, connections });
      seenPositions.add(m.index);
    }
  }

  // 也尝试匹配无参数的空实例：MODULE_TYPE INST_NAME ();
  // 已在上面处理

  return instances;
}

// ==================== 解析 wire 声明 ====================
function parseWires(rawBlock) {
  const wires = [];
  const bodyStart = rawBlock.indexOf(');') + 2;
  const endMod = rawBlock.indexOf('endmodule');
  const body = bodyStart < endMod ? rawBlock.substring(bodyStart, endMod) : '';

  const wireRe = /(?:wire|reg)\s*(?:\[([^\]]+)\])?\s*([^;]+?)\s*;/gi;
  let m;
  while ((m = wireRe.exec(body)) !== null) {
    const widthStr = m[1] || '1';
    const sigList = m[2];
    const names = sigList.split(',').map(s => s.trim()).filter(Boolean);
    names.forEach(name => {
      // 跳过 assign 和 always 等关键字误匹配
      if (['assign','always','posedge','negedge','or'].includes(name.toLowerCase())) return;
      wires.push({
        name: name.replace(/\s*=\s*.*$/, '').trim(), // 去除初始化表达式
        width: parseWidth(widthStr)
      });
    });
  }
  return wires;
}

// ==================== 解析所有文件 → 模块定义映射表 ====================
export function parseAllFiles(files) {
  const modules = new Map(); // modType → {name, ports, instances, wires, fileIndex}

  files.forEach((file, idx) => {
    const text = preprocess(file.content);
    const blocks = extractModuleBlocks(text);

    blocks.forEach(block => {
      const ports = parsePorts(block.rawBody);
      const instances = parseInstances(block.rawBody);
      const wires = parseWires(block.rawBody);

      if (modules.has(block.name)) {
        // 重复定义，以后出现的为准（或合并）
      }
      modules.set(block.name, {
        name: block.name,
        ports: ports,
        instances: instances,
        wires: wires,
        fileIndex: idx
      });
    });
  });

  return modules;
}

// ==================== 自动检测顶层模块 ====================
// 顶层模块 = 实例化了其他模块，但自身不被任何模块实例化
export function findTopModule(modules) {
  const allModNames = new Set(modules.keys());
  const instantiatedNames = new Set();

  for (const [name, def] of modules) {
    def.instances.forEach(inst => {
      instantiatedNames.add(inst.modType);
    });
  }

  // 找不被实例化的模块（如果有多个，选实例化最多子模块的那个）
  const candidates = [];
  for (const name of allModNames) {
    if (!instantiatedNames.has(name)) {
      candidates.push({ name, childCount: modules.get(name).instances.length });
    }
  }

  if (candidates.length === 0) return modules.keys().next().value; // 回退到第一个
  candidates.sort((a, b) => b.childCount - a.childCount);
  return candidates[0].name;
}

// ==================== 递归构建模块层级 ====================
export function buildHierarchy(modules, topName) {
  const def = modules.get(topName);
  if (!def) return null;

  const node = {
    modType: topName,
    instName: 'top',
    ports: def.ports,
    children: [],
    level: 0
  };

  def.instances.forEach(inst => {
    if (modules.has(inst.modType)) {
      const child = buildHierarchyRecursive(modules, inst.modType, inst.instName, 1);
      if (child) node.children.push(child);
    } else {
      // 外部模块（未提供源文件），作为叶子节点
      node.children.push({
        modType: inst.modType,
        instName: inst.instName,
        ports: inst.connections.map(c => ({
          name: c.port,
          direction: 'unknown',
          width: 32
        })),
        children: [],
        level: 1,
        external: true
      });
    }
  });

  return node;
}

function buildHierarchyRecursive(modules, modType, instName, level, visited = new Set()) {
  if (visited.has(modType)) return null; // 防止循环
  const def = modules.get(modType);
  if (!def) return null;

  visited.add(modType);
  const node = {
    modType,
    instName,
    ports: def.ports,
    children: [],
    level
  };

  def.instances.forEach(inst => {
    if (modules.has(inst.modType)) {
      const child = buildHierarchyRecursive(modules, inst.modType, inst.instName, level + 1, visited);
      if (child) node.children.push(child);
    } else {
      node.children.push({
        modType: inst.modType,
        instName: inst.instName,
        ports: inst.connections.map(c => ({ name: c.port, direction: 'unknown', width: 32 })),
        children: [],
        level: level + 1,
        external: true
      });
    }
  });

  visited.delete(modType);
  return node;
}

// ==================== 展开层级为平面模块节点列表 ====================
export function flattenHierarchy(root, parentInst = null) {
  const nodes = [];

  function walk(node, parent) {
    const flatNode = {
      id: node.instName + '_' + Math.random().toString(36).slice(2, 6),
      modType: node.modType,
      instName: node.instName,
      ports: node.ports,
      level: node.level,
      parent: parent,
      children: [],
      external: node.external || false,
      // 布局坐标（由 schematic 设置）
      x: 0, y: 0, w: 280, h: Math.max(80, node.ports.length * 22 + 40)
    };
    nodes.push(flatNode);

    node.children.forEach(child => {
      const childNode = walk(child, flatNode);
      flatNode.children.push(childNode);
    });

    return flatNode;
  }

  walk(root, null);
  return nodes;
}

// ==================== 构建连接图 ====================
// 从顶层模块的实例化信息提取连接关系
export function buildConnections(modules, topName, flatNodes) {
  const def = modules.get(topName);
  if (!def) return [];

  const nodeMap = new Map();
  flatNodes.forEach(n => nodeMap.set(n.instName, n));

  // 收集顶层模块中声明的所有 wire
  const wires = def.wires || [];

  // 为每个 wire 找连接到的端口
  const wireConnMap = new Map(); // wireName → [{instName, portName, dir}]
  wires.forEach(w => wireConnMap.set(w.name, []));

  def.instances.forEach(inst => {
    inst.connections.forEach(conn => {
      const wireName = conn.expr;
      if (!wireConnMap.has(wireName)) {
        // 可能的 wire（未显式声明但有连接）
        if (!wireConnMap.has(wireName) && wireName.match(/^[a-zA-Z]\w*$/)) {
          wireConnMap.set(wireName, []);
        }
      }
      const entry = wireConnMap.get(wireName);
      if (entry) {
        // 查找端口方向
        const subDef = modules.get(inst.modType);
        let dir = 'unknown';
        if (subDef) {
          const portDef = subDef.ports.find(p => p.name === conn.port);
          dir = portDef ? portDef.direction : 'unknown';
        }
        entry.push({
          instName: inst.instName,
          portName: conn.port,
          dir: dir,
          expr: conn.expr
        });
      }
    });
  });

  // 过滤出有效的连接（至少2个端口连到同一 wire）
  const connections = [];
  for (const [wireName, endpoints] of wireConnMap) {
    if (endpoints.length >= 2) {
      // 找 driver（output）和 receivers（input）
      const drivers = endpoints.filter(e => e.dir === 'output');
      const receivers = endpoints.filter(e => e.dir === 'input' || e.dir === 'unknown');

      // 构建连接对
      if (drivers.length >= 1) {
        drivers.forEach(driver => {
          connections.push({
            wireName,
            sourceInst: driver.instName,
            sourcePort: driver.portName,
            targets: receivers.filter(r => r.instName !== driver.instName).map(r => ({
              instName: r.instName,
              portName: r.portName
            }))
          });
        });
      } else {
        // 没有明确 driver，全部双向连接
        for (let i = 0; i < endpoints.length; i++) {
          for (let j = i + 1; j < endpoints.length; j++) {
            connections.push({
              wireName,
              sourceInst: endpoints[i].instName,
              sourcePort: endpoints[i].portName,
              targets: [{ instName: endpoints[j].instName, portName: endpoints[j].portName }]
            });
          }
        }
      }
    }
  }

  return connections;
}
