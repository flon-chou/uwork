import type { ReactNode } from "react";
import { BrowserRouter, HashRouter } from "react-router";

export default function AppRouter({
  children,
  protocol = window.location.protocol,
}: {
  children: ReactNode;
  protocol?: string;
}) {
  return protocol === "file:"
    ? <HashRouter>{children}</HashRouter>
    : <BrowserRouter>{children}</BrowserRouter>;
}
