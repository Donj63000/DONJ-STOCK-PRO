/** Je partage le même logo entre l'ouverture de session, la navigation et la récupération d'accès. */
import type { ReactElement } from "react";
import wordmark from "./assets/donj.png";

/** Un seul nom accessible évite de lire deux fois la marque, même quand l'image ne charge pas. */
export function ProductBrand(): ReactElement {
  return (
    <div className="product-brand" role="img" aria-label="DONJ STOCK PRO">
      <img src={wordmark} width={171} height={47} alt="" />
      <span>STOCK PRO</span>
    </div>
  );
}
