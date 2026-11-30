import {ImageEditor,ImagePixels} from './ImageEditor';
import {openEquation} from '../editor/latex';
import {schema} from '../editor/schema';
import {imageEdit,type ImageEdit} from './imageEdit';
import { pathBoxHandles, resizePath } from './pathTransform';
import { handwrittenStar } from './star';
import type {EditorView} from 'prosemirror-view';
import {prepareImage, useImageSource, peekImageSource, importImageSource} from '../store/imageAssets';
import { DrawingHistory, DRAWING_HISTORY_EVENT } from './drawingHistory';
import { copyGroups, expandGroups, selectionIds } from './groups';
import { arrangeSelected, arrangementTargetCount, type Arrange } from './arrange';
import { ArrangeMenu } from './ArrangeMenu';
import { leadingCmd, sizeCmd, trackCmd } from '../editor/commands';
import { useCallback, useEffect, useLayoutEffect, useReducer, useRef, useState } from 'react';
import { Slice } from 'prosemirror-model';
import { NodeSelection,Selection } from 'prosemirror-state';
import { createPortal, flushSync } from 'react-dom';
import * as Y from 'yjs';
import { clipboardTextSerializer, pastedNoteDoc } from '../editor/clipboard';
import { newId } from '../editor/ids';
import type { RuleSettings } from '../editor/inputRules';
import { PEN_NAME, type PenKey } from '../editor/model';
import { isMac, keyId, type ShortcutHost } from '../editor/shortcuts';
import { circleCmd } from '../editor/commands';
import { liveBox, emptyTextDoc, hasBoxContent, penWhole, plainText, TextBox, textDoc, wholeBox, withEffects } from './TextBox';
import { clip, copyShapes, forgetOnOtherCopy, shapesIn } from './clip';
import {
  anchorAt,
  boxOf,
  constrain,
  DEFAULT_W,
  DEFAULT_HEAD_SCALE,
  headScaleOf,
  stepHeadScale,
  dist,
  handles,
  HEAD_NAME,
  hit,
  insertPoint,
  knobs,
  moveCorner,
  resizeImageCorner,
  moveKnob,
  moveSide,
  nearSegment,
  nextHead,
  outline,
  pathGeom,
  removePoint,
  resolve,
  SHAPES,
  tidyCs,
  stepW,
  strokeOf,
  translate,
  unresolve,
  type BoxShape,
  type Ctrl,
  type Lines,
  type PathShape,
  type Resolved,
  type Shape,
  type TextShape,
  type Tool,
  type XY,
} from './model';
import { bboxOf, coordGuides, inBox, intersects, shiftBox, snapCoords, snapMove, touches, union, type Box, type Guides } from './snap';

export const PX_PER_MM = 96 / 25.4;

export interface DrawState {
  tool: Tool;
  c: string;
  w: number;
  ortho: boolean;
  lock: boolean;
  headScale?: number;
  quick?: boolean; // 글상자 한 번 넣기: 도구 막대 없이, 넣고 나면 바로 글쓰기로
  picked?: boolean; // 글쓰기 화면에서 그림을 눌러 고치는 중: 지우거나 · 빈 곳을 누르거나 · Esc 한 번이면 바로 글쓰기로
}

export const DEFAULT_DRAW: DrawState = { tool: 'select', c: 'k', w: DEFAULT_W, ortho: false, lock: false, headScale: DEFAULT_HEAD_SCALE };

// 지금 통째로 골라 둔 글상자(고치는 중이 아닌 것). 위쪽 펜 · 형광펜 · 동그라미 단추가 이 글상자 글 전체에 칠한다(App.withView)
export const pickedBoxes: { ids: string[] } = { ids: [] };

// 본문 위젯(표 · 그래프 · 연표 · 수직선): 글 흐름 안에 있어서 옮기지는 못하고, 골라서 지우기 · 글씨 크기만 한다
export interface WidgetApi {
  list(): { id: string; el: HTMLElement }[];
  remove(ids: string[]): void;
  scale(ids: string[], dir: 1 | -1): void;
}

interface Props {
  ydoc: Y.Doc;
  shapes: Y.Map<Shape>;
  um: Y.UndoManager | null;
  src: HTMLElement;
  mapPoint?(point: { clientX: number; clientY: number }): XY | null;
  editor: HTMLElement;
  pitch: number;
  tick: number;
  draw: DrawState | null;
  setDraw(patch: Partial<DrawState> | null): void;
  onExtent(bottomMm: number): void;
  onCaret?(clientX: number, clientY: number): void; // 그 화면 자리에 글 커서 놓기
  caretXY?(): { x: number; y: number } | null; // 본문 글 커서의 화면 자리(그림을 본문에 붙여넣을 때 그 자리에)
  widgets?: WidgetApi;
  caught?: string[]; // 글쓰기 화면에서 본문을 끌어 고를 때 같이 잡힌 그림
  // 글쓰기 화면에서 배경을 끌어 사각형에 걸친 글 줄(first~last 번째 맨 바깥 블록)과 그림을 한꺼번에 잡는다
  onTextMarquee?(first: number, last: number, shapeIds: string[]): void;
  host: ShortcutHost;
  settings: RuleSettings;
  reading?: boolean; // 읽기 모드: 그림 · 글상자를 눌러도 아무 일 없음(고르기 · 옮기기 · 만들기 · 붙여넣기 안 함)
  paper?: boolean; // 종이(본문)에 바로 쓰기. false면 빈 종이를 누르면 그 자리에 글상자, 본문 글은 두 번 눌러 글상자로
  onLegacyEdit?(clientX: number, clientY: number): void; // 본문 글 두 번 누르기(종이에 바로 쓰지 않을 때)
}

// 편집 칸 위에 얹힌 그림 층. 평소에는 그림만 보여 주고(누르면 글로 지나감), 그리기(⌥D) 중에는 누르기를 받는다.
// 같은 층이 반쪽 보기 · A4 보기 · 인쇄에도 그대로 복제된다(pages.ts).
export function measureLines(src: HTMLElement, editor: HTMLElement, pitch: number): Lines {
  const sr = src.getBoundingClientRect();
  const scale = sr.width / (src.offsetWidth || 1) || 1;
  const ids: string[] = [];
  const tops: number[] = [];
  for (const child of Array.from(editor.children)) {
    const id = (child as HTMLElement).dataset?.id;
    if (!id) continue;
    ids.push(id);
    tops.push((child.getBoundingClientRect().top - sr.top) / scale / PX_PER_MM);
  }
  return { pitch, ids, tops, byId: new Map(ids.map((id, i) => [id, tops[i]])) };
}

const NO_LINES: Lines = { pitch: 1, ids: [], tops: [], byId: new Map() };
const pts = (a: XY[]) => a.map((p) => `${p.x.toFixed(3)},${p.y.toFixed(3)}`).join(' ');
const clean = <T extends object>(o: T): T => JSON.parse(JSON.stringify(o)) as T;
const isR = (r: Resolved | undefined): r is Resolved => !!r;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const COLORS: PenKey[] = ['r', 'b', 'k', 'p', 'y', 'g'];
const HL_COLORS: PenKey[] = ['y', 'r', 'b', 'g', 'p'];
const TOOLS: { t: Tool; name: string; key: string }[] = [
  { t: 'select', name: '고르기', key: 'V' },
  { t: 'arrow', name: '화살표', key: 'A' },
  { t: 'line', name: '선', key: 'L' },
  { t: 'rect', name: '네모', key: 'R' },
  { t: 'ellipse', name: '원', key: 'O' },
  { t: 'star', name: '별표', key: 'S' },
  { t: 'text', name: '글상자', key: 'T' },
];
const TOOL_KEYS: Record<string, Tool> = { KeyV: 'select', KeyA: 'arrow', KeyL: 'line', KeyR: 'rect', KeyO: 'ellipse', KeyT: 'text', KeyS: 'star' };
const PEN_CODES: Record<string, PenKey> = { KeyR: 'r', KeyB: 'b', KeyK: 'k', KeyP: 'p', KeyY: 'y', KeyG: 'g' };
// 글상자 글씨 크기 · 자간 · 행간(한 번 누를 때 얼마나, 어디까지)
const FMT = { fs: { step: 0.1, min: 0.6, max: 2.5, base: 1 }, ls: { step: 0.02, min: -0.1, max: 0.4, base: 0 }, lh: { step: 0.1, min: 0.8, max: 2.5, base: 1 } } as const;
type FmtKey = keyof typeof FMT;
// 두 번 누름: 마우스 0.45초 · 손가락 0.3초 안에, 화면에서 8px 안
const DOUBLE_MS = { mouse: 450, touch: 300 };
const DOUBLE_PX = 8;
const SNAP_PX = 5; // 자석 스냅: 화면에서 5px 안이면 붙는다
const MARQUEE_PX = 4; // 이만큼 끌어야 영역 고르기(덜 끌면 그냥 누름)
const CURVE_PX = 4; // 선 · 화살표를 그릴 때 누른 채 이만큼 끌면 곡선 손잡이(덜 끌면 꺾인 점)


function CanvasImage({r}:{r:Resolved & {t:'image'}}){
  const source=useImageSource(r.asset,r.dataUrl),b=boxOf(r.a,r.b);
  if(source&&r.edit){const edit=imageEdit(r.edit),c=edit.crop;return <svg data-sid={r.id} className="edited-image" x={b.x} y={b.y} width={b.w} height={b.h} viewBox={`${c.x} ${c.y} ${c.w} ${c.h}`} preserveAspectRatio="none" overflow="hidden"><ImagePixels source={source} edit={edit}/></svg>;}
  return source ? <image data-sid={r.id} x={b.x} y={b.y} width={b.w} height={b.h} href={source} preserveAspectRatio="none" /> : <g data-sid={r.id}><rect x={b.x} y={b.y} width={b.w} height={b.h} fill="#f0f2f6"/><text x={b.x+2} y={b.y+4} fontSize="2.5" fill="#727b8b">이미지 불러오는 중…</text></g>;
}
function ShapeSvg({ r }: { r: Resolved }) {
  if(r.t==='image')return <CanvasImage r={r}/>;
  const stroke = strokeOf(r.c);
  const dash = r.t !== 'text' && r.dash ? `${(r.w * 3.2).toFixed(2)} ${(r.w * 2.6).toFixed(2)}` : undefined;
  if (r.t === 'path') {
    // 직선 · 곡선이 섞인 하나의 경로(베지어). 화살촉은 끝 구간의 접선 방향
    const { d, heads } = pathGeom(r);
    return (
      <g data-sid={r.id}>
        <path d={d} fill="none" stroke={stroke} strokeWidth={r.w} strokeLinejoin="round" strokeLinecap="round" strokeDasharray={dash} />
        {heads.map((h, i) => (
          <polygon key={i} points={pts(h)} fill={stroke} stroke={stroke} strokeWidth={r.w * 0.6 * Math.min(1, headScaleOf(r.headScale))} strokeLinejoin="round" />
        ))}
      </g>
    );
  }
  if (r.t === 'text') return null;
  const b = boxOf(r.a, r.b);
  const fill = r.fill ? strokeOf(r.fill) : 'none';
  const common = { fill, fillOpacity: r.fill ? 0.18 : undefined, stroke, strokeWidth: r.w, strokeDasharray: dash, 'data-sid': r.id };
  if (r.t === 'rect') return <rect x={b.x} y={b.y} width={b.w} height={b.h} {...common} />; // 모서리는 직각
  return <ellipse cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} {...common} />;
}

// 그리는 중인 점의 곡선 손잡이(양쪽 손잡이 끝까지 선 · 동그라미)
function Knobs({ at, c }: { at: XY; c: Ctrl }) {
  const a = { x: at.x + c[0].x, y: at.y + c[0].y };
  const b = { x: at.x + c[1].x, y: at.y + c[1].y };
  if (Math.hypot(c[1].x, c[1].y) < 1e-6 && Math.hypot(c[0].x, c[0].y) < 1e-6) return null;
  return (
    <g>
      <line className="sh-ui sh-knobline" x1={a.x} y1={a.y} x2={b.x} y2={b.y} />
      <circle className="sh-ui sh-knob" cx={a.x} cy={a.y} r={0.65} />
      <circle className="sh-ui sh-knob" cx={b.x} cy={b.y} r={0.65} />
    </g>
  );
}

// 글쓰기 화면에서 그림을 누를 수 있게 하는 투명한 선(그림 테두리만 닿고 글은 그대로 눌린다)
function ShapeHit({ r, onPick }: { r: Resolved; onPick(e: React.PointerEvent): void }) {
  const w = Math.max(2.4, r.w + 1.8);
  if (r.t === 'path') return <path className="sh-hit" d={pathGeom({ ...r, head: 0 }).d} fill="none" strokeWidth={w} onPointerDown={onPick} />;
  if (r.t === 'text') return null;
  const b = boxOf(r.a, r.b);
  const cls = `sh-hit filled${r.t==='image'?' sh-image-hit':''}`;
  const fill = 'transparent';
  if (r.t === 'rect' || r.t === 'image') return <rect className={cls} x={b.x} y={b.y} width={b.w} height={b.h} fill={fill} strokeWidth={w} onPointerDown={onPick} />;
  return <ellipse className={cls} cx={b.x + b.w / 2} cy={b.y + b.h / 2} rx={b.w / 2} ry={b.h / 2} fill={fill} strokeWidth={w} onPointerDown={onPick} />;
}

// 끌기: 고른 것 모두 옮기기(toggle · only는 끌지 않고 놓았을 때 고름을 고치는 것), 또는 하나의 점 · 모서리 · 폭
// copy: ⌥(Alt)를 누른 채 끌면 원본은 그 자리에 두고 놓은 자리에 복사본(d = 지금까지 옮긴 만큼)
type MoveDrag = { mode: 'move'; start: XY; bases: Resolved[]; moved: boolean; toggle?: string; only?: string; copy?: boolean; d?: XY; continuous?: boolean };
// ctrl: 곡선 손잡이(점 i의 들어오는 0 · 나가는 1 손잡이)
type EditDrag = { mode: 'point' | 'corner' | 'side' | 'width' | 'ctrl'; id: string; i: number; side?: 0 | 1; start: XY; base: Resolved; moved: boolean };

interface Ix {
  pathEdit: string | null; // 더블클릭한 경로만 점·곡선 손잡이 편집
  member: string | null; // 그룹 관계를 보존한 채 구성원 하나만 수정
  history: DrawingHistory;
  sel: string[]; // 고른 그림(여러 개)
  wsel: string[]; // 고른 위젯(표 · 그래프 · 연표)
  drawing: { pts: XY[]; cs: (Ctrl | null)[] } | null; // 그리는 중인 선 · 화살표(점마다 곡선 손잡이)
  cursor: XY | null;
  press: { p: XY; moved: boolean; i: number } | null; // 그리는 중 누른 채인 점(끌면 그 점의 곡선 손잡이)
  node: { id: string; i: number } | null; // 고른 경로에서 고른 점 하나(⌫로 그 점만 지운다)
  box: { a: XY; b: XY } | null;
  drag: MoveDrag | EditDrag | null;
  drafts: Map<string, Resolved>; // 끄는 중인 모양
  marquee: { a: XY; b: XY; add: boolean; base: string[]; wbase: string[]; moved: boolean; writing?: boolean; hits?: string[] } | null;
  guides: Guides | null; // 스마트 보조선(맞춘 줄 · 같은 간격)
  last: { t: number; p: XY } | null;
  pid: number | null; // 지금 받는 포인터(두 번째 손가락 · 손바닥은 무시)
}

type Mods = { metaKey: boolean; ctrlKey: boolean };
// 그림 층 누르기(React 이벤트)와 회색 바깥 누르기(브라우저 이벤트)를 같이 받는다
type Press = Mods & { clientX: number; clientY: number; pointerId: number; pointerType: string; button: number; shiftKey: boolean; target: EventTarget | null; preventDefault(): void };
const snapOff = (e: Mods) => e.metaKey || e.ctrlKey; // ⌘(Ctrl)를 누르고 끌면 스냅 없이
// 직각 · 45°로 묶인 점은 묶인 방향을 빼고만 맞춘다
const freeOf = (q: XY, last: XY | null, ortho: boolean) => ({ x: !(ortho && last && q.x === last.x), y: !(ortho && last && q.y === last.y) });

