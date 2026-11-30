import { env, pipeline } from '@huggingface/transformers';

// Weights are downloaded once, cached by Transformers.js, and evaluated locally.
// The screenshot itself is never uploaded. Pin the model revision for repeatability.
env.allowLocalModels = false;
if (env.backends.onnx.wasm) env.backends.onnx.wasm.numThreads = 1;
const MODEL = 'Xenova/texify';
const REVISION = '98b3e3d88921ae91525d116d8d79a8402e5b5e4e';
let recognizer: ReturnType<typeof pipeline<'image-to-text'>> | undefined;
let running = false;
const downloads = new Map<string, { loaded: number; total: number }>();
self.onmessage = async (event: MessageEvent<{ image: string }>) => {
  if (running) return;
  running = true;
  try {
    self.postMessage({ type: 'progress', message: '인식 모델 준비 중 · 첫 실행에는 모델을 내려받아요' });
    recognizer ??= pipeline('image-to-text', MODEL, {
      revision: REVISION, dtype: 'q8', device: 'wasm',
      progress_callback: progress => {
        if (progress.status === 'progress') {
          downloads.set(progress.file, { loaded: progress.loaded, total: progress.total });
          const files = [...downloads.values()];
          const loaded = files.reduce((n, f) => n + f.loaded, 0), total = files.reduce((n, f) => n + f.total, 0);
          self.postMessage({ type: 'progress', message: '수식 인식 모델 내려받는 중', progress: total ? 100 * loaded / total : undefined });
        }
      },
    });
    const run = await recognizer;
    self.postMessage({ type: 'progress', message: '이 기기에서 수식을 읽고 있어요 · 복잡한 식은 시간이 걸릴 수 있어요' });
    const result = await run(event.data.image, { max_new_tokens: 1024, do_sample: false, num_beams: 1 });
    const output = (result as { generated_text: string }[])[0]?.generated_text ?? '';
    if (!output.trim()) throw new Error('수식을 읽지 못했어요. 식 하나가 크게 보이도록 잘라서 다시 시도해 주세요.');
    self.postMessage({ type: 'result', latex: output, truncated: output.length > 6000 || (output.trim().startsWith('$$') && !output.trim().endsWith('$$')) });
  } catch (error) {
    console.warn('Math recognition failed', error);
    recognizer = undefined;
    self.postMessage({ type: 'error', message: '수식 인식을 완료하지 못했어요. 인터넷 연결과 기기의 메모리를 확인하고, 식 하나가 크게 보이도록 잘라 다시 시도해 주세요. LaTeX 직접 입력은 계속 사용할 수 있어요.' });
  } finally { running = false; }
};
