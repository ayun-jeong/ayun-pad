import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EquationInputBoundary } from './EquationInputBoundary';
import { MAX_LATEX, normalizeLatex, PHYSICS_EXAMPLES, renderLatex, type EquationRequest } from '../editor/latex';
import { recognizeEquation, stopMathRecognition } from '../editor/mathOcr';

const VisualEquationInput = lazy(() => import('./VisualEquationInput'));

const readImage = (file: Blob) => new Promise<string>((resolve, reject) => {
  if (!/^image\/(png|jpeg|webp|gif|bmp)/.test(file.type)) return reject(new Error('PNG·JPG·WebP 이미지로 넣어 주세요'));
  if (file.size > 20 * 1024 * 1024) return reject(new Error('20MB 이하의 수식 캡처로 넣어 주세요'));
  const reader = new FileReader();
  reader.onload = () => resolve(String(reader.result)); reader.onerror = () => reject(new Error('이미지를 열지 못했어요'));
  reader.readAsDataURL(file);
});

export function EquationEditor({ request, onApply, onImage, onClose }: {
  request: EquationRequest;
  onApply(latex: string, display: boolean): void;
  onImage(source: string): void;
  onClose(): void;
}) {
  const dialog = useRef<HTMLDialogElement>(null), alive = useRef(true);
  const [latex, setLatex] = useState(request.latex ?? '');
  const [display, setDisplay] = useState(request.display ?? false);
  const [image, setImage] = useState(request.image ?? '');
  const [busy, setBusy] = useState(false), [error, setError] = useState(''), [progress, setProgress] = useState('');
  const [truncated, setTruncated] = useState(false);
  const [enabled, setEnabled] = useState(() => { try { return localStorage.getItem('ayunpad-math-ocr') === '1'; } catch { return false; } });
  const result = useMemo(() => {
    if (!latex.trim()) return { html: '', error: '' };
    try { return { html: renderLatex(normalizeLatex(latex), display), error: '' }; }
    catch { return { html: '', error: '수식 명령이나 괄호를 확인해 주세요. 수식에서 빠진 칸을 채우거나 고급 수식 코드를 확인해 주세요.' }; }
  }, [latex, display]);
  const run = async (source: string) => {
    setBusy(true); setError(''); setTruncated(false);
    try {
      const recognized = await recognizeEquation(source, p => { if (alive.current) setProgress(p.message + (p.progress == null ? '' : ` · ${Math.round(p.progress)}%`)); });
      if (!alive.current) return;
      setLatex(normalizeLatex(recognized.latex)); setTruncated(recognized.truncated);
    } catch (e) { if (alive.current) setError(e instanceof Error ? e.message : '수식을 읽지 못했어요'); }
    finally { if (alive.current) { setBusy(false); setProgress(''); } }
  };
  const receive = async (file: Blob) => {
    try { const source = await readImage(file); if (!alive.current) return; setImage(source); setError(''); if (enabled) void run(source); }
    catch (e) { setError(e instanceof Error ? e.message : '이미지를 열지 못했어요'); }
  };
  const receiveRef = useRef(receive); receiveRef.current = receive;
  useEffect(() => {
    alive.current = true;
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    const paste = (event: ClipboardEvent) => {
      const file = Array.from(event.clipboardData?.items ?? []).find(i => i.type.startsWith('image/'))?.getAsFile();
      if (!file) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (!dialog.current?.querySelector('[aria-busy="true"]')) void receiveRef.current(file);
    };
    document.addEventListener('paste', paste, true);
    if (request.image && enabled) void run(request.image);
    return () => { alive.current = false; document.removeEventListener('paste', paste, true); stopMathRecognition(); requestAnimationFrame(() => {
      if (document.querySelector('dialog[open]')) return;
      if (!request.restoreFocus?.() && previous?.isConnected) previous.focus({preventScroll:true});
    }); };
  }, []);
  const activate = () => {
    setEnabled(true);
    try { localStorage.setItem('ayunpad-math-ocr', '1'); } catch { /* permission can remain session-only */ }
    if (image) void run(image);
  };
  return createPortal(<dialog ref={dialog} className="math-editor" aria-label="수식 · 캡처 인식" onCancel={e => { e.preventDefault(); onClose(); }} onKeyDown={e => e.stopPropagation()}>
    <header><div><h2>수식</h2><p>캡처 속 수식 모양 그대로 · 글자와 기호를 직접 편집</p></div><button type="button" aria-label="수식 창 닫기" onClick={onClose}>×</button></header>
    <div className="equation-workspace">
      <section className="equation-capture" onDragOver={e => { e.preventDefault(); e.stopPropagation(); }} onDrop={e => { e.preventDefault(); e.stopPropagation(); const file = Array.from(e.dataTransfer.files).find(f => f.type.startsWith('image/')); if (file && !busy) void receive(file); }}>
        <h3>원본 캡처</h3>
        <div className="equation-image">{image ? <img src={image} alt="인식할 수식 원본"/> : <p><b>수식 캡처를 ⌘V / Ctrl+V로 붙여넣기</b><span>이미지를 끌어 놓거나 파일을 선택할 수도 있어요</span></p>}</div>
        <label className="equation-file">이미지 선택<input type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/bmp" disabled={busy} onChange={e => { const file = e.currentTarget.files?.[0]; if (file) void receive(file); e.currentTarget.value = ''; }}/></label>
        <p className="equation-hint">식 한 개가 크게 보이도록 캡처하면 더 정확해요. 인식 결과는 원본과 꼭 비교해 주세요.</p>
        {!enabled ? <div className="equation-model"><p>첫 실행에 약 320MB의 인식 모델을 내려받아요. 이후 이 기기에 캐시하며, 캡처는 외부로 전송하지 않아요.</p><button type="button" onClick={activate}>무료 인식 켜기</button></div> : <button type="button" disabled={!image || busy} onClick={() => void run(image)}>{busy ? '인식 중…' : '다시 인식'}</button>}
        {busy && <p role="status" aria-busy="true">{progress || '수식 인식 준비 중…'} <button type="button" onClick={() => stopMathRecognition()}>인식 취소</button></p>}
        {error && <p className="equation-error" role="alert">{error}</p>}
        {image && <button type="button" className="equation-image-fallback" onClick={() => { stopMathRecognition(); onImage(image); }}>원본 이미지로 넣기</button>}
      </section>
      <section className="equation-result">
        <h3>수식 직접 편집</h3>
        <EquationInputBoundary fallback={<div className="equation-editor-recovery" role="status">
          <p>수식 직접 편집기를 불러오지 못했어요. 캡처 인식과 수식 넣기는 아래 미리보기로 계속 사용할 수 있어요.</p>
          <div className="equation-preview" aria-label="수식 미리보기">{result.html ? <div dangerouslySetInnerHTML={{__html:result.html}}/> : <p>수식 캡처를 넣거나 예시를 선택해 주세요.</p>}</div>
          <p className="equation-hint">화면을 새로고침하면 직접 편집기를 다시 불러와요. 현재 변환 창은 닫히고 저장된 필기는 유지돼요.</p>
          <button type="button" onClick={()=>window.location.reload()}>화면 새로고침</button>
        </div>}>
          <Suspense fallback={<div className="equation-preview" aria-label="수식 불러오는 중">{result.html ? <div dangerouslySetInnerHTML={{__html: result.html}}/> : <p>수식 편집기 준비 중…</p>}</div>}>
            <VisualEquationInput value={latex} disabled={busy} onChange={setLatex}/>
          </Suspense>
        </EquationInputBoundary>
        {result.error && <p className="equation-error" role="alert">{result.error}</p>}
        <div className="equation-examples" role="group" aria-label="물리학 수식 예시">{PHYSICS_EXAMPLES.map(example => <button type="button" key={example.name} onClick={() => setLatex(example.latex)}>{example.label}</button>)}</div>
        <details className="equation-advanced"><summary>수식 코드 · 고급</summary><label className="equation-source">LaTeX <textarea aria-label="LaTeX 수식" value={latex} maxLength={MAX_LATEX} spellCheck={false} onChange={e => setLatex(e.currentTarget.value)} placeholder={String.raw`\frac{\partial\psi}{\partial t}`}/></label></details>
        <label className="equation-display"><input type="checkbox" checked={display} onChange={e => setDisplay(e.currentTarget.checked)}/> 큰 수식 배치 · 합·적분의 위아래 한계값 펼치기</label>
        <p className="equation-hint">기본은 커서 자리에 주변 글자 크기로 들어가며, 수식 뒤에서 바로 필기를 이어갑니다.</p>
        {truncated && <p className="equation-error">긴 수식은 일부가 빠졌을 수 있어요. 원본을 확인하거나 나누어 캡처해 주세요.</p>}
        <p className="equation-hint">적분 · 편미분 · 벡터 · 행렬 · 브라켓 · 텐서 · 여러 줄 정렬식 지원. 넣은 수식은 두 번 눌러 다시 수정해요.</p>
      </section>
    </div>
    <footer><a href="https://huggingface.co/Xenova/texify" target="_blank" rel="noreferrer">Texify · CC BY-SA 4.0</a><div><button type="button" onClick={onClose}>취소</button><button type="button" className="primary" disabled={busy || !result.html} onClick={() => onApply(normalizeLatex(latex), display)}>{request.apply ? '수식 수정' : '이 모양으로 넣기'}</button></div></footer>
  </dialog>, document.body);
}
