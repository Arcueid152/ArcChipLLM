// ====================================================================
// vcd-parser.js —— 纯 JS VCD 解析器 + 分析命令
// info / list / dump / summary / snapshot / compare / search
// ====================================================================

const UNITS = { fs:1e-15, ps:1e-12, ns:1e-9, us:1e-6, ms:1e-3, s:1.0 };

// ==================== 核心解析 ====================
export function parseVCD(text) {
  const t0 = performance.now();
  const lines = text.split(/\r?\n/);
  let pos = 0;

  let timescale = 1e-12, timescaleStr = '1ps';
  const scopeStack = ['top'];
  const signals = [];          // [{code, path, width, type}]
  const codeToIdx = new Map();
  const scopeTree = { name:'top', children:[], signals:[] };
  const changes = [];          // changes[idx] = [[t,v],...]
  let bitBuffer = new Map();   // idx → accumulated bits string
  let currentTime = 0;

  function next() { return lines[pos++]; }

  // ---- header ----
  while (pos < lines.length) {
    const line = next().trim();
    if (!line) continue;
    if (line.startsWith('$timescale')) {
      const m = line.match(/(\d+)\s*(fs|ps|ns|us|ms|s)/i);
      if (m) { timescale = parseInt(m[1]) * UNITS[m[2].toLowerCase()]; timescaleStr = m[1]+m[2].toLowerCase(); }
    } else if (line.startsWith('$scope')) {
      const m = line.match(/\$scope\s+\w+\s+(\S+)/i);
      if (m) scopeStack.push(m[1]);
    } else if (line.startsWith('$upscope')) {
      if (scopeStack.length > 1) scopeStack.pop();
    } else if (line.startsWith('$var')) {
      const m = line.match(/\$var\s+(\w+)\s+(\d+)\s+(\S+)\s+(\S+)(?:\s+\[(\d+):(\d+)\])?\s+\$end/i);
      if (m) {
        const type=m[1], width=parseInt(m[2]), code=m[3], name=m[4];
        const path = scopeStack.join('.') + '.' + name;
        const idx = signals.length;
        signals.push({ code, path, width, type });
        codeToIdx.set(code, idx);
        changes[idx] = [];
        // scope tree
        let node = scopeTree;
        for (let i=1; i<scopeStack.length; i++) {
          let c = node.children.find(x=>x.name===scopeStack[i]);
          if (!c) { c={name:scopeStack[i],children:[],signals:[]}; node.children.push(c); }
          node = c;
        }
        node.signals.push({name,code,width,type,idx});
      }
    } else if (line.startsWith('$enddefinitions')) { break; }
  }

  // ---- $dumpvars ----
  while (pos < lines.length) {
    const line = next().trim();
    if (!line || line.startsWith('#')) { pos--; break; }
    if (line === '$end') break;
    const bm=line.match(/^b([01xz]+)\s+(\S+)$/), sm=line.match(/^([01xz])(\S+)$/);
    const val=bm?bm[1]:sm?sm[1]:null, code=bm?bm[2]:sm?sm[2]:null;
    if (val && code) {
      const idx=codeToIdx.get(code);
      if (idx!==undefined) {
        if (signals[idx].width===1) changes[idx].push([0,val]);
        else bitBuffer.set(idx, (bitBuffer.get(idx)||'x'.repeat(signals[idx].width)));
      }
    }
  }

  // ---- 重新扫描 data 段找多比特信号的 sub-codes ----
  // 对于 bit-exploded 总线：扫描 #0 ~ #end_of_init 之间的内容
  // 找到每个多比特信号的各位 code
  const subCodeMap = new Map(); // multiIdx → [{bitPos, subIdx, subCode}]
  for (let si=0; si<signals.length; si++) {
    if (signals[si].width > 1) {
      // 尝试通过 ASCII 连续 code 推断
      const code = signals[si].code;
      const base = code.charCodeAt(0);
      const bits = [];
      for (let b=0; b<signals[si].width; b++) {
        const c = String.fromCharCode(base + b);
        const subIdx = codeToIdx.get(c);
        if (subIdx !== undefined && signals[subIdx].width === 1) {
          bits.push({ bitPos: b, subIdx, subCode: c });
        }
      }
      if (bits.length === signals[si].width) {
        subCodeMap.set(si, bits);
        // 合并单 bit changes 到多比特
        mergeSubBitChanges(si, signals[si].width, bits, changes);
      }
    }
  }

  // ---- data section ----
  while (pos < lines.length) {
    const line = next().trim();
    if (!line) continue;
    if (line.startsWith('#')) { const t=parseInt(line.slice(1)); if (!isNaN(t)) currentTime=t; continue; }
    const bm=line.match(/^b([01xz]+)\s+(\S+)$/), sm=line.match(/^([01xz])(\S+)$/);
    const val=bm?bm[1]:sm?sm[1]:null, code=bm?bm[2]:sm?sm[2]:null;
    if (!val||!code) continue;
    const idx=codeToIdx.get(code);
    if (idx===undefined) continue;

    if (signals[idx].width===1) {
      const prev=changes[idx].length>0?changes[idx][changes[idx].length-1][1]:null;
      if (prev!==val) changes[idx].push([currentTime,val]);
    } else if (bm) {
      const prev=changes[idx].length>0?changes[idx][changes[idx].length-1][1]:null;
      if (prev!==val) changes[idx].push([currentTime,val]);
    }
  }

  // 时间范围
  let minT=Infinity, maxT=-Infinity;
  for (const ch of changes) { if (ch.length>0) { minT=Math.min(minT,ch[0][0]); maxT=Math.max(maxT,ch[ch.length-1][0]); } }
  if (!isFinite(minT)) minT=0; if (!isFinite(maxT)) maxT=0;

  return { timescale, timescaleStr, timeRange:[minT,maxT], signals, scopeTree, changes,
    signalCount:signals.length, parseTimeMs:Math.round(performance.now()-t0), textLength:text.length };
}

