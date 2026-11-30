export interface OcrProgress { message: string; progress?: number }
type Response = { type: 'progress'; message: string; progress?: number } | { type: 'result'; latex: string; truncated: boolean } | { type: 'error'; message: string };
let worker: Worker | null = null;
let cancel: (() => void) | null = null;

export function stopMathRecognition() {
  cancel?.(); cancel = null;
  worker?.terminate(); worker = null;
}

export function recognizeEquation(image: string, onProgress: (p: OcrProgress) => void): Promise<{latex: string; truncated: boolean}> {
  if (cancel) return Promise.reject(new Error('이전 수식 인식을 먼저 마쳐 주세요'));
  worker ??= new Worker(new URL('./mathOcr.worker.ts', import.meta.url), { type: 'module' });
  const current = worker;
  return new Promise((resolve, reject) => {
    const cleanup = () => { current.onmessage = null; current.onerror = null; cancel = null; };
    cancel = () => { cleanup(); reject(new Error('인식을 취소했어요')); };
    current.onmessage = (event: MessageEvent<Response>) => {
      if (event.data.type === 'progress') onProgress(event.data);
      else if (event.data.type === 'result') { cleanup(); resolve(event.data); }
      else { cleanup(); current.terminate(); worker = null; reject(new Error(event.data.message)); }
    };
    current.onerror = () => { cleanup(); current.terminate(); worker = null; reject(new Error('이 브라우저에서 인식을 시작하지 못했어요. 최신 Chrome에서 다시 시도하거나 LaTeX를 직접 입력해 주세요.')); };
    current.postMessage({ image });
  });
}
