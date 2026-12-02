import { describe, expect, it } from 'vitest';
import { AllSelection, EditorState, NodeSelection, TextSelection } from 'prosemirror-state';
import { schema } from '../src/editor/schema';
import { autoKey, autoPlugin } from '../src/editor/decorations';
import { externalDocumentTransaction } from '../src/editor/externalDocument';
import { penKey, penPlugin } from '../src/editor/pen';
import { enterCmd } from '../src/editor/commands';
import { enginePlugins } from '../src/editor/createEditor';
import { makeTable } from '../src/editor/widgets';

const line=(id:string,text:string,depth=1)=>schema.node('line',{id,depth,kind:'branch'},text?schema.text(text):undefined);
const doc=(...rows:ReturnType<typeof line>[])=>schema.node('doc',null,rows);
const update=(state:EditorState,next:EditorState['doc'])=>state.apply(externalDocumentTransaction(state,next)!);

describe('글상자 실행취소·외부 변경',()=>{
  it('앞뒤 줄이 동시에 바뀌어도 같은 줄의 선택 범위와 방향을 보존한다',()=>{
    const before=doc(line('a','앞'),line('b','선택한 내용'),line('c','뒤'));
    const at=before.firstChild!.nodeSize+1;
    let state=EditorState.create({doc:before,selection:TextSelection.create(before,at+5,at+1)});
    state=update(state,doc(line('a','앞부분이 길어짐'),line('b','선택한 내용'),line('c','뒤도 변경')));
    expect(state.selection.$from.parent.attrs.id).toBe('b');
    expect(state.selection.$anchor.parentOffset).toBe(5);expect(state.selection.$head.parentOffset).toBe(1);
    expect(state.doc.textBetween(state.selection.from,state.selection.to)).toBe('택한 내');
  });
  it('같은 줄의 커서 앞에 글자가 삽입되면 커서를 그만큼 옮긴다',()=>{
    const before=doc(line('a','ABCDE'));
    const state=update(EditorState.create({doc:before,selection:TextSelection.create(before,4)}),doc(line('a','XXABCDE')));
    expect(state.selection.$head.parentOffset).toBe(5);
  });
  it('직접 서식만 바뀌어도 선택 범위를 줄 끝으로 보내지 않는다',()=>{
    const before=doc(line('a','ABCDE'));
    const next=doc(schema.node('line',{id:'a',kind:'branch'},schema.text('ABCDE',[schema.marks.hl.create({c:'p'})])));
    const state=update(EditorState.create({doc:before,selection:TextSelection.create(before,2,4)}),next);
    expect([state.selection.from,state.selection.to]).toEqual([2,4]);
  });
  it('실행취소 뒤 Enter로 만든 빈 가지도 즉시 표시하고 선택한 펜을 유지한다',()=>{
    const before=doc(line('a','제목'),line('b','항목X',2));
    let state=EditorState.create({doc:before,selection:TextSelection.create(before,before.content.size-1),plugins:[autoPlugin(),penPlugin()]});
    state=state.apply(state.tr.setMeta(autoKey,{focused:true}).setMeta(penKey,{pen:'b'}));
    state=update(state,doc(line('a','제목'),line('b','항목',2)));
    enterCmd(state,tr=>{state=state.apply(tr);});
    expect(state.selection.$from.parent.content.size).toBe(0);
    expect(autoKey.getState(state)!.focused).toBe(true);
    expect(penKey.getState(state)!.pen).toBe('b');
    const pos=state.selection.$from.before();
    expect(JSON.stringify(autoKey.getState(state)!.deco.find().filter(d=>d.from===pos))).toContain('linear-gradient');
  });
  it('선택한 줄이 삭제되거나 반복 글자의 차이가 겹쳐도 유효한 위치로 복원한다',()=>{
    const before=doc(line('a','AAAA'),line('b','삭제될 줄'),line('c','CCC'));
    const state=update(EditorState.create({doc:before,selection:TextSelection.create(before,before.firstChild!.nodeSize+3)}),doc(line('a','AAAAAA'),line('c','CCC')));
    expect(state.selection.from).toBeGreaterThan(0);expect(state.selection.to).toBeLessThan(state.doc.content.size);
    expect(state.selection.$from.parent.type.name).toBe('line');
  });
  it('표 내용이 바뀌고 앞 줄이 길어져도 같은 표 전체 선택을 유지한다',()=>{
    const original=makeTable(2,2),table=original.type.create({...original.attrs,id:'table'},original.content),before=doc(line('a','앞'),table);
    const changed=table.type.create({...table.attrs,x:12},table.content);
    const state=update(EditorState.create({doc:before,selection:NodeSelection.create(before,before.firstChild!.nodeSize)}),doc(line('a','앞줄 수정'),changed));
    expect(state.selection).toBeInstanceOf(NodeSelection);
    expect((state.selection as NodeSelection).node.attrs.id).toBe(table.attrs.id);
    expect((state.selection as NodeSelection).node.attrs.x).toBe(12);
  });
  it('읽기 모드에서는 외부 변경만 반영하고 직접 글 수정은 계속 차단한다',()=>{
    const before=doc(line('a','원문'));
    const plugins=enginePlugins({host:{toast(){},app(){}},settings:{arrows:true,readOnly:true},undo:()=>true,redo:()=>true});
    let state=EditorState.create({doc:before,plugins});
    state=update(state,doc(line('a','동기화된 글')));
    expect(state.doc.textContent).toBe('동기화된 글');
    expect(state.apply(state.tr.insertText('직접 수정')).doc).toBe(state.doc);
  });
  it('전체 선택을 보존하고 같은 문서는 거래를 만들지 않는다',()=>{
    const before=doc(line('a','AAA')),state=EditorState.create({doc:before,selection:new AllSelection(before)});
    expect(externalDocumentTransaction(state,before)).toBeNull();
    expect(update(state,doc(line('a','BBBB'))).selection).toBeInstanceOf(AllSelection);
  });
});
