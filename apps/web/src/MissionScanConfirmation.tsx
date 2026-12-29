/** Je prépare un seul geste de mission avec deux lectures indépendantes de la proposition affichée.
 * Les champs démarrent vides ; caméra ou douchette renseignent les codes puis le serveur revalide à la confirmation.
 * Une nouvelle instruction remonte ce formulaire pour ne jamais réutiliser la preuve de l'étape précédente.
 */
import { useEffect, useRef, useState, type ReactElement } from "react";
import type { PalletExitMissionScanVerification } from "@rack-stock-pro/contracts";

export function MissionScanConfirmation({label,disabled,allowManual,onConfirm}:{
  readonly label:string;readonly disabled:boolean;readonly allowManual:boolean;
  readonly onConfirm:(verification:PalletExitMissionScanVerification)=>void;
}):ReactElement {
  const [palletCode,setPalletCode]=useState("");
  const [locationCode,setLocationCode]=useState("");
  const [manual,setManual]=useState(false);
  const [reason,setReason]=useState("");
  const [cameraActive,setCameraActive]=useState(false);
  const [error,setError]=useState<string|null>(null);
  const video=useRef<HTMLVideoElement|null>(null);
  const controls=useRef<{stop:()=>void}|null>(null);
  const generation=useRef(0);
  // Une caméra demandée avant un changement d'instruction ne doit jamais écrire dans l'étape suivante.
  useEffect(()=>()=>{generation.current+=1;controls.current?.stop();const stream=video.current?.srcObject;
    if(stream && "getTracks" in stream) stream.getTracks().forEach(track=>track.stop());},[]);

  function stopCamera():void {
    generation.current+=1;controls.current?.stop();controls.current=null;
    const stream=video.current?.srcObject;
    if(stream && "getTracks" in stream) stream.getTracks().forEach(track=>track.stop());
    setCameraActive(false);
  }

  /** La caméra remplit un seul champ, puis s'arrête ; elle ne confirme jamais un mouvement. */
  async function scanCamera(target:"pallet"|"location"):Promise<void> {
    stopCamera();setError(null);
    if(window.isSecureContext===false || !navigator.mediaDevices?.getUserMedia) {
      setError("Caméra indisponible : utilisez la douchette, ou demandez le secours manuel à un responsable.");return;
    }
    const current=++generation.current;setCameraActive(true);
    try {
      const {BrowserMultiFormatReader}=await import("@zxing/browser");
      if(current!==generation.current || !video.current) return;
      const reader=new BrowserMultiFormatReader();
      const next=await reader.decodeFromConstraints({audio:false,video:{facingMode:{ideal:"environment"}}},video.current,(result,_scanError,scanner)=>{
        if(current!==generation.current){scanner.stop();return;}
        const code=result?.getText();if(!code)return;
        if(target==="pallet")setPalletCode(code);else setLocationCode(code);
        generation.current+=1;scanner.stop();controls.current=null;setCameraActive(false);
      });
      if(current!==generation.current)next.stop();else controls.current=next;
    }catch {if(current===generation.current){stopCamera();setError("Lecture caméra impossible. Vérifiez son autorisation ou utilisez la douchette.");}}
  }

  return <form className="mission-scan-confirmation" onSubmit={event=>{
    event.preventDefault();if(disabled || !palletCode.trim() || !locationCode.trim() || (manual && (!allowManual || reason.trim().length<3)))return;
    stopCamera();onConfirm({mode:manual?"MANUAL":"SCAN",palletCode:palletCode.trim(),locationCode:locationCode.trim(),...(manual?{manualReason:reason.trim()}:{})});
  }}>
    <fieldset disabled={disabled}>
      <legend>Vérification des objets terrain</legend>
      <p>Lisez la palette puis l'emplacement indiqué. Une lecture seule ne déplace aucun stock.</p>
      <label>Scanner la palette<input value={palletCode} autoComplete="off" onChange={event=>setPalletCode(event.target.value)} /></label>
      <button type="button" className="secondary-button" onClick={()=>void scanCamera("pallet")}>Caméra palette</button>
      <label>Scanner l'emplacement<input value={locationCode} autoComplete="off" onChange={event=>setLocationCode(event.target.value)} /></label>
      <button type="button" className="secondary-button" onClick={()=>void scanCamera("location")}>Caméra emplacement</button>
      <video ref={video} hidden={!cameraActive} muted playsInline aria-label="Caméra de vérification mission" />
      {cameraActive && <button type="button" onClick={stopCamera}>Arrêter la caméra</button>}
      {allowManual && <label><input type="checkbox" checked={manual} onChange={event=>setManual(event.target.checked)} />Secours manuel du responsable</label>}
      {manual && <label>Motif du secours manuel<input value={reason} maxLength={240} onChange={event=>setReason(event.target.value)} /></label>}
      {error && <p role="alert">{error}</p>}
      <button className="primary-button pallet-exit-big-action" type="submit" disabled={!palletCode.trim() || !locationCode.trim() || (manual && reason.trim().length<3)}>{label}</button>
    </fieldset>
  </form>;
}
