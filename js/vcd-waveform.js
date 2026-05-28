// ====================================================================
// vcd-waveform.js —— Canvas 波形图渲染引擎
// 信号列表 + 波形绘制 + 缩放/平移 + 光标测量
// ====================================================================

import { getValueAt, formatTime } from './vcd-parser.js';

const ROW_H = 22;           // 每行高度
const LABEL_W = 200;        // 信号名宽度
const RULER_H = 28;         // 时间标尺高度
const FONT = '10px "JetBrains Mono","Fira Code",monospace';
const COLORS = {
  bg: '#1a1a2e', grid: 'rgba(255,255,255,0.05)', ruler: '#252536',
  text: '#cdd6f4', textDim: '#9ca0b0', cursor: '#f9e2af',
  wave0: '#444466', wave1: '#89b4fa', waveX: '#f38ba8', waveZ: '#a6adc8',
  highlight: 'rgba(137,180,250,0.18)', searchHit: 'rgba(166,227,161,0.25)',
};

export class WaveformViewer {
  constructor(canvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.vcd = null;
    this.signals = [];         // 当前显示的 signal indices
    this.visibleSignals = [];  // 过滤后的信号
    this.filterText = '';

    // 视口
    this.scrollY = 0;
    this.panX = 0;            // 水平平移（ticks）
    this.zoomX = 1;           // 水平缩放比例
    this.maxTicks = 1;

    // 光标
    this.cursorTick = -1;     // -1 = 无光标
    this.markerATick = -1;
    this.markerBTick = -1;

    // 交互
    this.dragging = false;
    this.dragStartX = 0;
    this.dragStartPanX = 0;
    this.hoverRow = -1;
    this.searchResults = [];

    this._setupEvents();
  }

  // ---- 事件 ----
  _setupEvents() {
    this.canvas.addEventListener('mousedown', e => this._down(e));
    this.canvas.addEventListener('mousemove', e => this._move(e));
    this.canvas.addEventListener('mouseup', () => this.dragging = false);
    this.canvas.addEventListener('mouseleave', () => { this.dragging = false; this.hoverRow = -1; });
    this.canvas.addEventListener('wheel', e => this._wheel(e), { passive: false });
    this.canvas.addEventListener('click', e => this._click(e));
  }

  _down(e) {
    const mx = e.offsetX, my = e.offsetY;
    if (mx > LABEL_W) {
      this.dragging = true;
      this.dragStartX = mx;
      this.dragStartPanX = this.panX;
    }
  }

  _move(e) {
    const mx = e.offsetX, my = e.offsetY;
    if (this.dragging) {
      const dx = (mx - this.dragStartX) / this._pxPerTick();
      this.panX = Math.max(0, this.dragStartPanX - dx);
      this.render();
      return;
    }
    // 悬停行
    if (my > RULER_H && mx > LABEL_W) {
      this.hoverRow = Math.floor((my - RULER_H + this.scrollY) / ROW_H);
    } else {
      this.hoverRow = -1;
    }
    this.render();
  }

  _wheel(e) {
    e.preventDefault();
    const mx = e.offsetX;
    if (mx < LABEL_W) return; // 不在波形区
    const centerTick = this._screenToTick(mx);
    const delta = -e.deltaY * 0.001;
    const newZoom = Math.max(0.01, Math.min(100, this.zoomX * (1 + delta)));
    // 以鼠标位置为中心缩放
    this.panX = Math.max(0, centerTick - (mx - LABEL_W) / (newZoom * this._tickWidth()));
    this.zoomX = newZoom;
    this.render();
  }

  _click(e) {
    const mx = e.offsetX, my = e.offsetY;
    if (mx > LABEL_W && my > RULER_H) {
      this.cursorTick = Math.round(this._screenToTick(mx));
      this.render();
    }
  }

  // ---- 坐标 ----
  _pxPerTick() {
    return this.zoomX * this._tickWidth();
  }

  _tickWidth() {
    const waveW = this.canvas.clientWidth - LABEL_W;
    return this.maxTicks > 0 ? waveW / this.maxTicks : 1;
  }

