// ====================================================================
// schematic.js —— 网格点阵交互式原理图引擎 v2
// 核心改进：障碍物避让、总线分支、端口拖拽、模块缩放、交叉点圆点
// ====================================================================

// ==================== 常量 ====================
const CELL = 24;
const PORT_R = 5;
const HEADER_H = 24;
const MIN_GW = 4, MIN_GH = 3;

const CLR = {
  bg:'#1a1a2e', gridDot:'rgba(255,255,255,0.10)',
  moduleBg:'#313148', moduleBgH:'#3a3a58', moduleHdr:'#454568', moduleBdr:'#585878',
  wire:'#a6adc8', wireHover:'#ffffff', wireSel:'#89b4fa',
  clock:'#89dceb', reset:'#f38ba8', control:'#fab387',
  portIn:'#a6e3a1', portOut:'#89b4fa', portUnk:'#f9e2af',
  text:'#cdd6f4', textDim:'#9ca0b0', shadow:'rgba(0,0,0,0.35)',
  junction:'#f9e2af', handle:'#89b4fa',
};

// ==================== 工具 ====================
const snap  = v => Math.round(v / CELL) * CELL;
const clamp = (v,lo,hi) => Math.max(lo, Math.min(hi, v));
const dist  = (x1,y1,x2,y2) => Math.sqrt((x1-x2)**2+(y1-y2)**2);
const mid   = (a,b) => snap((a + b) / 2);

// ==================== Port ====================
class Port {
  constructor(name, dir, width) {
    this.name = name;
    this.direction = dir;
    this.width = width;
    this.side = (dir === 'input') ? 'left' : 'right';
    this.gridOff = 0;
  }
}

// ==================== ModuleNode ====================
let nid = 0;
class ModuleNode {
  constructor(modType, instName, ports, gx, gy, gw, gh) {
    this.id = 'n' + (++nid);
    this.modType = modType;
    this.instName = instName;
    this.ports = ports.map(p => new Port(p.name, p.direction, p.width));
    this.gx = gx; this.gy = gy;
    this.gw = Math.max(MIN_GW, gw); this.gh = Math.max(MIN_GH, gh);
    this.bgColor = CLR.moduleBg;
    this.hdrColor = CLR.moduleHdr;
    this.typeNameAlign = 'center';
    this.showInstName = (instName !== 'top');
    this.external = false;
    this.selected = false;
  }
  get x() { return this.gx * CELL; }
  get y() { return this.gy * CELL; }
  get w() { return this.gw * CELL; }
  get h() { return this.gh * CELL; }

  /** 端口在模块边上的像素坐标 */
  portPos(port) {
    const offPx = (port.gridOff + 0.5) * CELL;
    switch (port.side) {
      case 'left':   return [this.x,             this.y + HEADER_H + offPx];
      case 'right':  return [this.x + this.w,    this.y + HEADER_H + offPx];
      case 'top':    return [this.x + offPx,     this.y];
      case 'bottom': return [this.x + offPx,     this.y + this.h];
      default:       return [this.x+this.w/2,    this.y+this.h/2];
    }
  }

  /** 端口对应外部网格锚点（模块外侧 1 格） */
  portAnchor(port) {
    const [px, py] = this.portPos(port);
    const sx = snap(px), sy = snap(py);
    switch (port.side) {
      case 'left':   return [sx - CELL, sy];
      case 'right':  return [sx + CELL, sy];
      case 'top':    return [sx, sy - CELL];
      case 'bottom': return [sx, sy + CELL];
      default:       return [sx, sy];
    }
  }

  /** 模块占据的网格单元范围 */
  cellBounds(margin=0) {
    return {
      gx1: this.gx - margin, gy1: this.gy - margin,
      gx2: this.gx + this.gw + margin,
      gy2: this.gy + this.gh + margin
    };
  }

  /** 判断某个网格边是否在模块内部 */
  blocksEdge(gx, gy, dir) {
    const m = 0;
    if (dir === 'h') {
      return gy > this.gy && gy < this.gy + this.gh &&
             gx >= this.gx && gx < this.gx + this.gw;
    } else {
      return gx > this.gx && gx < this.gx + this.gw &&
             gy >= this.gy && gy < this.gy + this.gh;
    }
  }
}

// ==================== 连线路径 ====================
class WirePath {
  constructor(name, color) {
    this.wireName = name;
    this.color = color;
    this.segments = [];       // [{x1,y1,x2,y2}]
    this.junctions = [];      // [{x,y}] 分支汇接点
    this.endpoints = [];      // [{node, port}] 所有连接端点
    this.label = '';          // tooltip 文本
  }
}

// ==================== SchematicEngine ====================
export class SchematicEngine {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.nodes = [];
    this.wires = [];            // WirePath[]
    this.connections = [];

    this.panX = 0; this.panY = 0;
    this.zoom = 1;
    this.minZoom = 0.2; this.maxZoom = 2.5;

    // 交互
    this.dragMode = null;       // 'pan'|'module'|'resize'|'port'
    this.dragTarget = null;
    this.dragData = null;       // {node, handle: 'nw'|'ne'|'sw'|'se'|'n'|'s'|'e'|'w', port}
    this.dsx = 0; this.dsy = 0;
    this.dox = 0; this.doy = 0;
    this.hoverWire = null;
    this.lastMouse = [0, 0];
    this.tooltipEl = null;