export function ShapesLayer({ ydoc, shapes, um, src, mapPoint, editor, pitch, tick, draw, setDraw, onExtent, onCaret, caretXY, widgets, caught, onTextMarquee, host, settings, reading, paper = true, onLegacyEdit }: Props) {
  const [, repaint] = useReducer((x: number) => x + 1, 0);
  const layer = useRef<HTMLDivElement>(null);
  const ix = useRef<Ix>({ pathEdit: null, member: null, history: new DrawingHistory(), sel: [], wsel: [], drawing: null, cursor: null, press: null, node: null, box: null, drag: null, drafts: new Map(), marquee: null, guides: null, last: null, pid: null }).current;
  // 새 글상자는 첫 글자를 쓸 때 저장한다(그냥 나가면 흔적 없이 사라지고 되돌리기 칸도 안 남는다)
  const [pending, setPending] = useState<TextShape | null>(null);
  const [imageEditing,setImageEditing]=useState<string|null>(null);
  const geo = useRef<{ lines: Lines; W: number; H: number } | null>(null);
  const wasActive = useRef(false);
  const textH = useRef(new Map<string, number>());
  const [editing, setEditing] = useState<string | null>(null);
  const autoFocusId = useRef<string | null>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  const readRef = useRef(false);
  readRef.current = !!reading;
  const paperRef = useRef(true);
  paperRef.current = paper;
  const pasted = useRef(false);

  useEffect(() => {
    const on = () => repaint();
    shapes.observe(on);
    return () => shapes.unobserve(on);
  }, [shapes]);

  // 글쓰기 화면에서 그림(화살표 · 선 · 네모 · 원)을 누르면 → 그 그림을 고른 채 그리기 막대로(색 · 굵기 · 직각 · 지우기)
  const pickShape = (id: string, e: React.PointerEvent) => {
    if (readRef.current) return;
    e.preventDefault();
    e.stopPropagation();
    if (ix.member !== id) ix.member = null;
    if (ix.pathEdit !== id) ix.pathEdit = null;
    ix.sel = selectionIds(shapes.values(), [id], ix.member);
    ix.wsel = [];
    // 누른 채 끌면 바로 옮기기, 곧 한 번 더 누르면 두 번 누르기(글상자는 고치기)
    const r = byId(id);
    const p = toMM(e);
    const now = performance.now();
    const twice = !!ix.last && now - ix.last.t < DOUBLE_MS[e.pointerType === 'touch' ? 'touch' : 'mouse'] && dist(ix.last.p, p) * pxPerMm() < DOUBLE_PX;
    ix.last = twice ? null : { t: now, p };
    // 첫 누름에서 고르기 모드로 전환하는 렌더가 아직 끝나지 않아도 두 번째 누름을 받는다.
    if (twice && r?.t === 'path' && ix.pathEdit !== r.id) {
      enterMember(r.id); ix.pathEdit=r.id; ix.node=null; setDraw({ tool: 'select', picked: true }); return repaint();
    }
    if (twice && r && r.t !== 'path') {
      enterMember(r.id);
      setDraw({ tool: 'select', picked: true });
      if (r.t === 'text') focusBox(r.id, { x: e.clientX, y: e.clientY });
      else if(r.t !== 'image') editShape(r.id);
      return repaint();
    }
    if (r && layer.current && e.button === 0) {
      ix.pid = e.pointerId;
      layer.current.setPointerCapture(e.pointerId);
      ix.drag = { mode: 'move', start: p, bases: ix.sel.map(byId).filter(isR), moved: false, continuous: p.x < 0 || p.x > W };
    }
    setDraw({ tool: 'select', picked: true });
    repaint();
  };

  // 본문 글자 위인지(그 줄 글자의 화면 상자 안)
  const onBodyText = (e: { clientX: number; clientY: number; target: EventTarget | null }) => {
    const line = (e.target as HTMLElement | null)?.closest?.('.editor > p') as HTMLElement | null;
    if (!line?.textContent || !editor.contains(line)) return false;
    const r = document.createRange();
    r.selectNodeContents(line);
    return Array.from(r.getClientRects()).some((rc) => e.clientX >= rc.left - 3 && e.clientX <= rc.right + 6 && e.clientY >= rc.top - 1 && e.clientY <= rc.bottom + 1);
  };
  // 종이에 바로 쓰지 않을 때 빈 종이 한 번 누르기: 고치던 글상자 · 고른 글 · 그림이 있으면 먼저 풀기만, 아니면 그 자리에 새 글상자.
  // 본문 글 위 · 회색 바깥은 아무 일 없음(본문 글은 두 번 눌러 글상자로).
  const pendingTap = useRef(0); // 누르기로 글상자를 만든 시각(바로 이은 두 번 누르기가 하나 더 만들지 않게)
  const blankPress = (ev: { clientX: number; clientY: number }, has: boolean) => {
    const a = document.activeElement as HTMLElement | null;
    const inBox = !!a?.closest?.('.tbox');
    if (has || inBox || editing || ix.sel.length) {
      getSelection()?.removeAllRanges();
      if (inBox) a?.blur();
      return;
    }
    if (onBodyText({ clientX: ev.clientX, clientY: ev.clientY, target: document.elementFromPoint(ev.clientX, ev.clientY) })) return;
    const pr = src.closest('.paper')?.getBoundingClientRect();
    if (!pr || ev.clientX < pr.left || ev.clientX > pr.right || ev.clientY < pr.top || ev.clientY > pr.bottom) return;
    pendingTap.current = performance.now();
    // 누르는 동작 안에서 바로 그려 커서를 넣는다(아이폰은 그래야 자판이 뜬다)
    flushSync(() => newText(toMM(ev)));
    repaint();
  };
  // 손가락: 끌면 화면 넘기기(영역 고르기 없음), 짧게 톡 누르면 마우스 누르기와 같게(종이에 바로 쓰지 않을 때)
  const touchTap = (e: PointerEvent) => {
    if (paperRef.current) return;
    const x0 = e.clientX;
    const y0 = e.clientY;
    const t0 = performance.now();
    const s = getSelection();
    const has = (!!s && !s.isCollapsed && editor.contains(s.anchorNode)) || !!caught?.length;
    const stop = () => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', stop);
    };
    const up = (ev: PointerEvent) => {
      stop();
      if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 10 || performance.now() - t0 > 600) return;
      // 손가락을 뗀 뒤 브라우저가 따라 보내는 마우스 누름이 새 글상자의 커서를 빼앗지 않게
      const keep = (m: MouseEvent) => m.preventDefault();
      window.addEventListener('mousedown', keep, { once: true, capture: true });
      setTimeout(() => window.removeEventListener('mousedown', keep, true), 700);
      blankPress(ev, has);
    };
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', stop);
  };
  const clearSelection = useRef<(event: Event) => void>(() => undefined);
  clearSelection.current = (event) => {
    if (readRef.current) return;
    const point = (event as CustomEvent<{ x: number; y: number }>).detail;
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.closest('.tbox')) focused.blur();
    getSelection()?.removeAllRanges();
    ix.member = null; ix.sel = []; ix.wsel = []; ix.node = null; ix.marquee = null; ix.guides = null;
    setEditing(null);
    const drawing = drawRef.current;
    if (drawing?.picked) setDraw(null);
    if (point && (!drawing || drawing.picked)) onCaret?.(point.x, point.y);
    repaint();
  };
  useEffect(() => {
    const on = (event: Event) => clearSelection.current(event);
    window.addEventListener('ayunpad-clear-selection', on);
    return () => window.removeEventListener('ayunpad-clear-selection', on);
  }, []);

  // 밖(본문 글을 글상자로 바꾼 뒤 등)에서 글상자 하나를 고치게: 그려질 때까지 몇 번 기다렸다가 커서를 넣는다
  useEffect(() => {
    const on = (e: Event) => {
      const id = (e as CustomEvent<string>).detail;
      const tryFocus = (n: number) => {
        const el = src.querySelector<HTMLElement>(`.tbox[data-sid="${id}"] .tb-edit`);
        if (el) el.focus({ preventScroll: true });
        else if (n < 30) requestAnimationFrame(() => tryFocus(n + 1));
      };
      tryFocus(0);
    };
    window.addEventListener('ayunpad-edit-box', on);
    return () => window.removeEventListener('ayunpad-edit-box', on);
  }, [src]);

  // 글쓰기 화면에서 종이 빈 곳(글이 없는 자리)을 두 번 누르면 → 그 자리에 글상자
  const dblRef = useRef<(e: MouseEvent) => void>(() => undefined);
  dblRef.current = (e: MouseEvent) => {
    if (drawRef.current || !layer.current || readRef.current) return;
    const t = e.target as HTMLElement | null;
    if (!t || t.closest('.tbox, .wg, .tblw, .mi, .sh-hit')) return;
    if (onBodyText(e)) {
      // 종이에 바로 쓰지 않을 때: 본문 글을 두 번 누르면 그 반쪽 본문 글이 같은 자리의 글상자로(고치기)
      if (!paperRef.current) {
        e.preventDefault();
        e.stopPropagation();
        getSelection()?.removeAllRanges();
        onLegacyEdit?.(e.clientX, e.clientY);
      }
      return; // 종이에 바로 쓸 때 글자 위 두 번 누르기는 원래대로(낱말 고르기)
    }
    if (!paperRef.current && performance.now() - pendingTap.current < 700) return; // 방금 한 번 누르기로 만든 글상자가 있다
    e.preventDefault();
    e.stopPropagation();
    getSelection()?.removeAllRanges();
    newText(toMM(e));
    repaint();
  };
  useEffect(() => {
    const on = (e: MouseEvent) => dblRef.current(e);
    src.addEventListener('dblclick', on, true);
    return () => src.removeEventListener('dblclick', on, true);
  }, [src]);

  // 글쓰기 화면에서 ⌥(Alt)+클릭 → 그 자리에 글상자
  const altRef = useRef<(e: PointerEvent) => void>(() => undefined);
  altRef.current = (e: PointerEvent) => {
    if (drawRef.current || !e.altKey || e.button !== 0 || !layer.current || readRef.current) return;
    // 아무 데나(표 · 그래프 · 연표 위, 글칸 위도). 이미 있는 글상자 · 그림을 누른 것은 그대로(⌥ 끌기 = 복제)
    if ((e.target as HTMLElement | null)?.closest?.('.tbox, .sh-hit')) return;
    e.preventDefault();
    e.stopPropagation();
    newText(toMM(e));
    repaint();
  };
  useEffect(() => {
    const on = (e: PointerEvent) => altRef.current(e);
    src.addEventListener('pointerdown', on, true);
    return () => src.removeEventListener('pointerdown', on, true);
  }, [src]);

  // 그리기(고르기)에서는 글 칸 바깥(종이 여백 · 회색 바깥)을 눌러도 글 칸을 누른 것과 같다:
  // 거기까지 삐져나간 그림 · 손잡이(글상자 폭 · 모서리)도 잡히고, 빈 곳이면 끌어서 영역 고르기
  const deskDown = useRef<(e: PointerEvent) => void>(() => undefined);
  deskDown.current = (e: PointerEvent) => {
    const d = drawRef.current;
    const host = layer.current;
    if (readRef.current) return; // 읽기 모드: 배경을 끌어도 고르지 않는다
    if (!d) return writingMarquee(e);
    if (d.tool !== 'select' || d.quick || e.button !== 0 || !host) return;
    const t = e.target as Element | null;
    if (!t || host.contains(t) || t.closest('.drawbar, .panel, .menu, .tbox, .zoom-badge')) return;
    if (ix.pid !== null) return;
    onDown(e, true);
  };
  // 바깥에 걸친 손잡이 위에서도 커서 모양(↔ · ↘)
  const deskHover = useRef<(e: PointerEvent) => void>(() => undefined);
  deskHover.current = (e: PointerEvent) => {
    const desk = e.currentTarget as HTMLElement | null;
    const host = layer.current;
    const t = e.target as Element | null;
    if (!desk || ix.drag || ix.marquee) return;
    const out = drawRef.current?.tool === 'select' && !!host && !!t && !host.contains(t);
    const c = out ? hoverCursor(toMM(e), e.pointerType === 'touch' ? 2.4 : 1.2) : '';
    if (desk.style.cursor !== c) desk.style.cursor = c;
  };
  // 글쓰기 화면: 종이 빈 곳(회색 바깥에서는 ⇧+끌기)에서 끌면 사각형으로 글 줄 · 표 · 그래프 · 그림 · 글상자를 한꺼번에.
  // 글 위에서 끌면 원래대로 글 고르기, 그냥 누르기 · 두 번 누르기(글상자 만들기)도 그대로.
  const writingMarquee = (e: PointerEvent) => {
    const host = layer.current;
    const t = e.target as Element | null;
    if (!host || !t || e.button !== 0 || ix.marquee) return;
    // 종이에 바로 쓰지 않으면 본문(글 · 빈 줄)도 배경처럼: 누르면 그 자리에 글상자, 끌면 영역 고르기
    const bodyIsPaper = !paperRef.current && !!t.closest('.editor') && !t.closest('.wg, .tblw, .mi');
    if (!bodyIsPaper && t.closest('.editor, .tbox, .sh-hit, .wg, .tblw, .zoom-badge, .drawbar, .panel, .menu, input, button, select, textarea')) return;
    if (bodyIsPaper && t.closest('.tbox, .sh-hit')) return;
    if (e.pointerType === 'touch') return touchTap(e);
    const p = toMM(e);
    ix.marquee = { a: p, b: p, add: false, base: [], wbase: [], moved: false, writing: true, hits: [] };
    // 브라우저가 배경에서부터 글자 고르기를 시작하지 않게(두 번 누르기 · 누르기는 그대로 온다)
    window.addEventListener('mousedown', (ev) => ev.preventDefault(), { once: true, capture: true });
    const move = (ev: PointerEvent) => {
      const m = ix.marquee;
      if (!m) return;
      m.b = toMM(ev);
      if (!m.moved && dist(m.a, m.b) * pxPerMm() < MARQUEE_PX) return;
      if (!m.moved) document.body.classList.add('marqueeing');
      m.moved = true;
      getSelection()?.removeAllRanges();
      const rect = boxOf(m.a, m.b);
      m.hits = resolved.filter((r) => touches(r, rect, th)).map((r) => r.id);
      repaint();
    };
    const end = (ok: boolean, ev?: PointerEvent) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      document.body.classList.remove('marqueeing');
      const m = ix.marquee;
      ix.marquee = null;
      repaint();
      if (!ok || !m) return;
      if (!m.moved) {
        // 그냥 누름(끌지 않음): 고른 글 · 같이 잡힌 그림이 있으면 풀고 누른 자리 가까운 줄에 커서
        const s = getSelection();
        const has = (!!s && !s.isCollapsed && editor.contains(s.anchorNode)) || !!caught?.length;
        if (!paperRef.current) {
          if (ev) blankPress(ev, has);
          return;
        }
        if (has && ev) onCaret?.(ev.clientX, ev.clientY);
        return;
      }
      const rect = boxOf(m.a, m.b);
      const ids = resolved.filter((r) => touches(r, rect, th)).map((r) => r.id);
      const wids = wboxes().filter((w) => intersects(w.b, rect)).map((w) => w.id);
      // 사각형에 걸친 글 줄(맨 바깥 블록, 표 · 그래프도)
      const Lr = host.getBoundingClientRect();
      const s = Lr.width / W;
      let first = -1;
      let last = -1;
      Array.from(editor.children).forEach((el, i) => {
        const r = el.getBoundingClientRect();
        const y0 = (r.top - Lr.top) / s;
        const y1 = (r.bottom - Lr.top) / s;
        const x0 = (r.left - Lr.left) / s;
        const x1 = (r.right - Lr.left) / s;
        // 스치기만 한 줄은 빼고: 줄 높이의 절반(또는 3mm) 넘게 걸쳐야
        const over = Math.min(y1, rect.y + rect.h) - Math.max(y0, rect.y);
        if (over >= Math.min((y1 - y0) * 0.5, 3) && x1 > rect.x && x0 < rect.x + rect.w) {
          if (first < 0) first = i;
          last = i;
        }
      });
      // 손을 뗀 뒤(브라우저가 누르기 처리를 끝낸 다음)에 고른다(종이에 바로 쓰지 않으면 본문 줄은 빼고 그림만)
      if (!paperRef.current) first = -1;
      setTimeout(() => {
        if (first >= 0) onTextMarquee?.(first, last, ids);
        else if (ids.length || wids.length) {
          // 글 없이 그림만: 바로 옮기기 · 색 · 지우기를 할 수 있게 고른 채 그리기 막대로
          ix.sel = expandGroups(shapes.values(), ids);
          ix.wsel = wids;
          setDraw({ tool: 'select', picked: true });
          repaint();
        }
      }, 0);
    };
    const up = (ev: PointerEvent) => end(true, ev);
    const cancel = () => end(false);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };
  useEffect(() => {
    const desk = src.closest('.desk');
    if (!desk) return;
    const on = (e: Event) => deskDown.current(e as PointerEvent);
    const hover = (e: Event) => deskHover.current(e as PointerEvent);
    desk.addEventListener('pointerdown', on);
    desk.addEventListener('pointermove', hover);
    return () => {
      desk.removeEventListener('pointerdown', on);
      desk.removeEventListener('pointermove', hover);
    };
  }, [src]);

  // 그리기를 시작하면 편집 칸에서 커서를 뺀다(도구 글자가 노트에 쳐지지 않게). 그리기를 끝내면 고름도 푼다.
  const active = !!draw;
  useEffect(() => {
    if (!active) {
      ix.history.clear();
      ix.member = null;
      ix.sel = [];
      ix.wsel = [];
      ix.marquee = null;
      ix.guides = null;
      ix.pid = null;
      // 그리기를 막 끝냈고(⌥D · Esc · 완료 · 지우기) 커서가 아무 데도 없으면 본문으로 돌려준다(이어 친 글자가 사라지지 않게)
      if (wasActive.current) {
        wasActive.current = false;
        requestAnimationFrame(() => {
          const a = document.activeElement;
          if (!a || a === document.body) editor.focus({ preventScroll: true });
        });
      }
      return;
    }
    wasActive.current = true;
    (document.activeElement as HTMLElement | null)?.blur?.();
    document.body.classList.add('drawing');
    return () => document.body.classList.remove('drawing');
  }, [active, ix, editor]);

  // 줄 위치는 그릴 때마다 화면에서 잰다(tick = 편집 칸이 바뀐 횟수). 그림이 없으면 재지 않는다.
  const all = [...shapes.values(), ...(pending && !shapes.has(pending.id) ? [pending] : [])].sort((a, b) => a.z - b.z);
  void tick;
  // 반쪽 · A4 보기 중에는 이 칼럼이 숨어(너비 0) 다 0으로 재진다 → 마지막으로 잰 자리를 그대로 쓴다
  const hidden = src.offsetWidth === 0;
  let lines: Lines;
  let W: number;
  let H: number;
  if (hidden && geo.current) ({ lines, W, H } = geo.current);
  else {
    lines = all.length || draw ? measureLines(src, editor, pitch) : NO_LINES;
    W = src.offsetWidth / PX_PER_MM;
    H = src.offsetHeight / PX_PER_MM;
    if (!hidden) geo.current = { lines, W, H };
  }
  const resolved = all.map((s) => ix.drafts.get(s.id) ?? resolve(s, lines));
  if (ix.member && !shapes.get(ix.member)?.group) {
    if (!shapes.has(ix.member)) ix.sel = [];
    ix.member = null;
  }
  ix.sel = selectionIds(shapes.values(), ix.sel, ix.member);
  pickedBoxes.ids = draw && !reading ? ix.sel.filter((id) => id !== editing && shapes.get(id)?.t === 'text') : [];
  useEffect(() => () => void (pickedBoxes.ids = []), []);
  const byId = (id: string | null | undefined) => (id ? resolved.find((r) => r.id === id) : undefined);
  const live = (id: string) => shapes.has(id) || pending?.id === id;
  if (ix.sel.some((id) => !live(id))) ix.sel = ix.sel.filter(live);
  const th = (id: string) => textH.current.get(id) ?? pitch;

  // 그림이 마지막 줄보다 아래로 내려가면 종이(반쪽 · 인쇄)도 그만큼 늘린다
  const bottom = resolved.reduce((m, r) => {
    if (r.t === 'path') return Math.max(m, ...outline(r).map((p) => p.y));
    if (r.t === 'text') return Math.max(m, r.a.y + th(r.id));
    return Math.max(m, r.a.y, r.b.y);
  }, 0);
  useEffect(() => onExtent(bottom), [bottom, onExtent]);

  useLayoutEffect(() => {
    const host = layer.current;
    if (!host || src.offsetWidth === 0) return; // 숨어 있으면 높이가 0으로 재진다
    let changed = false;
    host.querySelectorAll<HTMLElement>('.tbox[data-sid]').forEach((el) => {
      const id = el.dataset.sid!;
      const rect=el.getBoundingClientRect(),scale=rect.width/(el.offsetWidth||1)||1;
      let h=el.offsetHeight/PX_PER_MM;
      for(const table of el.querySelectorAll('table'))h=Math.max(h,(table.getBoundingClientRect().bottom-rect.top)/scale/PX_PER_MM);
      if (Math.abs((textH.current.get(id) ?? 0) - h) > 0.05) {
        textH.current.set(id, h);
        changed = true;
      }
    });
    if (changed) repaint();
  });

  // 그림 지도에 쓰기. 읽기 모드에서는 쓰지 않는다(어디서 불려도).
  const write = useCallback(
    (fn: () => void) => {
      if (readRef.current) return;
      um?.stopCapturing();
      ydoc.transact(fn, SHAPES);
      um?.stopCapturing();
    },
    [ydoc, um],
  );

  const put = useCallback((s: Shape) => write(() => shapes.set(s.id, clean(s))), [write, shapes]);
  // 글상자에 글을 치는 동안은 되돌리기를 끊지 않는다(타자처럼 0.5초씩 묶임)
  const putTyping = useCallback((s: Shape) => !readRef.current && ydoc.transact(() => shapes.set(s.id, clean(s)), SHAPES), [ydoc, shapes]);
  const nextZ = () => all.reduce((m, s) => Math.max(m, s.z), 0) + 1;
  const pickOnly = (ids: string[]) => {
    if (ids.length !== 1 || ids[0] !== ix.pathEdit) ix.pathEdit = null;
    if (ids.length !== 1 || ids[0] !== ix.member) ix.member = null;
    ix.sel = selectionIds(shapes.values(), ids, ix.member);
    ix.wsel = [];
  };
  const enterMember = (id: string) => {
    if (!shapes.get(id)?.group) return false;
    ix.member = id; ix.sel = [id]; ix.wsel = []; ix.node = null;
    return true;
  };
  const exitMember = () => {
    const group = ix.member ? shapes.get(ix.member)?.group : null;
    const focused = document.activeElement as HTMLElement | null;
    if (focused?.closest('.tbox')) focused.blur();
    ix.member = null; ix.pathEdit = null; setEditing(null);
    const first = group ? [...shapes.values()].find(s => s.group === group)?.id : null;
    pickOnly(first ? [first] : []); repaint();
  };
  // ⌥ 복제로 끄는 동안 원본 자리에 남는 흐린 모습. 글상자는 그려진 것을 복제해 원래 자리에(선 · 도형은 SVG로 그린다)
  const ghostRef = useRef<HTMLDivElement>(null);
  const textGhosts = (bases: Resolved[]) => {
    const box = ghostRef.current;
    if (!box) return;
    if (!bases.length) return void (box.firstChild && box.replaceChildren());
    if (box.firstChild) return;
    for (const b of bases) {
      if (b.t !== 'text') continue;
      const el = layer.current?.querySelector<HTMLElement>(`.tbox[data-sid="${CSS.escape(b.id)}"]`);
      if (!el) continue;
      const g = el.cloneNode(true) as HTMLElement;
      g.removeAttribute('data-sid');
      g.classList.remove('tedit');
      g.classList.add('tghost');
      g.querySelectorAll('.tb-bar, .tb-grip, .tb-width, .tb-del').forEach((x) => x.remove());
      g.querySelectorAll('[contenteditable]').forEach((x) => x.removeAttribute('contenteditable'));
      g.style.left = `${b.a.x}mm`;
      g.style.top = `${b.a.y}mm`;
      g.style.transform = '';
      box.appendChild(g);
    }
  };
  const copyMode = (on: boolean, bases: Resolved[]) => {
    textGhosts(on ? bases : []);
    document.body.classList.toggle('copying', on);
  };

  // 화면 자리 ↔ 종이 mm
  const toMM = (e: { clientX: number; clientY: number; target?: EventTarget | null }, continuous = false): XY => {
    // Width gestures use one continuous plane across the fold. Remapping to
    // the next half here would reset x and jump y by a whole page.
    const ownControl = e.target instanceof Element && !!e.target.closest('.fold-live-window .tbox, .fold-live-window .sh-text-width, .fold-live-window .sh-image-hit, .fold-live-window .sh-image-handle');
    const raw = continuous || ownControl || (ix.drag&&ix.drag.mode!=='move'&&ix.drag.base.t==='image') || ix.drag?.mode === 'width' || (ix.drag?.mode === 'move' && ix.drag.continuous);
    const mapped = raw ? null : mapPoint?.(e);
    if (mapped) return mapped;
    const matrix=layer.current?.querySelector('svg')?.getScreenCTM();
    if(matrix){const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(matrix.inverse());return {x:p.x,y:p.y};}
    const r = layer.current!.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const pxPerMm = () => (layer.current ? layer.current.getBoundingClientRect().width / W : PX_PER_MM);

  // 본문 위젯의 자리(mm). 표는 표 자체, 그래프 · 연표는 줄어든 안쪽 크기로
  const wboxes = (): { id: string; b: Box }[] => {
    if (!widgets || !layer.current) return [];
    const L = layer.current.getBoundingClientRect();
    const s = L.width / W;
    return widgets.list().map(({ id, el }) => {
      const r = ((el.querySelector('table') ?? el.querySelector('.wg-in') ?? el) as HTMLElement).getBoundingClientRect();
      return { id, b: { x: (r.left - L.left) / s, y: (r.top - L.top) / s, w: r.width / s, h: r.height / s } };
    });
  };

  // 스냅 상대: 화면에 보이는(위아래로 조금 넉넉히) 다른 그림 · 위젯의 테두리 상자
  const snapTargets = (skip: Set<string>): Box[] => {
    const L = layer.current?.getBoundingClientRect();
    const s = pxPerMm();
    const top = L ? -L.top / s - 30 : -Infinity;
    const bot = L ? (window.innerHeight - L.top) / s + 30 : Infinity;
    const out = resolved.filter((r) => !skip.has(r.id)).map((r) => bboxOf(r, th));
    for (const w of wboxes()) if (!skip.has(w.id)) out.push(w.b);
    return out.filter((b) => b.y + b.h >= top && b.y <= bot);
  };
  // 점 하나(그리는 점 · 끄는 점 · 모서리 · 폭)를 다른 것들의 가장자리 · 가운데 줄에 맞춘다. box: 보조선 길이를 잴 모양
  const snapPt = (q: XY, skip: Set<string>, extra: XY[], free: { x: boolean; y: boolean }, e: Mods, box?: (n: XY) => Box): XY => {
    ix.guides = null;
    if (snapOff(e) || (!free.x && !free.y)) return q;
    const others = snapTargets(skip);
    const s = snapCoords(free.x ? [q.x] : [], free.y ? [q.y] : [], others, SNAP_PX / pxPerMm(), extra);
    const n = { x: q.x + s.dx, y: q.y + s.dy };
    const g = coordGuides(box ? box(n) : { x: n.x, y: n.y, w: 0, h: 0 }, free.x ? [n.x] : [], free.y ? [n.y] : [], others, extra);
    ix.guides = g.lines.length ? g : null;
    return n;
  };
  // 상자 m을 dx · dy만큼 옮긴 자리를 맞춘다(여러 개면 묶은 상자). 실제로 옮길 dx · dy를 돌려준다.
  // extra: 더 맞출 상자(⌥ 복제 중에는 그 자리에 남는 원본)
  const snapBox = (m: Box | null, dx: number, dy: number, skip: Set<string>, e: Mods, lock?: 'x' | 'y', extra: Box[] = []): [number, number] => {
    ix.guides = null;
    if (!m || snapOff(e)) return [dx, dy];
    const s = snapMove(shiftBox(m, dx, dy), [...snapTargets(skip), ...extra], SNAP_PX / pxPerMm(), lock);
    ix.guides = s.lines.length || s.gaps.length ? s : null;
    return [dx + s.dx, dy + s.dy];
  };

  const tableNudgeRef=useRef<(event:CustomEvent<{view:EditorView;pos:number;dx:number;dy:number;handled:boolean}>)=>void>(()=>{});
  const tableGuideTimer=useRef(0);
  const tableGuides=useRef<Guides|null>(null);
  tableNudgeRef.current=event=>{
    const d=event.detail;if(readRef.current||!src.contains(d.view.dom))return;
    const node=d.view.state.doc.nodeAt(d.pos),dom=d.view.nodeDOM(d.pos) as HTMLElement|null;
    if(!node||!dom||node.type.name!=='table')return;
    const table=dom.querySelector('table')??dom,r=table.getBoundingClientRect(),a=toMM({clientX:r.left,clientY:r.top},true),b=toMM({clientX:r.right,clientY:r.bottom},true);
    const next={x:a.x+d.dx/PX_PER_MM,y:a.y+d.dy/PX_PER_MM,w:b.x-a.x,h:b.y-a.y};
    const own=d.view.dom.closest<HTMLElement>('.tbox')?.dataset.sid;
    const guide=coordGuides(next,[next.x,next.x+next.w/2,next.x+next.w],[next.y,next.y+next.h/2,next.y+next.h],snapTargets(new Set(own?[own]:[])));
    tableGuides.current=guide.lines.length||guide.gaps.length?guide:null;
    d.handled=true;const tr=d.view.state.tr.setNodeMarkup(d.pos,undefined,{...node.attrs,x:(node.attrs.x??0)+d.dx,y:(node.attrs.y??0)+d.dy});d.view.dispatch(tr.setSelection(NodeSelection.create(tr.doc,d.pos)));
    clearTimeout(tableGuideTimer.current);tableGuideTimer.current=window.setTimeout(()=>{tableGuides.current=null;repaint();},900);repaint();
  };
  useEffect(()=>{const on=(event:Event)=>tableNudgeRef.current(event as Parameters<typeof tableNudgeRef.current>[0]);window.addEventListener('ayunpad-table-nudge',on);return()=>{window.removeEventListener('ayunpad-table-nudge',on);clearTimeout(tableGuideTimer.current);};},[]);

  // 그리기 그만두기(Esc): 찍은 점은 버린다
  const cancelPath = () => {
    ix.history.clear();
    ix.drawing = null;
    ix.cursor = null;
    ix.press = null;
    ix.guides = null;
  };
  const finishPath = () => {
    const d = drawRef.current;
    const dr = ix.drawing;
    const p = dr?.pts ?? [];
    cancelPath();
    if (p.length >= 2 && d && dr) {
      const cs = tidyCs(dr.cs);
      const s: PathShape = { id: newId(), t: 'path', pts: p.map((q) => anchorAt(q, lines)), ...(cs ? { cs } : {}), head: d.tool === 'line' ? 0 : 1, headScale: d.headScale ?? DEFAULT_HEAD_SCALE, c: d.c, w: d.w, z: nextZ(), ...(d.ortho ? { o: true } : {}) };
      put(s);
      pickOnly([s.id]);
      if (!d.lock) setDraw({ tool: 'select' });
    }
    repaint();
  };

  // 누른 자리에 빈 글상자를 만들고 바로 쓰게 한다
  const newText = (p: XY) => {
    const fresh = measureLines(src, editor, pitch);
    const bw = Math.min(30, W);
    const x = Math.max(0, Math.min(p.x, W - bw)); // 오른쪽 끝 가까이 눌러도 종이 밖으로 나가지 않게
    const s: TextShape = { id: newId(), t: 'text', a: anchorAt({ x, y: p.y - pitch / 2 }, fresh), bw, text: '', doc: emptyTextDoc(), c: 'k', w: drawRef.current?.w ?? DEFAULT_W, z: nextZ() };
    setPending(s);
    if (drawRef.current) pickOnly([s.id]);
    autoFocusId.current = s.id;
    setEditing(s.id);
  };
  // 위치만 바꾼다(끄는 동안 다른 기기 · ⌘Z로 지워졌으면 되살리지 않고, 그새 바뀐 색 같은 것은 그대로 둔다)
  const putGeometry = (rs: Resolved[]) =>
    write(() => {
      for (const r of rs) {
        const cur = shapes.get(r.id);
        if (!cur) continue;
        const g = unresolve(r, lines);
        const patch = g.t === 'path' ? { pts: g.pts, cs: g.cs } : g.t === 'text' ? { a: g.a, bw: g.bw, ...(g.bh !== undefined ? {bh: g.bh} : {}) } : { a: g.a, b: g.b };
        shapes.set(r.id, clean({ ...cur, ...patch } as Shape));
      }
    });

  // 글상자 편집기로 커서(그리기 중 두 번 누르기 · Enter)
  const focusBox = (id: string, point?: { x: number; y: number }) => requestAnimationFrame(() => {
    const el = src.querySelector<HTMLElement>(`.tbox[data-sid="${id}"] .tb-edit`);
    if (!el) return;
    el.focus({ preventScroll: true });
    const view = liveBox();
    if (point && view?.dom === el) {
      const hit = view.posAtCoords({ left: point.x, top: point.y });
      if (hit) view.dispatch(view.state.tr.setSelection(Selection.near(view.state.doc.resolve(hit.pos))));
    }
  });

  // 도형과 내용은 한 개의 객체로 저장한다. 이동·복제·삭제·검색·인쇄도
  // 기존 글상자 경로를 따르고 도형 모양과 테두리 정보는 별도로 유지한다.
  const editShape = (id: string) => {
    const original = shapes.get(id), r = byId(id);
    if (!original || !r || (original.t !== 'rect' && original.t !== 'ellipse') || (r.t !== 'rect' && r.t !== 'ellipse')) return;
    const bounds = boxOf(r.a, r.b);
    const text: TextShape = {
      id: original.id, ...(original.group ? { group: original.group } : {}), t: 'text',
      a: anchorAt({ x: bounds.x, y: bounds.y }, lines), bw: Math.max(1, bounds.w), bh: Math.max(1, bounds.h),
      frame: original.t, stroke: original.c, w: original.w, z: original.z,
      ...(original.fill ? { fill: original.fill } : {}), ...(original.dash ? { dash: true } : {}),
      c: 'k', text: '', doc: emptyTextDoc(),
    };
    put(text); pickOnly([text.id]); setEditing(text.id);
    focusBox(text.id);
  };
  // 글상자 옮기기(손잡이) · 폭 바꾸기(오른쪽 끝). 글쓰기 화면에서도 된다. 다른 것 가까이 가면 자석처럼 붙는다.
  const dragBox = (mode: 'move' | 'width', id: string, e: React.PointerEvent) => {
    const base = byId(id);
    if (!base || base.t !== 'text' || !layer.current) return;
    e.preventDefault();
    e.stopPropagation();
    const start = toMM(e, mode === 'width');
    const skip = new Set([id]);
    const canCopy = mode === 'move' && pending?.id !== id; // 아직 저장 안 된 새 글상자는 복제하지 않는다
    let copy = false;
    const onMove = (ev: PointerEvent) => {
      const p = toMM(ev, mode === 'width');
      if (mode === 'move') {
        copy = canCopy && ev.altKey;
        copyMode(copy, [base]);
        const [dx, dy] = snapBox(bboxOf(base, th), p.x - start.x, p.y - start.y, skip, ev, undefined, copy ? [bboxOf(base, th)] : []);
        ix.drafts = new Map([[id, translate(base, dx, dy)]]);
      } else {
        const q = snapPt({ x: p.x, y: base.a.y }, skip, [], { x: true, y: false }, ev, (n) => ({ x: base.a.x, y: base.a.y, w: n.x - base.a.x, h: th(id) }));
        ix.drafts = new Map([[id, { ...base, bw: Math.max(6, q.x - base.a.x) }]]);
      }
      repaint();
    };
    const end = (save: boolean) => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      const d = ix.drafts.get(id);
      ix.drafts = new Map();
      ix.guides = null;
      copyMode(false, []);
      if (save && d?.t === 'text') {
        if (copy) addCopies([base], d.a.x - base.a.x, d.a.y - base.a.y);
        else if (pending?.id === id) setPending({ ...pending, ...(unresolve(d, lines) as TextShape) });
        else putGeometry([d]);
      }
      repaint();
    };
    const onUp = (ev: PointerEvent) => {
      copy = copy && ev.altKey; // 놓기 전에 ⌥를 떼면 그냥 옮기기
      end(true);
    };
    const onCancel = () => end(false);
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
  };

  const finishBox = (p: XY) => {
    const d = drawRef.current;
    const box = ix.box;
    ix.history.clear();
    ix.box = null;
    ix.guides = null;
    if (!box || !d || (d.tool !== 'rect' && d.tool !== 'ellipse' && d.tool !== 'star')) return;
    let a = box.a;
    let b = p;
    const bb = boxOf(a, b);
    if (bb.w < 1 && bb.h < 1) {
      const [w, h] = d.tool === 'star' ? [9, 9] : d.tool === 'rect' ? [18, pitch * 2] : [12, pitch * 1.6];
      a = { x: p.x - w / 2, y: p.y - h / 2 };
      b = { x: p.x + w / 2, y: p.y + h / 2 };
    }
    const star = d.tool === 'star' ? handwrittenStar(a,b) : null;
    const base = {id:newId(),c:d.c,w:d.w,z:nextZ()};
    const s: Shape = star
      ? {...base,t:'path',pts:star.pts.map(p=>anchorAt(p,lines)),cs:star.cs,head:0}
      : {...base,t:d.tool as 'rect'|'ellipse',a:anchorAt(a,lines),b:anchorAt(b,lines)};
    put(s);
    pickOnly([s.id]);
    if (!d.lock) setDraw({ tool: 'select' });
    repaint();
  };

  // 고른 네모의 변(0 위 · 1 오른쪽 · 2 아래 · 3 왼쪽). 모서리 가까이는 모서리 손잡이에게.
  const sideAt = (r: Resolved & { t: 'rect' | 'ellipse' }, p: XY, tol: number) => {
    const b = boxOf(r.a, r.b);
    const inX = p.x > b.x + tol && p.x < b.x + b.w - tol;
    const inY = p.y > b.y + tol && p.y < b.y + b.h - tol;
    if (inX && Math.abs(p.y - b.y) <= tol) return 0;
    if (inY && Math.abs(p.x - (b.x + b.w)) <= tol) return 1;
    if (inX && Math.abs(p.y - (b.y + b.h)) <= tol) return 2;
    if (inY && Math.abs(p.x - b.x) <= tol) return 3;
    return -1;
  };
  const selectionHandles = (r: Resolved) => r.t === 'path' && ix.pathEdit !== r.id ? pathBoxHandles(r) : handles(r,th);
  const hoverCursor = (p: XY, tol: number): string => {
    const one = ix.sel.length === 1 && !ix.wsel.length ? byId(ix.sel[0]) : undefined;
    if (one?.t === 'text') {
      const hi = handles(one, th).findIndex(h => dist(h, p) <= tol * 1.3);
      return hi < 0 ? '' : one.frame ? ['nwse-resize', 'nesw-resize', 'nwse-resize', 'nesw-resize', 'ns-resize', 'ew-resize', 'ns-resize', 'ew-resize'][hi] : 'ew-resize';
    }
    if (one?.t === 'path') {
      if(ix.pathEdit===one.id)return [...one.pts,...knobs(one).map(k=>k.at)].some(h=>dist(h,p)<=tol*1.3)?'move':'';
      const hi=selectionHandles(one).findIndex(h=>dist(h,p)<=tol*1.3);
      return hi>=0?['nwse-resize','nesw-resize','nwse-resize','nesw-resize','ns-resize','ew-resize','ns-resize','ew-resize'][hi]:inBox(p,bboxOf(one,th))?'move':'';
    }
    if (!one || (one.t !== 'rect' && one.t !== 'ellipse' && one.t !== 'image')) return '';
    const hi = selectionHandles(one).findIndex((h) => dist(h, p) <= tol * 1.3);
    if (hi >= 0) return ['nwse-resize', 'nesw-resize', 'nwse-resize', 'nesw-resize', 'ns-resize', 'ew-resize', 'ns-resize', 'ew-resize'][hi];
    const side = one.t === 'rect' ? sideAt(one, p, tol) : -1;
    if (side >= 0) return side % 2 ? 'ew-resize' : 'ns-resize';
    return inBox(p, boxOf(one.a, one.b)) ? 'move' : '';
  };

  const topHit = (p: XY, tol: number) => {
    for (let i = resolved.length - 1; i >= 0; i--) if (hit(resolved[i], p, tol, th)) return resolved[i];
    return undefined;
  };

  // 그리기 막대 · 기호 메뉴는 화면(body)에 붙지만(React 포털) React 안에서는 이 층의 자식이라 누름이 여기까지 올라온다.
  // 그걸 종이 누름으로 받으면 고른 그림이 풀리고 포인터를 이 층이 붙잡아서 막대 단추가 클릭을 못 받는다 → 층 안에서 난 것만.
  const fromLayer = (e: { target: EventTarget | null }) => !!layer.current && layer.current.contains(e.target as Node);

  // 그리는 점: 직각 · 45°로 묶고, 남은 방향은 다른 것들 · 앞서 찍은 점에 맞춘다
  const drawPoint = (p: XY, e: Press): XY => {
    const d = drawRef.current;
    const prev = ix.drawing?.pts ?? [];
    const last = prev[prev.length - 1] ?? null;
    const q = constrain(p, last, !!d?.ortho, e.shiftKey);
    if (e.shiftKey && last) return q;
    return snapPt(q, new Set(), prev, freeOf(q, last, !!d?.ortho), e);
  };

  // outside: 글 칸 바깥(종이 여백 · 회색 바깥)을 누른 것(deskDown이 넘겨준다)
  const onDown = (e: Press, outside = false) => {
    const d = drawRef.current;
    if (!d || !(outside || fromLayer(e)) || (e.pointerType === 'mouse' && e.button !== 0)) return;
    if ((e.target as Element | null)?.closest?.('.tbox.tedit')) return; // 고치고 있는 글상자 안은 글상자에게(커서 · 글자 고르기)
    if (ix.pid !== null && e.pointerId !== ix.pid) return; // 끄는 중에 닿은 두 번째 손가락 · 손바닥
    ix.pid = e.pointerId;
    e.preventDefault();
    const p = toMM(e);
    // 글상자를 고치던 중이면 먼저 끝낸다(누르기는 그대로 이어서 처리)
    if (editing) {
      (document.activeElement as HTMLElement | null)?.blur?.();
      setEditing(null);
    }
    const now = performance.now();
    const dbl = !!ix.last && now - ix.last.t < DOUBLE_MS[e.pointerType === 'touch' ? 'touch' : 'mouse'] && dist(ix.last.p, p) * pxPerMm() < DOUBLE_PX;
    // 두 번 누름을 한 번 알아들으면 기록을 지운다(세 번째 누름이 또 두 번 누름이 되지 않게)
    ix.last = dbl ? null : { t: now, p };
    layer.current?.setPointerCapture(e.pointerId);
    const tol = e.pointerType === 'touch' ? 2.4 : 1.2;

    // 선 · 화살표(펜 도구처럼): 누르고 바로 떼면 꺾인 점(직선으로 이어짐), 누른 채 끌면 그 점에서 양쪽으로 곡선 손잡이.
    // 두 번 누르거나 Enter면 끝, Esc는 그만두기.
    if (d.tool === 'line' || d.tool === 'arrow') {
      // 두 번 누르면 끝. 첫 번째 누름에서 이미 끝점을 찍었으니 점을 더 찍지 않는다.
      if (ix.drawing && dbl) return finishPath();
      if (!ix.drawing) pickOnly([]);
      const q = drawPoint(p, e);
      const dr = ix.drawing ?? (ix.drawing = { pts: [], cs: [] });
      const last = dr.pts[dr.pts.length - 1];
      if (!last || dist(q, last) >= 0.5) {
        ix.history.record({ drawing: dr.pts.length ? dr : null, box: ix.box });
        dr.pts.push(q);
        dr.cs.push(null);
      }
      ix.cursor = null;
      ix.press = { p: dr.pts[dr.pts.length - 1], moved: false, i: dr.pts.length - 1 };
      return repaint();
    }
    if (d.tool === 'rect' || d.tool === 'ellipse' || d.tool === 'star') {
      pickOnly([]);
      const a = snapPt(p, new Set(), [], { x: true, y: true }, e);
      ix.history.record({drawing:ix.drawing,box:ix.box});
      ix.box = { a, b: a };
      return repaint();
    }
    if (d.tool === 'text') {
      newText(p);
      // 한 번 넣기(＋ 넣기 · /글상자)는 넣자마자 글쓰기 화면으로, 그리기 T는 고르기 도구로
      if (d.quick) setDraw(null);
      else if (!d.lock) setDraw({ tool: 'select' });
      return repaint();
    }

    // 고르기: 하나만 골랐으면 그 손잡이(곡선 손잡이 · 점 · 모서리 · 폭)부터
    const one = ix.sel.length === 1 && !ix.wsel.length ? byId(ix.sel[0]) : undefined;
    ix.node = null;
    const insideShape = topHit(p, tol) ?? [...resolved].reverse().find(r => (r.t === 'rect' || r.t === 'ellipse') && hit({...r, fill: 'k'}, p, tol, th));
    if (dbl && insideShape?.group && ix.member !== insideShape.id) {
      enterMember(insideShape.id);
      if(insideShape.t==='path'){ix.pathEdit=insideShape.id;ix.node=null;}
      if (insideShape.t === 'text') { focusBox(insideShape.id, {x:e.clientX,y:e.clientY}); return repaint(); }
      if (insideShape.t === 'path') return repaint();
    }
    if(dbl && insideShape?.t==='image'){pickOnly([insideShape.id]);ix.drag=null;ix.pid=null;setImageEditing(insideShape.id);return repaint();}
    if(dbl && insideShape?.t==='path' && ix.pathEdit!==insideShape.id){
      pickOnly([insideShape.id]);ix.pathEdit=insideShape.id;ix.node=null;return repaint();
    }
    if (dbl && insideShape && (insideShape.t === 'rect' || insideShape.t === 'ellipse')) { editShape(insideShape.id); return repaint(); }
    if (one) {
      const hi = selectionHandles(one).findIndex((h) => dist(h, p) <= tol * 1.3);
      // 곡선 손잡이: 점과 겹치면 더 가까운 쪽
      const kb = one.t === 'path' && ix.pathEdit===one.id ? knobs(one).find((k) => dist(k.at, p) <= tol * 1.3) : undefined;
      if (kb && (hi < 0 || dist(kb.at, p) < dist(selectionHandles(one)[hi], p))) {
        ix.drag = { mode: 'ctrl', id: one.id, i: kb.i, side: kb.side, start: p, base: one, moved: false };
        return repaint();
      }
      if (hi >= 0) {
        if (dbl && one.t === 'path' && ix.pathEdit===one.id && one.pts.length > 2) {
          put(unresolve({ ...one, ...removePoint(one, hi) }, lines));
          return repaint();
        }
        if (one.t === 'path' && ix.pathEdit===one.id) ix.node = { id: one.id, i: hi }; // 점 고르기: ⌫로 그 점만 지운다
        ix.drag =
          (one.t === 'path' && ix.pathEdit===one.id) || (one.t === 'text' && !one.frame)
            ? { mode: one.t === 'path' ? 'point' : 'width', id: one.id, i: hi, start: p, base: one, moved: false }
            : { mode: hi >= 4 ? 'side' : 'corner', id: one.id, i: hi >= 4 ? hi - 4 : hi, start: p, base: one, moved: false };
        return repaint();
      }
      // 고른 네모는 변 어디를 잡아도 그 변만 늘이고 줄인다
      const side = one.t === 'rect' ? sideAt(one, p, tol) : -1;
      if (side >= 0) {
        ix.drag = { mode: 'side', id: one.id, i: side, start: p, base: one, moved: false };
        return repaint();
      }
    }
    const target = topHit(p, tol) ?? (one?.t==='path' && ix.pathEdit!==one.id && inBox(p,bboxOf(one,th))?one:undefined) ?? [...resolved].reverse().find(r => (r.t === 'rect' || r.t === 'ellipse') && hit({...r, fill: 'k'}, p, 0, th));
    if (!target) {
      ix.member = null;ix.pathEdit=null;
      // 빈 곳: 끌면 영역 고르기(⇧는 더하기), 그냥 누르면 놓을 때 고름 풀기
      ix.marquee = { a: p, b: p, add: e.shiftKey, base: e.shiftKey ? [...ix.sel] : [], wbase: e.shiftKey ? [...ix.wsel] : [], moved: false };
      return repaint();
    }
    // 선분 위 두 번 누르기: 그 자리에 점을 끼운다(곡선이면 모양 그대로 나눔)
    if (dbl && target.t === 'path' && ix.pathEdit===target.id) {
      const at = nearSegment(target, p, tol * 1.5);
      if (at) {
        put(unresolve({ ...target, ...insertPoint(target, at.i, at.t, p) }, lines));
        pickOnly([target.id]);
        return repaint();
      }
    }
    if (dbl && target.t === 'text') {
      enterMember(target.id);
      pickOnly([target.id]);
      focusBox(target.id, { x: e.clientX, y: e.clientY });
      return repaint();
    }
    // ⇧+누르기는 고름에 넣었다 빼기, 그냥 누르기는 그것만(이미 고른 것을 누르면 같이 끌 수 있게 놓을 때 정한다)
    if (e.shiftKey || ix.member !== target.id) ix.member = null;
    const inSel = ix.sel.includes(target.id);
    let toggle: string | undefined;
    let only: string | undefined;
    if (e.shiftKey) {
      if (inSel) toggle = target.id;
      else ix.sel = expandGroups(shapes.values(), [...ix.sel, target.id]);
    } else if (!inSel) pickOnly([target.id]);
    else if (ix.sel.length > 1 || ix.wsel.length) only = target.id;
    ix.drag = { mode: 'move', start: p, bases: ix.sel.map(byId).filter(isR), moved: false, toggle, only, continuous: p.x < 0 || p.x > W };
    repaint();
  };

  const onMove = (e: React.PointerEvent) => {
    const d = drawRef.current;
    if (!d || !fromLayer(e) || (ix.pid !== null && e.pointerId !== ix.pid)) return;
    const p = toMM(e);
    if (layer.current && d.tool === 'select' && !ix.drag && !ix.marquee) layer.current.style.cursor = hoverCursor(p, e.pointerType === 'touch' ? 2.4 : 1.2);
    const pr = ix.press;
    if (pr && ix.drawing) {
      // 누른 채 끌기: 그 점에서 끄는 쪽으로 나가는 손잡이, 맞은편으로 들어오는 손잡이(곡선). ⇧는 45°마다.
      if (!pr.moved && dist(p, pr.p) * pxPerMm() < CURVE_PX) return;
      pr.moved = true;
      const q = e.shiftKey ? constrain(p, pr.p, false, true) : p;
      const v = { x: q.x - pr.p.x, y: q.y - pr.p.y };
      ix.drawing.cs[pr.i] = [{ x: -v.x, y: -v.y }, v];
      ix.cursor = null;
      return repaint();
    }
    if (ix.drawing) {
      ix.cursor = drawPoint(p, e);
      return repaint();
    }
    if (ix.box) {
      const a = ix.box.a;
      ix.box.b = e.shiftKey ? square(a, p) : snapPt(p, new Set(), [], { x: true, y: true }, e, (n) => boxOf(a, n));
      if (e.shiftKey) ix.guides = null;
      return repaint();
    }
    const m = ix.marquee;
    if (m) {
      m.b = p;
      if (!m.moved && dist(m.a, m.b) * pxPerMm() < MARQUEE_PX) return;
      m.moved = true;
      const rect = boxOf(m.a, m.b);
      ix.sel = [...new Set([...m.base, ...resolved.filter((r) => touches(r, rect, th)).map((r) => r.id)])];
      ix.wsel = [...new Set([...m.wbase, ...wboxes().filter((w) => intersects(w.b, rect)).map((w) => w.id)])];
      return repaint();
    }
    const g = ix.drag;
    if (!g) return;
    let dx = p.x - g.start.x;
    let dy = p.y - g.start.y;
    if (!g.moved && Math.hypot(dx, dy) < 0.3) return;
    g.moved = true;
    if (g.mode === 'move') {
      // ⇧: 가로 · 세로 한 방향으로만
      let lock: 'x' | 'y' | undefined;
      if (e.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          dy = 0;
          lock = 'x';
        } else {
          dx = 0;
          lock = 'y';
        }
      }
      // ⌥: 원본은 그 자리에 두고 복사본을 끈다(원본 자리는 흐리게 남고, 원본에도 맞춰 붙는다)
      g.copy = e.altKey && !g.bases.some((b) => b.id === pending?.id);
      copyMode(g.copy, g.bases);
      [dx, dy] = snapBox(union(g.bases.map((b) => bboxOf(b, th))), dx, dy, new Set(g.bases.map((b) => b.id)), e, lock, g.copy ? g.bases.map((b) => bboxOf(b, th)) : []);
      g.d = { x: dx, y: dy };
      ix.drafts = new Map(g.bases.map((b) => [b.id, translate(b, dx, dy)]));
      return repaint();
    }
    const b = g.base;
    const skip = new Set([b.id]);
    let next: Resolved | null = null;
    if (g.mode === 'point' && b.t === 'path') {
      const nb = b.pts[g.i - 1] ?? b.pts[g.i + 1] ?? null;
      const q0 = constrain(p, nb, !!b.o, e.shiftKey);
      const with_ = (n: XY) => ({ ...b, pts: b.pts.map((x, i) => (i === g.i ? n : x)) });
      const q = e.shiftKey ? q0 : snapPt(q0, skip, b.pts.filter((_, i) => i !== g.i), freeOf(q0, nb, !!b.o), e, (n) => bboxOf(with_(n), th));
      if (e.shiftKey) ix.guides = null;
      next = with_(q);
    } else if ((g.mode === 'corner' || g.mode === 'side') && b.t === 'path') {
      const q=snapPt(p,skip,[],{x:g.mode==='corner'||g.i%2===1,y:g.mode==='corner'||g.i%2===0},e);
      next=resizePath(b,g.i,q,g.mode==='side');
    } else if ((g.mode === 'corner' || g.mode === 'side') && b.t === 'text' && b.frame) {
      const frame = {...b, t: b.frame, b: {x: b.a.x + b.bw, y: b.a.y + th(b.id)}};
      const q = snapPt(p, skip, [], {x: g.mode === 'corner' || g.i % 2 === 1, y: g.mode === 'corner' || g.i % 2 === 0}, e);
      const resized = g.mode === 'corner' ? moveCorner(frame, g.i, q) : moveSide(frame, g.i, q);
      if (resized.t === 'rect' || resized.t === 'ellipse') {
        const bounds = boxOf(resized.a, resized.b);
        next = {...b, a: {x:bounds.x,y:bounds.y}, bw: Math.max(1,bounds.w), bh: Math.max(1,bounds.h)};
      }
    } else if(g.mode === 'corner' && b.t === 'image') {
      const constrained=resizeImageCorner(b,g.i,p),corner=handles(constrained,th)[g.i];
      const q=snapPt(corner,skip,[],{x:true,y:true},e);
      const bounds=boxOf(b.a,b.b),ratio=b.aspect&&b.aspect>0?b.aspect:bounds.w/Math.max(.001,bounds.h);
      const sx=g.i===0||g.i===3?-1:1,sy=g.i<2?-1:1;
      const opposite=handles(b,th)[(g.i+2)%4];
      let target=q;
      if(q.x!==corner.x)target={x:q.x,y:opposite.y+sy*Math.abs(q.x-opposite.x)/ratio};
      else if(q.y!==corner.y)target={x:opposite.x+sx*Math.abs(q.y-opposite.y)*ratio,y:q.y};
      const resized=resizeImageCorner(b,g.i,target);
      next=resized;
      const actual=handles(resized,th)[g.i];
      ix.guides=snapOff(e)?null:coordGuides(bboxOf(resized,th),[actual.x],[actual.y],snapTargets(skip),[]);
    } else if (g.mode === 'corner' && (b.t === 'rect' || b.t === 'ellipse')) {
      next = moveCorner(b, g.i, snapPt(p, skip, [], { x: true, y: true }, e, (n) => bboxOf(moveCorner(b, g.i, n), th)));
    } else if (g.mode === 'side' && (b.t === 'rect' || b.t === 'ellipse' || b.t === 'image')) {
      // 위 · 아래 변은 세로로만, 왼쪽 · 오른쪽 변은 가로로만
      next = moveSide(b, g.i, snapPt(p, skip, [], { x: g.i % 2 === 1, y: g.i % 2 === 0 }, e, (n) => bboxOf(moveSide(b, g.i, n), th)));
    } else if (g.mode === 'width' && b.t === 'text') {
      const q = snapPt({ x: p.x, y: b.a.y }, skip, [], { x: true, y: false }, e, (n) => ({ x: b.a.x, y: b.a.y, w: n.x - b.a.x, h: th(b.id) }));
      next = { ...b, bw: Math.max(6, q.x - b.a.x) };
    } else if (g.mode === 'ctrl' && b.t === 'path') {
      // 곡선 손잡이: 맞은편 손잡이도 같이(매끈하게), ⌥는 이 손잡이만, ⇧는 45°마다
      const q = e.shiftKey ? constrain(p, b.pts[g.i], false, true) : p;
      next = { ...b, cs: moveKnob(b, g.i, g.side ?? 1, q, !e.altKey) };
    }
    if (next) ix.drafts = new Map([[b.id, next]]);
    repaint();
  };

  const onUp = (e: React.PointerEvent) => {
    if (!fromLayer(e) || (ix.pid !== null && e.pointerId !== ix.pid)) return;
    ix.pid = null;
    const p = toMM(e);
    // 그리는 중 누른 점을 놓음: 끌었으면 곡선 손잡이가 그대로 남고, 다음 점을 기다린다
    if (ix.press) {
      ix.press = null;
      if (ix.drawing) return repaint();
    }
    if (ix.box) return finishBox(ix.box.b); // 끌 때 이미 맞춤 · ⇧ 정사각형이 들어가 있다
    const m = ix.marquee;
    if (m) {
      ix.marquee = null;
      if (!m.moved) {
        // 그냥 누름: 위젯 위면 그 위젯을 고르고(⇧는 넣었다 빼기), 아니면 고름 풀기
        const w = wboxes().find((x) => inBox(p, x.b));
        if (w) {
          if (m.add) ix.wsel = ix.wsel.includes(w.id) ? ix.wsel.filter((x) => x !== w.id) : [...ix.wsel, w.id];
          else {
            ix.sel = [];
            ix.wsel = [w.id];
          }
          return repaint();
        }
        if (!m.add) pickOnly([]);
        // 글쓰기 화면에서 그림을 눌러 고치던 중이면: 빈 곳 누르기 = 글쓰기로 돌아가 그 자리에 커서
        if (!m.add && drawRef.current?.picked) {
          const { clientX, clientY } = e;
          setDraw(null);
          requestAnimationFrame(() => onCaret?.(clientX, clientY));
          return;
        }
      }
      return repaint();
    }
    const g = ix.drag;
    if (g) {
      ix.drag = null;
      const drafts = [...ix.drafts.values()];
      ix.drafts = new Map();
      ix.guides = null;
      copyMode(false, []);
      if (g.moved && drafts.length && g.mode === 'move' && g.copy && e.altKey && g.d) addCopies(g.bases, g.d.x, g.d.y);
      else if (g.moved && drafts.length) putGeometry(drafts);
      else if (g.mode === 'move') {
        if (g.toggle) { const ids = new Set(expandGroups(shapes.values(), [g.toggle])); ix.sel = ix.sel.filter((x) => !ids.has(x)); }
        else if (g.only) pickOnly([g.only]);
      }
      repaint();
    }
  };

  const selShapes = () => ix.sel.map((id) => shapes.get(id)).filter((s): s is Shape => !!s);

  // 고른 것 모두에, 그 그림에 맞는 것만: 색은 모두, 굵기 · 점선은 글상자 빼고, 직각 · 화살촉은 선, 채우기는 네모 · 원, 테두리는 글상자
  const fits = (s: Shape, k: string) =>
    s.t !== 'image' && (k === 'c' || ((k === 'w' || k === 'dash') && (s.t !== 'text' || !!s.frame)) || ((k === 'o' || k === 'head' || k === 'headScale') && s.t === 'path') || (k === 'fill' && (s.t === 'rect' || s.t === 'ellipse' || (s.t === 'text' && !!s.frame))) || (k === 'box' && s.t === 'text' && !s.frame));
  const update = (patch: Record<string, unknown> | ((s: Shape) => Record<string, unknown>)) => {
    const list = selShapes();
    if (!list.length) return;
    write(() => {
      for (const s of list) {
        const p = Object.entries(typeof patch === 'function' ? patch(s) : patch).filter(([k]) => fits(s, k)).map(([k,v]) => [s.t === 'text' && s.frame && k === 'c' ? 'stroke' : k, v] as [string,unknown]);
        if (!p.length) continue;
        let next = { ...s, ...Object.fromEntries(p) } as Shape;
        // 글상자 색은 안의 글 전체(자동 빨강 · 직접 칠한 색까지)
        if (next.t === 'text' && p.some(([k]) => k === 'c')) next = penWhole(next, next.c);
        shapes.set(s.id, clean(next));
      }
    });
  };

  // 글씨 크기 · 자간 · 행간: 고른 글상자 모두(글씨 크기는 고른 위젯도). 한 번의 ⌘Z로 되돌린다.
  const format = (k: FmtKey, dir: 1 | -1) => {
    const v = liveBox();
    const boxId = v?.dom.closest<HTMLElement>('.tbox')?.dataset.sid;
    if (v && !v.state.selection.empty && boxId && (boxId === editing || ix.sel.includes(boxId))) {
      const cmd = k === 'fs' ? sizeCmd(FMT.fs.step * dir) : k === 'ls' ? trackCmd(FMT.ls.step * dir) : leadingCmd(FMT.lh.step * dir);
      um?.stopCapturing();
      cmd(v.state, v.dispatch, v);
      um?.stopCapturing();
      v.focus();
      return;
    }
    const f = FMT[k];
    const texts = selShapes().filter((s): s is TextShape => s.t === 'text');
    const wids = k === 'fs' ? ix.wsel : [];
    if (!texts.length && !wids.length) return;
    um?.stopCapturing();
    if (wids.length) widgets?.scale(wids, dir);
    if (texts.length)
      ydoc.transact(() => {
        for (const s of texts) shapes.set(s.id, clean({ ...s, [k]: Math.round(clamp((s[k] ?? f.base) + f.step * dir, f.min, f.max) * 100) / 100 }));
      }, SHAPES);
    um?.stopCapturing();
    repaint();
  };

  // 형광펜: 글상자는 글 전체에, 네모 · 원은 채우기로. c가 없으면 지우기.
  const highlight = (c: string | null) => {
    const list = selShapes().filter((s) => s.t !== 'path');
    if (!list.length) return;
    write(() => {
      for (const s of list) {
        if (s.t === 'text' && !s.frame) shapes.set(s.id, clean(withEffects(s, [{ from: 0, to: textDoc(s).content.size }], c ? { hl: c } : {}, c ? [] : ['hl'])));
        else shapes.set(s.id, clean({ ...s, fill: c } as Shape));
      }
    });
  };

  // 고른 것 모두 지우기(위젯도). 그림과 위젯을 한 번의 ⌘Z로 되돌린다.
  const remove = () => {
    const ids = [...ix.sel];
    const wids = [...ix.wsel];
    if (!ids.length && !wids.length) return;
    um?.stopCapturing();
    if (wids.length) widgets?.remove(wids);
    if (ids.length) ydoc.transact(() => ids.forEach((id) => shapes.delete(id)), SHAPES);
    um?.stopCapturing();
    pickOnly([]);
    repaint();
  };

  // 고른 그림들을 dx · dy만큼 옮긴 복사본으로 넣고, 복사본을 고른다
  const addCopies = async (list: Resolved[], dx: number, dy: number, ls: Lines = lines) => {
    if (!list.length) return;
    try{for(const r of list)if(r.t==='image'&&r.dataUrl)await importImageSource(r.asset,r.dataUrl);}catch{host.toast('이미지를 붙여넣지 못했어요');return;}
    if(!layer.current)return;
    list=list.map(r=>{if(r.t!=='image')return r;const {dataUrl:_,...rest}=r;return rest;});
    const z0 = nextZ();
    const copies = copyGroups(list.map((r, i) => unresolve({ ...translate(r, dx, dy), id: newId(), z: z0 + i } as Resolved, ls)));
    write(() => copies.forEach((s) => shapes.set(s.id, clean(s))));
    pickOnly(copies.map((s) => s.id));
    repaint();
  };
  const groupSelection = (ungroup = false) => {
    const ids = expandGroups(shapes.values(), ix.sel);
    ix.member = null;
    const list = ids.map((id) => shapes.get(id)).filter((s): s is Shape => !!s);
    if (ungroup ? !list.some((s) => s.group) : list.length < 2) {
      host.toast(ungroup ? '해제할 그룹을 골라 주세요' : '두 개 이상의 글상자 · 도형을 골라 주세요');
      return;
    }
    const group = newId();
    write(() => {
      for (const s of list) {
        const next = { ...s };
        if (ungroup) delete next.group;
        else next.group = group;
        shapes.set(s.id, clean(next));
      }
    });
    ix.sel = ids;
    ix.wsel = [];
    host.toast(ungroup ? '그룹을 해제했어요 (⌘Z로 되돌림)' : `${list.length}개를 그룹으로 묶었어요 (⌘⇧G로 해제)`);
    repaint();
  };
  const duplicate = () => addCopies(ix.sel.map(byId).filter(isR), 2, pitch);
  const arrangeSelection = (action: Arrange) => {
    const rs = ix.sel.map(byId).filter(isR);
    write(() => arrangeSelected(rs, action, th).forEach(r => shapes.set(r.id, clean(unresolve(r, lines)))));
    repaint();
  };

  const reorder = (front:boolean) => {
    const selected=all.filter(s=>ix.sel.includes(s.id));
    const z=front?Math.max(0,...all.map(s=>s.z))+1:Math.min(0,...all.map(s=>s.z))-selected.length;
    write(()=>selected.forEach((s,i)=>shapes.set(s.id,{...s,z:z+i})));repaint();
  };
  const nudge = (dx: number, dy: number) => {
    const rs = ix.sel.map(byId).filter(isR);
    if (rs.length) write(() => rs.forEach((r) => shapes.set(r.id, clean(unresolve(translate(r, dx, dy), lines)))));
  };

  // 복사: 클립보드에는 글상자 글(트리 모양 그대로, 다른 앱에 붙이면 이 글)과 그림 데이터(ayun pad에서 그림으로 붙음)를 함께
  const copySel = () => {
    const rs = ix.sel.map(byId).filter(isR);
    if (!rs.length) return false;
    const texts = rs.filter((r) => r.t === 'text').map((r) => clipboardTextSerializer(new Slice(textDoc(r as Resolved & { t: 'text' }).content, 0, 0)));
    copyShapes(clean(rs.map(r=>r.t==='image'?{...r,dataUrl:peekImageSource(r.asset)}:r)), texts.filter((t) => t.trim()).join('\n\n') || `(ayun pad 그림 ${rs.length}개)`);
    host.toast(`그림 ${rs.length}개 복사 · ⌘V로 붙여넣기`);
    return true;
  };
  // 종이에서 지금 화면에 보이는 부분(mm)
  const visibleMM = (): Box | null => {
    const el = layer.current;
    if (!el) return null;
    const r = el.getBoundingClientRect();
    const d = el.closest('.desk')?.getBoundingClientRect();
    const left = Math.max(r.left, d?.left ?? 0, 0);
    const top = Math.max(r.top, d?.top ?? 0, 0);
    const right = Math.min(r.right, d?.right ?? innerWidth, innerWidth);
    const bot = Math.min(r.bottom, d?.bottom ?? innerHeight, innerHeight);
    if (right - left < 4 || bot - top < 4) return null;
    const a = toMM({ clientX: left, clientY: top });
    const b = toMM({ clientX: right, clientY: bot });
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  };
  // 붙여넣기. at(본문 글 커서 자리)이 있으면 그 자리에, 없으면 원래 자리에서 3mm씩 비켜서 —
  // 그 자리가 화면 밖이면(다른 데로 스크롤 · 다른 노트) 지금 보이는 곳 가운데에(안 보이는 데 붙어서 여러 번 누르지 않게)
  const pasteShapes = (list: Resolved[], at: XY | null) => {
    if (!list.length) return;
    const fresh = measureLines(src, editor, pitch);
    const b = union(list.map((r) => bboxOf(r, th)))!;
    const fitX = (x: number) => clamp(x, 0, Math.max(0, W - b.w));
    let dx: number;
    let dy: number;
    if (at) {
      dx = fitX(at.x) - b.x;
      dy = Math.max(0, at.y) - b.y;
    } else {
      clip.n += 1;
      dx = 3 * clip.n;
      dy = 3 * clip.n;
      const v = visibleMM();
      if (v && !inBox({ x: b.x + dx + b.w / 2, y: b.y + dy + Math.min(b.h, v.h) / 2 }, v)) {
        dx = fitX(v.x + v.w / 2 - b.w / 2) - b.x;
        dy = Math.max(0, v.y + Math.max(4, v.h / 2 - b.h / 2)) - b.y;
      }
    }
    addCopies(list, dx, dy, fresh);
    if (!drawRef.current) setDraw({ tool: 'select', picked: true }); // 붙인 것을 고른 채로(바로 옮기기 · 지우기)
  };
  // 그리기 중에 글을 붙여 넣으면 화면 가운데에 글상자로
  const pasteText = (text: string, html = '') => {
    const L = layer.current?.getBoundingClientRect();
    const y = L ? clamp((window.innerHeight / 2 - L.top) / pxPerMm(), 0, Math.max(0, H - pitch)) : 10;
    const x = 8;
    const t = text.replace(/\r/g, '');
    const doc=pastedNoteDoc(t,html);
    const s: Shape = { id: newId(), t: 'text', a: anchorAt({ x, y }, lines), bw: Math.max(8, Math.min(70, W - x - 2)), text: plainText(doc), doc: doc.toJSON(), c: 'k', w: DEFAULT_W, z: nextZ() };
    put(s);
    pickOnly([s.id]);
    if (!drawRef.current) setDraw({ tool: 'select', picked: true }); // 글쓰기 화면이면 붙인 것을 고른 채(바로 옮기기)
    repaint();
  };

  const selectAll = () => {
    pickOnly(resolved.map((r) => r.id));
    repaint();
  };

  const finishOrCancel = () => {
    if (ix.drawing) finishPath();
    ix.box = null;
    ix.history.clear();
    if (!ix.marquee?.writing) ix.marquee = null; // 글쓰기 화면의 사각형 고르기는 그대로(화면을 다시 그릴 때마다 불린다)
    ix.guides = null;
  };

  const historyDraft = (redo:boolean) => {
    if (!drawRef.current || readRef.current || !ix.history.active) return false;
    const next=ix.history.step(redo,{drawing:ix.drawing,box:ix.box});
    if(next) {ix.drawing=next.drawing;ix.box=next.box;}
    ix.press=null;ix.cursor=null;ix.guides=null;ix.last=null;
    repaint();return true;
  };
  const draftHistoryRef=useRef(historyDraft);draftHistoryRef.current=historyDraft;
  useEffect(()=>{
    const on=(e:Event)=>{if(draftHistoryRef.current(!!(e as CustomEvent<{redo:boolean}>).detail?.redo))e.preventDefault();};
    window.addEventListener(DRAWING_HISTORY_EVENT,on);
    return()=>window.removeEventListener(DRAWING_HISTORY_EVENT,on);
  },[]);

  // 그리기 중 키: 도구 V A L R O S T, H 직각, Q 고정, [ ] 굵기, ⌥색 / ⌥⇧색 형광펜 · 채우기, ⌥, ⌥. 자간, ⌥⇧, ⌥⇧. 행간, ⌘⇧, ⌘⇧. 글씨 크기,
  // ⌘A 모두 고르기, ⌘C ⌘X ⌘V, ⌫ 지우기(그리는 중이면 마지막 점), Enter · Esc 끝내기
  useEffect(() => {
    if (!draw) {
      finishOrCancel();
      return;
    }
    const onKey = (e: KeyboardEvent) => {
      if(document.querySelector('dialog.image-editor[open],dialog.math-editor[open]'))return;
      if(e.key==='Escape'&&document.querySelector('.top [data-top-menu][aria-expanded="true"]'))return;
      const t = e.target as HTMLElement | null;
      if (t?.closest('.arrange-menu, .reference-popover') || (e.key === 'Escape' && document.querySelector('.arrange-menu'))) return;
      // A double-click enters the member's text editor with a collapsed caret.
      // With no selected text, Copy still means the selected group member.
      const memberBox = ix.member && t?.closest('.tb-edit') ? liveBox() : null;
      if (memberBox?.state.selection.empty && (keyId(e) === 'mod+KeyC' || keyId(e) === 'mod+KeyX')) {
        if (copySel()) {
          e.preventDefault(); e.stopImmediatePropagation();
          if (keyId(e) === 'mod+KeyX') remove();
        }
        return;
      }
      if (t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable)) return;
      const d = drawRef.current;
      if (!d) return;
      // 한 번 넣기(＋ 넣기 › 글상자 · /글상자): 종이를 누르기 전까지는 Esc(그만두기)만
      if (d.quick) {
        if (e.code === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          setDraw(null);
        }
        return;
      }
      const id = keyId(e);
      const code = e.code;
      const sel = selShapes();
      const any = sel.length > 0 || ix.wsel.length > 0;
      let handled = true;
      if (TOOL_KEYS[id]) {
        finishOrCancel();
        setDraw({ tool: TOOL_KEYS[id], picked: false });
      } else if (id === 'KeyH') setDraw({ ortho: !d.ortho }); // 앞으로 그릴 방식(이미 그린 화살표는 막대의 '직각')
      else if (id === 'KeyQ') setDraw({ lock: !d.lock });
      else if (id === 'BracketLeft' || id === 'BracketRight') {
        const w = stepW(sel.find((s) => s.t !== 'text' || !!s.frame)?.w ?? d.w, id === 'BracketRight' ? 1 : -1);
        setDraw({ w });
        update({ w });
      } else if (id === 'alt+Comma' || id === 'alt+Period') format('ls', id === 'alt+Period' ? 1 : -1);
      else if (id === 'alt+shift+Comma' || id === 'alt+shift+Period') format('lh', id === 'alt+shift+Period' ? 1 : -1);
      else if (id === 'mod+shift+Comma' || id === 'mod+shift+Period') format('fs', id === 'mod+shift+Period' ? 1 : -1);
      else if (id.startsWith('alt+shift+') && (PEN_CODES[code] || code === 'KeyX')) highlight(code === 'KeyX' ? null : PEN_CODES[code]);
      else if (id.startsWith('alt+') && !id.startsWith('alt+shift') && PEN_CODES[code]) {
        setDraw({ c: PEN_CODES[code] });
        update({ c: PEN_CODES[code] });
      } else if (id === 'alt+KeyA' && sel.some((s) => s.t === 'text')) {
        // 고른 글상자: 자동 색(직접 칠한 색을 걷어 꺾쇠 줄 · 대제목은 다시 자동 빨강)
        const texts = sel.filter((s): s is TextShape => s.t === 'text');
        write(() => texts.forEach((s) => shapes.set(s.id, clean(penWhole(s, null)))));
      } else if (id === 'alt+KeyO' && sel.some((s) => s.t === 'text')) {
        // 고른 글상자: 글 전체에 동그라미(이미 있으면 걷기)
        const texts = sel.filter((s): s is TextShape => s.t === 'text');
        write(() => texts.forEach((s) => shapes.set(s.id, clean(wholeBox(s, circleCmd) ?? s))));
      } else if (id === 'alt+KeyD') {
        finishOrCancel();
        setDraw(null);
      } else if (code === 'Backspace' || code === 'Delete') {
        const n = ix.node;
        const np = n && sel.length === 1 && sel[0].id === n.id ? byId(n.id) : undefined;
        if (ix.history.active) {
          historyDraft(false);
        } else if (n && np?.t === 'path' && n.i < np.pts.length) {
          // 고른 점 하나만 빼고 앞뒤를 잇는다(점이 둘뿐이면 경로째 지움)
          ix.node = null;
          if (np.pts.length > 2) put(unresolve({ ...np, ...removePoint(np, n.i) }, lines));
          else remove();
          repaint();
        } else remove();
      } else if (id === 'mod+KeyG') groupSelection();
      else if (id === 'mod+shift+KeyG') groupSelection(true);
      else if (id === 'mod+KeyD') duplicate();
      else if (id === 'mod+KeyA') selectAll();
      else if (id === 'mod+KeyC') handled = copySel();
      else if (id === 'mod+KeyX') {
        handled = copySel();
        if (handled) remove();
      } else if (id === 'mod+KeyV') {
        // 진짜 붙여넣기(paste 이벤트)가 오면 거기서, 안 오는 브라우저면 잠시 뒤 이 탭에서 복사해 둔 그림으로
        pasted.current = false;
        setTimeout(() => {
          if (!pasted.current && clip.shapes) pasteShapes(clip.shapes, null);
        }, 80);
        handled = false;
      } else if (id === 'mod+KeyZ') { if (!historyDraft(false)) um?.undo(); }
      else if (id === 'mod+shift+KeyZ' || id === 'mod+KeyY') { if (!historyDraft(true)) um?.redo(); }
      else if (code === 'Enter' || code === 'NumpadEnter') {
        // 그리는 중: 마지막으로 찍은 점을 끝점으로(점이 둘 이상일 때)
        if (ix.drawing) {
          if (ix.drawing.pts.length >= 2) finishPath();
        }
        else if (sel.length === 1 && sel[0].t === 'text') focusBox(sel[0].id);
      } else if (code === 'Escape') {
        if (ix.drawing) cancelPath(); // 그리던 선 · 화살표는 버린다
        else if (ix.box || ix.marquee) finishOrCancel();
        else if (ix.node) ix.node = null; // 고른 점부터 풀고(그다음 ⌫는 경로째), 한 번 더 누르면 고름을 푼다
        else if(ix.pathEdit){ix.pathEdit=null;ix.node=null;if(ix.member)exitMember();}
        else if (ix.member) exitMember();
        else if (any) pickOnly([]);
        else setDraw(null);
        repaint();
      } else if (/^(shift\+)?Arrow(Up|Down|Left|Right)$/.test(id) && sel.length) {
        const s = id.startsWith('shift') ? 5 : 0.5;
        const k = id.replace('shift+', '');
        nudge(k === 'ArrowLeft' ? -s : k === 'ArrowRight' ? s : 0, k === 'ArrowUp' ? -s : k === 'ArrowDown' ? s : 0);
      } else handled = false;
      if (handled) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  });

  // 붙여넣기(글쓰기 화면에서도 늘). 클립보드에 그림이 있으면:
  // 본문 글 커서 → 그 자리에 그림으로, 글상자 안 → 그 글상자가 내용으로 붙인다(TextBox), 그리기 · 고른 상태 → 종이에.
  // 그림이 아니면 그리기 중 종이에 붙인 글만 새 글상자로, 나머지는 원래대로(본문 · 입력 칸).
  const [imageDrop,setImageDrop]=useState<XY|null>(null);
  const imageFiles=(data:DataTransfer|null)=>{if(!data)return [];const files=Array.from(data.files);if(!files.length)for(const item of Array.from(data.items)){const file=item.kind==='file'?item.getAsFile():null;if(file)files.push(file);}return files.filter(f=>f.type.startsWith('image/'));};
  const insertImages=async(files:File[],at:XY|null)=>{
    try{
      const prepared=[];
      for(const file of files)prepared.push({file,asset:await prepareImage(file)});
      if(!layer.current||readRef.current)return;
      const fresh=measureLines(src,editor,pitch),v=visibleMM();
      // Images join the same insertion stack as text, equations and drawings.
      // Read the live map after decoding so concurrent insertions stay below.
      const top=Math.max(0,...Array.from(shapes.values()).map(s=>s.z))+1;
      const added=prepared.map(({file,asset},i)=>{
        const scale=Math.min(1,80/asset.width,100/asset.height),w=asset.width*scale,h=asset.height*scale;
        const p=at??{x:Math.max(0,(v?.x??0)+(v?.w??W)/2-w/2),y:Math.max(0,(v?.y??0)+Math.max(4,(v?.h??100)/2-h/2))};
        const a={x:p.x+i*3,y:p.y+i*3};
        return {id:newId(),t:'image' as const,asset:asset.id,aspect:asset.width/asset.height,name:file.name,a:anchorAt(a,fresh),b:anchorAt({x:a.x+w,y:a.y+h},fresh),z:top+i,c:'k',w:DEFAULT_W};
      });
      write(()=>added.forEach(s=>shapes.set(s.id,s)));pickOnly(added.map(s=>s.id));
      (document.activeElement as HTMLElement|null)?.blur();setEditing(null);setDraw({tool:'select',picked:true});repaint();
    }catch(error){host.toast(error instanceof Error?error.message:'이미지를 넣지 못했어요');}
  };
  const imageInputRef=useRef({insertImages,toMM});imageInputRef.current={insertImages,toMM};
  useEffect(()=>{
    const desk=src.closest('.desk');if(!desk)return;
    const filesDragged=(e:DragEvent)=>!!e.dataTransfer&&(imageFiles(e.dataTransfer).length>0||Array.from(e.dataTransfer.items).some(i=>i.kind==='file'&&(!i.type||i.type.startsWith('image/'))));
    const over=(event:Event)=>{const e=event as DragEvent;if(readRef.current||!filesDragged(e))return;e.preventDefault();e.stopPropagation();e.dataTransfer!.dropEffect='copy';setImageDrop(imageInputRef.current.toMM(e));};
    const leave=(event:Event)=>{const e=event as DragEvent;if(!e.relatedTarget||!desk.contains(e.relatedTarget as Node))setImageDrop(null);};
    const drop=(event:Event)=>{const e=event as DragEvent;setImageDrop(null);const files=imageFiles(e.dataTransfer);if(readRef.current||!files.length)return;e.preventDefault();e.stopPropagation();void imageInputRef.current.insertImages(files,imageInputRef.current.toMM(e));};
    desk.addEventListener('dragover',over,true);desk.addEventListener('dragleave',leave,true);desk.addEventListener('drop',drop,true);
    return()=>{desk.removeEventListener('dragover',over,true);desk.removeEventListener('dragleave',leave,true);desk.removeEventListener('drop',drop,true);};
  },[src]);
  useEffect(() => {
    const on = (event: Event) => {
      const source = (event as CustomEvent<string>).detail;
      if (readRef.current || !/^data:image\/(png|jpeg|webp|gif|bmp);base64,/.test(source)) return;
      void fetch(source).then(r => r.blob()).then(blob => imageInputRef.current.insertImages([new File([blob], '수식 캡처.png', {type:blob.type})], null));
    };
    window.addEventListener('ayunpad-insert-image', on);
    return () => window.removeEventListener('ayunpad-insert-image', on);
  }, []);
  const pasteRef = useRef<(e: ClipboardEvent) => void>(() => undefined);
  pasteRef.current = (e: ClipboardEvent) => {
    if(document.querySelector('dialog.image-editor[open],dialog.math-editor[open]'))return;
    if (readRef.current) return; // 읽기 모드: 노트에 붙이지 않는다(입력 칸에는 원래대로)
    const t = e.target as HTMLElement | null;
    const files=imageFiles(e.clipboardData);
    if(files.length){
      if(t?.closest('input,textarea,select,.reference-panel,.ref-panel')&&!t.closest('.tb-edit'))return;
      if(t?.isContentEditable&&!t.closest('.tb-edit')&&!editor.contains(t))return;
      e.preventDefault();e.stopImmediatePropagation();pasted.current=true;
      const box=liveBox();const c=box?.hasFocus()?box.coordsAtPos(box.state.selection.head):null;
      void insertImages(files,c?toMM({clientX:c.left,clientY:c.top}):null);return;
    }
    const inTextBox=!!t?.closest?.('.tb-edit');
    if(inTextBox){const list=shapesIn(e.clipboardData);if(list?.length&&(list.some(r=>r.t==='image')||(ix.member&&liveBox()?.state.selection.empty))){e.preventDefault();e.stopImmediatePropagation();pasted.current=true;pasteShapes(list,null);}return;}
    const editable = !!t && (t.tagName === 'TEXTAREA' || t.tagName === 'INPUT' || t.tagName === 'SELECT' || t.isContentEditable);
    const inBody = !!t && editor.contains(t) && !t.closest('.wg');
    const list = shapesIn(e.clipboardData);
    if (list) {
      if (editable && !inBody) return; // 다른 입력 칸에는 글(text/plain)로
      e.preventDefault();
      e.stopPropagation();
      pasted.current = true;
      const c = inBody ? caretXY?.() : null;
      pasteShapes(list, c ? toMM({ clientX: c.x, clientY: c.y }) : null);
      repaint();
      return;
    }
    // 그리기 중이거나, 종이에 바로 쓰지 않는데 커서가 아무 데도 없으면: 붙인 글은 새 글상자로
    if ((!drawRef.current && paperRef.current) || editable) return;
    e.preventDefault();
    pasted.current = true;
    const text = e.clipboardData?.getData('text/plain') ?? '';
    if (text.trim()) pasteText(text,e.clipboardData?.getData('text/html')??'');
    else if (clip.shapes) pasteShapes(clip.shapes, null);
  };
  useEffect(() => {
    const on = (e: ClipboardEvent) => pasteRef.current(e);
    document.addEventListener('paste', on, true);
    const forget = forgetOnOtherCopy();
    return () => {
      document.removeEventListener('paste', on, true);
      forget();
    };
  }, []);

  // 읽기 모드로 바뀌면 고치던 글상자 · 고른 그림 · 그리기를 끝낸다
  useEffect(() => {
    if (!reading) return;
    setImageEditing(null);
    setEditing(null);
    setPending(null);
    ix.sel = [];
    ix.wsel = [];
    ix.marquee = null;
    ix.drag = null;
    ix.pid = null;
    if (drawRef.current) setDraw(null);
    repaint();
  }, [reading]); // eslint-disable-line react-hooks/exhaustive-deps

  // 글상자에서 커서가 빠지면: 빈 글상자는 지운다
  const doneText = (id: string) => {
    setEditing((cur) => (cur === id ? null : cur));
    if (pending?.id === id) {
      setPending(null);
      return;
    }
    const s = shapes.get(id);
    if (s?.t === 'text' && !s.frame && !hasBoxContent(textDoc(s))) write(() => shapes.delete(s.id));
    repaint();
  };

  // 지워진 위젯은 고름에서 뺀다
  const wsel = draw && ix.wsel.length ? wboxes().filter((w) => ix.wsel.includes(w.id)) : [];
  if (draw && ix.wsel.length !== wsel.length) ix.wsel = wsel.map((w) => w.id);
  const selRs = ix.sel.map(byId).filter(isR);
  // 그림을 눌러 고치던 중 고른 게 없어지면(지우기 · Esc · 되돌리기 · 빈 곳 끌기) 글쓰기 화면으로
  useEffect(() => {
    if (draw?.picked && !ix.sel.length && !ix.wsel.length && !ix.marquee && !ix.drag) setDraw(null);
  });
  // 그리는 중인 경로 미리 보기(마지막 점에서 마우스까지 · 곡선 손잡이째)
  const dr = ix.drawing;
  const preview = dr && dr.pts.length ? pathGeom({ pts: ix.cursor ? [...dr.pts, ix.cursor] : dr.pts, cs: ix.cursor ? [...dr.cs, null] : dr.cs, o: draw?.ortho, w: draw?.w ?? DEFAULT_W }).d : null;
  const lastCs = dr?.cs[dr.cs.length - 1];
  const one = selRs.length === 1 && !wsel.length ? selRs[0] : undefined;
  const hs = draw && one ? selectionHandles(one) : [];
  const handleBox = one?.t==='path' && ix.pathEdit!==one.id ? bboxOf(one,th) : null;
  const hsz = handleBox ? Math.min(1.5,Math.max(.7,Math.min(handleBox.w,handleBox.h)/5)) : 1.5;
  const ks = draw && one?.t === 'path' && ix.pathEdit===one.id ? knobs(one) : []; // 고른 경로의 곡선 손잡이
  const nodeOn = (i: number) => !!one && one.t === 'path' && ix.node?.id === one.id && ix.node.i === i;
  const selBoxes = draw ? [...selRs.map((r) => bboxOf(r, th)), ...wsel.map((w) => w.b)] : [];
  const group = selBoxes.length > 1 ? union(selBoxes) : null;
  const mq = ix.marquee?.moved ? boxOf(ix.marquee.a, ix.marquee.b) : null;
  const guides = reading?null:tableGuides.current??ix.guides;

  const editingImage=imageEditing?shapes.get(imageEditing):null;
  const applyImageEdit=(edit:ImageEdit,aspect:number)=>{
    const current=imageEditing?byId(imageEditing):null;
    if(current?.t!=='image'||reading){setImageEditing(null);return;}
    const old=imageEdit(current.edit),b=boxOf(current.a,current.b);
    let unitW=b.w/old.crop.w,unitH=b.h/old.crop.h;
    const swapped=(old.turn%2)!==(edit.turn%2);
    if(swapped)[unitW,unitH]=[unitH,unitW];
    const x=swapped?b.x:Math.max(0,b.x+(edit.crop.x-old.crop.x)*unitW);
    const y=swapped?b.y:Math.max(0,b.y+(edit.crop.y-old.crop.y)*unitH);
    const updated={...current,edit,aspect,a:{x,y},b:{x:x+Math.max(.5,unitW*edit.crop.w),y:y+Math.max(.5,unitH*edit.crop.h)}};
    um?.stopCapturing();write(()=>shapes.set(current.id,clean(unresolve(updated,lines))));um?.stopCapturing();
    setImageEditing(null);repaint();
  };
  return (
    <div
      ref={layer}
      className={`shapes-layer${draw ? ` on tool-${draw.tool}` : ''}`}
      onPointerDown={draw ? onDown : undefined}
      onPointerMove={draw ? onMove : undefined}
      onPointerUp={draw ? onUp : undefined}
      onPointerCancel={draw ? onUp : undefined}
      onDoubleClick={(e) => {
        if (reading || !fromLayer(e) || (e.target as Element).closest('.tbox') || (draw && draw.tool !== 'select')) return;
        e.preventDefault();
        const p = toMM(e);
        const target = topHit(p, 1.2) ?? [...resolved].reverse().find(r => (r.t === 'rect' || r.t === 'ellipse') && hit({ ...r, fill: 'k' }, p, 1.2, th));
        if (target) {
          enterMember(target.id);
          if(target.t==='path' && ix.pathEdit!==target.id){pickOnly([target.id]);ix.pathEdit=target.id;ix.node=null;}
          if(target.t==='image'){setImageEditing(target.id);ix.drag=null;ix.pid=null;}
          if (target.t === 'rect' || target.t === 'ellipse') editShape(target.id); else repaint();
        }
      }}
    >
      {editingImage?.t==='image'&&!reading&&<ImageEditor key={editingImage.id} image={editingImage} onClose={()=>setImageEditing(null)} onApply={applyImageEdit} onMath={source=>{
        const image=editingImage;
        setImageEditing(null);
        openEquation({image:source,apply:(latex,display)=>{
          if(readRef.current||shapes.get(image.id)!==image)return;
          const r=byId(image.id);if(!r||r.t!=='image')return;
          const doc=schema.node('doc',null,[schema.node('line',null,[schema.nodes.equation.create({latex,display})])]);
          put({id:image.id,t:'text',a:image.a,bw:Math.max(12,Math.abs(r.b.x-r.a.x)),c:'k',w:image.w,z:image.z,group:image.group,text:latex,doc:doc.toJSON()});
          pickOnly([image.id]);repaint();
        }});
      }}/>}
      <svg className="shapes-svg" style={{zIndex:resolved.length+2}} viewBox={`0 0 ${W.toFixed(3)} ${H.toFixed(3)}`} preserveAspectRatio="xMinYMin meet" aria-hidden="true">
        {ix.drag?.mode === 'move' && ix.drag.copy && ix.drag.moved &&
          ix.drag.bases.map((b) =>
            b.t === 'text' ? null : (
              <g key={`ghost-${b.id}`} className="sh-ghost">
                <ShapeSvg r={{ ...b, id: `ghost-${b.id}` }} />
              </g>
            ),
          )}
        {preview && <path className="sh-ui sh-preview" d={preview} fill="none" stroke={strokeOf(draw?.c ?? 'k')} strokeWidth={draw?.w ?? DEFAULT_W} strokeLinejoin="round" strokeLinecap="round" strokeOpacity={0.75} />}
        {dr && lastCs && (
          <Knobs at={dr.pts[dr.pts.length - 1]} c={lastCs} />
        )}
        {dr?.pts.map((p, i) => <circle key={i} className="sh-ui" cx={p.x} cy={p.y} r={0.55} fill="#fff" stroke="#0064e8" strokeWidth={0.2} />)}
        {ix.box && draw && (
          <ShapeSvg r={draw.tool === 'star'
            ? {id:'draft',t:'path',...handwrittenStar(ix.box.a,ix.box.b),head:0,c:draw.c,w:draw.w,z:0}
            : {id:'draft',t:draw.tool === 'ellipse' ? 'ellipse' : 'rect',a:ix.box.a,b:ix.box.b,c:draw.c,w:draw.w,z:0}} />
        )}
        {selBoxes.map((b, i) => (
          <SelBox key={i} b={b} />
        ))}
        {!draw &&
          [...new Set([...(caught ?? []), ...(ix.marquee?.writing ? (ix.marquee.hits ?? []) : [])])].map((id) => {
            const r = byId(id);
            if (!r) return null;
            const b = bboxOf(r, th);
            return <rect key={`c-${id}`} className="sh-ui sh-caught" x={b.x - 0.8} y={b.y - 0.8} width={b.w + 1.6} height={b.h + 1.6} />;
          })}
        {group && <rect className="sh-ui sh-group" x={group.x - 1.4} y={group.y - 1.4} width={group.w + 2.8} height={group.h + 2.8} />}
        {one?.t === 'path' &&
          ks.map((k) => (
            <line key={`kl${k.i}-${k.side}`} className="sh-ui sh-knobline" x1={one.pts[k.i].x} y1={one.pts[k.i].y} x2={k.at.x} y2={k.at.y} />
          ))}
        {hs.map((h, i) => (
          <rect key={i} style={{cursor:one?.t==='path'&&ix.pathEdit===one.id?'move':one?.t==='text'&&!one.frame?'ew-resize':['nwse-resize','nesw-resize','nwse-resize','nesw-resize','ns-resize','ew-resize','ns-resize','ew-resize'][i]}} className={`sh-ui sh-handle${one?.t === 'text' ? ' sh-text-width' : one?.t==='image'?' sh-image-handle':''}${nodeOn(i) ? ' on' : ''}`} x={h.x - hsz / 2} y={h.y - hsz / 2} width={hsz} height={hsz} rx={0.25} />
        ))}
        {ks.map((k) => (
          <circle key={`k${k.i}-${k.side}`} className="sh-ui sh-knob" cx={k.at.x} cy={k.at.y} r={0.65} />
        ))}
        {mq && <rect className="sh-ui sh-marquee" x={mq.x} y={mq.y} width={mq.w} height={mq.h} />}
        {guides && <GuideMarks g={guides} />}
      </svg>
      {guides?.gaps.map((m, i) => (
        <span
          key={`gl${i}`}
          className={`sh-ui sh-gaplabel${m.axis === 'y' ? ' v' : ''}`}
          style={m.axis === 'x' ? { left: `${(m.from + m.to) / 2}mm`, top: `${m.at}mm` } : { left: `${m.at}mm`, top: `${(m.from + m.to) / 2}mm` }}
        >
          {(m.to - m.from).toFixed(1)}mm
        </span>
      ))}
      {imageDrop&&<div className="sh-ui image-drop-guide" style={{left:`${imageDrop.x}mm`,top:`${imageDrop.y}mm`,zIndex:resolved.length+3}}>＋ 여기에 이미지 놓기</div>}
      <div ref={ghostRef} className="sh-ghosts" aria-hidden="true" />
      <div className="tboxes" style={{height:`${H}mm`}}>
        {resolved.map((r, index) =>
          r.t === 'text' ? (
            <TextBox
              key={r.id}
              r={r}
              layer={index+1}
              um={um}
              settings={settings}
              host={host}
              active={editing === r.id}
              autoFocus={autoFocusId.current === r.id}
              onSave={(doc) => {
                const s = shapes.get(r.id);
                if (s?.t === 'text') {
                  if(!s.frame&&!hasBoxContent(doc)&&textDoc(s).content.content.some(n=>n.type.name==='table')){write(()=>shapes.delete(s.id));setEditing(null);}
                  else putTyping({ ...s, doc: doc.toJSON(), text: plainText(doc) });
                }
                else if (pending?.id === r.id && hasBoxContent(doc)) {
                  // 첫 글자: 이때 저장(만든 것 + 첫 글자가 되돌리기 한 칸)
                  put({ ...pending, doc: doc.toJSON(), text: plainText(doc) });
                  setPending(null);
                }
              }}
              onFocus={() => {
                if (autoFocusId.current === r.id) autoFocusId.current = null;
                enterMember(r.id);
                if (drawRef.current) pickOnly([r.id]);
                setEditing(r.id);
              }}
              onBlur={() => doneText(r.id)}
              onDrag={(mode, e) => dragBox(mode, r.id, e)}
              onDelete={() => {
                if (pending?.id === r.id) setPending(null);
                else write(() => shapes.delete(r.id));
                setEditing(null);
              }}
              onPatch={(p) => {
                const s = shapes.get(r.id);
                if (s?.t === 'text') put({ ...s, ...p } as Shape);
                else if (pending?.id === r.id) setPending({ ...pending, ...p });
              }}
              selected={!!draw && ix.sel.length === 1 && ix.sel[0] === r.id && !ix.wsel.length}
              onPick={(e) => {
                if (drawRef.current) { e.stopPropagation(); onDown(e); }
                else pickShape(r.id, e);
              }}
              reading={!!reading}
            />
          ) : <svg key={r.id} className="shapes-svg shape-object" style={{zIndex:index+1}} viewBox={`0 0 ${W.toFixed(3)} ${H.toFixed(3)}`} preserveAspectRatio="xMinYMin meet" aria-hidden="true"><ShapeSvg r={r}/>{(!draw||draw.tool==='select')&&!reading&&<ShapeHit r={r} onPick={e=>{if(drawRef.current){e.stopPropagation();onDown(e);}else pickShape(r.id,e);}}/>}</svg>,
        )}
      </div>
      {draw &&
        !draw.quick &&
        createPortal(
          <DrawBar
            draw={draw}
            sel={selShapes()}
            pathEditing={!!one&&ix.pathEdit===one.id}
            exitPathEdit={()=>{ix.pathEdit=null;ix.node=null;repaint();}}
            member={!!ix.member}
            exitMember={exitMember}
            wcount={wsel.length}
            drawing={!!ix.drawing}
            setDraw={(p) => {
              if (!p || 'tool' in p) finishOrCancel(); // 도구를 바꾸거나 끝낼 때만(색 · 굵기 · 직각은 긋던 것에 이어서)
              setDraw(p && { ...p, picked: false }); // 막대에서 도구 · 설정을 고르면 그리기로 넘어간 것(null = 그리기 끝)
            }}
            history={(redo) => { if (!historyDraft(redo)) { if (redo) um?.redo(); else um?.undo(); } }}
            update={update}
            format={format}
            highlight={highlight}
            remove={remove}
            duplicate={duplicate}
            groupSelection={groupSelection}
            arrangeSelection={arrangeSelection}
            reorder={reorder}
            finish={finishPath}
            toTools={() => {
              pickOnly([]);
              setDraw({ picked: false }); // 글쓰기 화면에서 눌러 고치던 중이어도 그리기로 넘어간다
              repaint();
            }}
          />,
          document.body,
        )}
    </div>
  );
}

