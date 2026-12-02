import type { Mark, MarkType, Node, ResolvedPos } from 'prosemirror-model';
import type { Transform } from 'prosemirror-transform';
import { NodeSelection, TextSelection, type Command, type EditorState, type Selection, type Transaction } from 'prosemirror-state';
import { CellSelection } from 'prosemirror-tables';
import { autoHlSpans, buildDecorations, headRange, infoOf, lineInfos, lineText } from './decorations';
import { clamp } from './layout';
import { findColon } from './autoStyle';
import { inlineBranches } from './inlineBranches';
import { MAX_DEPTH } from './model';
import { penKey } from './pen';
import { branchDepth, emptyEnter, planIndent, planMove, subtreeEnd, type PrevLine } from './rules';
import { schema } from './schema';

// 줄을 담는 그릇(문서 또는 표 칸)과 그 안에서 커서 줄의 번호
interface Ctx {
  container: Node;
  depth: number;
  start: number;
  index: number;
}

export function ctxOf($pos: ResolvedPos): Ctx | null {
  if ($pos.parent.type !== schema.nodes.line) return null;
  const d = $pos.depth - 1;
  return { container: $pos.node(d), depth: d, start: $pos.start(d), index: $pos.index(d) };
}

function positions(c: Ctx): number[] {
  const out: number[] = [];
  c.container.forEach((_n, off) => out.push(c.start + off));
  return out;
}

// 선택이 다음 줄 맨 앞에서 끝나면 그 줄은 빼고 센다. 다른 그릇(표 칸)까지 걸친 선택은 첫 줄만.
function selectedLines(state: EditorState): { c: Ctx; a: number; b: number } | null {
  const { $from, $to } = state.selection;
  const c = ctxOf($from);
  if (!c) return null;
  const a = c.index;
  let b = a;
  if ($to.depth > c.depth && $to.start(c.depth) === c.start) {
    b = $to.index(c.depth);
    if (b > a && $to.parentOffset === 0) b--;
  }
  return { c, a, b };
}

// Tab / ⇧Tab: 고른 줄과 그 자식 줄의 깊이를 한 단계씩. 못 바꿔도 Tab은 삼킨다(포커스가 다른 곳으로 가지 않게).
export function indentCmd(delta: 1 | -1): Command {
  return (initial, dispatch) => {
    let state = initial;
    const tr = initial.tr;
    const before = selectedLines(state);
    // A literal A–B–C line must become actual side-branch nodes before
    // calculating Tab's parent/depth limit and the continuation's x position.
    if (delta > 0 && before?.c.depth === 0 && before.a > 0) {
      const parent = before.c.container.child(before.a - 1);
      const text = lineText(parent), colon = findColon(text);
      const spans = parent.type === schema.nodes.line ? inlineBranches(colon >= 0 ? text.slice(0, colon) : text) : [];
      if (spans.length && parent.attrs.depth + spans.length - 1 <= MAX_DEPTH) {
        const rows = spans.map((span, i) => schema.nodes.line.create({
          ...parent.attrs, id: i === 0 ? parent.attrs.id : null,
          depth: parent.attrs.depth + i, kind: i === 0 ? parent.attrs.kind : 'branch',
          side: i < spans.length - 1,
        }, parent.content.cut(span.from, i === spans.length - 1 ? parent.content.size : span.to)));
        const pos = positions(before.c)[before.a - 1];
        tr.replaceWith(pos, pos + parent.nodeSize, rows);
        state = initial.apply(tr);
      }
    }
    const sel = selectedLines(state);
    if (!sel) return true;
    const { c, a, b } = sel;
    // 빈 보통 줄에서 Tab → 꺾쇠 자식 줄(새 항목을 시작하는 자리라서). 글이 있는 줄은 깊이만 바꾼다.
    const fresh = delta > 0 && state.selection.empty && a === b && c.container.child(a).content.size === 0 && c.container.child(a).attrs.kind === 'plain';
    // 들이면 제목이 될 수 없는 줄(첫 줄 앞 · 빈 줄 · 위젯)의 자식이 될 자리면 들이지 않고 그 자리에서 꺾쇠 줄로
    // → 맨 바깥이면 제목 없는 트리 시작(┌─). '-' + 스페이스와 같다.
    const line = c.container.child(a);
    const prev = fresh ? prevInfo(c) : null;
    if (fresh && (!prev || (prev.noTitle && (line.attrs.depth as number) >= prev.depth))) {
      dispatch?.(tr.setNodeMarkup(positions(c)[a], undefined, { ...line.attrs, kind: 'branch' }).scrollIntoView());
      return true;
    }
    const plan = planIndent(lineInfos(c.container), a, b, delta);
    if (!dispatch) return true;
    if (!plan) { if (tr.docChanged) dispatch(tr.scrollIntoView()); return true; }
    const pos = positions(c);
    for (let i = plan.from; i <= plan.to; i++) {
      const attrs = { ...c.container.child(i).attrs, depth: plan.depths[i - plan.from] };
      tr.setNodeMarkup(pos[i], undefined, fresh && i === a ? { ...attrs, kind: 'branch' } : attrs);
    }
    dispatch(tr.scrollIntoView());
    return true;
  };
}

