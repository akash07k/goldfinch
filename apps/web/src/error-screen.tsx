import { Component, type ReactNode } from "react";
import { Button } from "@/components/ui/button";

export class ErrorScreen extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <main className="flex flex-col items-start gap-3 p-6">
        <div role="alert">
          <h1>Goldfinch could not show this screen</h1>
          <p>Reload to continue.</p>
        </div>
        <Button type="button" autoFocus onClick={() => window.location.reload()}>
          Reload
        </Button>
      </main>
    );
  }
}
