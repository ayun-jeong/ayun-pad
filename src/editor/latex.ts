import katex from 'katex';

export const MAX_LATEX = 24000;
export function normalizeLatex(input: string): string {
  let value = input.trim().replace(/^```(?:latex|tex|math)?\s*\n?/i, '').replace(/\n?```$/, '').trim();
  // Texify may return one display-math block per visual row. Preserve every
  // row in a single math node; only combine when there is no surrounding prose.
  const blocks = [...value.matchAll(/\$\$([\s\S]*?)\$\$/g)];
  if (blocks.length > 1 && !value.replace(/\$\$[\s\S]*?\$\$/g, '').trim()) {
    return String.raw`\begin{gathered}` + blocks.map(b => b[1].trim()).join(String.raw`\\`) + String.raw`\end{gathered}`;
  }
  if (value.startsWith('$$') && value.endsWith('$$')) value = value.slice(2, -2);
  else if ((value.startsWith('\\[') && value.endsWith('\\]')) || (value.startsWith('\\(') && value.endsWith('\\)'))) value = value.slice(2, -2);
  else if (value.startsWith('$') && value.endsWith('$')) value = value.slice(1, -1);
  return value.trim();
}

// Only renderer-supported commands run; external links/resources are disabled.
export function renderLatex(source: string, display = true): string {
  if (!source.trim()) throw new Error('수식을 입력해 주세요');
  if (source.length > MAX_LATEX) throw new Error('수식을 나누어 입력해 주세요');
  return katex.renderToString(source, {
    displayMode: display, throwOnError: true, trust: false, strict: 'ignore',
    maxExpand: 1000, maxSize: 20, output: 'htmlAndMathml',
    macros: { '\\dv': '\\frac{\\mathrm{d} #1}{\\mathrm{d} #2}', '\\pdv': '\\frac{\\partial #1}{\\partial #2}' },
  });
}

export function equationElement(latex: string, display: boolean): HTMLElement {
  const el = document.createElement('span');
  el.className = `equation${display ? ' equation-display' : ''}`;
  el.dataset.latex = latex;
  el.dataset.display = display ? '1' : '0';
  el.setAttribute('aria-label', latex || '빈 수식');
  try { el.innerHTML = renderLatex(latex, display); }
  catch { el.textContent = latex || '수식'; el.classList.add('equation-invalid'); }
  return el;
}

export interface EquationRequest {
  latex?: string;
  display?: boolean;
  image?: string;
  restoreFocus?(): boolean;
  apply?(latex: string, display: boolean): void;
}
export const EQUATION_EVENT = 'ayunpad-equation';
export function openEquation(detail: EquationRequest = {}) {
  window.dispatchEvent(new CustomEvent<EquationRequest>(EQUATION_EVENT, { detail }));
}

export const PHYSICS_EXAMPLES = [
  {
    "name": "schrodinger",
    "label": "슈뢰딩거",
    "latex": "i\\hbar\\frac{\\partial\\psi}{\\partial t}=\\left[-\\frac{\\hbar^2}{2m}\\nabla^2+V(\\mathbf r,t)\\right]\\psi"
  },
  {
    "name": "maxwell",
    "label": "맥스웰",
    "latex": "\\begin{aligned}\\nabla\\cdot\\mathbf E&=\\frac{\\rho}{\\varepsilon_0}\\\\\\nabla\\cdot\\mathbf B&=0\\\\\\nabla\\times\\mathbf E&=-\\frac{\\partial\\mathbf B}{\\partial t}\\\\\\nabla\\times\\mathbf B&=\\mu_0\\mathbf J+\\mu_0\\varepsilon_0\\frac{\\partial\\mathbf E}{\\partial t}\\end{aligned}"
  },
  {
    "name": "integral",
    "label": "다중 적분",
    "latex": "\\iiint_V(\\nabla\\cdot\\mathbf F)\\,\\mathrm dV=\\oiint_{\\partial V}\\mathbf F\\cdot\\mathrm d\\mathbf S"
  },
  {
    "name": "braket",
    "label": "브라켓",
    "latex": "\\langle\\phi|\\hat H|\\psi\\rangle=\\int_{-\\infty}^{\\infty}\\phi^*(x)\\hat H\\psi(x)\\,\\mathrm dx"
  },
  {
    "name": "matrix",
    "label": "행렬",
    "latex": "\\hat\\sigma_y=\\begin{pmatrix}0&-i\\\\i&0\\end{pmatrix},\\qquad\\hat\\sigma_y^2=\\mathbb I"
  },
  {
    "name": "tensor",
    "label": "텐서",
    "latex": "R_{\\mu\\nu}-\\frac12 Rg_{\\mu\\nu}+\\Lambda g_{\\mu\\nu}=\\frac{8\\pi G}{c^4}T_{\\mu\\nu}"
  },
  { name: 'sum', label: '합·첨자', latex: String.raw`U_{1}=M+\sum_{i=1}^{n}x_{i}` }
];
