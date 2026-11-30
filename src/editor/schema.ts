import {tableCellAttributes,cellInlineStyle} from './tableStyles';
import { Schema, type DOMOutputSpec, type Mark, type NodeSpec } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';
import { equationElement } from './latex';
import { clampDepth, isPenKey } from './model';

function hexToRgba(hex: string, a: number): string {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex);
  if (!m) return hex;
  const n = parseInt(m[1], 16);
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
}

function penAttrs(c: string): Record<string, string> {
  return isPenKey(c) ? { class: `pen pen-${c}`, 'data-pen': c } : { class: 'pen', style: `color:${c}`, 'data-pen': c };
}

function hlAttrs(c: string): Record<string, string> {
  if (c === 'none') return { class: 'hl-none', 'data-hl': c };
  return isPenKey(c) ? { class: `hl hl-${c} v1`, 'data-hl': c } : { class: 'hl', style: `--hc:${hexToRgba(c, 0.2)}`, 'data-hl': c };
}

// 밑줄 · 동그라미 색: 펜 색 이름(r b k …)이거나 #RRGGBB
function colorAttr(c: string | null): string {
  if (!c) return '';
  return isPenKey(c) ? `var(--pen-${c})` : c;
}

export const FONT_STACK: Record<string, string> = {
  pretendard: '"Pretendard Variable", Pretendard, -apple-system, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif',
  myeongjo: '"Nanum Myeongjo", "AppleMyungjo", "Batang", serif',
  dodum: '"Gowun Dodum", "Pretendard Variable", sans-serif',
  pen: '"Nanum Pen Script", "Pretendard Variable", cursive',
};

// 올린 글꼴은 id가 'u-…'이고 브라우저에는 'ayunpad-<id>' 이름으로 등록된다(store/fontFiles.ts).
export function fontStack(id: string): string {
  return FONT_STACK[id] ?? `"ayunpad-${id}", ${FONT_STACK.pretendard}`;
}

const blockAttrs = { id: { default: null }, depth: { default: 1 } };
const depthOf = (e: HTMLElement) => clampDepth(Number(e.dataset.depth) || 1);

// 위젯(수직선 · 연표 · 그래프)은 설정을 JSON 글 하나(data)로 갖는다. 화면은 노드 뷰(widgets.ts)가 그린다.
function widget(name: string): NodeSpec {
  return {
    group: 'block',
    atom: true,
    selectable: true,
    draggable: false,
    attrs: { ...blockAttrs, data: { default: '{}' }, scale: { default: 1 } }, // scale: 크기(글자도 같이) 0.35~1
    parseDOM: [{ tag: `div[data-${name}]`, getAttrs: (el) => ({ depth: depthOf(el as HTMLElement), data: (el as HTMLElement).getAttribute(`data-${name}`) || '{}' }) }],
    toDOM: (n): DOMOutputSpec => ['div', { class: `wg ${name}`, [`data-${name}`]: n.attrs.data, 'data-depth': String(n.attrs.depth) }],
  };
}

const tables = tableNodes({ tableGroup: 'block', cellContent: 'line+', cellAttributes: tableCellAttributes });
tables.table = {
  ...tables.table,
  attrs: { ...blockAttrs, scale: { default: 1 }, x:{default:0}, y:{default:0} }, // scale: 표 크기(칸 글자도 같이) 0.35~1
  parseDOM: [{ tag: 'table', getAttrs: (el) => ({ depth: depthOf(el as HTMLElement),x:Number((el as HTMLElement).dataset.x)||0,y:Number((el as HTMLElement).dataset.y)||0 }) }],
  toDOM: (n): DOMOutputSpec => ['table', { class: 'tbl', 'data-depth': String(n.attrs.depth),'data-x':String(n.attrs.x??0),'data-y':String(n.attrs.y??0),style:`position:relative;left:${n.attrs.x??0}px;top:${n.attrs.y??0}px` }, ['tbody', 0]],
};

tables.table_row={...tables.table_row,attrs:{height:{default:null}},parseDOM:[{tag:'tr',getAttrs:el=>({height:(el as HTMLElement).style.height?Math.max(20,parseFloat((el as HTMLElement).style.height)||20):null})}],toDOM:n=>['tr',n.attrs.height?{style:`height:${Math.max(20,n.attrs.height)}px;--cell-min-height:20px`}:{},0]};