// ⌘⇧↑/↓: 커서가 있는 줄을 자식째 형제와 자리 바꾸기
export function moveCmd(dir: -1 | 1): Command {
  return (state, dispatch) => {
    const c = ctxOf(state.selection.$head);
    if (!c) return true;
    const plan = planMove(lineInfos(c.container), c.index, dir);
    if (!plan || !dispatch) return true;
    const pos = positions(c);
    const at = (k: number) => (k < c.container.childCount ? pos[k] : c.start + c.container.content.size);
    const from = at(plan.start);
    const to = at(plan.end + 1);
    const block = state.doc.slice(from, to).content;
    const offset = state.selection.head - from;
    const insertAt = at(plan.insertBefore);
    const tr = state.tr;
    let head: number;
    if (dir < 0) {
      tr.delete(from, to).insert(insertAt, block);
      head = insertAt + offset;
    } else {
      tr.insert(insertAt, block).delete(from, to);
      head = insertAt - (to - from) + offset;
    }
    tr.setSelection(TextSelection.create(tr.doc, head));
    dispatch(tr.scrollIntoView());
    return true;
  };
}

// 줄 맨 앞에서 Enter를 누르면 줄을 나누지 않고 위에 빈 줄을 끼운다. 그래야 글이 원래 줄(id)에 남아 그 줄에 붙은 그림이 같이 내려간다.
function splitLine(tr: Transaction): Transaction {
  const $p = tr.selection.$from;
  const line = $p.parent;
  if (line.type !== schema.nodes.line) return tr;
  const attrs = { depth: line.attrs.depth, kind: line.attrs.kind, align: line.attrs.align };
  if ($p.parentOffset === 0 && line.content.size > 0) tr.insert($p.before(), schema.nodes.line.create(attrs));
  else tr.split($p.pos, 1, [{ type: schema.nodes.line, attrs }]);
  return tr.scrollIntoView();
}

