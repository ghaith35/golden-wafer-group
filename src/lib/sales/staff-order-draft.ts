type Draft = {
  kind: string;
  status: string;
  channel: string;
  createdById: string | null;
  isPortal: boolean;
  paid: unknown;
  staffDraftEditable: boolean | null;
  createdAt: Date;
  updatedAt: Date;
};

export function isStaffOrderDraft(
  order: Draft,
  userId: string,
  van: { kind: string; userId: string | null } | null,
): boolean {
  return order.kind === "ORDER" && order.status === "DRAFT" && order.channel === "VAN"
    && !order.isPortal && order.createdById === userId && van?.kind === "VAN" && van.userId === userId
    && Number(order.paid) === 0
    && (order.staffDraftEditable ?? +order.createdAt === +order.updatedAt);
}
