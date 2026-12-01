import { getDb } from "@khidi/db";
import { formatStaffName, t } from "@khidi/i18n";
import { getPriceHistory } from "@khidi/pricing";
import { formatPrice } from "@khidi/pricing/format";
import { formatTbilisiDateTime } from "@khidi/shared";

export async function PriceHistory({ skuId, userId, storefronts }: { skuId: string; userId: string; storefronts: { id: string; name: string }[] }) {
  const history = await getPriceHistory(getDb(), { userId }, skuId);
  if (!history.length) return <p className="k-muted">{t("pricing.empty")}</p>;
  return <div className="k-table-wrap" style={{ marginTop: ".6rem" }}><table className="k-table">
    <thead><tr>
      <th scope="col">{t("pricing.changed")}</th><th scope="col">{t("pricing.store")}</th><th scope="col" className="k-col-num">{t("prices.col.current")}</th>
      <th scope="col">{t("prices.vat")}</th><th scope="col">{t("pricing.author")}</th><th scope="col">{t("prices.reason")}</th>
    </tr></thead>
    <tbody>{history.map(({ price, authorName }) => <tr key={price.id}>
      <td className="k-num">{formatTbilisiDateTime(price.setAt)}</td>
      <td>{storefronts.find((row) => row.id === price.storefrontId)?.name ?? "—"}</td>
      <td className="k-col-num k-num">{price.kind === "SET" ? formatPrice(price.basePriceMinor!) : <span className="k-badge k-badge--danger">{t("pricing.withdraw")}</span>}</td>
      <td>{t(price.vatIncluded ? "prices.vat_included_short" : "prices.vat_excluded_short")}</td>
      <td>{formatStaffName(authorName)}</td>
      <td>{price.reason === "SKU merged" ? t("pricing.reason_merged") : price.reason === "SKU split" ? t("pricing.reason_split") : price.reason ?? "—"}</td>
    </tr>)}</tbody>
  </table></div>;
}
