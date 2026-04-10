// ─── D512 APP ─────────────────────────────────────────────────────────────────
// Router + providers only. No business logic here.

import { RouterProvider } from "@tanstack/react-router";
import { router } from "./router";

export default function App() {
  return <RouterProvider router={router} />;
}
