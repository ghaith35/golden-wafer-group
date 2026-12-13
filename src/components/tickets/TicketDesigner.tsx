"use client";
import { useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
  ArrowDown,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Eye,
  EyeOff,
  ImageIcon,
  LayoutTemplate,
  Plus,
  Printer,
  ReceiptText,
  RotateCcw,
  Save,
  Send,
  SlidersHorizontal,
  Table2,
  Trash2,
  Type,
  Undo2,
  X,
} from "lucide-react";
import QRCode from "qrcode";
import { TicketView, type TicketCompanyVM } from "@/components/sales/TicketView";
import {
  blockKinds,
  defaultDesign,
  MAX_TICKET_DESIGNS,
  ORIGINAL_TICKET_DESIGN_ID,
  slots,
  type Block,
  type Design,
  type Kind,
  type Library,
} from "@/lib/tickets/design";
import { printThermalTicket } from "@/lib/print-ticket";
import { BlockControls, type TicketGalleryImage } from "./BlockControls";
import { sampleLabels, sampleTicket } from "./sample";
import styles from "./designer.module.css";

const uid = () => crypto.randomUUID?.() ?? `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}`;
const icon = (kind: Kind) =>
  kind === "table"
    ? Table2
    : ["logo", "image", "ticketQr", "qr"].includes(kind)
      ? ImageIcon
      : ["header", "meta", "totals", "summary", "packs"].includes(kind)
        ? LayoutTemplate
        : Type;