    this._setupCanvas();
  }

  // ==================== Canvas ====================
  _setupCanvas() {
    const c = this.canvas;
    c.addEventListener('mousedown', e => this._down(e));
    c.addEventListener('mousemove', e => this._move(e));
    c.addEventListener('mouseup',   e => this._up(e));
    c.addEventListener('mouseleave',e => this._up(e));
    c.addEventListener('wheel',     e => this._wheel(e), {passive:false});
    c.addEventListener('dblclick',  e => this._dblClick(e));
    c.addEventListener('contextmenu', e => e.preventDefault());
    document.addEventListener('keydown', e => {
      if (e.key === 'Escape') {
        this.nodes.forEach(n => n.selected = false);
        this._hideSidebar();
        const hint = document.getElementById('schemEditHint');
        if (hint) hint.classList.remove('visible');
        this.render();
      }
    });
  }

  // ==================== 坐标 ====================
  _w2s(wx,wy) { return [(wx-this.panX)*this.zoom, (wy-this.panY)*this.zoom]; }
  _s2w(sx,sy) { return [sx/this.zoom+this.panX, sy/this.zoom+this.panY]; }

  // ==================== 数据加载 ====================
  loadData(root, flatNodes, connections) {
    this.connections = connections;
    this.nodes = flatNodes.map(fn => {
      const minH = Math.max(MIN_GH, Math.ceil((fn.ports.length * CELL + HEADER_H + 10) / CELL));
      const n = new ModuleNode(fn.modType, fn.instName, fn.ports,
        Math.round(fn.x/CELL), Math.round(fn.y/CELL),
        Math.max(MIN_GW, Math.round(fn.w/CELL)),
        Math.max(minH, Math.round(fn.h/CELL)));
      n.external = !!fn.external;
      return n;
    });
    this._autoLayout();
    this._routeAll();
    this._fitScreen();
    this.render();
  }

  // ==================== 自动布局 ====================
  _autoLayout() {
    const topNodes = this.nodes.filter(n => n.instName === 'top');
    const subNodes = this.nodes.filter(n => n.instName !== 'top');
    const cols = Math.max(3, Math.ceil(Math.sqrt(subNodes.length)));

    const startGX = 3;
    topNodes.forEach(n => { n.gx = startGX; n.gy = 2; n.gw = Math.max(n.gw, cols * 3); });

    const connCount = new Map();
    this.connections.forEach(c => {
      connCount.set(c.sourceInst, (connCount.get(c.sourceInst)||0)+c.targets.length);
      c.targets.forEach(t => connCount.set(t.instName, (connCount.get(t.instName)||0)+1));
    });
    subNodes.sort((a,b) => (connCount.get(b.instName)||0)-(connCount.get(a.instName)||0));

    const maxGW = Math.max(...subNodes.map(n=>n.gw), 6);
    const maxGH = Math.max(...subNodes.map(n=>n.gh), 3);
    const gapX = 3, gapY = 3;
    const topH = topNodes.length > 0 ? topNodes[0].gh + gapY : 0;

    subNodes.forEach((n, i) => {
      n.gx = startGX + (i % cols) * (maxGW + gapX);
      n.gy = 2 + topH + Math.floor(i / cols) * (maxGH + gapY);
    });

    // 初始端口分布
    this.nodes.forEach(n => {
      ['left','right','top','bottom'].forEach(side => {
        const sidePorts = n.ports.filter(p => p.side === side);
        const usable = (side==='left'||side==='right') ?
          Math.max(1, n.gh - Math.ceil(HEADER_H/CELL)) : n.gw;
        sidePorts.forEach((p,i) => { p.gridOff = Math.round((i+1)*usable/(sidePorts.length+1)); });
      });
    });
  }

  // ==================== 障碍物检测 ====================
  _allNodesExcept(a, b) {
    const skip = new Set([a, b].filter(Boolean).map(n => n.id));
    return this.nodes.filter(n => !skip.has(n.id));
  }

  /** 某格点是否在任何模块内部 */
  _insideAnyModule(gx, gy, skipNodes) {
    for (const n of this.nodes) {
      if (skipNodes && skipNodes.has(n.id)) continue;
      if (gx > n.gx && gx < n.gx + n.gw && gy > n.gy && gy < n.gy + n.gh) return n;
    }
    return null;
  }

  /** 网格边是否与任何模块相交 */
  _edgeHitsModule(gx1, gy1, gx2, gy2, skipNodes) {
    // 沿边走，检查每个格点是否在模块内
    if (gx1 === gx2) {
      // 垂直边
      const [sy, ey] = gy1 < gy2 ? [gy1, gy2] : [gy2, gy1];
      for (let gy = sy; gy <= ey; gy += 1) {
        if (this._insideAnyModule(gx1, gy, skipNodes)) return true;
      }
    } else {
      // 水平边
      const [sx, ex] = gx1 < gx2 ? [gx1, gx2] : [gx2, gx1];
      for (let gx = sx; gx <= ex; gx += 1) {
        if (this._insideAnyModule(gx, gy1, skipNodes)) return true;
      }
    }
    return false;
  }

  // ==================== 单线正交路由（避障） ====================
  _routeSegment(sx, sy, ex, ey, skipNodes) {
    // 返回网格点路径 [{gx,gy},...]，不包含起点
    const path = [];
    // 尝试 4 种 L 形路径
    const candidates = [
      [{gx:sx,gy:sy},{gx:ex,gy:sy},{gx:ex,gy:ey}],  // 先横后竖
      [{gx:sx,gy:sy},{gx:sx,gy:ey},{gx:ex,gy:ey}],  // 先竖后横
    ];

    let best = null, bestScore = Infinity;
    for (const cand of candidates) {
      let score = 0;
      for (let i = 1; i < cand.length; i++) {
        const a=cand[i-1], b=cand[i];
        if (this._edgeHitsModule(a.gx, a.gy, b.gx, b.gy, skipNodes)) {
          score += 100;
        }
        score += Math.abs(b.gx-a.gx) + Math.abs(b.gy-a.gy);
      }
      if (score < bestScore) { bestScore = score; best = cand; }
    }

    // 如果最短路径碰撞，尝试绕行
    if (bestScore >= 100) {
      best = this._detour(sx, sy, ex, ey, skipNodes);
    }

    return best ? best.slice(1) : [{gx:ex, gy:ey}];
  }

  _detour(sx, sy, ex, ey, skipNodes) {
    // 尝试在障碍物周围添加中间航点
    const blockers = new Set();
    // 先横后竖路径
    for (let gx = Math.min(sx,ex); gx <= Math.max(sx,ex); gx++) {
      const m = this._insideAnyModule(gx, sy, skipNodes);
      if (m) blockers.add(m);
    }
    for (let gy = Math.min(sy,ey); gy <= Math.max(sy,ey); gy++) {
      const m = this._insideAnyModule(ex, gy, skipNodes);
      if (m) blockers.add(m);
    }

    // 对每个阻挡模块，尝试从其上方或下方绕过
    let bestPath = [{gx:sx,gy:sy},{gx:ex,gy:sy},{gx:ex,gy:ey}];
    let bestLen = Infinity;

    for (const m of blockers) {
      // 尝试从上方绕
      const topY = m.gy - 1;
      const botY = m.gy + m.gh;
      for (const bypassY of [topY, botY]) {
        if (bypassY < 0) continue;
        const p1 = [{gx:sx,gy:sy},{gx:sx,gy:bypassY},{gx:ex,gy:bypassY},{gx:ex,gy:ey}];
        let len = 0, bad = false;
        for (let i=1;i<p1.length;i++) {
          if (this._edgeHitsModule(p1[i-1].gx,p1[i-1].gy,p1[i].gx,p1[i].gy,skipNodes)) {bad=true;break;}
          len += Math.abs(p1[i].gx-p1[i-1].gx)+Math.abs(p1[i].gy-p1[i-1].gy);
        }
        if (!bad && len < bestLen) { bestLen=len; bestPath=p1; }
      }
    }
    return bestPath;
  }

  // ==================== 总线拓扑（多目标信号） ====================
  _routeBus(wireName, color, endpoints) {
    // endpoints: [{node, port}]
    if (endpoints.length < 2) return [];

    const wires = [];
    const skipSet = new Set(endpoints.map(e => e.node.id));

    if (endpoints.length === 2) {
      // 点对点：直接正交路由
      const [a, b] = endpoints;
      const [ax, ay] = a.node.portAnchor(a.port);
      const [bx, by] = b.node.portAnchor(b.port);
      const sgx = snap(ax)/CELL, sgy = snap(ay)/CELL;
      const egx = snap(bx)/CELL, egy = snap(by)/CELL;

      const wp = new WirePath(wireName, color);
      wp.endpoints = endpoints;
      wp.label = this._makeLabel(wireName, endpoints);

      const gridPath = this._routeSegment(sgx, sgy, egx, egy, skipSet);
      // 转为像素线段
      let px = sgx*CELL, py = sgy*CELL;
      for (const pt of gridPath) {
        const nx = pt.gx*CELL, ny = pt.gy*CELL;
        wp.segments.push({x1:px, y1:py, x2:nx, y2:ny});
        px = nx; py = ny;
      }
      // 添加端口→锚点连接段
      wp.segments.unshift({x1:ax, y1:ay, x2:sgx*CELL, y2:sgy*CELL});
      wp.segments.push({x1:egx*CELL, y1:egy*CELL, x2:bx, y2:by});
      wires.push(wp);

    } else {
      // 多目标：星形拓扑——找几何中心作为汇接点
      const anchors = endpoints.map(e => {
        const [ax, ay] = e.node.portAnchor(e.port);
        return {gx: snap(ax)/CELL, gy: snap(ay)/CELL};
      });
      const cx = Math.round(anchors.reduce((s,a)=>s+a.gx,0) / anchors.length);
      const cy = Math.round(anchors.reduce((s,a)=>s+a.gy,0) / anchors.length);
      // 确保中心不在任何模块内
      let jx = cx, jy = cy;
      if (this._insideAnyModule(jx, jy, skipSet)) {
        // 偏移到模块外部
        for (let dy = 1; dy < 20; dy++) {
          if (!this._insideAnyModule(jx, jy+dy, skipSet)) { jy += dy; break; }
          if (!this._insideAnyModule(jx, jy-dy, skipSet)) { jy -= dy; break; }
        }
      }

      // 从每个端点路由到中心
      endpoints.forEach(e => {
        const [ax, ay] = e.node.portAnchor(e.port);
        const sgx = snap(ax)/CELL, sgy = snap(ay)/CELL;

        const wp = new WirePath(wireName, color);
        wp.endpoints = [e];
        wp.label = this._makeLabel(wireName, [e]);

        const gridPath = this._routeSegment(sgx, sgy, jx, jy, skipSet);
        let px = sgx*CELL, py = sgy*CELL;
        for (const pt of gridPath) {
          const nx = pt.gx*CELL, ny = pt.gy*CELL;
          wp.segments.push({x1:px, y1:py, x2:nx, y2:ny});
          px = nx; py = ny;
        }
        wp.segments.unshift({x1:ax, y1:ay, x2:sgx*CELL, y2:sgy*CELL});
        wp.junctions.push({x: jx*CELL, y: jy*CELL});
        wires.push(wp);
      });
    }

    return wires;
  }

  _makeLabel(wireName, endpoints) {
    const parts = endpoints.map(e => `${e.node.instName}.${e.port.name}`);
    return `${wireName}\n${parts.join(' ↔ ')}`;
  }

  // ==================== 全部路由 ====================
  _routeAll() {
    this.wires = [];

    // 按 wire 名分组
    const groups = new Map(); // wireName → {endpoints, color}
    this.connections.forEach(conn => {
      const srcNode = this.nodes.find(n => n.instName === conn.sourceInst);
      if (!srcNode) return;
      const srcPort = srcNode.ports.find(p => p.name === conn.sourcePort);
      if (!srcPort) return;

      const wl = conn.wireName.toLowerCase();
      let color = CLR.wire;
      if (/clk|clock/.test(wl)) color = CLR.clock;
      else if (/rst|reset/.test(wl)) color = CLR.reset;
      else if (/stall|flush|en$|_en$|hold|pred|mispredict/.test(wl)) color = CLR.control;

      if (!groups.has(conn.wireName)) {
        groups.set(conn.wireName, { endpoints: [], color });
      }

      groups.get(conn.wireName).endpoints.push({ node: srcNode, port: srcPort });

      conn.targets.forEach(tgt => {
        const tgtNode = this.nodes.find(n => n.instName === tgt.instName);
        if (!tgtNode) return;
        const tgtPort = tgtNode.ports.find(p => p.name === tgt.portName);
        if (!tgtPort) return;
        groups.get(conn.wireName).endpoints.push({ node: tgtNode, port: tgtPort });
      });
    });

    // 对每个信号组跑路由
    for (const [name, grp] of groups) {
      // 去重（同一 node+port 可能出现多次）
      const seen = new Set();
      const unique = [];
      grp.endpoints.forEach(e => {
        const key = `${e.node.id}:${e.port.name}`;
        if (!seen.has(key)) { seen.add(key); unique.push(e); }
      });

      const ws = this._routeBus(name, grp.color, unique);
      this.wires.push(...ws);
    }
  }

  // ==================== 渲染 ====================
  render() {
    const ctx = this.ctx;
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    if (this.canvas.width !== cw*devicePixelRatio || this.canvas.height !== ch*devicePixelRatio) {
      this.canvas.width = cw*devicePixelRatio; this.canvas.height = ch*devicePixelRatio;
    }
    ctx.setTransform(devicePixelRatio,0,0,devicePixelRatio,0,0);
    ctx.clearRect(0,0,cw,ch);
    ctx.fillStyle = CLR.bg; ctx.fillRect(0,0,cw,ch);

    this._drawGrid();

    ctx.save();
    ctx.translate(-this.panX*this.zoom, -this.panY*this.zoom);
    ctx.scale(this.zoom, this.zoom);

    // 连线
    this.wires.forEach(w => this._drawWire(ctx, w));

    // 模块
    this.nodes.forEach(n => this._drawModule(ctx, n));

    ctx.restore();

    // tooltip
    if (this.hoverWire && this.tooltipEl) {
      this._positionTooltip();
    }
  }

  _drawGrid() {
    const ctx = this.ctx, cw=this.canvas.clientWidth, ch=this.canvas.clientHeight;
    const [ox,oy]=this._s2w(0,0);
    const sx=Math.floor(ox/CELL)*CELL, sy=Math.floor(oy/CELL)*CELL;
    ctx.fillStyle=CLR.gridDot;
    for (let wx=sx; wx<ox+cw/this.zoom; wx+=CELL)
      for (let wy=sy; wy<oy+ch/this.zoom; wy+=CELL) {
        const [px,py]=this._w2s(wx,wy);
        if (px>-10&&px<cw+10&&py>-10&&py<ch+10) {
          ctx.beginPath(); ctx.arc(px,py,1.2,0,Math.PI*2); ctx.fill();
        }
      }
  }

  _drawWire(ctx, w) {
    if (w.segments.length===0) return;
    const active = (w === this.hoverWire);
    ctx.save();
    ctx.strokeStyle = active ? CLR.wireHover : w.color;
    ctx.lineWidth = (active?3:2)/this.zoom;
    ctx.lineCap='round'; ctx.lineJoin='round';
    if (active) { ctx.shadowColor=w.color; ctx.shadowBlur=8/this.zoom; }

    w.segments.forEach(s => {
      ctx.beginPath(); ctx.moveTo(s.x1,s.y1); ctx.lineTo(s.x2,s.y2); ctx.stroke();
    });

    // 箭头（末段）
    if (w.segments.length>0) {
      const l=w.segments[w.segments.length-1];
      this._arrow(ctx,l.x1,l.y1,l.x2,l.y2,w.color);
    }

    // 汇接点
    w.junctions.forEach(j => {
      ctx.fillStyle = CLR.junction;
      ctx.beginPath(); ctx.arc(j.x, j.y, 5, 0, Math.PI*2); ctx.fill();
      ctx.strokeStyle = w.color;
      ctx.lineWidth = 1.5/this.zoom;
      ctx.beginPath(); ctx.arc(j.x, j.y, 5, 0, Math.PI*2); ctx.stroke();
    });

    ctx.restore();
  }

  _arrow(ctx,x1,y1,x2,y2,color) {
    const a=Math.atan2(y2-y1,x2-x1), len=7/this.zoom;
    ctx.fillStyle=color;
    ctx.beginPath(); ctx.moveTo(x2,y2);
    ctx.lineTo(x2-len*Math.cos(a-0.45),y2-len*Math.sin(a-0.45));
    ctx.lineTo(x2-len*Math.cos(a+0.45),y2-len*Math.sin(a+0.45));
    ctx.closePath(); ctx.fill();
  }

  _drawModule(ctx, n) {
    const x=n.x, y=n.y, w=n.w, h=n.h, sel=n.selected;
    ctx.fillStyle=CLR.shadow; this._rrect(ctx,x+3,y+3,w,h,5); ctx.fill();
    ctx.fillStyle=sel?CLR.moduleBgH:n.bgColor;
    ctx.strokeStyle=sel?CLR.wireSel:CLR.moduleBdr;
    ctx.lineWidth=sel?2.5:1.5;
    this._rrect(ctx,x,y,w,h,5); ctx.fill(); ctx.stroke();

    // 头部
    ctx.fillStyle=n.hdrColor;
    ctx.beginPath(); ctx.moveTo(x+5,y); ctx.lineTo(x+w-5,y);
    ctx.quadraticCurveTo(x+w,y,x+w,y+5); ctx.lineTo(x+w,y+HEADER_H);
    ctx.lineTo(x,y+HEADER_H); ctx.lineTo(x,y+5); ctx.quadraticCurveTo(x,y,x+5,y);
    ctx.fill();

    // 类型名
    ctx.fillStyle=CLR.text; ctx.font='bold 10px "Segoe UI",system-ui,sans-serif';
    const tw=ctx.measureText(n.modType).width;
    let tx=x+8;
    if (n.typeNameAlign==='center') tx=x+w/2-tw/2;
    else if (n.typeNameAlign==='right') tx=x+w-tw-8;
    ctx.fillText(n.modType,tx,y+17);

    if (n.showInstName) {
      ctx.fillStyle=CLR.textDim; ctx.font='8px "Segoe UI",system-ui,sans-serif';
      const iw=ctx.measureText(n.instName).width;
      ctx.fillText(n.instName,x+w-iw-8,y+17);
    }
    if (n.external) {
      ctx.fillStyle=CLR.control; ctx.font='italic 8px sans-serif';
      ctx.fillText('(ext)',x+tw+16,y+17);
    }

    // 端口
    n.ports.forEach(p => {
      const [px,py]=n.portPos(p);
      ctx.fillStyle=CLR.textDim; ctx.font='8px "JetBrains Mono",monospace';
      const pnw=ctx.measureText(p.name).width;
      let lx=p.side==='left'?px+10:p.side==='right'?px-6-pnw:px-pnw/2;
      let ly=p.side==='top'?py-4:p.side==='bottom'?py+12:py+3;
      ctx.fillText(p.name,lx,ly);

      const pc=p.direction==='input'?CLR.portIn:p.direction==='output'?CLR.portOut:CLR.portUnk;
      ctx.fillStyle=pc;
      ctx.beginPath(); ctx.arc(px,py,PORT_R+(sel?2:0),0,Math.PI*2); ctx.fill();
      if (sel) {
        ctx.strokeStyle=CLR.wireSel; ctx.lineWidth=1.5;
        ctx.beginPath(); ctx.arc(px,py,PORT_R+4,0,Math.PI*2); ctx.stroke();
      }
    });

    // 选中时绘制缩放手柄
    if (sel) {
      ctx.fillStyle=CLR.handle;
      const hs=6;
      [[x,y],[x+w,y],[x,y+h],[x+w,y+h],  // 四角
       [x+w/2,y],[x+w/2,y+h],[x,y+h/2],[x+w,y+h/2]].forEach(([hx,hy]) => {
        ctx.fillRect(hx-hs/2,hy-hs/2,hs,hs);
      });
    }
  }

  _rrect(ctx,x,y,w,h,r) {
    ctx.beginPath(); ctx.moveTo(x+r,y); ctx.lineTo(x+w-r,y);
    ctx.quadraticCurveTo(x+w,y,x+w,y+r); ctx.lineTo(x+w,y+h-r);
    ctx.quadraticCurveTo(x+w,y+h,x+w-r,y+h); ctx.lineTo(x+r,y+h);
    ctx.quadraticCurveTo(x,y+h,x,y+h-r); ctx.lineTo(x,y+r);
    ctx.quadraticCurveTo(x,y,x+r,y); ctx.closePath();
  }

  // ==================== Hit 测试 ====================
  _hitTest(sx, sy) {
    const [wx,wy]=this._s2w(sx,sy);

    // 缩放手柄（仅选中模块）
    for (const n of this.nodes) {
      if (!n.selected) continue;
      const hs=6, x=n.x, y=n.y, w=n.w, h=n.h;
      const handles = [
        {type:'resize',node:n,handle:'nw',hx:x,hy:y},
        {type:'resize',node:n,handle:'ne',hx:x+w,hy:y},
        {type:'resize',node:n,handle:'sw',hx:x,hy:y+h},
        {type:'resize',node:n,handle:'se',hx:x+w,hy:y+h},
        {type:'resize',node:n,handle:'n',hx:x+w/2,hy:y},
        {type:'resize',node:n,handle:'s',hx:x+w/2,hy:y+h},
        {type:'resize',node:n,handle:'w',hx:x,hy:y+h/2},
        {type:'resize',node:n,handle:'e',hx:x+w,hy:y+h/2},
      ];
      for (const h of handles) {
        if (Math.abs(wx-h.hx)<hs&&Math.abs(wy-h.hy)<hs) return h;
      }
    }

    // 端口（选中模块的端口可拖拽）
    for (const n of this.nodes) {
      if (!n.selected) continue;
      for (const p of n.ports) {
        const [px,py]=n.portPos(p);
        if (dist(wx,wy,px,py)<PORT_R+6) return {type:'port',node:n,port:p};
      }
    }

    // 模块内部
    for (const n of this.nodes) {
      if (wx>=n.x&&wx<=n.x+n.w&&wy>=n.y&&wy<=n.y+n.h) return {type:'module',node:n};
    }

    // 连线
    for (const w of this.wires) {
      for (const s of w.segments) {
        if (this._onSeg(wx,wy,s.x1,s.y1,s.x2,s.y2,7)) return {type:'wire',wire:w};
      }
    }
    return null;
  }

  _onSeg(px,py,x1,y1,x2,y2,th) {
    const d=dist(x1,y1,x2,y2); if (d<1) return dist(px,py,x1,y1)<th;
    const t=clamp(((px-x1)*(x2-x1)+(py-y1)*(y2-y1))/(d*d),0,1);
    return dist(px,py,x1+t*(x2-x1),y1+t*(y2-y1))<th;
  }

  // ==================== 鼠标事件 ====================
  _down(e) {
    const rect=this.canvas.getBoundingClientRect();
    const sx=e.clientX-rect.left, sy=e.clientY-rect.top;

    if (e.button===1||(e.button===0&&e.ctrlKey)) {
      this.dragMode='pan'; this.dsx=sx; this.dsy=sy; this.dox=this.panX; this.doy=this.panY;
      this.canvas.style.cursor='grabbing'; return;
    }

    const hit=this._hitTest(sx,sy);
    if (hit?.type==='resize') {
      this.dragMode='resize'; this.dragTarget=hit.node; this.dragData=hit;
      this.dsx=sx; this.dsy=sy; this.dox=hit.node.gx; this.doy=hit.node.gy;
      this._origGW=hit.node.gw; this._origGH=hit.node.gh;
      return;
    }
    if (hit?.type==='port' && hit.node.selected) {
      this.dragMode='port'; this.dragTarget=hit.node; this.dragData=hit;
      this.dsx=sx; this.dsy=sy;
      return;
    }
    if (hit?.type==='module') {
      // 取消其他模块选中
      this.nodes.forEach(n => { if (n!==hit.node) n.selected=false; });
      this.dragMode='module'; this.dragTarget=hit.node;
      this.dsx=sx; this.dsy=sy; this.dox=hit.node.gx; this.doy=hit.node.gy;
      this.canvas.style.cursor='move';
      this._hideSidebar();
      this.render();
      return;
    }
    // 点击空白
    this.nodes.forEach(n => n.selected=false);
    this._hideSidebar();
    const hint = document.getElementById('schemEditHint');
    if (hint) hint.classList.remove('visible');
    this.render();
  }

  _move(e) {
    const rect=this.canvas.getBoundingClientRect();
    const sx=e.clientX-rect.left, sy=e.clientY-rect.top;
    this.lastMouse=this._s2w(sx,sy);

    if (this.dragMode==='pan') {
      this.panX=this.dox-(sx-this.dsx)/this.zoom; this.panY=this.doy-(sy-this.dsy)/this.zoom;
      this.render(); return;
    }
    if (this.dragMode==='module'&&this.dragTarget) {
      this.dragTarget.gx=Math.round(this.dox+(sx-this.dsx)/(CELL*this.zoom));
      this.dragTarget.gy=Math.round(this.doy+(sy-this.dsy)/(CELL*this.zoom));
      this._routeAll(); this.render(); return;
    }
    if (this.dragMode==='resize'&&this.dragTarget) {
      this._handleResize(sx, sy); return;
    }
    if (this.dragMode==='port'&&this.dragTarget) {
      this._handlePortDrag(sx, sy); return;
    }

    const hit=this._hitTest(sx,sy);
    const prevHW=this.hoverWire;
    this.hoverWire=hit?.type==='wire'?hit.wire:null;
    this.canvas.style.cursor=hit?.type==='module'?'move':hit?.type==='wire'?'pointer':
      (hit?.type==='resize'||hit?.type==='port')?'crosshair':'default';

    if (this.hoverWire!==prevHW) {
      if (!this.hoverWire&&this.tooltipEl) this.tooltipEl.style.display='none';
      this.render();
    }
  }

  _handleResize(sx, sy) {
    const n=this.dragTarget, h=this.dragData.handle;
    const [wx,wy]=this._s2w(sx,sy);
    const dgx=Math.round((wx-this.dsx/this.zoom-this.panX)/CELL)-this.dox;
    const dgy=Math.round((wy-this.dsy/this.zoom-this.panY)/CELL)-this.doy;

    // 简化：根据手柄方向调整
    const gxSnap=Math.round(wx/CELL), gySnap=Math.round(wy/CELL);

    if (h.handle==='e')  n.gw=Math.max(MIN_GW, gxSnap-n.gx);
    if (h.handle==='w')  { const d=n.gx+n.gw-gxSnap; if (d>=MIN_GW) { n.gx=gxSnap; n.gw=d; } }
    if (h.handle==='s')  n.gh=Math.max(MIN_GH, gySnap-n.gy);
    if (h.handle==='n')  { const d=n.gy+n.gh-gySnap; if (d>=MIN_GH) { n.gy=gySnap; n.gh=d; } }
    if (h.handle==='se') { n.gw=Math.max(MIN_GW,gxSnap-n.gx); n.gh=Math.max(MIN_GH,gySnap-n.gy); }
    if (h.handle==='nw') {
      const dw=n.gx+n.gw-gxSnap, dh=n.gy+n.gh-gySnap;
      if (dw>=MIN_GW) { n.gx=gxSnap; n.gw=dw; }
      if (dh>=MIN_GH) { n.gy=gySnap; n.gh=dh; }
    }
    if (h.handle==='ne') {
      const dh=n.gy+n.gh-gySnap; n.gw=Math.max(MIN_GW,gxSnap-n.gx);
      if (dh>=MIN_GH) { n.gy=gySnap; n.gh=dh; }
    }
    if (h.handle==='sw') {
      const dw=n.gx+n.gw-gxSnap; n.gh=Math.max(MIN_GH,gySnap-n.gy);
      if (dw>=MIN_GW) { n.gx=gxSnap; n.gw=dw; }
    }

    this._routeAll(); this.render();
  }

  _handlePortDrag(sx, sy) {
    const n=this.dragTarget, p=this.dragData.port;
    const [wx,wy]=this._s2w(sx,sy);

    // 确定最近的边
    const distL=Math.abs(wx-n.x), distR=Math.abs(wx-n.x-n.w);
    const distT=Math.abs(wy-n.y), distB=Math.abs(wy-n.y-n.h);
    const minD=Math.min(distL,distR,distT,distB);

    if (minD===distL) p.side='left';
    else if (minD===distR) p.side='right';
    else if (minD===distT) p.side='top';
    else p.side='bottom';

    // 计算沿边的偏移
    if (p.side==='left'||p.side==='right') {
      const relY=wy-n.y-HEADER_H;
      p.gridOff=Math.max(0, Math.round(relY/CELL));
    } else {
      const relX=wx-n.x;
      p.gridOff=Math.max(0, Math.round(relX/CELL));
    }

    this._routeAll(); this.render();
  }

  _up(e) {
    if (this.dragMode&&this.dragTarget) { this._routeAll(); this.render(); }
    this.dragMode=null; this.dragTarget=null; this.dragData=null;
    this.canvas.style.cursor='default';
    if (e.type==='mouseleave') {
      this.hoverWire=null;
      if (this.tooltipEl) this.tooltipEl.style.display='none';
      this.render();
    }
  }

  _wheel(e) {
    e.preventDefault();
    const rect=this.canvas.getBoundingClientRect();
    const mx=e.clientX-rect.left, my=e.clientY-rect.top;
    const [wx,wy]=this._s2w(mx,my);
    this.zoom=clamp(this.zoom*(1-e.deltaY*0.001),this.minZoom,this.maxZoom);
    this.panX=wx-mx/this.zoom; this.panY=wy-my/this.zoom;
    this.render();
  }

  _dblClick(e) {
    const rect=this.canvas.getBoundingClientRect();
    const hit=this._hitTest(e.clientX-rect.left, e.clientY-rect.top);
    if (hit?.type==='module') {
      hit.node.selected = true;
      this._showSidebar(hit.node);
      const hint = document.getElementById('schemEditHint');
      if (hint) hint.classList.add('visible');
      this.render();
    } else if (hit?.type==='port' || hit?.type==='resize') {
      // 已选中，不做额外操作
    } else {
      this.nodes.forEach(n => n.selected=false);
      this._hideSidebar();
      const hint = document.getElementById('schemEditHint');
      if (hint) hint.classList.remove('visible');
      this.render();
    }
  }

  // ==================== Tooltip ====================
  _positionTooltip() {
    if (!this.hoverWire||!this.tooltipEl) return;
    const [mx,my]=this.lastMouse;
    const [csx,csy]=this._w2s(mx+12/this.zoom,my+12/this.zoom);
    const r=this.canvas.getBoundingClientRect();
    this.tooltipEl.style.left=(r.left+csx+window.scrollX)+'px';
    this.tooltipEl.style.top=(r.top+csy+window.scrollY)+'px';
    this.tooltipEl.style.display='block';
    this.tooltipEl.textContent=this.hoverWire.label||this.hoverWire.wireName;
  }

  setTooltip(el) { this.tooltipEl=el; }

  // ==================== 侧边栏 ====================
  _showSidebar(node) {
    const sb=document.getElementById('schemSidebar');
    if (!sb) return;
    sb.style.display='flex';
    const $=s=>sb.querySelector(s);
    $('.sb-title').textContent=`编辑: ${node.modType}`;
    $('#sbModType').value=node.modType;
    $('#sbInstName').value=node.instName;
    $('#sbGridW').value=node.gw;
    $('#sbGridH').value=node.gh;
    $('#sbBgColor').value=node.bgColor;
    $('#sbHdrColor').value=node.hdrColor;
    $('#sbTypeAlign').value=node.typeNameAlign;
    const pl=$('#sbPortList');
    pl.innerHTML=node.ports.map((p,i)=>`
      <div class="sb-port-row" data-idx="${i}">
        <input class="sb-port-name" value="${p.name}" style="width:80px;">
        <select class="sb-port-dir">
          <option value="input" ${p.direction==='input'?'selected':''}>in</option>
          <option value="output" ${p.direction==='output'?'selected':''}>out</option>
          <option value="inout" ${p.direction==='inout'?'selected':''}>io</option>
        </select>
        <select class="sb-port-side">
          <option value="left" ${p.side==='left'?'selected':''}>左</option>
          <option value="right" ${p.side==='right'?'selected':''}>右</option>
          <option value="top" ${p.side==='top'?'selected':''}>上</option>
          <option value="bottom" ${p.side==='bottom'?'selected':''}>下</option>
        </select>
        <input class="sb-port-off" type="number" value="${p.gridOff}" style="width:50px;" min="0">格
      </div>`).join('');
    this._sbNode=node;
  }

  _hideSidebar() {
    const sb=document.getElementById('schemSidebar');
    if (sb) sb.style.display='none';
    this._sbNode=null;
  }

  applySidebar() {
    const node=this._sbNode;
    if (!node) return null;
    const sb=document.getElementById('schemSidebar');
    if (!sb) return null;
    const $=s=>sb.querySelector(s);
    node.modType=$('#sbModType').value||node.modType;
    node.instName=$('#sbInstName').value||node.instName;
    node.gw=Math.max(MIN_GW,parseInt($('#sbGridW').value)||node.gw);
    node.gh=Math.max(MIN_GH,parseInt($('#sbGridH').value)||node.gh);
    node.bgColor=$('#sbBgColor').value||node.bgColor;
    node.hdrColor=$('#sbHdrColor').value||node.hdrColor;
    node.typeNameAlign=$('#sbTypeAlign').value;
    sb.querySelectorAll('.sb-port-row').forEach(row=>{
      const idx=parseInt(row.dataset.idx);
      if (idx>=0&&idx<node.ports.length) {
        const p=node.ports[idx];
        p.name=row.querySelector('.sb-port-name').value||p.name;
        p.direction=row.querySelector('.sb-port-dir').value;
        p.side=row.querySelector('.sb-port-side').value;
        p.gridOff=parseInt(row.querySelector('.sb-port-off').value)||p.gridOff;
      }
    });
    this._routeAll(); this.render();
    return node;
  }

  // ==================== 公开 API ====================
  _fitScreen() {
    if (!this.nodes.length) return;
    let mx=-Infinity,my=-Infinity;
    this.nodes.forEach(n=>{mx=Math.max(mx,n.x+n.w);my=Math.max(my,n.y+n.h);});
    const cw=this.canvas.clientWidth,ch=this.canvas.clientHeight,m=60;
    this.zoom=clamp(Math.min((cw-m*2)/(mx+200),(ch-m*2)/(my+200)),this.minZoom,1.5);
    this.panX=-40; this.panY=-20;
  }

  zoomIn(){this.zoom=clamp(this.zoom*1.2,this.minZoom,this.maxZoom);this.render();}
  zoomOut(){this.zoom=clamp(this.zoom/1.2,this.minZoom,this.maxZoom);this.render();}
  fitToScreen(){this._fitScreen();this.render();}
  redoLayout(){this._autoLayout();this._routeAll();this._fitScreen();this.render();}

  getStats(){return{moduleCount:this.nodes.length,connCount:this.wires.length,zoomPct:Math.round(this.zoom*100)};}

  exportPNG(){
    const c=document.createElement('canvas');
    const cw=Math.max(1200,this.nodes.length?Math.max(...this.nodes.map(n=>n.x+n.w))+200:1200);
    const ch=Math.max(800,this.nodes.length?Math.max(...this.nodes.map(n=>n.y+n.h))+200:800);
    c.width=cw*2;c.height=ch*2;
    const octx=this.ctx,oc=this.canvas;
    this.canvas={clientWidth:cw,clientHeight:ch,width:c.width,height:c.height};
    this.ctx=c.getContext('2d');this.ctx.scale(2,2);
    const oz=this.zoom,opx=this.panX,opy=this.panY;
    this.zoom=1;this.panX=-20;this.panY=-20;this.render();
    this.zoom=oz;this.panX=opx;this.panY=opy;
    this.canvas=oc;this.ctx=octx;
    const a=document.createElement('a');a.download='schematic.png';a.href=c.toDataURL('image/png');a.click();
  }
}
