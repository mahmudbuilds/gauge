import { Component, type ReactNode } from "react";

/** Keeps a rendering bug from leaving a blank window: the engine is still running behind it. */
export class ErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
  state = { error: null as Error | null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  render() {
    const { error } = this.state;
    if (!error) return this.props.children;
    return (
      <div role="alert" className="flex h-screen flex-col items-center justify-center gap-5 px-8 text-center">
        <h1 className="text-[30px] font-medium tracking-[-0.03em]">This window hit a problem</h1>
        <p className="max-w-[52ch] text-mute">
          Your rules haven't changed and the engine is still running. Reload the window to carry on.
        </p>
        <p className="max-w-[70ch] font-mono text-[12px] text-faint select-text">{error.message}</p>
        <button type="button" className="btn btn-solid" onClick={() => window.location.reload()}>
          Reload window
        </button>
      </div>
    );
  }
}