  _screenToTick(sx) {
    return (sx - LABEL_W) / this._pxPerTick() + this.panX;
  }

  _tickToScreen(tick) {
    return LABEL_W + (tick - this.panX) * this._pxPerTick();
  }

  // ---- 数据 ----
  load(vcd, filterText = '') {
    this.vcd = vcd;
    this.filterText = filterText;
    this.maxTicks = vcd.timeRange[1] - vcd.timeRange[0];
    if (this.maxTicks <= 0) this.maxTicks = 1000;

    // 过滤信号
    if (filterText) {
      const patterns = filterText.split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
      this.visibleSignals = vcd.signals
        .map((s, i) => ({ idx: i, sig: s }))
        .filter(({ sig }) => patterns.some(p => sig.path.toLowerCase().includes(p)));
    } else {
      this.visibleSignals = vcd.signals.map((s, i) => ({ idx: i, sig: s }));
    }

    // 默认显示前 50 个信号
    if (this.visibleSignals.length > 50) {
      this.visibleSignals = this.visibleSignals.slice(0, 50);
    }

    this.scrollY = 0;
    this.panX = 0;
    this.zoomX = Math.max(0.1, Math.min(10, this.maxTicks / 500));
    this.cursorTick = -1;
    this.render();
  }

  setFilter(text) {
    this.filterText = text;
    if (this.vcd) this.load(this.vcd, text);
  }

  // ---- 渲染 ----
  render() {
    const ctx = this.ctx;
    const cw = this.canvas.clientWidth;
    const ch = this.canvas.clientHeight;
    const dpr = devicePixelRatio;

    if (this.canvas.width !== cw * dpr || this.canvas.height !== ch * dpr) {
      this.canvas.width = cw * dpr;
      this.canvas.height = ch * dpr;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, cw, ch);

    // 背景
    ctx.fillStyle = COLORS.bg;
    ctx.fillRect(0, 0, cw, ch);

    if (!this.vcd || this.visibleSignals.length === 0) {
      ctx.fillStyle = COLORS.textDim;
      ctx.font = '14px sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('📂 请导入 .vcd 文件', cw / 2, ch / 2);
      ctx.textAlign = 'start';
      return;
    }

    this._drawRuler(ctx, cw);
    this._drawSignals(ctx, cw, ch);

    // 光标线
    if (this.cursorTick >= 0) {
      const cx = this._tickToScreen(this.cursorTick);
      if (cx >= LABEL_W && cx <= cw) {
        ctx.strokeStyle = COLORS.cursor;
        ctx.lineWidth = 1;
        ctx.setLineDash([4, 4]);
        ctx.beginPath();
        ctx.moveTo(cx, RULER_H);
        ctx.lineTo(cx, ch);
        ctx.stroke();
        ctx.setLineDash([]);

        // 光标时间标签
        ctx.fillStyle = COLORS.cursor;
        ctx.font = '9px monospace';
        ctx.fillText(formatTime(this.cursorTick, this.vcd.timescale), cx + 4, RULER_H - 4);
      }
    }
  }

  _drawRuler(ctx, cw) {
    // 标尺背景
    ctx.fillStyle = COLORS.ruler;
    ctx.fillRect(0, 0, cw, RULER_H);

    // 分隔线
    ctx.strokeStyle = COLORS.grid;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, RULER_H);
    ctx.lineTo(cw, RULER_H);
    ctx.stroke();

    // 刻度
    const waveW = cw - LABEL_W;
    const visTicks = waveW / this._pxPerTick();
    // 选择合适的时间刻度间隔
    const tickStep = this._niceStep(visTicks / 6);

    ctx.fillStyle = COLORS.textDim;
    ctx.font = '9px monospace';
    ctx.textAlign = 'center';

