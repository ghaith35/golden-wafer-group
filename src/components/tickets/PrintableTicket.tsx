"use client";
import { useState, type ComponentProps } from "react";
import { TicketView } from "@/components/sales/TicketView";
import { printThermalTicket } from "@/lib/print-ticket";

export function PrintableTicket({
  printLabel,
  errorLabel,
  ...props
}: ComponentProps<typeof TicketView> & { printLabel: string; errorLabel: string }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  async function print() {
    setBusy(true);
    setError(false);
    try {
      await printThermalTicket({ ...props, lang: props.lang ?? "fr" });
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <TicketView {...props} />
      <div className="no-print mt-2 p-2 text-center print:hidden">
        <button
          disabled={busy}
          onClick={() => void print()}
          className="rounded bg-black px-4 py-2 text-sm font-bold text-white"
        >
          {printLabel}
        </button>
        {error && <p role="alert">{errorLabel}</p>}
      </div>
    </>
  );
}
