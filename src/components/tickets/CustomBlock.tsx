import { TicketProductName } from "@/components/sales/TicketProductName";
import QRCode from "qrcode";
import type { TicketLineVM, TicketVM } from "@/components/sales/TicketView";
import type { Block, Field, Column } from "@/lib/tickets/design";
import { creditBalanceLabel, fillText, quantities } from "@/lib/tickets/values";
import { dzMoney, dz } from "@/lib/format";
import { fieldNames } from "@/lib/tickets/words";

export const sectionFields: Partial<Record<Block["kind"], Field[]>> = {
  header: ["company", "address", "phone", "rc", "nif", "nis"],
  meta: ["number", "date", "van", "driver", "driverPhone"],
  client: ["client", "clientCode", "clientPhone", "tier"],
  totals: ["total", "oldDebt", "paid", "due", "newDebt", "discount"],
  packs: ["cartons", "pieces", "items"],
  summary: ["total", "paid", "due"],
  credit: ["due", "oldDebt", "newDebt"],
};
export const originalColumns: Column[] = ["name", "piecePrice", "qty", "price", "total"];
type Props = {
  block: Block;
  ticket: TicketVM;
  lang: "ar" | "fr";
  values: Record<Field, string>;
  showItemCurrency?: boolean;
};
function productCells(
  line: TicketLineVM,
  b: Block,
  lang: Props["lang"],
  money: typeof dz,
): Record<Column, string> {
  const q = quantities(line);
  const mixed = [
    q.cartons && `${dz(q.cartons)} ${lang === "fr" ? "CT" : "كرتون"}`,
    q.loose && `${dz(q.loose)} ${lang === "fr" ? "PC" : "قطعة"}`,
  ]
    .filter(Boolean)
    .join(" + ");
  return {
    name: line.name,
    reference: line.reference ?? "",
    qty: b.quantity === "pieces" ? dz(q.pieces) : b.quantity === "mixed" ? mixed || dz(0) : dz(Number(line.qty)),
    price: money(Number(line.unitPrice), 2),
    total: money(Number(line.lineTotal), 2),
    piecePrice: money(q.piecePrice, 2),
    cartonPrice: q.cartonPrice == null ? "—" : money(q.cartonPrice, 2),
  };
}
function ProductTable({ block: b, ticket, lang, showItemCurrency }: Props) {
  const money = showItemCurrency ? dzMoney : dz;
  const cols = b.columns ?? originalColumns;
  const stacked = b.tableStyle === "stacked" && cols.includes("name");
  const tracks = stacked && cols.length > 1 ? cols.filter((c) => c !== "name") : cols;
  const border = b.tableStyle === "ruled" ? "1px solid black" : "1px dotted #999";
  const cell = {
    padding: b.tableStyle === "compact" ? "1px" : "3px 1px",
    borderBottom: border,
    overflowWrap: "anywhere" as const,
  };
  return (
    <table style={{ width: "100%", borderCollapse: "collapse", tableLayout: "fixed", fontSize: b.size ?? 10 }}>
      {tracks.length > 1 && tracks.includes("name") && (
        <colgroup>
          {tracks.map((column) => (
            <col key={column} style={column === "name" ? { width: `${200 / (tracks.length + 1)}%` } : undefined} />
          ))}
        </colgroup>
      )}
      <thead>
        <tr>
          {tracks.map((c) => (
            <th key={c} style={cell}>
              {b.labels?.[c]?.[lang] || fieldNames[lang][c]}
            </th>
          ))}
        </tr>
      </thead>
      {ticket.lines.map((line, i) => {
        const values = productCells(line, b, lang, money);
        const details = (b.details ?? ["gift"])
          .map((d) => {
            if (d === "gift" && line.bonus) return lang === "fr" ? "★ Gratuit" : "★ مجاني";
            if (d === "piecePrice") return fieldNames[lang].piecePrice + " " + values.piecePrice;
            if (d === "reference") return line.reference;
            if (d === "pack" && quantities(line).perCarton) return `× ${dz(quantities(line).perCarton!)}`;
            if (d === "discount" && Number(line.discount) > 0) return `− ${money(Number(line.discount), 2)}`;
          })
          .filter(Boolean)
          .join(" · ");
        return (
          <tbody key={i}>
            {stacked && tracks.length < cols.length && (
              <tr>
                <th colSpan={tracks.length} style={{ ...cell, textAlign: "start" }}>
                  <TicketProductName name={line.name} />
                </th>
              </tr>
            )}
            <tr>
              {tracks.map((c) => (
                <td style={cell} key={c}>
                  {c === "name" ? <TicketProductName name={line.name} /> : <bdi>{values[c]}</bdi>}
                </td>
              ))}
            </tr>
            {details && (
              <tr>
                <td style={{ ...cell, textAlign: "start" }} colSpan={tracks.length}>
                  {details}
                </td>
              </tr>
            )}
          </tbody>
        );
      })}
    </table>
  );
}
function ExtraQr({ target, width }: { target: string; width?: number }) {
  const matrix = QRCode.create(target, { errorCorrectionLevel: "M" }).modules;
  const paths: string[] = [];
  for (let y = 0; y < matrix.size; y++)
    for (let x = 0; x < matrix.size; x++) if (matrix.get(y, x)) paths.push(`M${x},${y}h1v1h-1z`);
  return (
    <svg
      role="img"
      aria-label="QR"
      viewBox={`-4 -4 ${matrix.size + 8} ${matrix.size + 8}`}
      style={{ display: "inline-block", width: `${width ?? 30}%`, background: "white" }}
      shapeRendering="crispEdges"
    >
      <path d={paths.join("")} fill="black" />
    </svg>
  );
}
export function CustomBlock(props: Props) {
  const { block: b, ticket, lang, values } = props;
  const text = fillText(b.text?.[lang] ?? "", values);
  if (b.kind === "table") return <ProductTable {...props} />;
  if (b.fields || sectionFields[b.kind])
    return (
      <>
        {text && <strong>{text}</strong>}
        {(b.fields ?? sectionFields[b.kind] ?? []).map(
          (f) =>
            values[f] &&
            !(b.hideZeroDebt && (f === "oldDebt" || f === "newDebt") && Number(ticket[f]) === 0) && (
              <ReceiptField key={f} field={f} {...props} />
            ),
        )}
      </>
    );
  if (b.kind === "qr")
    return (
      <>
        {b.target && <ExtraQr target={b.target} width={b.width} />}
        <div>{text}</div>
      </>
    );
  if (b.kind === "pair")
    return (
      <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 }}>
        <span>{text}</span>
        <span>{fillText(b.second?.[lang] ?? "", values)}</span>
      </div>
    );
  if (b.kind === "coupon")
    return (
      <div style={{ border: "1px dashed", padding: 5 }}>
        {text}
        <div>
          <bdi>{b.code}</bdi>
        </div>
      </div>
    );
  if (b.kind === "signature")
    return <div style={{ paddingTop: "5mm", borderBottom: "1px solid" }}>{text || fieldNames[lang].signature}</div>;
  return <>{text}</>;
}

function ReceiptField({ field, block, ticket, lang, values }: Props & { field: Field }) {
  const credit = (field === "oldDebt" || field === "newDebt") && Number(ticket[field]) < 0;
  return (
    <div style={{ display: "flex", justifyContent: "space-between", gap: 4 }}>
      <span>{credit ? creditBalanceLabel(lang, field) : block.labels?.[field]?.[lang] || fieldNames[lang][field]}</span>
      <bdi>{credit ? dzMoney(Math.abs(Number(ticket[field])), 2) : values[field]}</bdi>
    </div>
  );
}
