import { describe, expect, it } from 'vitest';
import { MAX_LATEX, normalizeLatex, PHYSICS_EXAMPLES, renderLatex } from '../src/editor/latex';
import { schema } from '../src/editor/schema';
import { mathText } from '../src/editor/mathNodes';

describe('advanced physics equations', () => {
  for (const example of PHYSICS_EXAMPLES) it(`renders ${example.label}`, () => {
    const html = renderLatex(example.latex);
    expect(html).toContain('katex-html');
    expect(html).toContain('<math');
    expect(html).not.toContain('katex-error');
    expect(html).toMatch(/<(?:mi|mo|mfrac|mtable)[ >]/);
  });
  it('typesets actual symbols, fractions and aligned rows', () => {
    expect(renderLatex(PHYSICS_EXAMPLES[0].latex)).toContain('<mfrac>');
    expect(renderLatex(PHYSICS_EXAMPLES[0].latex)).toContain('∇');
    expect(renderLatex(PHYSICS_EXAMPLES[1].latex).match(/<mtr>/g)).toHaveLength(4);
    expect(renderLatex(PHYSICS_EXAMPLES[4].latex)).toContain('<mtable');
  });
  it('preserves multiline LaTeX through note serialization and clipboard text', () => {
    const latex = PHYSICS_EXAMPLES[1].latex;
    const doc = schema.node('doc', null, [schema.node('line', null, [schema.nodes.equation.create({latex, display:true})])]);
    const restored = schema.nodeFromJSON(JSON.parse(JSON.stringify(doc.toJSON())));
    expect(restored.eq(doc)).toBe(true);
    expect(mathText(restored.firstChild!.firstChild!)).toBe(latex);
  });
  it('normalizes OCR/document delimiters without changing physics commands', () => {
    for (const source of ['$$x^2$$', '$x^2$', '\\[x^2\\]', '\\(x^2\\)', '```latex\nx^2\n```']) expect(normalizeLatex(source)).toBe('x^2');
  });
  it('combines separate OCR display rows without losing equations or prose', () => {
    const source = String.raw`$$\nabla\cdot\mathbf E=\rho/\varepsilon_0$$ $$\nabla\cdot\mathbf B=0$$`;
    const normalized = normalizeLatex(source);
    expect(normalized).toBe(String.raw`\begin{gathered}\nabla\cdot\mathbf E=\rho/\varepsilon_0\\\nabla\cdot\mathbf B=0\end{gathered}`);
    expect(renderLatex(normalized).match(/<mtr>/g)).toHaveLength(2);
    expect(normalizeLatex(normalized)).toBe(normalized);
    expect(normalizeLatex('text $$x$$ text $$y$$')).toBe('text $$x$$ text $$y$$');
  });
  it('rejects malformed and excessive input and cannot inject external HTML', () => {
    expect(() => renderLatex('\\frac{a')).toThrow();
    expect(() => renderLatex('a'.repeat(MAX_LATEX + 1))).toThrow();
    const html = renderLatex('\\href{javascript:alert(1)}{x}');
    expect(html).not.toContain('href="javascript:');
    expect(html).not.toContain('<script');
  });
});
