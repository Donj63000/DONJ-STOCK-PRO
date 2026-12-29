/** J’empêche la remise de programmes qui contiennent le chemin d’un compte
 * de développement ou de ressources qui ne font pas partie du client web. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync,writeFileSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPaths,manifest } from "./rust-web.mjs";

test("refuse les chemins Windows privés même en UTF-16 et avec des barres inversées",()=>{
  for(const encoding of ["utf8","utf16le"]){
    for(const input of ["X:/Profils/essai/stock","X:\\Profils\\ESSAI\\projet"]){
      assert.throws(()=>checkPaths(Buffer.from(input,encoding),"x:\\profils\\essai"),/développement/u);
    }
  }
  assert.doesNotThrow(()=>checkPaths(Buffer.from("stock/src/main.rs"),"X:/Profils/essai"));
});

test("une donnée ajoutée ou un fichier de configuration exclut le dossier de fabrication",()=>{
  const directory=mkdtempSync(join(tmpdir(),"donj-web-check-"));
  try{
    writeFileSync(join(directory,"edition.txt"),"trial");
    const a=manifest(directory);
    writeFileSync(join(directory,"edition.txt"),"company");
    assert.notEqual(manifest(directory),a);
    writeFileSync(join(directory,".env"),"exemple");
    assert.throws(()=>manifest(directory),/hors périmètre/u);
  } finally {rmSync(directory,{recursive:true});}
});
