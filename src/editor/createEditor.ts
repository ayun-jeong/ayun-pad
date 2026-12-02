import {selectionBoundaryPlugin} from './selectionBoundary';
import {tableKeyboard} from './tables';
import {tableToolbar} from './tableToolbar';
import { baseKeymap, chainCommands, deleteSelection, joinBackward, joinForward, selectNodeBackward, selectNodeForward, toggleMark } from 'prosemirror-commands';
import { undoInputRule } from 'prosemirror-inputrules';
import { keymap } from 'prosemirror-keymap';
import { EditorState, Plugin, type Command, type Transaction } from 'prosemirror-state';
import { columnResizing, tableEditing } from 'prosemirror-tables';
import { EditorView } from 'prosemirror-view';
import { redo, undo, ySyncPlugin, ySyncPluginKey, yUndoPlugin } from 'y-prosemirror';
import type * as Y from 'yjs';
import { clipboardTextParser, clipboardTextSerializer, treePastePlugin } from './clipboard';
import { enterCmd, insertBr, selectWidgetAfter, selectWidgetBefore, unbranchAtStart } from './commands';
import { autoKey, autoPlugin } from './decorations';
import { findPlugin } from './find';
import { externalDocumentKey } from './externalDocument';
import { idPlugin } from './ids';
import { rulesPlugin, type RuleSettings } from './inputRules';
import { mathMenuPlugin } from './mathMenu';
import { mathNodeViews } from './mathNodes';
import { penPlugin } from './pen';
import { schema } from './schema';
import { shortcutPlugin, type ShortcutHost } from './shortcuts';
import { slashPlugin } from './slash';
import { undoPlugin } from './undoKey';
import { nodeViews, tableCursorPlugin, TableViewClass, trailingLinePlugin } from './widgets';

export interface EditorHooks extends ShortcutHost {
  onChange(state: EditorState, tr: Transaction | null): void;
}

// 하나의 필기 엔진: 본문도 글상자도 같은 플러그인 묶음을 쓴다(트리 · 꺾쇠 · 자동 색 · 화살표 변환 · 기호 메뉴 · 분수 · 루트 · 펜).
// 본문만 더 갖는 것: 서버 동기화(Yjs) · / 넣기 메뉴 · 표 · 찾기 표시.
export interface EngineOptions {
  host: ShortcutHost;
  settings: RuleSettings;
  undo: Command;
  redo: Command;
  main?: { fragment: Y.XmlFragment; undoManager?: Y.UndoManager };
  stopCapturing?():void;
  keys?: Record<string, Command>; // 글상자: Esc로 빠져나가기 등
}

// 읽기 모드(settings.readOnly): 편집 칸을 잠근다(커서 · 폰 자판 없음). 그래도 들어오는 변경(붙여넣기 · 명령 · 단추)은 버리고,
// 다른 기기에서 온 것 · 처음 불러온 내용(ySync가 보낸 거래)만 들인다.
function readOnlyPlugin(settings: RuleSettings): Plugin {
  return new Plugin({
    props: { editable: () => !settings.readOnly },
    filterTransaction: (tr) => !settings.readOnly || !tr.docChanged || tr.getMeta(ySyncPluginKey) !== undefined || tr.getMeta(externalDocumentKey) === true,
  });
}

// 종이에 바로 쓰기를 끄면(settings.paper === false) 본문에는 커서가 들어가지 않는다 — 글은 글상자로 쓴다.
// 본문 편집기에만 붙는다(글상자는 늘 고칠 수 있게). 반쪽 옮기기 · 글상자로 바꾸기 같은 거래는 그대로 들어온다.
function paperPlugin(settings: RuleSettings): Plugin {
  return new Plugin({ props: { editable: () => settings.paper !== false } });
}