function mergeSubBitChanges(multiIdx, width, bits, changes) {
  const merged = new Map(); // tick → bits array
  for (const {bitPos, subIdx} of bits) {
    if (!changes[subIdx]) continue;
    for (const [t,v] of changes[subIdx]) {
      if (!merged.has(t)) merged.set(t, 'x'.repeat(width).split(''));
      const arr = merged.get(t);
      arr[width-1-bitPos] = v;
    }
  }
  const sorted = [...merged.keys()].sort((a,b)=>a-b);
  let prev = null;
  changes[multiIdx] = [];
  for (const t of sorted) {
    const val = merged.get(t).join('');
    if (val !== prev) { changes[multiIdx].push([t,val]); prev=val; }
  }
}

// ==================== 工具 ====================
function matchSignal(signals, pattern) {
  const p = pattern.toLowerCase().replace(/[.+^${}()|[\]\\]/g,'\\$&').replace(/\*/g,'.*').replace(/\?/g,'.');
  try { const re = new RegExp(p,'i'); return signals.filter(s=>re.test(s.path)); }
  catch { return signals.filter(s=>s.path.toLowerCase().includes(pattern.toLowerCase())); }
}

function matchOne(signals, pattern) {
  const hits = matchSignal(signals, pattern);
  if (hits.length===0) throw new Error(`信号 '${pattern}' 未找到`);
  if (hits.length>1) throw new Error(`信号 '${pattern}' 匹配 ${hits.length} 个，请指定更精确的路径`);
  return hits[0];
}

export function formatTime(ticks, timescale) {
  const s = ticks * timescale;
  if (s<1e-12) return (s*1e15).toFixed(0)+'fs';
  if (s<1e-9)  return (s*1e12).toFixed(1)+'ps';
  if (s<1e-6)  return (s*1e9).toFixed(2)+'ns';
  if (s<1e-3)  return (s*1e6).toFixed(2)+'us';
  if (s<1)     return (s*1e3).toFixed(2)+'ms';
  return s.toFixed(3)+'s';
}

export function getValueAt(vcd, signalIdx, tick) {
  const ch=vcd.changes[signalIdx]; if (!ch||ch.length===0) return 'x';
  let lo=0,hi=ch.length-1;
  while (lo<hi) { const mid=Math.ceil((lo+hi)/2); if (ch[mid][0]<=tick) lo=mid; else hi=mid-1; }
  return ch[lo][0]<=tick?ch[lo][1]:'x';
}

