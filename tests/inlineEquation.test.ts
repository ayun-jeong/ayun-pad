import {describe,it,expect} from 'vitest';
import {EditorState, TextSelection} from 'prosemirror-state';
import type {EditorView} from 'prosemirror-view';
import {schema} from '../src/editor/schema';
import {insertEquation} from '../src/editor/mathNodes';

describe('inline equation insertion',()=>{
  it('keeps the caret position and text marks, then continues typing after the equation',()=>{
    const marks=[schema.marks.pen.create({c:'b'}),schema.marks.size.create({v:1.5})];
    const doc=schema.node('doc',null,[schema.node('line',null,[schema.text('before after',marks)])]);
    let state=EditorState.create({schema,doc,selection:TextSelection.create(doc,8)});
    const view={get state(){return state;},dispatch(tr:Parameters<EditorView['dispatch']>[0]){state=state.apply(tr);}} as EditorView;
    insertEquation(view,String.raw`U_1=M+\sum_{i=1}^n x_i`);
    const line=state.doc.firstChild!;
    expect(line.childCount).toBe(3);expect(line.child(0).text).toBe('before ');expect(line.child(2).text).toBe('after');
    expect(line.child(1).type.name).toBe('equation');expect(line.child(1).attrs.display).toBe(false);
    expect(line.child(1).marks).toEqual(marks);expect(state.selection.empty).toBe(true);expect(state.selection.from).toBe(9);
    state=state.apply(state.tr.insertText('tail'));
    expect(state.doc.firstChild!.child(2).text).toBe('tailafter');expect(state.doc.firstChild!.child(2).marks).toEqual(marks);
  });
  it('replaces selected characters in place while retaining an explicit display choice',()=>{
    const doc=schema.node('doc',null,[schema.node('line',null,[schema.text('aXXb')])]);
    let state=EditorState.create({schema,doc,selection:TextSelection.create(doc,2,4)});
    const view={get state(){return state;},dispatch(tr:Parameters<EditorView['dispatch']>[0]){state=state.apply(tr);}} as EditorView;
    insertEquation(view,'x^2',true);
    expect(state.doc.firstChild!.child(0).text).toBe('a');expect(state.doc.firstChild!.child(2).text).toBe('b');
    expect(state.doc.firstChild!.child(1).attrs.display).toBe(true);
  });
});