export function enginePlugins(o: EngineOptions): Plugin[] {
  const plugins: Plugin[] = [readOnlyPlugin(o.settings), selectionBoundaryPlugin()];
  if (o.main) plugins.push(paperPlugin(o.settings), ySyncPlugin(o.main.fragment), yUndoPlugin(o.main.undoManager ? { undoManager: o.main.undoManager } : undefined), slashPlugin(o.host));
  plugins.push(tableKeyboard(()=>!!o.settings.readOnly,()=>{o.stopCapturing?.();o.main?.undoManager?.stopCapturing();}),columnResizing({View:TableViewClass,cellMinWidth:24,defaultCellMinWidth:40,handleWidth:0}),tableEditing({allowTableNodeSelection:true}),tableCursorPlugin(),tableToolbar(()=>!!o.settings.readOnly,()=>{o.stopCapturing?.();o.main?.undoManager?.stopCapturing();}));
  plugins.push(treePastePlugin());
  plugins.push(mathMenuPlugin(o.settings), shortcutPlugin(o.host), rulesPlugin(o.settings));
  if (o.keys) plugins.push(keymap(o.keys));
  plugins.push(
    keymap({
      Enter: enterCmd,
      'Shift-Enter': insertBr,
      Backspace: chainCommands(undoInputRule, unbranchAtStart, deleteSelection, selectWidgetBefore, joinBackward, selectNodeBackward),
      Delete: chainCommands(deleteSelection, selectWidgetAfter, joinForward, selectNodeForward),
      'Mod-z': o.undo,
      'Mod-Shift-z': o.redo,
      'Mod-y': o.redo,
      'Mod-b': toggleMark(schema.marks.b),
      'Mod-u': toggleMark(schema.marks.u),
      'Mod-Shift-x': toggleMark(schema.marks.s),
    }),
    keymap(baseKeymap),
    autoPlugin(o.settings),
    penPlugin(),
    idPlugin(),
    undoPlugin(o.undo, o.redo),
  );
  if (o.main) plugins.push(trailingLinePlugin(), findPlugin());
  return plugins;
}

export const engineNodeViews = { ...nodeViews, ...mathNodeViews };

// 거래마다 지금 정말 한글 조합 중인지 알려 준다 → 조합이 아니면 자동 색이 늘 새로 칠해진다(색이 옛 상태로 멈추지 않게)
export function markComposing(view: EditorView, tr: Transaction) {
  if (tr.getMeta(autoKey) === undefined) tr.setMeta(autoKey, { composing: view.composing });
}

// 노트 본문 편집기. 내용은 Yjs 문서(fragment)에 들어 있고, 같은 문서를 이 기기 IndexedDB와 서버가 나눠 갖는다.
// undoManager를 주면 글과 그림(같은 Yjs 문서의 'shapes' — 글상자 포함)을 한 줄로 되돌린다.
export function createEditor(mount: HTMLElement, fragment: Y.XmlFragment, hooks: EditorHooks, undoManager?: Y.UndoManager, settings?: RuleSettings): EditorView {
  const state = EditorState.create({
    schema,
    plugins: enginePlugins({ host: hooks, settings: settings ?? { arrows: true, math: true }, undo, redo, main: { fragment, undoManager } }),
  });
  const view: EditorView = new EditorView(mount, {
    state,
    clipboardTextSerializer,
    clipboardTextParser,
    nodeViews: engineNodeViews,
    attributes: { class: 'editor pad-text', spellcheck: 'false', autocorrect: 'off', autocapitalize: 'off', 'aria-label': '노트' },
    // ySyncPlugin이 생성자 안에서 첫 내용을 바로 보내므로 바깥 변수(view)가 아니라 this를 쓴다.
    dispatchTransaction(this: EditorView, tr) {
      markComposing(this, tr);
      const next = this.state.apply(tr);
      if (next === this.state) return; // 막힌 거래(읽기 모드): 아무것도 안 바뀌었다
      this.updateState(next);
      hooks.onChange(next, tr);
    },
  });
  hooks.onChange(view.state, null);
  return view;
}
