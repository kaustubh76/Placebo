import { Component } from "react";
import type { ErrorInfo, ReactNode } from "react";

interface Props {
  /** Rendered instead of the children once they throw; `reset` tries them again. */
  fallback: (error: Error, reset: () => void) => ReactNode;
  children?: ReactNode;
  /** Where the failure happened, for the console line. */
  label?: string;
  /** When this changes after a failure, the children get another try (e.g. the next act). */
  resetKey?: unknown;
}

interface State {
  error: Error | null;
}

/** Contains a render failure to the subtree it wraps, so one bad view never blanks the app. */
export class ErrorBoundary extends Component<Props, State> {
  state: State = { error: null };

  static getDerivedStateFromError(error: unknown): State {
    return { error: error instanceof Error ? error : new Error(String(error)) };
  }

  componentDidCatch(error: unknown, info: ErrorInfo) {
    // one line for whoever opens the console; the user sees the fallback
    console.warn(`[placebo] ${this.props.label ?? "view"} failed to render:`, error, info.componentStack ?? "");
  }

  componentDidUpdate(prev: Props) {
    if (this.state.error && prev.resetKey !== this.props.resetKey) this.setState({ error: null });
  }

  reset = () => this.setState({ error: null });

  render() {
    if (this.state.error) return this.props.fallback(this.state.error, this.reset);
    return this.props.children;
  }
}

/** A dossier panel that fails shows one quiet line; the rest of the report stays. */
export function Guard({ label, children }: { label: string; children?: ReactNode }) {
  return (
    <ErrorBoundary
      label={label}
      fallback={(_err, reset) => (
        <div className="guard-fail" role="note">
          <span className="micro">{label}</span>
          <p>This panel could not be drawn from the stored record. The rest of the dossier is unaffected.</p>
          <button type="button" className="text-btn" onClick={reset}>
            try again
          </button>
        </div>
      )}
    >
      {children}
    </ErrorBoundary>
  );
}