function parseTime(s, timescale) {
  if (!s) return null;
  const m=s.match(/^(\d+\.?\d*)\s*(fs|ps|ns|us|ms|s)?$/i);
  if (!m) return parseInt(s)||0;
  const v=parseFloat(m[1]), u=m[2]?UNITS[m[2].toLowerCase()]:timescale;
  return Math.round(v*u/timescale);
}

// ==================== 分析命令（返回 JSON） ====================

/** info —— 文件概览 */
export function cmdInfo(vcd) {
  const [tMin,tMax]=vcd.timeRange;
  const scopes=[];
  function walk(n,pref) { const p=pref?pref+'.'+n.name:n.name; scopes.push(p); n.children.forEach(c=>walk(c,p)); }
  walk(vcd.scopeTree,'');
  const types={}; vcd.signals.forEach(s=>{ types[s.type]=(types[s.type]||0)+1; });
  return {
    signal_count: vcd.signalCount,
    time_min_ticks: tMin, time_min_h: formatTime(tMin,vcd.timescale),
    time_max_ticks: tMax, time_max_h: formatTime(tMax,vcd.timescale),
    duration_h: formatTime(tMax-tMin, vcd.timescale),
    timescale: vcd.timescaleStr,
    scopes,
    var_types: types,
    parse_time_ms: vcd.parseTimeMs,
  };
}

/** list —— 信号列表 */
export function cmdList(vcd, filter='') {
  let sigs = vcd.signals;
  if (filter) { const pts=filter.split(',').map(s=>s.trim()).filter(Boolean); sigs=sigs.filter(s=>pts.some(p=>s.path.toLowerCase().includes(p.toLowerCase()))); }
  return { signals: sigs.slice(0,500).map(s=>({path:s.path,width:s.width,type:s.type})), total: sigs.length, truncated: sigs.length>500 };
}

/** dump —— 值变化输出 */
export function cmdDump(vcd, opts={}) {
  const tS=parseTime(opts.begin,vcd.timescale)??vcd.timeRange[0];
  const tE=parseTime(opts.end,vcd.timescale)??vcd.timeRange[1];
  const filter=opts.filter||'';
  let sigs=vcd.signals; if (filter) sigs=matchSignal(sigs,filter);
  const events=[];
  for (const s of sigs) {
    const idx=vcd.signals.indexOf(s), ch=vcd.changes[idx];
    if (!ch) continue;
    for (const [t,v] of ch) { if (t>=tS&&t<=tE) events.push({time_ticks:t,time_h:formatTime(t,vcd.timescale),path:s.path,value:v}); }
  }
  events.sort((a,b)=>a.time_ticks-b.time_ticks);
  const limit=opts.limit||500;
  return { events: events.slice(0,limit), total: events.length, truncated: events.length>limit };
}

/** summary —— 信号活动统计 */
export function cmdSummary(vcd, opts={}) {
  const tS=parseTime(opts.begin,vcd.timescale)??vcd.timeRange[0];
  const tE=parseTime(opts.end,vcd.timescale)??vcd.timeRange[1];
  const filter=opts.filter||'';
  let sigs=vcd.signals; if (filter) sigs=matchSignal(sigs,filter);
  const rows=[];
  for (const s of sigs) {
    const idx=vcd.signals.indexOf(s), ch=vcd.changes[idx];
    if (!ch) { rows.push({path:s.path,kind:'static',changes:0,init:null,last:null,unique:0}); continue; }
    const windowCh=ch.filter(([t])=>t>=tS&&t<=tE);
    const uniq=new Set(windowCh.map(([,v])=>v));
    let rise=0,fall=0;
    if (s.width===1) for (let i=1;i<windowCh.length;i++) { if (windowCh[i-1][1]==='0'&&windowCh[i][1]==='1') rise++; if (windowCh[i-1][1]==='1'&&windowCh[i][1]==='0') fall++; }
    rows.push({path:s.path,kind:windowCh.length>0?'active':'static',changes:windowCh.length,
      rise_count:rise||undefined,fall_count:fall||undefined,
      init:windowCh[0]?.[1]||null,last:windowCh[windowCh.length-1]?.[1]||null,unique:uniq.size});
  }
  return { rows, total: rows.length };
}

