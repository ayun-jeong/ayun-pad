import { Component, type ReactNode } from 'react';

// A failed optional editor chunk or iframe-only initialization error must not
// unmount the notebook or leave a modal backdrop covering the whole panel.
export class EquationInputBoundary extends Component<{children: ReactNode; fallback: ReactNode}, {failed: boolean}> {
  state = {failed:false};
  static getDerivedStateFromError() { return {failed:true}; }
  componentDidCatch(error: unknown) { console.warn('수식 직접 편집기를 불러오지 못했어요', error); }
  render() { return this.state.failed ? this.props.fallback : this.props.children; }
}
