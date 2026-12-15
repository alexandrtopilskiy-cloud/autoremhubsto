export function arhBaseUrl(value = process.env.ARH_INTEGRATION_BASE_URL ?? "https://autoremhub.ru/api/integrations/v1"): string {
  const url = new URL(value);
  if (url.protocol !== "https:" || !url.hostname || url.username || url.password ||
      url.search || url.hash || url.pathname.replace(/\/+$/, "") !== "/api/integrations/v1") {
    throw new Error("Invalid ARH integration base URL");
  }
  return url.origin + "/api/integrations/v1";
}
