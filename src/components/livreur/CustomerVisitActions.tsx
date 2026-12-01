"use client";

import { ClipboardPlus, MapPin, ShoppingBag } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";

export function CustomerVisitActions({ onSale, onOrder, onVisit, onCancel, canTrade }: {
  onSale?: () => void;
  onOrder: () => void;
  onVisit: () => void;
  onCancel: () => void;
  canTrade: boolean;
}) {
  const t = useTranslations("livreur");
  const visit = useTranslations("noSaleVisit");
  const common = useTranslations("common");
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-2 gap-2">
        {onSale && (
          <Button onClick={onSale} disabled={!canTrade} className="min-h-12 gap-2">
            <ShoppingBag size={17} aria-hidden="true" /> {t("newSale")}
          </Button>
        )}
        <Button onClick={onOrder} disabled={!canTrade} variant={onSale ? "secondary" : "primary"} className={`min-h-12 gap-2 ${onSale ? "" : "col-span-2"}`}>
          <ClipboardPlus size={17} aria-hidden="true" /> {t("newCommand")}
        </Button>
        <Button onClick={onVisit} variant="outline" className="min-h-11 gap-2">
          <MapPin size={17} aria-hidden="true" /> {visit("record")}
        </Button>
        <Button onClick={onCancel} variant="ghost" className="min-h-11">{common("cancel")}</Button>
      </div>
    </div>
  );
}
