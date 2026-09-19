import { createFileRoute } from "@tanstack/react-router";
import { ThemeToggle } from "@/components/theme-toggle";

export const Route = createFileRoute("/")({ component: Placeholder });

// Placeholder until the app shell task replaces it.
function Placeholder() {
  return (
    <main className="mx-auto flex min-h-screen max-w-2xl flex-col items-center justify-center gap-4 p-6">
      <h1 className="text-2xl font-semibold">bunhub</h1>
      <p className="text-muted-foreground">The web UI is being built.</p>
      <ThemeToggle />
    </main>
  );
}
