import React from "react";
import { createRoot } from "react-dom/client";
import "@neev/ui-kit/tokens.css";
import "./styles.css";
import { App } from "./App.tsx";

class AppErrorBoundary extends React.Component<
  { children: React.ReactNode },
  { error: Error | null }
> {
  state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error): { error: Error } {
    return { error };
  }

  render() {
    if (this.state.error) {
      return (
        <div
          style={{
            minHeight: "100vh",
            background: "var(--bg-ground, #F4EFE6)",
            color: "var(--ink-primary, #1D1A17)",
            display: "flex",
            flexDirection: "column",
            alignItems: "center",
            justifyContent: "center",
            padding: 36,
            gap: 12,
            textAlign: "center",
          }}
        >
          <h2 style={{ margin: 0, fontSize: 18 }}>Neev hit a display error</h2>
          <p style={{ margin: 0, fontSize: 13, color: "var(--ink-muted, #6E655B)", maxWidth: 460 }}>
            {this.state.error.message || "An unexpected UI error occurred."}
          </p>
          <button
            type="button"
            className="neev-btn neev-btn-accent"
            onClick={() => window.location.reload()}
          >
            Reload Neev
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}

createRoot(document.getElementById("root")!).render(
  <React.StrictMode>
    <AppErrorBoundary>
      <App />
    </AppErrorBoundary>
  </React.StrictMode>,
);
