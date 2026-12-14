// The web build can advance independently of the Windows release ([server-only]).
export function installerVersion(assets: { name: string; label?: string | null }[]) {
  const exe = assets.find((asset) => asset.name === "AutoRemHub-Setup-x64.exe");
  return exe?.label?.match(/\bv\.(\d+\.\d{2,}\.\d{3,})$/)?.[1];
}

export async function publishedInstallerVersion() {
  try {
    const response = await fetch(
      "https://api.github.com/repos/alexandrtopilskiy-cloud/autoremhubsto/releases/tags/windows-cabinet",
      { next: { revalidate: 120 }, signal: AbortSignal.timeout(1500) },
    );
    if (response.ok) return installerVersion((await response.json()).assets);
  } catch {
    // Keep the download link usable offline and during GitHub outages.
  }
}
