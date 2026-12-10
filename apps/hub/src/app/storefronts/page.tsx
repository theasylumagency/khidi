import { readPaymentRouting } from "@khidi/fulfillment/payment-routing";
import { PaymentRoutingForm } from "../../components/payment-routing-form.tsx";
import { TableScroll } from "../../components/table-scroll.tsx";
import { t } from "@khidi/i18n";
import { getDb } from "@khidi/db";
import { listStorefronts } from "@khidi/entities";
import { listPendingPairings } from "@khidi/auth";
import { StorefrontPairing } from "../../components/storefront-pairing.tsx";
import "../../components/pricing.css";
import { isSharedWarehouseBrowser, requirePageAuth } from "../../lib/session.ts";

export const dynamic = "force-dynamic";

export default async function StorefrontsPage() {
  const admin = await requirePageAuth({ allowedRoles: ["ADMIN"] });
  const db = getDb();
  const [storefronts, pending, sharedDevice] = await Promise.all([
    listStorefronts(db), listPendingPairings(db, admin), isSharedWarehouseBrowser()
  ]);

  const routes = await Promise.all(storefronts.filter(sf => sf.active).map(async sf => ({
    store: sf.id, name: sf.name, routing: await readPaymentRouting(db, sf.id),
  })));
  return (
    <div className="hub-stack">
      <StorefrontPairing stores={storefronts.filter(s => s.active).map(({ id, name, domain }) => ({ id, name, domain }))} pending={pending} sharedDevice={sharedDevice} />
      <section className="hub-panel">
        <h1>{t("ui.storefronts")}</h1>
        <p style={{ margin: "0 0 1.25rem 0", color: "#475569", fontSize: "0.9rem" }}>
          თითოეული მაღაზია იღებს მხოლოდ საკუთარ ფასებს, ხელმისაწვდომობას და მისსავე <code>media_base_url</code>-ზე მიბმულ სურათების ბმულებს.
        </p>

        <TableScroll><table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.9rem" }}>
          <thead>
            <tr style={{ borderBottom: "2px solid #cbd5e1", textAlign: "left" }}>
              <th style={{ padding: "0.75rem" }}>კოდი</th>
              <th style={{ padding: "0.75rem" }}>დასახელება</th>
              <th style={{ padding: "0.75rem" }}>დომენი</th>
              <th style={{ padding: "0.75rem" }}>გამყიდველი იურ. პირი</th>
              <th style={{ padding: "0.75rem" }}>სურათების მისამართი</th>
              <th style={{ padding: "0.75rem" }}>TTL პოლიტიკა (CARD / COD)</th>
            </tr>
          </thead>
          <tbody>
            {storefronts.map((sf) => (
              <tr key={sf.id} style={{ borderBottom: "1px solid #e2e8f0" }}>
                <td style={{ padding: "0.75rem", fontWeight: 700 }}>
                  <code>{sf.key}</code>
                </td>
                <td style={{ padding: "0.75rem" }}>{sf.name}</td>
                <td style={{ padding: "0.75rem" }}>
                  <code>{sf.domain}</code>
                </td>
                <td style={{ padding: "0.75rem" }}>
                  <code>{sf.sellerEntityKey}</code>{" "}
                  <span style={{ fontSize: "0.8rem", color: "#64748b" }}>
                    ({sf.sellerPricesIncludeVat ? "VAT incl." : "Non-VAT"})
                  </span>
                </td>
                <td style={{ padding: "0.75rem" }}>
                  <code>{sf.mediaBaseUrl}</code>
                </td>
                <td style={{ padding: "0.75rem", fontSize: "0.8rem" }}>
                  CARD: {sf.reservationPolicyJson.CARD}წმ / COD:{" "}
                  {sf.reservationPolicyJson.CASH_ON_DELIVERY}წმ
                </td>
              </tr>
            ))}
          </tbody>
        </table></TableScroll>
      </section>
      {routes.map(route => <PaymentRoutingForm key={route.store} {...route} />)}
    </div>
  );
}
