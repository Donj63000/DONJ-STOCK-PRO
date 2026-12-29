/**
 * Je vérifie les calculs du chronomètre sur de petites données en mémoire.
 * Aucun navigateur, serveur ou stock n'est ouvert par ces tests.
 */
import test from "node:test";
import assert from "node:assert/strict";
import {comparePixels,statistics} from "./rust-browser-volume-times.mjs";

test("le p95 de vingt passages conserve le dix-neuvième et rapporte aussi la pointe",()=>{
  const values = Array.from({length:20},(_,i)=>20-i);
  values[0] = 3800;
  assert.deepEqual(statistics(values),{n:20,median:10.5,p95:19,max:3800});
  assert.equal(values[0],3800);
  assert.deepEqual(statistics([]),{n:0,median:null,p95:null,max:null});
});

/** Chaque image représente cent petites cases dont une partie des pixels
 * simule une travée colorée sur le fond neutre du plan. */
function frame(shift) {
  return Array.from({length:100},(_,i)=>i>=shift && i<shift+10
    ? [20,82,120,255] : [228,233,238,255]).flat();
}

test("un canevas vide, une scène inchangée ou du bruit ne valident pas le zoom",()=>{
  const a = frame(0);
  assert.equal(comparePixels(frame(100)).drawn,false);
  assert.equal(comparePixels(a).drawn,true);
  assert.equal(comparePixels(a,a).moved,false);
  assert.equal(comparePixels(a.map(channel=>channel-2),a).moved,false);
  assert.throws(()=>comparePixels([],a));
  assert.throws(()=>comparePixels(a,a.slice(4)));
});

test("une modification visible et colorée est reconnue sur le même cadre",()=>{
  assert.deepEqual(comparePixels(frame(3),frame(0)),{drawn:true,moved:true,changed:6,count:100});
});
