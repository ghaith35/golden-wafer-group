export async function register() {
  const project = process.env.FCM_PROJECT_ID;
  if (process.env.NEXT_RUNTIME !== "nodejs" || (!project && !process.env.WEB_PUSH_PUBLIC_KEY)) return;
  const { dispatchAdminPush } = await import("@/lib/notifications/push-worker");
  let running = false;
  const interval = setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await dispatchAdminPush(project);
    } catch {
      console.warn("Admin push dispatcher could not complete");
    } finally {
      running = false;
    }
  }, 15_000);
  interval.unref();
}
