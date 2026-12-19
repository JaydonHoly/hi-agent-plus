export function ChatHeader({ title }: { title: string }) {
  if (!title) return null;
  return (
    <header className="flex h-14 shrink-0 items-center px-6">
      <h1 className="truncate text-[15px] font-medium tracking-tight text-foreground">{title}</h1>
    </header>
  );
}
