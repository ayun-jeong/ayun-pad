import { createRoot } from 'react-dom/client';
import { App } from './App';
import './styles.css';
import 'katex/dist/katex.min.css';

createRoot(document.getElementById('root')!).render(<App />);

// 홈 화면 앱 · 오프라인 실행용 서비스 워커(배포본에서만)
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    void navigator.serviceWorker.register(`${import.meta.env.BASE_URL}sw.js`);
  });
}
