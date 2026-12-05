import { dz } from "@/lib/format";

export type OrderPack = { name: string; factor: number };

export function OrderCartonQuantity({ quantity, unit, pack }: {
  quantity: number; unit?: string | null; pack?: OrderPack | null;
}) {
  const cartons = pack ? Math.floor(quantity / pack.factor + 1e-9) : 0;
  const remainder = pack ? Math.round((quantity - cartons * pack.factor) * 1000) / 1000 : 0;
  return (
    <span className="inline-flex flex-wrap items-baseline justify-end gap-x-1 tabular-nums">
      <bdi>{dz(pack ? cartons : quantity, 3)} {pack?.name ?? unit}</bdi>
      {remainder > 0 && <bdi className="text-[.8em] font-medium text-(--text-secondary)">+ {dz(remainder, 3)} {unit}</bdi>}
    </span>
  );
}
