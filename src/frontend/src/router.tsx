// ─── D512 ROUTER ─────────────────────────────────────────────────────────────

import {
  Outlet,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { Dashboard } from "./pages/Dashboard";
import { SymbolDetail } from "./pages/SymbolDetail";

// ─── ROOT ─────────────────────────────────────────────────────────────────────

const rootRoute = createRootRoute({
  component: () => <Outlet />,
});

// ─── ROUTES ───────────────────────────────────────────────────────────────────

const indexRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: Dashboard,
});

const symbolRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/symbol/$symbol",
  component: SymbolDetail,
});

// ─── ROUTER ───────────────────────────────────────────────────────────────────

const routeTree = rootRoute.addChildren([indexRoute, symbolRoute]);

export const router = createRouter({ routeTree });

// ─── TYPE AUGMENTATION ───────────────────────────────────────────────────────

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
