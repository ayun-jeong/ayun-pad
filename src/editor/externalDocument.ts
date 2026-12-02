import { Fragment, type Node, type ResolvedPos } from 'prosemirror-model';
import { AllSelection, EditorState, NodeSelection, PluginKey, TextSelection, type Transaction } from 'prosemirror-state';
import { StepMap } from 'prosemirror-transform';

// External snapshots already belong to the Yjs undo/sync history. Apply them
// without writing them back, but keep the editor's focus, pen and plugin state.
export const externalDocumentKey = new PluginKey('externalDocument');

function difference(before: Fragment, after: Fragment) {
  const from = before.findDiffStart(after);
  if (from === null) return null;
  const end = before.findDiffEnd(after)!;
  // Repeated text can make the common prefix and suffix overlap.
  const overlap = from - Math.min(end.a, end.b);
  return { from, to: end.a + Math.max(0, overlap), nextTo: end.b + Math.max(0, overlap) };
}

function unmarked(content: Fragment): Fragment {
  const nodes: Node[] = [];
  content.forEach(node => nodes.push((node.isText || node.isLeaf ? node : node.copy(unmarked(node.content))).mark([])));
  return Fragment.from(nodes);
}

export function externalDocumentTransaction(state: EditorState, doc: Node): Transaction | null {
  const diff = difference(state.doc.content, doc.content);
  if (!diff) return null;
  const tr = state.tr.replace(diff.from, diff.to, doc.slice(diff.from, diff.nextTo))
    .setMeta(externalDocumentKey, true).setMeta('addToHistory', false);
  const positions = new Map<string, { node: Node; pos: number }>();
  tr.doc.descendants((node, pos) => { if (node.attrs.id) positions.set(node.attrs.id, { node, pos }); });
  // A snapshot may contain several distant edits, so its single replacement
  // range can cover the caret. Anchor each end to its original line's stable ID.
  const endpoint = ($pos: ResolvedPos, assoc: number) => {
    for (let depth = $pos.depth; depth > 0; depth--) {
      const node = $pos.node(depth), found = positions.get(node.attrs.id);
      if (!found || found.node.type !== node.type) continue;
      const offset = $pos.pos - $pos.start(depth);
      const local = difference(unmarked(node.content), unmarked(found.node.content));
      const mapped = local ? new StepMap([local.from, local.to - local.from, local.nextTo - local.from]).map(offset, assoc) : offset;
      return found.pos + 1 + Math.min(found.node.content.size, mapped);
    }
    return tr.mapping.map($pos.pos, assoc);
  };
  const sel = state.selection;
  if (sel instanceof AllSelection) tr.setSelection(new AllSelection(tr.doc));
  else if (sel instanceof NodeSelection) {
    const found = positions.get(sel.node.attrs.id);
    if (found && found.node.type === sel.node.type && NodeSelection.isSelectable(found.node)) tr.setSelection(NodeSelection.create(tr.doc, found.pos));
  } else if (sel instanceof TextSelection) {
    const forward = sel.anchor <= sel.head;
    const anchor = endpoint(sel.$anchor, sel.empty || !forward ? 1 : -1);
    const head = endpoint(sel.$head, sel.empty || forward ? 1 : -1);
    tr.setSelection(TextSelection.between(tr.doc.resolve(anchor), tr.doc.resolve(head)));
  } else {
    // Table cell selections and other custom selections retain their own
    // mapping behavior instead of being collapsed to a text cursor.
    tr.setSelection(sel.map(tr.doc, tr.mapping));
  }
  if (state.storedMarks && tr.selection.empty) tr.setStoredMarks(state.storedMarks);
  return tr;
}