function square(a: XY, p: XY): XY {
  const s = Math.max(Math.abs(p.x - a.x), Math.abs(p.y - a.y));
  return { x: a.x + Math.sign(p.x - a.x || 1) * s, y: a.y + Math.sign(p.y - a.y || 1) * s };
}

function SelBox({ b }: { b: Box }) {
  const pad = 0.8;
  return <rect className="sh-ui sh-selbox" x={b.x - pad} y={b.y - pad} width={b.w + pad * 2} height={b.h + pad * 2} />;
}

// 스마트 보조선: 맞은 줄(분홍 실선), 같은 간격(양 끝 눈금 + 수치는 HTML로)
function GuideMarks({ g }: { g: Guides }) {
  const t = 0.9;
  return (
    <g className="sh-ui">
      {g.lines.map((l, i) => (
        <line key={`l${i}`} className="sh-guide" x1={l.x1} y1={l.y1} x2={l.x2} y2={l.y2} />
      ))}
      {g.gaps.map((m, i) =>
        m.axis === 'x' ? (
          <g key={`g${i}`}>
            <line className="sh-guide" x1={m.from} y1={m.at} x2={m.to} y2={m.at} />
            <line className="sh-guide" x1={m.from} y1={m.at - t} x2={m.from} y2={m.at + t} />
            <line className="sh-guide" x1={m.to} y1={m.at - t} x2={m.to} y2={m.at + t} />
          </g>
        ) : (
          <g key={`g${i}`}>
            <line className="sh-guide" x1={m.at} y1={m.from} x2={m.at} y2={m.to} />
            <line className="sh-guide" x1={m.at - t} y1={m.from} x2={m.at + t} y2={m.from} />
            <line className="sh-guide" x1={m.at - t} y1={m.to} x2={m.at + t} y2={m.to} />
          </g>
        ),
      )}
    </g>
  );
}