function newBlock(kind: Kind): Block {
  const base: Block = { id: uid(), kind };
  if (kind === "credit") return { ...base, when: "credit", border: "solid" };
  if (kind === "text" || kind === "pair") return { ...base, text: { ar: "{company}", fr: "{company}" } };
  return base;
}
export function TicketDesigner({
  initial,
  initialImages,
  revision,
  company,
  language,
  previewDate,
}: {
  initial: Library;
  initialImages: TicketGalleryImage[];
  revision: number;
  company: TicketCompanyVM;
  language: "ar" | "fr";
  previewDate: string;
}) {
  const t = useTranslations("ticketEditor");
  const [lib, setLib] = useState(initial);
  const [images, setImages] = useState(initialImages);
  const [history, setHistory] = useState<Library[]>([]);
  const [rev, setRev] = useState(revision);
  const [id, setId] = useState(initial.assignments.default);
  const d = lib.designs.find((v) => v.id === id) ?? lib.designs[0];
  const protectedDesign = d.id === ORIGINAL_TICKET_DESIGN_ID;
  const [selected, setSelected] = useState("");
  const [lang, setLang] = useState(language);
  const [scenario, setScenario] = useState("cash");
  const [channel, setChannel] = useState("VAN");
  const [mobile, setMobile] = useState("design");
  const [adding, setAdding] = useState(false);
  const [restore, setRestore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [assetUploading, setAssetUploading] = useState(false);
  const [status, setStatus] = useState("");
  const [qr, setQr] = useState<string | null>(null);
  const [printing, setPrinting] = useState(false);

  const current = useRef(lib);
  current.current = lib;
  const [persisted, setPersisted] = useState(JSON.stringify(initial));
  const unsaved = JSON.stringify(lib) !== persisted;
  useEffect(() => {
    if (!unsaved) return;
    const guard = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", guard);
    return () => window.removeEventListener("beforeunload", guard);
  }, [unsaved]);
  useEffect(() => {
    void QRCode.toDataURL("TEST-001", { margin: 2, width: 160 }).then(setQr);
  }, []);
  const sample = useMemo(() => sampleTicket(scenario, channel, previewDate), [scenario, channel, previewDate]);
  const ticket = { ...sample, receiptDesign: JSON.stringify({ ...d, language: lang }) };
  const labels = sampleLabels(lang);
  function update(next: Library) {
    const previous = current.current;
    setHistory((h) => [...h.slice(-39), previous]);
    setLib(next);
    setStatus("");
  }
  function edit(patch: Partial<Design>) {
    update({ ...lib, designs: lib.designs.map((x) => (x.id === d.id ? { ...x, ...patch } : x)) });
  }
  function patchBlock(blockId: string, patch: Partial<Block>) {
    const latest = current.current;
    update({
      ...latest,
      designs: latest.designs.map((x) =>
        x.id === d.id ? { ...x, blocks: x.blocks.map((b) => (b.id === blockId ? { ...b, ...patch } : b)) } : x,
      ),
    });
  }
  function focusBlock(blockId: string) {
    setSelected(blockId);
    setMobile("design");
    setAdding(false);
    requestAnimationFrame(() =>
      document.getElementById("block-" + blockId)?.scrollIntoView({ behavior: "smooth", block: "nearest" }),
    );
  }
  function move(i: number, delta: number) {
    const next = [...d.blocks];
    [next[i], next[i + delta]] = [next[i + delta], next[i]];
    edit({ blocks: next });
  }
  function addDesign(copy: boolean) {
    const design = {
      id: uid(),
      name: copy ? d.name.slice(0, 52) + " (2)" : t("blank"),
      blocks: copy ? structuredClone(d.blocks) : [],
      showItemCurrency: copy ? d.showItemCurrency : undefined,
    };
    update({ ...lib, designs: [...lib.designs, design] });
    setId(design.id);
    setSelected("");
    setAdding(!copy);
  }
  function removeDesign() {
    if (protectedDesign) return;
    const designs = lib.designs.filter((x) => x.id !== d.id);
    const assignments = { ...lib.assignments };
    for (const slot of slots)
      if (assignments[slot] === d.id) {
        if (slot === "default") assignments.default = designs[0].id;
        else delete assignments[slot];
      }
    update({ ...lib, designs, assignments });
    setId(assignments.default);
    setSelected("");
  }
  async function save(publish: boolean) {
    if (busy || assetUploading) return;
    setBusy(true);
    setStatus("");
    try {
      const response = await fetch("/api/settings/ticket", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: rev, publish, library: lib }),
      });
      if (!response.ok) {
        setStatus(response.status === 409 ? "conflict" : "error");
        return;
      }
      setRev((await response.json()).revision);
      setPersisted(JSON.stringify(lib));
      setStatus(publish ? "published" : "saved");
    } catch {
      setStatus("error");
    } finally {
      setBusy(false);
    }
  }
  async function printSample() {
    setPrinting(true);
    try {
      const args = { ticket, company, labels, lang, width: "80" as const, qrDataUrl: qr };
      await printThermalTicket(args);
    } catch {
      setStatus("printFail");
    } finally {
      setPrinting(false);
    }
  }
  return (
    <section className={styles.designer}>
      <header className={styles.hero}>
        <div className={styles.heroIcon}>
          <ReceiptText size={29} />
        </div>
        <div>
          <h2>{t("title")}</h2>
          <p>{t("sub")}</p>
        </div>
      </header>
      <div className={styles.actions}>
        <button className={styles.primary} disabled={busy || assetUploading} onClick={() => void save(true)}>
          <Send size={16} />
          {t("publish")}
        </button>
        <button disabled={busy || assetUploading} onClick={() => void save(false)}>
          <Save size={16} />
          {t("save")}
        </button>
        <button disabled={printing || assetUploading || !d.blocks.length} onClick={() => void printSample()}>
          <Printer size={16} />
          {t("sample")}
        </button>
        <button
          aria-label={t("undo")}
          title={t("undo")}
          disabled={!history.length || busy || assetUploading}
          onClick={() => {
            setLib(history[history.length - 1]);
            setHistory(history.slice(0, -1));
            setStatus("");
          }}
        >
          <Undo2 size={17} />
        </button>
      </div>
      <div role="status" className={styles.status}>
        {status ? t(status) : unsaved ? t("dirty") : ""}{" "}
        {status === "conflict" && <button onClick={() => window.location.reload()}>{t("reload")}</button>}
      </div>
      <div className={styles.tabs}>
        {["design", "preview"].map((x) => (
          <button key={x} aria-pressed={mobile === x} onClick={() => setMobile(x)}>
            {x === "design" ? <SlidersHorizontal size={15} /> : <Eye size={15} />} {t(x)}
          </button>
        ))}
      </div>
      <div className={styles.workspace}>
        <div className={styles.editor} data-active={mobile === "design"}>
          <fieldset className={styles.card} disabled={busy || assetUploading}>
            <legend>{t("templates")}</legend>
            <select
              aria-label={t("templates")}
              value={d.id}
              onChange={(e) => {
                setId(e.target.value);
                setSelected("");
                setRestore(false);
              }}
            >
              {lib.designs.map((x) => (
                <option key={x.id} value={x.id}>
                  {x.name}
                </option>
              ))}
            </select>
            <label>
              {t("rename")}
              <input maxLength={60} value={d.name} onChange={(e) => edit({ name: e.target.value })} />
            </label>
            <label className={styles.fieldRow}>
              <input
                type="checkbox"
                checked={d.showItemCurrency ?? false}
                onChange={(e) => edit({ showItemCurrency: e.target.checked })}
              />
              {t("showItemCurrency")}
            </label>
            <div className={styles.tools}>
              <button disabled={lib.designs.length >= MAX_TICKET_DESIGNS} onClick={() => addDesign(false)}>
                <Plus size={15} />
                {t("blank")}
              </button>
              <button disabled={lib.designs.length >= MAX_TICKET_DESIGNS} onClick={() => addDesign(true)}>
                <Copy size={15} />
                {t("duplicate")}
              </button>
              <button
                aria-label={t("remove")}
                title={protectedDesign ? t("protectedDesign") : undefined}
                disabled={protectedDesign}
                onClick={removeDesign}
              >
                <Trash2 size={15} />
              </button>
            </div>
            {!Object.values(lib.assignments).includes(d.id) && (
              <button
                className={styles.add}
                onClick={() => update({ ...lib, assignments: { ...lib.assignments, default: d.id } })}
              >
                <Check size={15} />
                {t("makeDefault")}
              </button>
            )}
            <details>
              <summary>{t("assign")}</summary>
              <div className={styles.twocol}>
                {slots.map((slot) => (
                  <label key={slot}>
                    {t(slot)}
                    <select
                      value={lib.assignments[slot] ?? ""}
                      onChange={(e) => {
                        const assignments = { ...lib.assignments };
                        if (e.target.value) assignments[slot] = e.target.value;
                        else delete assignments[slot];
                        update({ ...lib, assignments });
                      }}
                    >
                      {slot !== "default" && <option value="">{t("inherit")}</option>}
                      {lib.designs.map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              <p>{t("priority")}</p>
            </details>
            <label>
              {t("language")}
              <select
                value={lib.language ?? language}
                onChange={(e) => update({ ...lib, language: e.target.value as "ar" | "fr" })}
              >
                <option value="ar">العربية</option>
                <option value="fr">Français</option>
              </select>
            </label>
          </fieldset>
          <fieldset className={styles.card} disabled={busy || assetUploading}>
            <legend>{t("blocks")}</legend>
            <button
              className={styles.add}
              disabled={d.blocks.length >= 50}
              aria-expanded={adding}
              onClick={() => setAdding(!adding)}
            >
              {adding ? <X size={17} /> : <Plus size={17} />} {t("add")}
            </button>
            {adding && (
              <div className={styles.palette}>
                {blockKinds.map((kind) => (
                  <button
                    key={kind}
                    onClick={() => {
                      const block = newBlock(kind);
                      edit({ blocks: [...d.blocks, block] });
                      focusBlock(block.id);
                    }}
                  >
                    {t(kind)}
                  </button>
                ))}
              </div>
            )}
            {d.blocks.map((b, i) => {
              const Icon = icon(b.kind);
              const open = selected === b.id;
              return (
                <section className={styles.block} data-open={open} key={b.id} id={"block-" + b.id}>
                  <button
                    className={styles.blockHead}
                    aria-expanded={open}
                    onClick={() => setSelected(open ? "" : b.id)}
                  >
                    <Icon size={17} />
                    <strong>{t(b.kind)}</strong>
                    {b.hidden && <EyeOff size={14} />}
                    <ChevronDown size={15} />
                  </button>
                  {open && (
                    <>
                      <div className={styles.tools}>
                        <button aria-label={t("up")} disabled={!i} onClick={() => move(i, -1)}>
                          <ArrowUp size={16} />
                        </button>
                        <button aria-label={t("down")} disabled={i === d.blocks.length - 1} onClick={() => move(i, 1)}>
                          <ArrowDown size={16} />
                        </button>
                        <button
                          aria-label={t("visible")}
                          aria-pressed={!b.hidden}
                          onClick={() => patchBlock(b.id, { hidden: !b.hidden })}
                        >
                          {b.hidden ? <EyeOff size={16} /> : <Eye size={16} />}
                        </button>
                        <button
                          aria-label={t("duplicate")}
                          disabled={d.blocks.length >= 50}
                          onClick={() => {
                            const clone = { ...b, id: uid() };
                            edit({ blocks: [...d.blocks.slice(0, i + 1), clone, ...d.blocks.slice(i + 1)] });
                            focusBlock(clone.id);
                          }}
                        >
                          <Copy size={15} />
                        </button>
                        <button
                          aria-label={t("remove")}
                          onClick={() => {
                            edit({ blocks: d.blocks.filter((x) => x.id !== b.id) });
                            setSelected("");
                          }}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                      <BlockControls
                        block={b}
                        language={lang}
                        companyLogo={company.ticketLogo}
                        images={images}
                        onImageAdded={(image) => setImages((currentImages) => [
                          image, ...currentImages.filter(({ url }) => url !== image.url),
                        ])}
                        onImageRemoved={(url) => setImages((currentImages) => currentImages.filter((image) => image.url !== url))}
                        onUploadChange={setAssetUploading}
                        change={(patch) => patchBlock(b.id, patch)}
                      />
                    </>
                  )}
                </section>
              );
            })}
          </fieldset>
          <div className={styles.restore}>
            {restore ? (
              <>
                <p>{t("restoreText")}</p>
                <button
                  disabled={assetUploading}
                  onClick={() => {
                    edit({ blocks: defaultDesign().blocks });
                    setRestore(false);
                    setSelected("");
                  }}
                >
                  <Check size={15} />
                  {t("confirm")}
                </button>
                <button onClick={() => setRestore(false)}>{t("cancel")}</button>
              </>
            ) : (
              <button disabled={assetUploading} onClick={() => setRestore(true)}>
                <RotateCcw size={16} />
                {t("restore")}
              </button>
            )}
          </div>
        </div>
        <aside className={styles.preview} data-active={mobile === "preview"}>
          <div className={styles.previewHead}>
            <ReceiptText size={17} />
            <h3>{t("preview")}</h3>
            <span>80 mm</span>
          </div>
          <div className={styles.previewOptions}>
            <label>
              {t("scenario")}
              <select value={scenario} onChange={(e) => setScenario(e.target.value)}>
                {["cash", "credit", "long"].map((x) => (
                  <option key={x} value={x}>
                    {t(x)}
                  </option>
                ))}
              </select>
            </label>
            <label>
              {t("channel")}
              <select value={channel} onChange={(e) => setChannel(e.target.value)}>
                <option value="VAN">{t("van")}</option>
                <option value="POS">{t("pos")}</option>
              </select>
            </label>
            <label>
              {t("previewLang")}
              <select value={lang} onChange={(e) => setLang(e.target.value as "ar" | "fr")}>
                <option value="ar">العربية</option>
                <option value="fr">Français</option>
              </select>
            </label>
          </div>
          <div className={styles.stage}>
            <div
              className={styles.paper}
              onClick={(e) => {
                const part = (e.target as Element).closest<HTMLElement>("[data-ticket-block]");
                if (part?.dataset.ticketBlock) focusBlock(part.dataset.ticketBlock);
              }}
            >
              {d.blocks.length ? (
                <TicketView
                  ticket={ticket}
                  company={company}
                  labels={labels}
                  width="80"
                  locale={lang}
                  lang={lang}
                  qrDataUrl={qr}
                />
              ) : (
                <p>{t("empty")}</p>
              )}
            </div>
          </div>
        </aside>
      </div>
    </section>
  );
}
