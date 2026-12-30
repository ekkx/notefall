import { Component, type ReactNode } from 'react'

/** Without one, React takes the whole page down when anything below throws while it renders. */
export class ErrorBoundary extends Component<{ onError: () => void; fallback: ReactNode; children: ReactNode }, { failed: boolean }> {
  state = { failed: false }
  static getDerivedStateFromError = () => ({ failed: true })
  componentDidCatch(): void {
    this.props.onError()
  }
  render(): ReactNode {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}
