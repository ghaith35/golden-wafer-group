import { getSession } from "@/lib/auth/session";
import { prisma } from "@/lib/db";

export async function getNotificationAdmin() {
  const session = await getSession();
  if (session?.role !== "Admin") return null;
  const admin = await prisma.user.findFirst({
    where: { id: session.userId, companyId: session.companyId, isActive: true, role: "Admin" },
    select: { id: true },
  });
  return admin ? session : null;
}
