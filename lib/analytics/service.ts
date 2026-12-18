import "server-only";
import { and, eq, isNull } from "drizzle-orm";
import type { AnalyticsPurchase } from "@/lib/analytics/compute";
import { getDb } from "@/lib/db";
import { purchases } from "@/lib/db/schema";
import type { CurrentUser } from "@/lib/session";

/** Everything /analytics needs from the user's orders (only those columns). */
export async function listAnalyticsPurchases(
  user: CurrentUser,
): Promise<AnalyticsPurchase[]> {
  return getDb().query.purchases.findMany({
    where: and(eq(purchases.userId, user.id), isNull(purchases.deletedAt)),
    columns: {
      id: true,
      storeName: true,
      currency: true,
      totalAmount: true,
      orderDate: true,
      orderDateEstimated: true,
      status: true,
      returnDeadline: true,
      shippingStatus: true,
      deliveryDate: true,
      deliveryDateEstimated: true,
    },
    with: {
      items: {
        columns: {
          name: true,
          category: true,
          quantity: true,
          unitPrice: true,
          itemStatus: true,
          returnType: true,
          returnStage: true,
          returnRequestedOn: true,
          refundAmount: true,
          refundExpectedBy: true,
          refundReceivedOn: true,
        },
      },
    },
  });
}
