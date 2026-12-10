export function adminWebPushConfig() {
  const { WEB_PUSH_PUBLIC_KEY: publicKey, WEB_PUSH_PRIVATE_KEY: privateKey, WEB_PUSH_SUBJECT: subject } = process.env;
  return publicKey && privateKey && subject ? { publicKey, privateKey, subject } : null;
}

export function isWebPushEndpoint(value: string) {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.search) return false;
  const host = url.hostname;
  if (host === "fcm.googleapis.com") return url.pathname.startsWith("/fcm/send/");
  if (host === "updates.push.services.mozilla.com") return url.pathname.startsWith("/wpush/");
  if (host === "web.push.apple.com" || host.endsWith(".web.push.apple.com")) return url.pathname.length > 1;
  return host.endsWith(".notify.windows.com") && url.pathname.length > 1;
}
