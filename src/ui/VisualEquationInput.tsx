import { useEffect, useRef } from 'react';
import { MathfieldElement, initVirtualKeyboardInCurrentBrowsingContext } from 'mathlive';
import 'mathlive/fonts.css';
import { MAX_LATEX } from '../editor/latex';

// Vite bundles the font CSS and its files locally. Do not load a CDN, sounds,
// or the optional compute engine just to edit a formula.
MathfieldElement.fontsDirectory = null;
MathfieldElement.soundsDirectory = null;
MathfieldElement.computeEngine = null;
// The extension embeds this page cross-origin. MathLive otherwise creates a
// proxy to the outer page, where changing the keyboard container throws.
// Own the keyboard here so both the dialog and its keys stay inside the panel.
initVirtualKeyboardInCurrentBrowsingContext();

const tools = [
  { label: '위첨자', text: 'x²', insert: '^{#?}' },
  { label: '아래첨자', text: 'x₁', insert: '_{#?}' },
  { label: '분수', text: '분수', insert: String.raw`\frac{#?}{#?}` },
  { label: '제곱근', text: '√', insert: String.raw`\sqrt{#?}` },
  { label: '합 기호', text: '∑', insert: String.raw`\sum_{#?}^{#?}#?` },
  { label: '적분', text: '∫', insert: String.raw`\int_{#?}^{#?}#?` },
];

export default function VisualEquationInput({value, disabled, onChange}: {
  value: string; disabled: boolean; onChange(value: string): void;
}) {
  const mount = useRef<HTMLDivElement>(null), field = useRef<MathfieldElement | null>(null);
  const changed = useRef(onChange); changed.current = onChange;
  useEffect(() => {
    const mf = new MathfieldElement();
    mf.mathVirtualKeyboardPolicy = 'manual'; mf.smartFence = true; mf.letterShapeStyle = 'tex';
    mf.setAttribute('aria-label', '수식 직접 편집');
    mf.addEventListener('mount', () => {
      mf.macros = {...mf.macros, dv: String.raw`\frac{\mathrm{d} #1}{\mathrm{d} #2}`, pdv: String.raw`\frac{\partial #1}{\partial #2}`};
      mf.setValue(mf.value, {silenceNotifications:true});
    }, {once:true});
    mf.value = value;
    mf.readOnly = disabled;
    const input = () => {
      if (mf.value.length <= MAX_LATEX) changed.current(mf.value);
    };
    mf.addEventListener('input', input);
    mount.current?.append(mf); field.current = mf;
    const dialog = mount.current?.closest('dialog');
    if (dialog) window.mathVirtualKeyboard.container = dialog;
    return () => {
      window.mathVirtualKeyboard.hide(); window.mathVirtualKeyboard.container = document.body;
      mf.removeEventListener('input', input); mf.remove(); field.current = null;
    };
  }, []);
  useEffect(() => {
    const mf = field.current;
    if (mf && mf.value !== value) mf.setValue(value, {silenceNotifications:true});
  }, [value]);
  useEffect(() => { if (field.current) field.current.readOnly = disabled; }, [disabled]);
  return <div className="visual-equation">
    <div className="equation-visual-tools" role="group" aria-label="수식 문자와 구조">
      {tools.map(tool => <button type="button" key={tool.label} aria-label={tool.label} title={tool.label} disabled={disabled}
        onPointerDown={e=>e.preventDefault()} onClick={()=>{const mf=field.current;if(!mf)return;mf.focus();mf.insert(tool.insert);changed.current(mf.value);}}>{tool.text}</button>)}
      <button type="button" disabled={disabled} onClick={()=>{field.current?.focus();window.mathVirtualKeyboard.visible ? window.mathVirtualKeyboard.hide() : window.mathVirtualKeyboard.show();}}>기호 키보드</button>
    </div>
    <div ref={mount} className="equation-visual-field"/>
    <p className="equation-hint">고칠 글자나 숫자를 눌러 바로 입력하세요. 방향키로 첨자·분수 칸을 오갈 수 있어요.</p>
  </div>;
}