/** snapshot —— 时刻快照 */
export function cmdSnapshot(vcd, opts={}) {
  const at=parseTime(opts.at,vcd.timescale); if (at===null) throw new Error('需要 --at 参数');
  const filter=opts.filter||'';
  let sigs=vcd.signals; if (filter) sigs=matchSignal(sigs,filter);
  const result=sigs.map(s=>({path:s.path,value:getValueAt(vcd,vcd.signals.indexOf(s),at)}));
  return { signals:result, at_ticks:at, at_h:formatTime(at,vcd.timescale), known:result.filter(s=>s.value!=='x').length, undefined:result.filter(s=>s.value==='x').length };
}

/** compare —— 两时刻对比 */
export function cmdCompare(vcd, opts={}) {
  if (!opts.at) throw new Error('需要 --at T1,T2');
  const parts=opts.at.split(',').map(s=>s.trim());
  if (parts.length!==2) throw new Error('--at 格式: T1,T2');
  const t1=parseTime(parts[0],vcd.timescale), t2=parseTime(parts[1],vcd.timescale);
  if (t1===null||t2===null) throw new Error('无效时间');
  const filter=opts.filter||'';
  let sigs=vcd.signals; if (filter) sigs=matchSignal(sigs,filter);
  const diffs=[];
  for (const s of sigs) {
    const v1=getValueAt(vcd,vcd.signals.indexOf(s),t1), v2=getValueAt(vcd,vcd.signals.indexOf(s),t2);
    if (v1!==v2) diffs.push({path:s.path,at_t1:v1,at_t2:v2});
  }
  return { diffs, at_t1_h:formatTime(t1,vcd.timescale), at_t2_h:formatTime(t2,vcd.timescale), total: diffs.length };
}

/** search —— 条件搜索 */
export function cmdSearch(vcd, opts={}) {
  if (!opts.condition) throw new Error('需要 --condition');
  const tS=parseTime(opts.begin,vcd.timescale)??vcd.timeRange[0];
  const tE=parseTime(opts.end,vcd.timescale)??vcd.timeRange[1];
  // 解析条件: sig=val,sig=val
  const conds=opts.condition.split(',').map(c=>{
    const m=c.trim().match(/^(.+?)(!=|==|=)(.+)$/);
    if (!m) throw new Error(`无效条件: ${c}`);
    const sig=matchOne(vcd.signals,m[1].trim());
    return { idx:vcd.signals.indexOf(sig), op:m[2], value:m[3].trim() };
  });

  const showSigs=opts.show?opts.show.split(',').map(s=>matchOne(vcd.signals,s.trim())):[];
  const intervals=[];
  let inInterval=false, startT=0;

  // 扫描所有条件信号的变化点
  const allTicks=new Set();
  conds.forEach(c=>{ vcd.changes[c.idx]?.forEach(([t])=>allTicks.add(t)); });
  const sortedTicks=[...allTicks].sort((a,b)=>a-b).filter(t=>t>=tS&&t<=tE);

  for (const t of sortedTicks) {
    let allTrue=true;
    for (const c of conds) {
      const v=getValueAt(vcd,c.idx,t);
      if (c.op==='!=') { if (v===c.value||v==='x'||v==='z') allTrue=false; }
      else { if (v!==c.value) allTrue=false; }
    }
    if (allTrue && !inInterval) { inInterval=true; startT=t; }
    else if (!allTrue && inInterval) { inInterval=false; intervals.push({begin_ticks:startT,begin_h:formatTime(startT,vcd.timescale),end_ticks:t,end_h:formatTime(t,vcd.timescale)}); }
  }
  if (inInterval) intervals.push({begin_ticks:startT,begin_h:formatTime(startT,vcd.timescale),end_ticks:tE,end_h:formatTime(tE,vcd.timescale)});

  return { mode:'interval', intervals, condition:opts.condition, total:intervals.length };
}
