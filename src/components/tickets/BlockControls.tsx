"use client";
import { useRef, useState } from "react";
import { useLocale, useTranslations } from "next-intl";
import { ArrowUp, ArrowDown, Check, Trash2, Upload } from "lucide-react";
import { TICKET_LOGOS, ticketLogoAsset } from "@/lib/brand/ticket-logos";
import { TICKET_HERO } from "@/lib/brand/ticketHero";
import { columns, conditions, fields, isUploadedTicketImage, type Block, type Field, type Column } from "@/lib/tickets/design";
import { imageToWebp } from "@/lib/images/toWebp";
import { fieldNames } from "@/lib/tickets/words";
import { sectionFields, originalColumns } from "./CustomBlock";
import styles from "./designer.module.css";

export type TicketGalleryImage = { url: string; name: string | null };

export function BlockControls({
  block: b,
  change,
  language,
  companyLogo,
  images,
  onImageAdded,
  onImageRemoved,
  onUploadChange,
}: {
  block: Block;
  change: (patch: Partial<Block>) => void;
  language: "ar" | "fr";
  companyLogo?: string | null;
  images: TicketGalleryImage[];
  onImageAdded: (image: TicketGalleryImage) => void;
  onImageRemoved: (url: string) => void;
  onUploadChange: (uploading: boolean) => void;
}) {
  const t = useTranslations("ticketEditor");
  const names = fieldNames[useLocale() as keyof typeof fieldNames] ?? fieldNames.fr;
  const logoNames = useTranslations("settings.ticketLogos");
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<"uploadError" | "removeImageError" | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const archivedImage = isUploadedTicketImage(b.asset) && !images.some(({ url }) => url === b.asset) ? b.asset : null;
  const textControl = (key: "text" | "second") => (
    <fieldset>
      <legend>{t(key === "text" ? "content" : "second")}</legend>
      {(["ar", "fr"] as const).map((l) => (
        <label key={l}>
          {l === "ar" ? "العربية" : "Français"}
          <textarea
            dir={l === "ar" ? "rtl" : "ltr"}
            maxLength={500}
            value={b[key]?.[l] ?? ""}
            onChange={(e) => change({ [key]: { ar: "", fr: "", ...b[key], [l]: e.target.value } })}
          />
        </label>
      ))}
      <select
        aria-label={t("insert")}
        value=""
        onChange={(e) => {
          if (e.target.value)
            change({
              [key]: {
                ar: "",
                fr: "",
                ...b[key],
                [language]: ((b[key]?.[language] ?? "") + ` {${e.target.value}}`).trim(),
              },
            });
        }}
      >
        <option value="">
          {t("insert")} · {language.toUpperCase()}
        </option>
        {fields.map((f) => (
          <option key={f} value={f}>
            {names[f]}
          </option>
        ))}
      </select>
    </fieldset>
  );
  const select = <T extends string>(label: string, value: T, options: readonly T[], update: (v: T) => void) => (
    <label>
      {t(label)}
      <select value={value} onChange={(e) => update(e.target.value as T)}>
        {options.map((v) => (
          <option key={v} value={v}>
            {t(String(v))}
          </option>
        ))}
      </select>
    </label>
  );
  const ordered = (
    key: "fields" | "columns",
    available: readonly (Field | Column)[],
    active: readonly (Field | Column)[],
  ) => {
    const set = (next: (Field | Column)[]) => change({ [key]: next });
    const keys = [...active, ...available.filter((f) => !active.includes(f))];
    return (
      <fieldset>
        <legend>{t(key)}</legend>
        {keys.map((f) => {
          const i = active.indexOf(f);
          const move = (amount: number) => {
            const next = [...active];
            [next[i], next[i + amount]] = [next[i + amount], next[i]];
            set(next);
          };
          return (
            <div key={f} className={styles.fieldRow}>
              <label>
                <input
                  type="checkbox"
                  checked={i >= 0}
                  disabled={key === "columns" && active.length === 1 && i >= 0}
                  onChange={() => set(i >= 0 ? active.filter((k) => f !== k) : [...active, f])}
                />
                {names[f]}
              </label>
              {i >= 0 && (
                <>
                  <input
                    maxLength={60}
                    aria-label={names[f] + " " + language}
                    placeholder={fieldNames[language][f]}
                    value={b.labels?.[f]?.[language] ?? ""}
                    onChange={(e) =>
                      change({
                        [key]: active,
                        labels: { ...b.labels, [f]: { ar: "", fr: "", ...b.labels?.[f], [language]: e.target.value } },
                      })
                    }
                  />
                  <button type="button" aria-label={t("up")} disabled={!i} onClick={() => move(-1)}>
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    aria-label={t("down")}
                    disabled={i === active.length - 1}
                    onClick={() => move(1)}
                  >
                    <ArrowDown size={14} />
                  </button>
                </>
              )}
            </div>
          );
        })}
      </fieldset>
    );
  };
  async function upload(file?: File) {
    if (!file) return;
    setUploading(true);
    onUploadChange(true);
    setError(null);
    try {
      const supported = ["image/jpeg", "image/png", "image/webp"].includes(file.type);
      const image = supported && file.size <= 5 * 1024 * 1024 ? file : await imageToWebp(file, 1200);
      const tempUrl = URL.createObjectURL(image);
      try {
        const preview = new Image();
        preview.src = tempUrl;
        await preview.decode();
      } finally {
        URL.revokeObjectURL(tempUrl);
      }
      const data = new FormData();
      data.set("file", image, file.name);
      data.set("dir", "tickets");
      const response = await fetch("/api/uploads", { method: "POST", body: data });
      if (!response.ok) throw new Error();
      const { url, name } = await response.json();
      if (!isUploadedTicketImage(url)) throw new Error();
      onImageAdded({ url, name: typeof name === "string" ? name : null });
      change({ asset: url });
    } catch {
      setError("uploadError");
    } finally {
      setUploading(false);
      onUploadChange(false);
    }
  }
  async function removeImage(url: string) {
    onUploadChange(true);
    setError(null);
    try {
      const response = await fetch("/api/settings/ticket/images", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (!response.ok) throw new Error();
      onImageRemoved(url);
      if (b.asset === url) change({ asset: undefined });
    } catch {
      setError("removeImageError");
    } finally {
      onUploadChange(false);
    }
  }
  return (
    <div className={styles.controls}>
      {select("when", b.when ?? "always", conditions, (v) => change({ when: v }))}
      {(b.kind === "logo" || b.kind === "image") && (
        <fieldset>
          <legend>{t("image")}</legend>
          <div className={styles.logos}>
            {TICKET_LOGOS.map((id) => (
              <button
                key={id}
                type="button"
                aria-pressed={(b.asset ?? companyLogo ?? "default") === id}
                aria-label={logoNames(id)}
                onClick={() => change({ asset: id })}
              >
                <img alt="" src={ticketLogoAsset(id) ?? TICKET_HERO} />
                {(b.asset ?? companyLogo ?? "default") === id && <Check size={15} />}
              </button>
            ))}
          </div>
          {images.length > 0 && (
            <fieldset>
              <legend>{t("savedImages")}</legend>
              <div className={styles.gallery}>
                {images.map(({ url, name }, index) => {
                  const label = name || `${t("uploadedImage")} ${index + 1}`;
                  return (
                    <div className={styles.galleryItem} key={url}>
                      <button
                        type="button"
                        className={styles.galleryImage}
                        aria-label={t("selectImage", { name: label })}
                        aria-pressed={b.asset === url}
                        title={label}
                        onClick={() => change({ asset: url })}
                      >
                        {/* eslint-disable-next-line @next/next/no-img-element */}
                        <img src={url} alt="" />
                        {b.asset === url && <Check className={styles.galleryCheck} size={15} />}
                      </button>
                      <button
                        type="button"
                        className={styles.galleryRemove}
                        aria-label={t("removeImage", { name: label })}
                        title={t("removeImage", { name: label })}
                        onClick={() => void removeImage(url)}
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  );
                })}
              </div>
            </fieldset>
          )}
          {archivedImage && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className={styles.uploadPreview} src={archivedImage} alt={t("uploadedImage")} />
          )}
          <button
            type="button"
            className={styles.upload}
            disabled={uploading}
            onClick={() => fileInput.current?.click()}
          >
            <Upload size={16} />
            {t(uploading ? "uploading" : "upload")}
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/*"
            hidden
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              void upload(file);
            }}
          />
          {error && <p role="alert">{t(error)}</p>}
          <label>
            {t("width")} · {b.width ?? 74}
            <input
              type="range"
              min="15"
              max="100"
              value={b.width ?? 74}
              onChange={(e) => change({ width: Number(e.target.value) })}
            />
          </label>
        </fieldset>
      )}
      {["text", "pair", "footer", "signature", "coupon", "credit", "summary", "qr"].includes(b.kind) &&
        textControl("text")}
      {b.kind === "pair" && textControl("second")}
      {b.kind === "qr" && (
        <label>
          {t("target")}
          <input
            dir="auto"
            maxLength={300}
            value={b.target ?? ""}
            onChange={(e) => change({ target: e.target.value })}
          />
        </label>
      )}
      {b.kind === "coupon" && (
        <>
          <label>
            {t("code")}
            <input maxLength={64} value={b.code ?? ""} onChange={(e) => change({ code: e.target.value })} />
          </label>
          <div className={styles.twocol}>
            {(["start", "end"] as const).map((k) => (
              <label key={k}>
                {t(k)}
                <input type="date" value={b[k] ?? ""} onChange={(e) => change({ [k]: e.target.value || undefined })} />
              </label>
            ))}
          </div>
        </>
      )}
      {b.kind === "table" && (
        <>
          <div className={styles.twocol}>
            {select("style", b.tableStyle ?? "classic", ["classic", "compact", "ruled", "stacked"], (v) =>
              change({ tableStyle: v }),
            )}
            {select("quantity", b.quantity ?? "sold", ["sold", "mixed", "pieces"], (v) => change({ quantity: v }))}
          </div>
          {ordered("columns", columns, b.columns ?? originalColumns)}
          <fieldset>
            <legend>{t("details")}</legend>
            {(["reference", "pack", "gift", "discount", "piecePrice"] as const).map((k) => (
              <label className={styles.check} key={k}>
                <input
                  type="checkbox"
                  checked={(b.details ?? ["gift"]).includes(k)}
                  onChange={(e) =>
                    change({
                      details: e.target.checked
                        ? [...(b.details ?? ["gift"]), k]
                        : (b.details ?? ["gift"]).filter((d) => d !== k),
                    })
                  }
                />
                {t(k)}
              </label>
            ))}
          </fieldset>
        </>
      )}
      {["summary", "totals", "credit"].includes(b.kind) && (
        <label className={styles.check}>
          <input
            type="checkbox"
            checked={!!b.hideZeroDebt}
            onChange={(e) => change({ hideZeroDebt: e.target.checked })}
          />
          {t("hideZeroDebt")}
        </label>
      )}
      {["ticketQr", "qr"].includes(b.kind) && (
        <label>
          {t("width")} · {b.width ?? 30}
          <input
            type="range"
            min="15"
            max="100"
            value={b.width ?? 30}
            onChange={(e) => change({ width: Number(e.target.value) })}
          />
        </label>
      )}
      {sectionFields[b.kind] &&
        ordered(
          "fields",
          b.kind === "summary" ? fields : sectionFields[b.kind]!,
          b.fields ??
            (
              {
                header: ["address", "phone"],
                meta: ["number", "van", "date"],
                client: ["client", "clientCode", "clientPhone", "tier"],
                totals: ["total", "oldDebt", "paid", "due", "newDebt", "discount"],
                packs: ["cartons", "items"],
              } as Partial<Record<Block["kind"], Field[]>>
            )[b.kind] ??
            sectionFields[b.kind]!,
        )}
      <fieldset>
        <legend>{t("style")}</legend>
        <div className={styles.twocol}>
          {select("align", b.align ?? "center", ["left", "center", "right"], (v) => change({ align: v }))}
          {select("border", b.border ?? "none", ["none", "solid", "dashed", "double"], (v) => change({ border: v }))}
          <label>
            {t("size")}
            <input
              type="number"
              min={8}
              max={26}
              value={b.size ?? ""}
              placeholder="12"
              onChange={(e) =>
                change({ size: e.target.value ? Math.min(26, Math.max(8, Number(e.target.value))) : undefined })
              }
            />
          </label>
          <label>
            {t("gap")}
            <input
              type="number"
              min={0}
              max={25}
              value={b.gap ?? ""}
              placeholder={b.kind === "space" ? "4" : "0"}
              onChange={(e) =>
                change({ gap: e.target.value ? Math.min(25, Math.max(0, Number(e.target.value))) : undefined })
              }
            />
          </label>
        </div>
        <label className={styles.check}>
          <input type="checkbox" checked={!!b.bold} onChange={(e) => change({ bold: e.target.checked })} />
          {t("bold")}
        </label>
      </fieldset>
    </div>
  );
}