// 이전 헤더 노드도 호환하되 셀 자체에 굵기·음영을 강제하지 않는다.
for(const name of ['table_cell','table_header'] as const){
  const original=tables[name].toDOM!;
  tables[name]={...tables[name],toDOM:n=>{
    const dom=original(n) as [string,Record<string,unknown>,number];
    return ['td',{...dom[1],style:cellInlineStyle(n.attrs)},0];
  }};
}

// 문서 = 블록의 목록. 블록은 대부분 줄이고, 표 · 수직선(연표) · 그래프가 끼어들 수 있다.
// 줄마다 깊이(1~8)와 종류(보통 줄 / 꺾쇠 줄), 그리고 그림이 붙을 때 쓰는 고정 id만 저장한다.
// 자동 볼펜·형광펜과 가지선은 저장하지 않고 화면에 그릴 때 계산한다(decorations.ts).
export const schema = new Schema({
  nodes: {
    doc: { content: 'block+' },
    line: {
      group: 'block',
      content: 'inline*',
      // side: 이 줄의 자식(꺾쇠 줄)을 아래가 아니라 글 바로 옆으로(┬─). decorations.ts가 그린다.
      attrs: { ...blockAttrs, kind: { default: 'plain' }, side: { default: false }, leading: { default: null }, align: { default: 'left' } },
      parseDOM: [
        {
          tag: 'p',
          getAttrs: (el) => {
            const e = el as HTMLElement;
            return { depth: depthOf(e), kind: e.dataset.kind === 'branch' ? 'branch' : 'plain', id: e.dataset.id || null, side: e.dataset.side === '1', leading: Number(e.dataset.leading) || null, align: ['left','center','right'].includes(e.dataset.align || e.style.textAlign) ? e.dataset.align || e.style.textAlign : 'left' };
          },
        },
        { tag: 'li', getAttrs: () => ({ depth: 2, kind: 'branch' }) },
        { tag: 'div' },
        { tag: 'h1' },
        { tag: 'h2' },
        { tag: 'h3' },
      ],
      toDOM: (n): DOMOutputSpec => [
        'p',
        { class: 'ln', 'data-depth': String(n.attrs.depth), 'data-kind': n.attrs.kind, ...(n.attrs.id ? { 'data-id': n.attrs.id } : {}), ...(n.attrs.side ? { 'data-side': '1' } : {}), 'data-align': n.attrs.align, style: `text-align:${n.attrs.align};${n.attrs.leading ? `line-height:calc(var(--lh) * ${n.attrs.leading});min-height:calc(var(--lh) * ${n.attrs.leading})` : ''}`, ...(n.attrs.leading ? { 'data-leading': String(n.attrs.leading) } : {}) },
        0,
      ],
    },
    ...tables,
    tl: widget('tl'),
    graph: widget('graph'),
    text: { group: 'inline' },
    equation: {
      inline: true, group: 'inline', atom: true, selectable: true,
      attrs: { latex: { default: '' }, display: { default: true } },
      parseDOM: [{ tag: 'span[data-latex]', getAttrs: el => ({ latex: (el as HTMLElement).dataset.latex ?? '', display: (el as HTMLElement).dataset.display !== '0' }) }],
      toDOM: n => equationElement(n.attrs.latex, n.attrs.display),
      leafText: n => n.attrs.latex,
    },
    // 분수: 줄 안에 들어가는 작은 위젯(분자 · 분모는 맨 글). 한 줄 높이 안에 그려서 줄 간격이 벌어지지 않는다(mathNodes.ts).
    frac: {
      inline: true,
      group: 'inline',
      atom: true,
      selectable: true,
      draggable: false,
      attrs: { n: { default: '' }, d: { default: '' } },
      parseDOM: [
        {
          tag: 'span.frac',
          getAttrs: (el) => ({ n: (el as HTMLElement).dataset.n ?? '', d: (el as HTMLElement).dataset.d ?? '' }),
        },
      ],
      toDOM: (n): DOMOutputSpec => ['span', { class: 'frac', 'data-n': n.attrs.n, 'data-d': n.attrs.d }, ['span', { class: 'fr-n' }, n.attrs.n], ['span', { class: 'fr-d' }, n.attrs.d]],
      leafText: (n) => `${n.attrs.n}/${n.attrs.d}`,
    },
    // 루트: √ 와 근호 안 글칸 하나(mathNodes.ts)
    sqrt: {
      inline: true,
      group: 'inline',
      atom: true,
      selectable: true,
      draggable: false,
      attrs: { v: { default: '' } },
      parseDOM: [{ tag: 'span.sqrt', getAttrs: (el) => ({ v: (el as HTMLElement).dataset.v ?? '' }) }],
      toDOM: (n): DOMOutputSpec => ['span', { class: 'sqrt', 'data-v': n.attrs.v }, ['span', { class: 'sq-sign' }, '√'], ['span', { class: 'sq-in' }, n.attrs.v]],
      leafText: (n) => `√${n.attrs.v}`,
    },
    br: {
      inline: true,
      group: 'inline',
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: (): DOMOutputSpec => ['br'],
    },
  },
  // 앞에 적은 표시가 바깥쪽 span이 된다.
  marks: {
    hl: {
      attrs: { c: {} },
      inclusive: false,
      parseDOM: [{ tag: 'span[data-hl]', getAttrs: (el) => ({ c: (el as HTMLElement).dataset.hl }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', hlAttrs(m.attrs.c), 0],
    },
    circ: {
      attrs: { c: { default: 'r' } },
      inclusive: false,
      parseDOM: [{ tag: 'span[data-circ]', getAttrs: (el) => ({ c: (el as HTMLElement).dataset.circ }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', { class: `circ circ-${isPenKey(m.attrs.c) ? m.attrs.c : 'x'}`, 'data-circ': m.attrs.c }, 0],
    },
    pen: {
      attrs: { c: {} },
      inclusive: false,
      parseDOM: [{ tag: 'span[data-pen]', getAttrs: (el) => ({ c: (el as HTMLElement).dataset.pen }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', penAttrs(m.attrs.c), 0],
    },
    font: {
      attrs: { f: {} },
      parseDOM: [{ tag: 'span[data-font]', getAttrs: (el) => ({ f: (el as HTMLElement).dataset.font }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', { class: 'mf', 'data-font': m.attrs.f, style: `font-family:${fontStack(m.attrs.f)}` }, 0],
    },
    track: {
      attrs: { v: {} },
      inclusive: false,
      parseDOM: [{ tag: 'span[data-track]', getAttrs: (el) => ({ v: Number((el as HTMLElement).dataset.track) || 0 }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', { 'data-track': String(m.attrs.v), style: `letter-spacing:${m.attrs.v}em` }, 0],
    },
    size: {
      attrs: { v: {} },
      inclusive: false,
      parseDOM: [{ tag: 'span[data-size]', getAttrs: el => ({ v: Math.min(5, Math.max(.2, Number((el as HTMLElement).dataset.size) || 1)) }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['span', { 'data-size': String(m.attrs.v), style: `font-size:${m.attrs.v}em` }, 0],
    },
    b: { parseDOM: [{ tag: 'b' }, { tag: 'strong' }], toDOM: (): DOMOutputSpec => ['b', 0] },
    // 밑줄은 색을 가질 수 있다(찾기 → 일괄 강조). c가 없으면 글자색 밑줄.
    u: {
      attrs: { c: { default: null } },
      parseDOM: [{ tag: 'u', getAttrs: (el) => ({ c: (el as HTMLElement).dataset.c || null }) }],
      toDOM: (m: Mark): DOMOutputSpec => ['u', m.attrs.c ? { 'data-c': m.attrs.c, style: `text-decoration-color:${colorAttr(m.attrs.c)}` } : {}, 0],
    },
    s: { parseDOM: [{ tag: 's' }, { tag: 'del' }], toDOM: (): DOMOutputSpec => ['s', 0] },
    branchDash: {
      inclusive: false,
      parseDOM: [{ tag: 'span[data-branch-dash]' }],
      toDOM: (): DOMOutputSpec => ['span', { 'data-branch-dash': '1', style: 'color:#ec3535' }, 0],
    },
  },
});