// Enter: 같은 깊이·같은 종류로 새 줄(꺾쇠 줄이면 새 줄에도 꺾쇠). 빈 줄이면 한 단계 위로.
export const enterCmd: Command = (state, dispatch) => {
  const sel = state.selection;
  if (sel instanceof CellSelection) return true; // 칸 여러 개를 고른 채 Enter: 칸 내용을 지우지 않는다
  if (sel instanceof NodeSelection && sel.node.isBlock) {
    // 위젯(표 · 그래프 · 연표)을 고른 채 Enter: 지우지 않고 그 아래 새 줄로
    if (dispatch) {
      const tr = state.tr.insert(sel.to, schema.nodes.line.create({ depth: (sel.node.attrs.depth as number) ?? 0 }));
      dispatch(tr.setSelection(TextSelection.create(tr.doc, sel.to + 1)).scrollIntoView());
    }
    return true;
  }
  const $f = sel.$from;
  const c = ctxOf($f);
  if (sel.empty && c && $f.parent.content.size === 0) {
    const infos = lineInfos(c.container);
    const next = emptyEnter(infos, c.index);
    if (next) {
      if (dispatch) {
        const tr = state.tr;
        const end = subtreeEnd(infos, c.index), pos = positions(c);
        const delta = next.depth - infos[c.index].depth;
        // An empty parent still owns its descendants. Exiting its level must
        // move the whole subtree, just like Shift+Tab, without skipping depths.
        for (let i = c.index; i <= end; i++) {
          const attrs = c.container.child(i).attrs;
          tr.setNodeMarkup(pos[i], undefined, i === c.index ? { ...attrs, ...next } : { ...attrs, depth: attrs.depth + delta });
        }
        dispatch(tr);
      }
      return true;
    }
  }
  // 같은 줄의 A–B:설명은 실제로 A의 옆 가지 B다. 첫 Enter에서
  // 옆 가지 구조로 펼치고 B와 같은 깊이에 형제 가지를 만든다.
  if (sel.empty && c?.depth === 0 && $f.parentOffset === $f.parent.content.size) {
    const line = $f.parent;
    const text = lineText(line);
    const colon = findColon(text);
    const branches = inlineBranches(colon >= 0 ? text.slice(0, colon) : text);
    const depth = line.attrs.depth as number;
    const siblingDepth = depth + branches.length - 1;
    if (branches.length && siblingDepth <= MAX_DEPTH) {
      if (dispatch) {
        const rows = branches.map((span, i) => schema.nodes.line.create({
          ...line.attrs, id: i === 0 ? line.attrs.id : null, depth: depth + i,
          kind: i === 0 ? line.attrs.kind : 'branch', side: i < branches.length - 1,
        }, line.content.cut(span.from, i === branches.length - 1 ? line.content.size : span.to)));
        rows.push(schema.nodes.line.create({ depth: siblingDepth, kind: 'branch', align: line.attrs.align }));
        const pos = $f.before();
        const tr = state.tr.replaceWith(pos, $f.after(), rows);
        const head = pos + rows.slice(0, -1).reduce((size, row) => size + row.nodeSize, 0) + 1;
        dispatch(tr.setSelection(TextSelection.create(tr.doc, head)).scrollIntoView());
      }
      return true;
    }
  }
  // A ┬ B ┬ C가 이미 별도 줄이면 부모와 첫 자식 사이를 나누지 않는다.
  // 끝에서 Enter는 눈에 보이는 마지막 옆 항목 C의 형제를 만든다.
  // 항목 자체에 자식이 있으면 그 하위 트리 뒤에 넣어 자식의 소속도 보존한다.
  if (sel.empty && c?.depth === 0 && $f.parentOffset === $f.parent.content.size) {
    let leaf = c.index;
    let line = c.container.child(leaf);
    while (line.attrs.side) {
      const kid = c.container.maybeChild(leaf + 1);
      if (kid?.type !== schema.nodes.line || kid.attrs.depth !== line.attrs.depth + 1) break;
      line = kid;
      leaf++;
    }
    const end = subtreeEnd(lineInfos(c.container), leaf);
    if (leaf > c.index || end > leaf) {
      if (dispatch) {
        const at = positions(c)[end] + c.container.child(end).nodeSize;
        const next = schema.nodes.line.create({ depth: line.attrs.depth, kind: line.attrs.kind, align: line.attrs.align, leading: line.attrs.leading });
        const tr = state.tr.insert(at, next);
        dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
      }
      return true;
    }
  }
  if (dispatch) {
    const tr = state.tr;
    if (!sel.empty) tr.deleteSelection();
    dispatch(splitLine(tr));
  }
  return true;
};

// 꺾쇠 바로 뒤에서 ⌫: 꺾쇠를 풀어 보통 줄로
export const unbranchAtStart: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.parent.type !== schema.nodes.line || $from.parent.attrs.kind !== 'branch') return false;
  dispatch?.(state.tr.setNodeMarkup($from.before(), undefined, { ...$from.parent.attrs, kind: 'plain' }));
  return true;
};

const isWidget = (n: Node | null | undefined) => !!n && (n.type.name === 'table' || (n.isBlock && n.isAtom));

// 위젯(표 · 연표 · 그래프) 바로 다음 줄 맨 앞에서 ⌫: 위젯을 고른다(한 번 더 ⌫ 하면 지운다). 한 번에 통째로 지워지지 않게.
export const selectWidgetBefore: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.parentOffset !== 0 || $from.depth !== 1) return false;
  const idx = $from.index(0);
  const before = idx > 0 ? state.doc.child(idx - 1) : null;
  if (!isWidget(before)) return false;
  dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $from.before(1) - before!.nodeSize)).scrollIntoView());
  return true;
};

