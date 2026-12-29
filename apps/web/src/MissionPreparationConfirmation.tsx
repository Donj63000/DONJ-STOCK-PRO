/** Je conserve les lectures de prise puis de pose avant la confirmation d'une préparation au quai.
 * Les deux étapes restent distinctes : aucune lecture de la source ne prouve la destination, et aucune étape ne vaut départ.
 */
import {useState,type ReactElement} from 'react';
import type {PalletExitMissionScanVerification} from '@rack-stock-pro/contracts';
import {MissionScanConfirmation} from './MissionScanConfirmation';
export function MissionPreparationConfirmation({palletCode,positionCode,disabled,allowManual,onConfirm}:{palletCode:string;positionCode:string;disabled:boolean;allowManual:boolean;onConfirm:(source:PalletExitMissionScanVerification,destination:PalletExitMissionScanVerification)=>void}):ReactElement{
 const [source,setSource]=useState<PalletExitMissionScanVerification|null>(null);
 return <section aria-label="Préparation vers le quai de départ"><p>Palette {palletCode} vers {positionCode}. Le stock reste réservé à sa commande après la pose.</p>
  {source?<><p>Prise lue : {source.palletCode} depuis {source.locationCode}. Relisez la palette et le quai de pose.</p><MissionScanConfirmation label={`J'ai préparé ${palletCode} sur ${positionCode}`} disabled={disabled} allowManual={allowManual} onConfirm={destination=>onConfirm(source,destination)}/><button type="button" disabled={disabled} onClick={()=>setSource(null)}>Relire la prise à la source</button></>:
   <MissionScanConfirmation label={`J'ai pris ${palletCode} pour préparation`} disabled={disabled} allowManual={allowManual} onConfirm={setSource}/>}
 </section>;
}
