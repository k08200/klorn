"use client";

// The toast moved into the primitives (Design System v3,
// platform-design-system.md §3.8): components/ui/toast.tsx. This path stays
// as a re-export so existing importers keep working; new code imports the
// ui path.
export { ToastProvider, useToast } from "./ui/toast";