// 위젯 바로 앞 줄 끝에서 Delete: 위젯을 고른다(한 번 더 누르면 지운다)
export const selectWidgetAfter: Command = (state, dispatch) => {
  const { $from, empty } = state.selection;
  if (!empty || $from.depth !== 1 || $from.parentOffset !== $from.parent.content.size) return false;
  const idx = $from.index(0);
  const after = idx + 1 < state.doc.childCount ? state.doc.child(idx + 1) : null;
  if (!isWidget(after)) return false;
  dispatch?.(state.tr.setSelection(NodeSelection.create(state.doc, $from.after(1))).scrollIntoView());
  return true;
};

// ⇧Enter: 줄 안에서 줄바꿈(가지는 그대로). 위젯 · 칸 여러 개를 고른 채면 Enter와 같이(지우지 않는다).
export const insertBr: Command = (state, dispatch, view) => {
  const sel = state.selection;
  if (sel instanceof CellSelection || (sel instanceof NodeSelection && sel.node.isBlock)) return enterCmd(state, dispatch, view);
  dispatch?.(state.tr.replaceSelectionWith(schema.nodes.br.create()).scrollIntoView());
  return true;
};

// 고른 곳(표 칸 여러 개를 고르면 칸마다)
const rangesOf = (sel: Selection) => sel.ranges.map((r) => ({ from: r.$from.pos, to: r.$to.pos })).filter((r) => r.from < r.to);

function replaceMark(tr: Transaction, from: number, to: number, type: MarkType, mark: Mark | null) {
  tr.removeMark(from, to, type);
  if (mark) tr.addMark(from, to, mark);
}

// 볼펜: 선택이 있으면 그 글자, 없으면 펜을 바꿔 든다. 같은 펜을 한 번 더 누르면 자동 펜으로.
// c = null 이면 '자동으로'(⌥A): 직접 칠한 볼펜 색을 지운다.
export function penCmd(c: string | null, report?: (pen: string | null, onSelection: boolean) => void): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    if (!sel.empty) {
      if (dispatch) {
        const tr = state.tr;
        for (const r of rangesOf(sel)) replaceMark(tr, r.from, r.to, schema.marks.pen, c ? schema.marks.pen.create({ c }) : null);
        dispatch(tr);
        report?.(c, true);
      }
      return true;
    }
    const cur = penKey.getState(state)?.pen ?? null;
    const next = c && cur !== c ? c : null;
    if (dispatch) {
      const tr = state.tr.setMeta(penKey, { pen: next });
      if (!next) tr.setStoredMarks((state.storedMarks ?? sel.$from.marks()).filter((m) => m.type !== schema.marks.pen));
      dispatch(tr);
      report?.(next, false);
    }
    return true;
  };
}

// 형광펜 지우기: 직접 칠한 형광펜을 걷어 내고, 그 자리에 자동 형광펜(꺾쇠 줄 · 대제목 · 콜론 앞)이 들어갈 곳은
// 'none'(안 칠함)으로 막는다 → 지운 곳에는 어떤 형광펜도 남지 않는다. ⌥⇧A(자동으로)를 누르면 다시 자동.
// 본문 거래 · 글상자 문서(Transform) 모두에 쓴다.
export function eraseHl(tr: Transform, ranges: { from: number; to: number }[]): void {
  if (!ranges.length) return;
  for (const r of ranges) tr.removeMark(r.from, r.to, schema.marks.hl);
  const auto = buildDecorations(tr.doc); // 걷어 낸 뒤에 자동 형광펜이 들어갈 자리
  const none = schema.marks.hl.create({ c: 'none' });
  for (const r of ranges) for (const s of autoHlSpans(auto, r.from, r.to)) tr.addMark(s.from, s.to, none);
}

// 형광펜: 선택이 있으면 거기, 없으면 지금 줄의 주제어(빨간 부분)에.
// c = 'none' 은 지우기(자동 형광펜도 끔), null 은 자동으로 되돌리기.
export function hlCmd(c: string | 'none' | null): Command {
  return (state, dispatch) => {
    const sel = state.selection;
    const ranges = sel.empty ? [headRange(state)].filter((r) => r.from < r.to) : rangesOf(sel);
    if (!ranges.length) return true;
    if (dispatch) {
      const tr = state.tr;
      if (c === 'none') eraseHl(tr, ranges);
      else for (const r of ranges) replaceMark(tr, r.from, r.to, schema.marks.hl, c ? schema.marks.hl.create({ c }) : null);
      dispatch(tr);
    }
    return true;
  };
}

