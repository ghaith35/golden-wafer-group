import { Capacitor, registerPlugin } from "@capacitor/core";
import type { TicketLabels, TicketVM } from "@/components/sales/TicketView";
import { btAvailable, requestBtPrint } from "@/lib/bt-printer";

/// Thermal-ticket printing for the APK: window.print() is a no-op inside the
/// native WebView, so the facture is rendered to self-contained HTML (no
/// app CSS needed) and handed to the TicketPrinter native plugin, which
/// opens the SYSTEM print dialog — the driver picks the printer
/// (network / Bluetooth / USB print service) instead of a dead button.
/// Web/desktop keep the print-stylesheet path (window.print works there).

export type TicketCompany = {
  name: string;
  phone?: string | null;
  address?: string | null;
  rc?: string | null;
  nif?: string | null;
  nis?: string | null;
  logoUrl?: string | null;
  ticketPublished?: string | null;
  ticketLogo?: string | null;
};

function isNative(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

/// Desktop shell (dmg/exe): never the Capacitor native path — the desktop
/// prints through window.print() (system dialog, printer picker), which
/// works in Electron. Without this guard a misdetected platform would
/// surface "plugin is not implemented" instead of printing.
function isDesktop(): boolean {
  try {
    return (window as unknown as { distribuili?: { isDesktop?: boolean } }).distribuili?.isDesktop === true;
  } catch {
    return false;
  }
}

export type TicketPrinterPlugin = {
  print: (o: { html: string; name: string; widthMm?: number }) => Promise<unknown>;
};

export type PrintTicketResult = { ok: true } | { ok: false; reason: string };

/// Print via the native system dialog (printer picker: Bluetooth / network /
/// USB print services). Returns a reason when the dialog could NOT open so
/// the caller can say so loudly instead of a dead button.
/// The plugin is resolved the Capacitor-idiomatic way (registerPlugin —
/// required since v7 for custom native plugins) with the legacy
/// window.Capacitor.Plugins lookup as fallback.
export type PrintArgs = {
  ticket: TicketVM;
  company: TicketCompany;
  width: "80";
  labels: TicketLabels;
  lang: "ar" | "fr";
  qrDataUrl?: string | null;
};

/// Print entry point for every APK "Print" button.
/// 1. Direct Bluetooth (BtPrinter plugin): opens the in-app printer screen —
///    search/select the Bluetooth printer, print, no system dialog.
/// 2. Fallback — old APK without the plugin, no Bluetooth, or no host mounted:
///    the Android system print dialog (printTicketSystem), exactly as before.
export async function printTicketNative(args: PrintArgs): Promise<PrintTicketResult> {
  try {
    if (typeof window !== "undefined" && isNative() && !isDesktop() && (await btAvailable()) && requestBtPrint(args)) {
      return { ok: true };
    }
  } catch {
    /* any failure here → system dialog below */
  }
  return printTicketSystem(args);
}

export async function printTicketSystem(args: PrintArgs): Promise<PrintTicketResult> {
  try {
    if (typeof window === "undefined" || !isNative() || isDesktop())
      return { ok: false, reason: isDesktop() ? "desktop_window_print" : "not_native" };
    const { captureTicketHtml } = await import("./ticket-capture");
    const html = await captureTicketHtml(args);
    const name = `facture-${String(args.ticket.number ?? "ticket")}`;
    const widthMm = 80;
    // 1. Capacitor-idiomatic proxy (bridges to the native TicketPrinter).
    try {
      const plugin = registerPlugin<TicketPrinterPlugin>("TicketPrinter");
      await plugin.print({ html, name, widthMm });
      return { ok: true };
    } catch {
      /* fall through to the legacy lookup */
    }
    // 2. Legacy window lookup (older shells).
    try {
      const cap = window as unknown as {
        Capacitor?: { Plugins?: { TicketPrinter?: TicketPrinterPlugin } };
      };
      const plugin = cap?.Capacitor?.Plugins?.TicketPrinter;
      if (!plugin) return { ok: false, reason: "no_plugin" };
      await plugin.print({ html, name, widthMm });
      return { ok: true };
    } catch (e) {
      return { ok: false, reason: e instanceof Error ? e.message : "print_failed" };
    }
  } catch {
    return { ok: false, reason: "print_failed" };
  }
}

/// Use the mounted ticket's layout for browser print services as well as the APK.
/// The iframe lets a test print include only the receipt, even inside Settings.
export async function printThermalTicket(args: PrintArgs): Promise<void> {
  const native = await printTicketNative(args);
  if (native.ok) return;
  if (!["not_native", "desktop_window_print"].includes(native.reason)) throw new Error(native.reason);
  const { captureTicketHtml } = await import("./ticket-capture");
  const html = await captureTicketHtml(args);
  const frame = document.createElement("iframe");
  frame.style.cssText = "position:fixed;width:80mm;height:1px;bottom:0;left:-200vw;border:0";
  frame.title = args.ticket.number;
  await new Promise<void>((resolve, reject) => {
    frame.onload = async () => {
      try {
        const view = frame.contentWindow;
        if (!view) throw new Error("print_frame_unavailable");
        await Promise.all(Array.from(view.document.images).map((img) => img.decode().catch(() => {})));
        view.addEventListener("afterprint", () => frame.remove(), { once: true });
        view.focus();
        view.print();
        resolve();
      } catch (error) {
        frame.remove();
        reject(error);
      }
    };
    frame.srcdoc = html;
    document.body.appendChild(frame);
  });
}
