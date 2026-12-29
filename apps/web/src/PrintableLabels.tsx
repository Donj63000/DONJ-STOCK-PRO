/**
 * Commentaire pedagogique :
 * Ce fichier concerne l interface utilisateur React utilisee sur PC et mobile.
 * Le composant React affiche ou prepare une action, mais ne devient jamais source de verite du stock.
 * Je commente ce code pour rendre l intention lisible et eviter les modifications futures dangereuses.
 * Les commentaires expliquent l intention metier sans changer le comportement du code.
 */
import type { CSSProperties, ReactElement } from "react";
import type { LabelPrintJobResponse } from "@rack-stock-pro/contracts";

interface PrintableLabelsProps {
  readonly labelJobs: readonly LabelPrintJobResponse[];
}

export function PrintableLabels({ labelJobs }: PrintableLabelsProps): ReactElement {
  return (
    <section className="print-sheet" aria-label="Planche etiquettes">
      {labelJobs.map((labelJob) => {
        const printedCodeCount = [labelJob.label.qrDataUri, labelJob.label.barcodeDataUri].filter(Boolean).length;
        const labelStyle = {
          "--label-width-mm": `${labelJob.label.widthMm}mm`,
          "--label-height-mm": `${labelJob.label.heightMm}mm`,
        } as CSSProperties;

        return (
          <article key={labelJob.job.id} className="print-label-card" style={labelStyle}>
            <p>{labelJob.label.title}</p>
            <h2>{labelJob.label.code}</h2>
            <div className={`print-code-row ${printedCodeCount === 1 ? "single-code" : "dual-code"}`}>
              {labelJob.label.qrDataUri && (
                <img
                  alt={`QR ${labelJob.label.code}`}
                  className="print-code-image print-qr-image"
                  src={labelJob.label.qrDataUri}
                />
              )}
              {labelJob.label.barcodeDataUri && (
                <img
                  alt={`Code barre ${labelJob.label.code}`}
                  className="print-code-image print-barcode-image"
                  src={labelJob.label.barcodeDataUri}
                />
              )}
            </div>
            <ul>
              {labelJob.label.textLines.map((line, index) => (
                <li key={`${line}-${index}`}>{line}</li>
              ))}
            </ul>
          </article>
        );
      })}
    </section>
  );
}