interface BarProps {
  pathEditing: boolean;
  exitPathEdit():void;
  member: boolean;
  exitMember(): void;
  draw: DrawState;
  sel: Shape[];
  wcount: number;
  drawing: boolean;
  setDraw(patch: Partial<DrawState> | null): void;
  history(redo: boolean): void;
  update(patch: Record<string, unknown> | ((s: Shape) => Record<string, unknown>)): void;
  format(k: FmtKey, dir: 1 | -1): void;
  highlight(c: string | null): void;
  remove(): void;
  duplicate(): void;
  groupSelection(ungroup?: boolean): void;
  arrangeSelection(action: Arrange): void;
  reorder(front:boolean):void;
  finish(): void;
  toTools(): void;
}

const alt = isMac ? '⌥' : 'Alt+';
const mod = isMac ? '⌘' : 'Ctrl+';


// 그리기 막대. 무엇이든 고르면 고른 것(여러 개면 모두)의 색 · 굵기 · 직각 · 화살촉 · 점선 · 글씨 · 형광펜 · 복제 · 지우기,
// 고른 게 없으면 새로 그릴 도구와 설정.
function DrawBar({ draw, sel, pathEditing, exitPathEdit, member, exitMember, wcount, drawing, setDraw, history, update, format, highlight, remove, duplicate, groupSelection, arrangeSelection, reorder, finish, toTools }: BarProps) {
  // 커서를 뺏지 않고, 누름이 그림 층(종이)으로 올라가지 않게
  const keep = (e: React.PointerEvent) => {
    // 단추는 편집 커서를 유지하고, 막대 자체의 스크롤바는 브라우저가 끌 수 있게 둔다.
    if ((e.target as Element).closest('button')) e.preventDefault();
    e.stopPropagation();
  };
  const n = sel.length + wcount;
  const paths = sel.filter((s): s is PathShape => s.t === 'path');
  const boxes = sel.filter((s): s is BoxShape | TextShape => s.t === 'rect' || s.t === 'ellipse' || (s.t === 'text' && !!s.frame));
  const texts = sel.filter((s): s is TextShape => s.t === 'text');
  const strokes = sel.filter((s) => s.t !== 'image' && (s.t !== 'text' || !!s.frame));
  const first = sel[0];
  const shapeColors = sel.some(s => s.t === 'text' && !!s.frame);
  const c = first?.t === 'text' && first.frame ? first.stroke ?? 'k' : first?.c ?? draw.c;
  const w = strokes[0]?.w ?? draw.w;
  const setW = (dir: 1 | -1) => {
    const v = stepW(w, dir);
    if (n) update({ w: v });
    else setDraw({ w: v });
  };
  const swatches = (
    <div className="dgroup swatches">
      {COLORS.map((k) => (
        <button
          key={k}
          type="button"
          className={c === k ? 'on' : ''}
          onClick={() => (n ? update({ c: k }) : setDraw({ c: k }))}
          title={`${PEN_NAME[k]}${shapeColors ? ' 테두리' : ''} (${alt}${k.toUpperCase()})`}
          aria-label={`${PEN_NAME[k]}${shapeColors ? ' 테두리' : ''}`}
        >
          <i style={{ background: strokeOf(k) }} />
        </button>
      ))}
    </div>
  );
  const width = (
    <div className="dgroup">
      <button type="button" onClick={() => setW(-1)} title="가늘게 ([) · 0.2 / 0.35 / 0.5 / 0.8mm" aria-label="가늘게">
        −
      </button>
      <span className="dval">{w.toFixed(2)}mm</span>
      <button type="button" onClick={() => setW(1)} title="굵게 (]) · 0.2 / 0.35 / 0.5 / 0.8mm" aria-label="굵게">
        +
      </button>
    </div>
  );
  const pair = (k: FmtKey, label: string, less: string, more: string, keys: string) => (
    <>
      <span className="dlab">{label}</span>
      <button type="button" onClick={() => format(k, -1)} title={`${less} (${keys},)`} aria-label={less}>
        −
      </button>
      <button type="button" onClick={() => format(k, 1)} title={`${more} (${keys}.)`} aria-label={more}>
        +
      </button>
    </>
  );
  const allO = paths.length > 0 && paths.every((p) => p.o);
  const allFill = boxes.length > 0 && boxes.every((b) => b.fill);
  const allDash = strokes.length > 0 && strokes.every((s) => s.t !== 'image' && s.dash);
  const allBox = texts.length > 0 && texts.every((t) => t.box);
  const arrows = paths.filter(p => p.head !== 0);
  const headScale = headScaleOf(n ? arrows[0]?.headScale : draw.headScale ?? DEFAULT_HEAD_SCALE);
  const headSize = <div className="dgroup" role="group" aria-label="화살표 머리 크기">
    <span className="dlab">머리</span>
    <button type="button" aria-label="화살표 머리 작게" title="화살표 머리 작게 · 선 굵기와 별도로 조절" disabled={n ? arrows.every(p => headScaleOf(p.headScale) <= .25) : headScale <= .25} onClick={() => n ? update(s => s.t === 'path' && s.head ? { headScale: stepHeadScale(s.headScale, -1) } : {}) : setDraw({ headScale: stepHeadScale(draw.headScale ?? DEFAULT_HEAD_SCALE, -1) })}>−</button>
    <span className="dval" style={{ minWidth: 36 }}>{n && arrows.some(p => headScaleOf(p.headScale) !== headScale) ? '혼합' : `${Math.round(headScale * 100)}%`}</span>
    <button type="button" aria-label="화살표 머리 크게" title="화살표 머리 크게" disabled={n ? arrows.every(p => headScaleOf(p.headScale) >= 1.5) : headScale >= 1.5} onClick={() => n ? update(s => s.t === 'path' && s.head ? { headScale: stepHeadScale(s.headScale, 1) } : {}) : setDraw({ headScale: stepHeadScale(draw.headScale ?? DEFAULT_HEAD_SCALE, 1) })}>+</button>
  </div>;
  return (
    <div className={`drawbar${n ? ' has-sel' : ''}`} role="toolbar" aria-label="그리기 도구" onPointerDown={keep} onPointerUp={(e) => e.stopPropagation()}>
      <div className="dgroup">
        <button type="button" aria-label="그리기 실행취소" title="실행취소 · 그리는 중에는 마지막 점" onClick={()=>history(false)}>↶</button>
        <button type="button" aria-label="그리기 다시 실행" title="다시 실행" onClick={()=>history(true)}>↷</button>
      </div>
      {n ? (
        <>
          <div className="dgroup dsel">
            <button type="button" className="dtools" onClick={toTools} title="고르기를 풀고 그리기 도구로(새로 그리기)">
              ‹ 도구
            </button>
            {pathEditing && <button type="button" onClick={exitPathEdit} title="점 편집을 끝내고 전체 이동·크기 조절 (Esc)">세부 편집 완료</button>}
              {member && <button type="button" onClick={exitMember} aria-label="그룹 전체 선택" title="그룹 내부 편집 끝내기">그룹 전체</button>}
            {n > 1 ? <b>{n}개</b> : sel.length === 0 ? <b>위젯</b> : null}
          </div>
          {sel.some(s=>s.t!=='image') && swatches}
          {sel.length>0&&<div className="dgroup"><button type="button" aria-label="맨 앞으로" onClick={()=>reorder(true)}>앞으로</button><button type="button" aria-label="맨 뒤로" onClick={()=>reorder(false)}>뒤로</button></div>}
          {strokes.length > 0 && width}
          {arrows.length > 0 && headSize}
          {sel.length > 0 && (
            <div className="dgroup">
              {paths.length > 0 && (
                <>
                  <button type="button" className={allO ? 'on' : ''} onClick={() => update({ o: !allO })} title="직선 ↔ 직각(가로 · 세로로만 꺾임)">
                    직각
                  </button>
                  <button type="button" onClick={() => update({ head: nextHead(paths[0].head) })} title="화살촉: 끝 → 양쪽 → 시작 → 없음">
                    화살촉 {HEAD_NAME[paths[0].head]}
                  </button>
                </>
              )}
              {boxes.length > 0 && (
                <button type="button" className={allFill ? 'on' : ''} onClick={() => update((s) => ({ fill: allFill ? null : s.t === 'text' ? s.stroke ?? 'k' : s.c }))} title={`채우기 (${alt}⇧색, ${alt}⇧X 지우기)`}>
                  채우기
                </button>
              )}
              {strokes.length > 0 && (
                <button type="button" className={allDash ? 'on' : ''} onClick={() => update({ dash: !allDash })}>
                  점선
                </button>
              )}
              {texts.some(s => !s.frame) && (
                <button type="button" className={allBox ? 'on' : ''} onClick={() => update({ box: !allBox })}>
                  테두리
                </button>
              )}
            </div>
          )}
          {(texts.length > 0 || wcount > 0) && (
            <div className="dgroup dfmt">
              {pair('fs', '글씨', '글씨 작게', '글씨 크게', `${mod}⇧`)}
              {texts.length > 0 && pair('ls', '자간', '자간 좁게', '자간 넓게', alt)}
              {texts.length > 0 && pair('lh', '행간', '행간 좁게', '행간 넓게', `${alt}⇧`)}
            </div>
          )}
          {(texts.length > 0 || boxes.length > 0) && (
            <div className="dgroup swatches dhl">
              <span className="dlab">{shapeColors ? '채움' : '형광'}</span>
              {HL_COLORS.map((k) => (
                <button key={k} type="button" onClick={() => highlight(k)} title={`${PEN_NAME[k]} ${shapeColors ? '채우기' : '형광펜'} (${alt}⇧${k.toUpperCase()})`} aria-label={`${PEN_NAME[k]} ${shapeColors ? '채우기' : '형광펜'}`}>
                  <i style={{ background: strokeOf(k), opacity: 0.45 }} />
                </button>
              ))}
              <button type="button" onClick={() => highlight(null)} title={`${shapeColors ? '채우기' : '형광펜'} 지우기 (${alt}⇧X)`} aria-label={shapeColors ? "도형 채우기 지우기" : "형광펜 지우기"}>
                ×
              </button>
            </div>
          )}
          <div className="dgroup">
            {arrangementTargetCount(sel) >= 2 && <ArrangeMenu count={arrangementTargetCount(sel)} onArrange={arrangeSelection} />}
            {sel.length >= 2 && <button type="button" onClick={() => groupSelection()} title={`그룹 묶기 (${mod}G)`}>그룹 묶기</button>}
            {sel.some((s) => s.group) && <button type="button" onClick={() => groupSelection(true)} title={`그룹 해제 (${mod}⇧G)`}>그룹 해제</button>}
            {sel.length > 0 && (
              <button type="button" onClick={duplicate} title={`복제 (${mod}D) · ${mod}C ${mod}V로 복사 · 붙여넣기`}>
                복제
              </button>
            )}
            <button type="button" className="ddel" onClick={remove} title="지우기 (⌫)">
              지우기
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="dgroup">
            {TOOLS.filter((t) => t.t !== 'select').map((t) => (
              <button
                key={t.t}
                type="button"
                className={draw.tool === t.t ? 'on' : ''}
                onClick={() => setDraw({ tool: draw.tool === t.t ? 'select' : t.t })}
                title={`${t.name} (${t.key}) · 한 번 더 누르면 끄기`}
              >
                {t.name}
                <kbd>{t.key}</kbd>
              </button>
            ))}
          </div>
          <div className="dgroup">
            <button type="button" className={draw.ortho ? 'on' : ''} onClick={() => setDraw({ ortho: !draw.ortho })} title="새로 그릴 때 가로 · 세로로만 꺾기 (H). ⇧를 누르고 있으면 45°마다">
              직각<kbd>H</kbd>
            </button>
            <button type="button" className={draw.lock ? 'on' : ''} onClick={() => setDraw({ lock: !draw.lock })} title="다 그린 뒤에도 같은 도구 유지 (Q)">
              고정<kbd>Q</kbd>
            </button>
          </div>
          {swatches}
          {width}
          {draw.tool === 'arrow' && headSize}
          {drawing && (
            <button type="button" className="dfinish" onClick={finish} title="지금까지 찍은 점으로 완성 (Enter)">
              완성
            </button>
          )}
          <span className="dhint">
            {drawing
              ? '누르면 꺾인 점 · 누른 채 끌면 곡선 · 두 번 누르기 · Enter로 끝 · ⌫ 마지막 점 빼기 · Esc 그만두기'
              : draw.tool === 'select'
                ? '종이를 끌면 여러 개 고르기 · 그린 것을 누르면 고치기 · 도구를 눌러 그리기'
                : `${TOOLS.find((t) => t.t === draw.tool)?.name ?? ''} 그리기 · 다 그리면 다시 고르기로 · 단추를 한 번 더 누르면 끄기`}
          </span>
        </>
      )}
      <button type="button" className="ddone" onClick={() => setDraw(null)} title="그리기 끝 (Esc · ⌥D)">
        완료
      </button>
    </div>
  );
}