function wordAt(state: EditorState): { from: number; to: number } {
  const $p = state.selection.$from;
  const text = $p.parent.textBetween(0, $p.parent.content.size, undefined, '​');
  let a = $p.parentOffset;
  let b = a;
  while (a > 0 && /\S/.test(text[a - 1]) && text[a - 1] !== '​') a--;
  while (b < text.length && /\S/.test(text[b]) && text[b] !== '​') b++;
  return { from: $p.start() + a, to: $p.start() + b };
}

// ⌥O: 빨간 동그라미 켜기·끄기. 선택이 없으면 커서가 있는 낱말에.
export const circleCmd: Command = (state, dispatch) => {
  const sel = state.selection;
  const ranges = sel.empty ? [wordAt(state)].filter((r) => r.from < r.to) : rangesOf(sel);
  if (!ranges.length) return true;
  if (dispatch) {
    const has = ranges.some((r) => state.doc.rangeHasMark(r.from, r.to, schema.marks.circ));
    const tr = state.tr;
    for (const r of ranges) replaceMark(tr, r.from, r.to, schema.marks.circ, has ? null : schema.marks.circ.create({ c: 'r' }));
    dispatch(tr);
  }
  return true;
};

// ⌥, / ⌥. : 자간 0.01em씩. 선택이 없으면 지금 줄 전체.
export function trackCmd(delta: number, report?: (v: number) => void, absolute = false): Command {
  return (state, dispatch, view) => {
    const sel = state.selection;
    const ranges = sel.empty ? [{ from: sel.$from.start(), to: sel.$from.end() }].filter((r) => r.from < r.to) : rangesOf(sel);
    if (!ranges.length) return true;
    const style = view ? getComputedStyle(view.dom) : null;
    const inherited = style ? (parseFloat(style.letterSpacing) / parseFloat(style.fontSize) || 0) : 0;
    const tr = state.tr;
    let shown: number | null = null;
    for (const { from, to } of ranges)
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isText) return;
        const a = Math.max(from, pos);
        const b = Math.min(to, pos + node.nodeSize);
        const cur = (node.marks.find((m) => m.type === schema.marks.track)?.attrs.v as number | undefined) ?? inherited;
        const v = Math.round(clamp(absolute ? delta : cur + delta, -0.15, 0.3) * 100) / 100;
        if (shown === null) shown = v;
        replaceMark(tr, a, b, schema.marks.track, v !== 0 || inherited !== 0 ? schema.marks.track.create({ v }) : null);
      });
    if (dispatch) {
      dispatch(tr);
      if (shown !== null) report?.(shown);
    }
    return true;
  };
}

// 폰 아래 막대의 '꺾쇠' 버튼: 지금 줄을 꺾쇠 줄 ↔ 보통 줄로. 깊이는 '-' + 스페이스와 같은 규칙.
export const toggleBranchCmd: Command = (state, dispatch) => {
  const $f = state.selection.$from;
  const line = $f.parent;
  const c = ctxOf($f);
  if (!c) return false;
  if (line.attrs.kind === 'branch') {
    dispatch?.(state.tr.setNodeMarkup($f.before(), undefined, { ...line.attrs, kind: 'plain' }));
    return true;
  }
  dispatch?.(state.tr.setNodeMarkup($f.before(), undefined, { ...line.attrs, depth: branchDepth(line.attrs.depth as number, prevInfo(c)), kind: 'branch' }));
  return true;
};

// ⌥] 옆 가지: 자식이 없는 줄이면 글 바로 옆에 첫 자식(꺾쇠 줄)을 만들고 그리로 커서,
// 자식이 있는 줄이면 자식을 아래 ↔ 옆으로 바꾼다. 맨 바깥 줄(문서)에서만(표 칸 안은 아래로만).
export function sideCmd(report?: (side: boolean, created: boolean) => void): Command {
  return (state, dispatch) => {
    const $f = state.selection.$from;
    const c = ctxOf($f);
    if (!c || c.depth !== 0) return false;
    const line = $f.parent;
    const d = line.attrs.depth as number;
    const next = c.index + 1 < c.container.childCount ? c.container.child(c.index + 1) : null;
    const hasKids = !!next && (next.attrs.depth as number) > d;
    if (!hasKids && d >= MAX_DEPTH) return false;
    if (!dispatch) return true;
    const pos = $f.before();
    if (hasKids) {
      dispatch(state.tr.setNodeMarkup(pos, undefined, { ...line.attrs, side: !line.attrs.side }));
      report?.(!line.attrs.side, false);
      return true;
    }
    const tr = state.tr.setNodeMarkup(pos, undefined, { ...line.attrs, side: true });
    const after = pos + line.nodeSize;
    tr.insert(after, schema.nodes.line.create({ depth: d + 1, kind: 'branch' }));
    tr.setSelection(TextSelection.create(tr.doc, after + 1));
    dispatch(tr.scrollIntoView());
    report?.(true, true);
    return true;
  };
}

