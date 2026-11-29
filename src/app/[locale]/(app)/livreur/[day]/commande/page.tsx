import { pickCurrentTour } from "@/lib/tournees/day-tours";
import { setRequestLocale, getTranslations } from "next-intl/server";
import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";
import { getLivreurVan, getDayStamp } from "../../_data";
import { JourneeGate } from "@/components/livreur/JourneeGate";
import { parseDay, sameDay, todaySlug } from "../../_days";
import { CommandeClient } from "./CommandeClient";
import { canEditOwnOrders } from "@/lib/staff-permissions";

/// Livreur "طلب جديد" — request-only flow: scan → products → recap → send.
/// Lands as a priced DRAFT order for the admin to confirm.
export default async function LivreurCommandePage({
  params,
  searchParams,
}: {
  params: Promise<{ locale: string; day: string }>;
  searchParams: Promise<{ client?: string; edit?: string }>;
}) {
  const { locale, day } = await params;
  const sp = await searchParams;
  setRequestLocale(locale);
  const session = await getSession();
  if (!session) redirect(`/${locale}/login`);
  const date = parseDay(day);
  if (!date) redirect(`/${locale}/livreur`);
  const t = await getTranslations("livreur");
  const tc = await getTranslations("common");
  const allowOrderEdit = canEditOwnOrders(session.role);
  const editId = allowOrderEdit && typeof sp.edit === "string" ? sp.edit : null;
  const van = await getLivreurVan(session.companyId, session.userId);
  if (!van) redirect(`/${locale}/livreur`);

  const vanQr = await prisma.store.findFirst({ where: { id: van.id, companyId: session.companyId }, select: { qrOrderRequired: true } });
  const [client, products, categories, tiers, nullStock, locatedStock, settings, tournees] = await Promise.all([
    sp.client
      ? prisma.customer.findFirst({
          where: { id: sp.client, companyId: session.companyId },
          select: { id: true, name: true, code: true, phone: true, gpsLat: true, gpsLng: true, tierId: true, balance: true },
        })
      : null,
    prisma.product.findMany({
      where: { companyId: session.companyId, isActive: true },
      include: {
        images: { orderBy: { sortOrder: "asc" } },
        tierPrices: true,
        qtyTiers: true,
        conversions: { include: { unit: true } },
        baseUnit: true,
        category: { select: { id: true, name: true } },
      },
      orderBy: { name: "asc" },
      take: 500,
    }),
    prisma.productCategory.findMany({
      where: { companyId: session.companyId },
      select: { id: true, name: true },
      orderBy: { name: "asc" },
    }),
    prisma.priceTier.findMany({
      where: { companyId: session.companyId, isActive: true },
      select: { id: true, name: true },
    }),
    prisma.stockBatch.groupBy({
      by: ["productId"],
      where: { companyId: session.companyId, storeId: null, transferId: null },
      _sum: { qty: true },
    }),
    prisma.stockBatch.groupBy({
      by: ["productId"],
      where: { companyId: session.companyId, transferId: null, location: { kind: "DEPOT" } },
      _sum: { qty: true },
    }),
    prisma.companySettings.findUnique({
      where: { companyId: session.companyId },
      select: { pieceSalesEnabled: true },
    }),
    prisma.tournee.findMany({
      where: { companyId: session.companyId, locationId: van.id, status: "OPEN" },
      select: { id: true, date: true, slot: true, createdAt: true, startedAt: true, finishedAt: true, status: true },
    }),
  ]);

  // Two tours may run that day: sales attach to the one being driven.
  // The journée (stamps, sales, orders) is ALWAYS today's; the picked day only
  // chooses which clients are listed.
  const jDate = parseDay(todaySlug())!;
  const tour = pickCurrentTour(tournees.filter((x) => sameDay(new Date(x.date), jDate)));
  // Main-depot availability (null store = legacy main stock + DEPOT stores).
  const stockMap: Record<string, number> = {};
  for (const b of [...nullStock, ...locatedStock]) {
    stockMap[b.productId] = (stockMap[b.productId] ?? 0) + Number(b._sum.qty ?? 0);
  }

  const dayStamp = await getDayStamp(session.companyId, van.id, jDate);
  return (
    <JourneeGate
      locale={locale}
      day={day}
      role={session.role}
      require="active"
      stamp={dayStamp}
      allowOrderEdit={allowOrderEdit}
      initialOrderEdit={!!editId}
      labels={{ gateStartT: t("gateStartT"), gateStartM: t("gateStartM"), gateStartBtn: t("gateStartBtn"), gateEndT: t("gateEndT"), gateEndM: t("gateEndM"), gateEndBtn: t("gateEndBtn") }}
    >
    <CommandeClient
      locale={locale}
      companyId={session.companyId}
      day={day}
      vanId={van.id}
      vanName={van.name}
      tourneeId={tour?.id ?? null}
      allowOrderEdit={allowOrderEdit}
      initialEditId={editId}
      initialClient={client ? JSON.parse(JSON.stringify(client)) : null}
      products={JSON.parse(JSON.stringify(products))}
      categories={JSON.parse(JSON.stringify(categories))}
      tiers={tiers}
      depotStock={stockMap}
      allowPieces={settings?.pieceSalesEnabled ?? false}
      qrRequired={vanQr?.qrOrderRequired ?? true}
      labels={{
        remove: t("remove"), chooseClient: t("chooseClient"), searchClient: t("searchClient"),
        scanTitle: t("scanTitle"), scanHint: t("scanHint"), scan: t("scan"),
        gallery: t("gallery"), qrNotFound: t("qrNotFound"), backToDash: t("backToDash"),
        products: t("products"), searchProduct: t("searchProduct"), allCats: t("allCats"),
        qty: t("qty"), colis: t("colis"), confirm: t("confirm"), cancel: t("cancel"),
        total: t("total"), stock: t("stock"), stockDepot: t("stockDepot"), empty: t("empty"), saved: t("saved"),
        clients: t("clients"), backToProducts: t("backToProducts"),
        request: t("request"), sendRequest: t("sendRequest"), save: tc("save"), loading: tc("loading"),
        tierBase: t("tierBase"), tierBaseBtn: t("tierBaseBtn"), tierByQuantity: t("tierByQuantity"),
        orderSaved: t("orderSaved"), orderQueued: t("orderQueued"),
        notes: t("notes"), commandes: t("commandes"), offline: t("offline"),
        errRemise: t("errRemise"), errQr: t("errQr"), errStock: t("errStock"), errBonus: t("errBonus"),
        errCashOnly: t("errCashOnly"), errDebtOff: t("errDebtOff"),
        errClientReq: t("errClientReq"), errCreditLimit: t("errCreditLimit"),
        errOverpaid: t("errOverpaid"), errSaveFailed: t("errSaveFailed"),
        syncFirst: t("syncFirst"),
        camNeedHttps: t("camNeedHttps"), camDenied: t("camDenied"), camUnsupported: t("camUnsupported"),
      }}
    />
    </JourneeGate>
  );
}
