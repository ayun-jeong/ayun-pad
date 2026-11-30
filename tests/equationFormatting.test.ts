import {describe,it,expect} from 'vitest';
import {EditorState,NodeSelection,TextSelection} from 'prosemirror-state';
import {schema} from '../src/editor/schema';
import {sizeCmd,eraseHl} from '../src/editor/commands';
import {autoHlSpans,buildDecorations} from '../src/editor/decorations';
import {selectedPenColors} from '../src/editor/penSelection';

describe('math atoms use the same formatting range as characters',()=>{
 it('resizes a selected equation without changing its neighbours or removing other marks',()=>{
  const equation=schema.nodes.equation.create({latex:'x^2',display:false},null,[schema.marks.hl.create({c:'g'})]);
  const doc=schema.node('doc',null,[schema.node('line',null,[schema.text('A'),equation,schema.text('B')])]);
  let state=EditorState.create({schema,doc,selection:NodeSelection.create(doc,2)});
  sizeCmd(-.1)(state,tr=>state=state.apply(tr));
  expect(state.doc.nodeAt(2)?.marks.find(m=>m.type.name==='size')?.attrs.v).toBe(.9);
  expect(state.doc.nodeAt(2)?.marks.find(m=>m.type.name==='hl')?.attrs.c).toBe('g');
  expect(state.doc.nodeAt(1)?.marks).toHaveLength(0);expect(state.doc.nodeAt(3)?.marks).toHaveLength(0);
  expect(state.selection instanceof NodeSelection).toBe(true);
 });
 it('removes both manual and automatic highlighting from equations and keeps it removed after reload',()=>{
  const equation=schema.nodes.equation.create({latex:'x',display:false},null,[schema.marks.hl.create({c:'g'})]);
  const doc=schema.node('doc',null,[schema.node('line',{kind:'branch',depth:1},[equation])]);
  const tr=EditorState.create({schema,doc}).tr;eraseHl(tr,[{from:1,to:2}]);
  expect(tr.doc.nodeAt(1)?.marks.find(m=>m.type.name==='hl')?.attrs.c).toBe('none');
  const restored=schema.nodeFromJSON(tr.doc.toJSON());
  expect(autoHlSpans(buildDecorations(restored),1,2)).toHaveLength(0);
 });
 it('keeps directly coloured equations out of automatic topic colours and reports their real pen',()=>{
  const eq=schema.nodes.equation.create({latex:'x',display:false},null,[schema.marks.pen.create({c:'b'})]);
  const doc=schema.node('doc',null,[schema.node('line',{kind:'branch',depth:1},[eq])]);
  const state=EditorState.create({schema,doc,selection:NodeSelection.create(doc,1)});
  expect(buildDecorations(doc).find(1,2,s=>!!s.autoPen)).toHaveLength(0);
  expect([...selectedPenColors(state,'k')]).toEqual(['b']);
 });
 it('resizes mixed text and equations using their own existing sizes',()=>{
  const doc=schema.node('doc',null,[schema.node('line',null,[schema.text('A',[schema.marks.size.create({v:1.2})]),schema.nodes.equation.create({latex:'x',display:false},null,[schema.marks.size.create({v:.8})])])]);
  let state=EditorState.create({schema,doc,selection:TextSelection.create(doc,1,3)});
  sizeCmd(.1)(state,tr=>state=state.apply(tr));
  expect(state.doc.nodeAt(1)?.marks[0].attrs.v).toBe(1.3);expect(state.doc.nodeAt(2)?.marks[0].attrs.v).toBe(.9);
 });
});
