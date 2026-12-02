export type TourProgress = {
  tourneeId: string;
  clientIds: string[];
  documentClientIds: string[];
  noSaleClientIds: string[];
};

export function tourProgressCounts(progress: TourProgress) {
  const documents = new Set(progress.documentClientIds);
  const noSales = new Set(progress.noSaleClientIds);
  let withDocument = 0;
  let withoutSale = 0;
  for (const id of new Set(progress.clientIds)) {
    if (documents.has(id)) withDocument++;
    else if (noSales.has(id)) withoutSale++;
  }
  const total = new Set(progress.clientIds).size;
  const visited = withDocument + withoutSale;
  return { total, visited, remaining: total - visited, withDocument, withoutSale };
}
