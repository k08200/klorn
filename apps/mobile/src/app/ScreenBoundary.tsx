/**
 * A screen that throws while rendering must not take the whole app with it:
 * without a boundary React unmounts everything and the phone shows a blank
 * page. The tab bar stays, and "Try again" (or going elsewhere) recovers.
 */
import { Component, type ReactNode } from "react";
import { ProblemState } from "../ui/StateView";

interface Props {
  /** The route: leaving the broken screen clears the failure without remounting a healthy one. */
  resetKey: string;
  children: ReactNode;
}

export class ScreenBoundary extends Component<Props, { failed: boolean }> {
  override state = { failed: false };

  static getDerivedStateFromError() {
    return { failed: true };
  }

  override componentDidUpdate(prev: Props) {
    if (this.state.failed && prev.resetKey !== this.props.resetKey)
      this.setState({ failed: false });
  }

  override render() {
    if (!this.state.failed) return this.props.children;
    return <ProblemState kind="error" onRetry={() => this.setState({ failed: false })} />;
  }
}