// 같은 그릇에서 바로 위 블록의 깊이 · 종류, 제목이 될 수 있는지('-' + 스페이스 · Tab 규칙에 쓴다)
export function prevInfo(c: Ctx): PrevLine | null {
  if (c.index <= 0) return null;
  const n = c.container.child(c.index - 1);
  return { ...infoOf(n), noTitle: n.type !== schema.nodes.line || !lineText(n).trim() };
}

// 글자 모양 판에서 '선택한 글자에만' 글꼴 바꾸기
export function fontCmd(f: string | null): Command {
  return (state, dispatch) => {
    if (state.selection.empty) return false;
    if (dispatch) {
      const tr = state.tr;
      for (const r of rangesOf(state.selection)) replaceMark(tr, r.from, r.to, schema.marks.font, f ? schema.marks.font.create({ f }) : null);
      dispatch(tr);
    }
    return true;
  };
}

// 글씨 크기는 글상자 기본 크기에 대한 배수로 저장한다. 선택 밖의 글과 상자 치수는 건드리지 않는다.
export function sizeCmd(value: number, absolute = false): Command {
  return (state, dispatch) => {
    if (state.selection.empty) return false;
    const tr = state.tr;
    for (const { from, to } of rangesOf(state.selection)) state.doc.nodesBetween(from, to, (node, pos) => {
      if (!node.isText && !(node.isInline && node.isAtom)) return;
      const cur = node.marks.find(m => m.type === schema.marks.size)?.attrs.v ?? 1;
      const v = Math.round(clamp(absolute ? value : cur + value, .2, 5) * 1000) / 1000;
      replaceMark(tr, Math.max(from, pos), Math.min(to, pos + node.nodeSize), schema.marks.size, v === 1 ? null : schema.marks.size.create({ v }));
    });
    if (tr.docChanged) dispatch?.(tr);
    return true;
  };
}

// 행간은 글자가 아닌 줄의 속성. 선택 끝이 다음 줄의 맨 앞이면 그 줄은 제외한다.
export function leadingCmd(value: number, absolute = false): Command {
  return (state, dispatch) => {
    if (state.selection.empty) return false;
    const tr = state.tr;
    for (const { from, to } of rangesOf(state.selection)) state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type !== schema.nodes.line || pos + 1 >= to || pos + node.nodeSize - 1 < from) return;
      const leading = Math.round(clamp(absolute ? value : (node.attrs.leading ?? 1) + value, 0.5, 3) * 1000) / 1000;
      tr.setNodeMarkup(pos, undefined, { ...node.attrs, leading: leading === 1 ? null : leading });
    });
    if (tr.docChanged) dispatch?.(tr);
    return true;
  };
}

// 글자 정렬은 문단 속성으로 저장한다. 선택한 문단, 또는 도구 막대에서 지정한 글상자 전체에 적용한다.
export type TextAlign = 'left' | 'center' | 'right';
export function alignCmd(align: TextAlign, whole = false): Command {
  return (state, dispatch) => {
    const { selection } = state;
    if (!whole && selection.empty && selection.$from.depth === 0) return false;
    const from = whole ? 0 : selection.empty ? selection.$from.before() : selection.from;
    const to = whole ? state.doc.content.size : selection.empty ? selection.$from.after() : selection.to;
    const tr = state.tr;
    state.doc.nodesBetween(from, to, (node, pos) => {
      if (node.type !== schema.nodes.line || (!whole && !selection.empty && (pos + 1 >= to || pos + node.nodeSize - 1 < from))) return;
      if (node.attrs.align !== align) tr.setNodeMarkup(pos, undefined, { ...node.attrs, align });
    });
    if (tr.docChanged) dispatch?.(tr);
    return true;
  };
}
