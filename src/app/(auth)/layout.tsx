export default function AuthLayout({ children }: { children: React.ReactNode }) {
  return (
    <div className="silver-workspace min-h-screen">
      <main className="mx-auto flex min-h-screen max-w-sm flex-col justify-center gap-4 px-4">
        {children}
      </main>
    </div>
  );
}