    const startTick = Math.floor(this.panX / tickStep) * tickStep;
    for (let t = startTick; t <= this.panX + visTicks; t += tickStep) {
      const sx = this._tickToScreen(t);
      if (sx < LABEL_W || sx > cw) continue;

      // 小刻度线
      ctx.strokeStyle = COLORS.grid;
      ctx.beginPath();
      ctx.moveTo(sx, RULER_H - 8);
      ctx.lineTo(sx, RULER_H);
      ctx.stroke();

      ctx.fillText(formatTime(t, this.vcd.timescale), sx, 11);
    }
    ctx.textAlign = 'start';
  }

  _niceStep(approx) {
    const steps = [1, 2, 5, 10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
    for (const s of steps) { if (s >= approx) return s; }
    return 100000;
  }

  _drawSignals(ctx, cw, ch) {
    const waveW = cw - LABEL_W;
    const visTicks = waveW / this._pxPerTick();
    const tStart = this.panX;
    const tEnd = tStart + visTicks;

    // 左侧标签列背景
    ctx.fillStyle = COLORS.ruler;
    ctx.fillRect(0, RULER_H, LABEL_W, ch - RULER_H);
    ctx.strokeStyle = COLORS.grid;
    ctx.beginPath();
    ctx.moveTo(LABEL_W, RULER_H);
    ctx.lineTo(LABEL_W, ch);
    ctx.stroke();

    // 可见行范围
    const startRow = Math.max(0, Math.floor(this.scrollY / ROW_H));
    const endRow = Math.min(this.visibleSignals.length, Math.ceil((this.scrollY + ch - RULER_H) / ROW_H));

    for (let ri = startRow; ri < endRow; ri++) {
      const { idx, sig } = this.visibleSignals[ri];
      const y = RULER_H + ri * ROW_H - this.scrollY;

      // 行背景
      if (ri % 2 === 0) {
        ctx.fillStyle = COLORS.grid;
        ctx.fillRect(LABEL_W, y, waveW, ROW_H);
      }
      if (ri === this.hoverRow) {
        ctx.fillStyle = COLORS.highlight;
        ctx.fillRect(LABEL_W, y, waveW, ROW_H);
      }

      // 信号名
      ctx.fillStyle = COLORS.textDim;
      ctx.font = FONT;
      const shortName = sig.path.split('.').slice(-2).join('/') || sig.path;
      const textW = ctx.measureText(shortName).width;
      const displayName = textW > LABEL_W - 12 ? '…' + shortName.slice(-(Math.floor((LABEL_W - 24) / 6))) : shortName;
      ctx.fillText(displayName, 6, y + ROW_H / 2 + 4);

      // 波形
      this._drawWaveform(ctx, idx, y, waveW, tStart, tEnd);
    }
  }

  _drawWaveform(ctx, signalIdx, y, waveW, tStart, tEnd) {
    const ch = this.vcd.changes[signalIdx];
    if (!ch || ch.length === 0) return;

    const w = ROW_H - 4;
    const cy = y + ROW_H / 2;

    // 找到时间窗口内的变化
    // 先二分查找起始位置
    let lo = 0, hi = ch.length - 1, si = 0;
    while (lo <= hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (ch[mid][0] < tStart) { lo = mid + 1; si = mid; }
      else hi = mid - 1;
    }

    // 绘制前一个值延伸
    const sig = this.vcd.signals[signalIdx];
    const prevVal = si > 0 ? ch[si - 1][1] : (ch[0][0] <= tStart ? ch[0][1] : 'x');

    // 收集窗口内的变化点
    const points = [];
    if (si < ch.length) {
      const prev = si > 0 ? ch[si - 1] : null;
      if (prev && prev[0] < tStart) points.push(prev);
      for (let i = si; i < ch.length && ch[i][0] <= tEnd; i++) {
        points.push(ch[i]);
      }
    }
    if (points.length === 0 && ch.length > 0) {
      points.push(ch[ch.length - 1]);
    }

    // 单比特信号：画方波
    if (sig.width === 1) {
      let lastX = LABEL_W - 1;
      let lastVal = prevVal;

      for (const [t, v] of points) {
        const sx = Math.max(LABEL_W, this._tickToScreen(t));
        // 画上一段
        ctx.fillStyle = this._waveColor(lastVal);
        ctx.fillRect(lastX, y + 2, sx - lastX, w);

        lastX = sx;
        lastVal = v;
      }
      // 画到窗口末尾
      ctx.fillStyle = this._waveColor(lastVal);
      ctx.fillRect(lastX, y + 2, LABEL_W + waveW - lastX, w);
    } else {
      // 多比特信号：在变化点之间画颜色块 + 文字
      let lastX = LABEL_W - 1;
      let lastVal = prevVal;

      for (const [t, v] of points) {
        const sx = Math.max(LABEL_W, this._tickToScreen(t));
        ctx.fillStyle = this._busColor(lastVal);
        ctx.fillRect(lastX, y + 2, sx - lastX, w);

        // 值标签
        if (sx - lastX > 30) {
          ctx.fillStyle = COLORS.text;
          ctx.font = '8px monospace';
          ctx.fillText(this._shortVal(lastVal), lastX + 3, y + ROW_H - 4);
        }

        lastX = sx;
        lastVal = v;
      }
      ctx.fillStyle = this._busColor(lastVal);
      ctx.fillRect(lastX, y + 2, LABEL_W + waveW - lastX, w);
      if (waveW - (lastX - LABEL_W) > 20) {
        ctx.fillStyle = COLORS.text;
        ctx.font = '8px monospace';
        ctx.fillText(this._shortVal(lastVal), lastX + 3, y + ROW_H - 4);
      }
    }
  }

  _waveColor(val) {
    if (val === '0') return COLORS.wave0;
    if (val === '1') return COLORS.wave1;
    if (val === 'x' || val === 'X') return COLORS.waveX;
    return COLORS.waveZ;
  }

  _busColor(val) {
    if (/^[01]+$/.test(val)) return 'rgba(137,180,250,0.15)';
    if (/[xX]/.test(val)) return 'rgba(243,139,168,0.15)';
    return 'rgba(166,173,200,0.1)';
  }

  _shortVal(val) {
    if (!val || val.length <= 8) return val;
    // 尝试转十六进制
    if (/^[01]+$/.test(val)) return '0x' + parseInt(val, 2).toString(16).toUpperCase();
    return val.slice(0, 8) + '…';
  }

  // ---- 公开方法 ----
  zoomIn()  { this.zoomX = Math.min(100, this.zoomX * 1.5); this.render(); }
  zoomOut() { this.zoomX = Math.max(0.01, this.zoomX / 1.5); this.render(); }
  fitAll()  { this.zoomX = Math.max(0.05, this.maxTicks / 500); this.panX = 0; this.render(); }

  scrollBy(dy) {
    const maxScroll = Math.max(0, this.visibleSignals.length * ROW_H - (this.canvas.clientHeight - RULER_H));
    this.scrollY = Math.max(0, Math.min(maxScroll, this.scrollY + dy));
    this.render();
  }

  /** 搜索并高亮 */
  search(signalName, value) {
    this.searchResults = [];
    if (!this.vcd) return;
    const sig = this.vcd.signals.find(s => s.path.includes(signalName));
    if (!sig) return;
    const idx = this.vcd.signals.indexOf(sig);
    const ch = this.vcd.changes[idx];
    if (!ch) return;
    for (const [t, v] of ch) {
      if (v === value) this.searchResults.push(t);
    }
    // 自动滚动到第一个结果
    if (this.searchResults.length > 0) {
      this.panX = Math.max(0, this.searchResults[0] - this.maxTicks / this.zoomX / 4);
      this.render();
    }
  }

  /** 获取光标位置各信号值（供 info 面板用） */
  getCursorSnapshot() {
    if (this.cursorTick < 0 || !this.vcd) return [];
    return this.visibleSignals.map(({ idx, sig }) => ({
      path: sig.path,
      value: getValueAt(this.vcd, idx, this.cursorTick),
      width: sig.width,
    }));
  }
}
