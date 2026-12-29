/**
 * Je fabrique deux paquets web Windows autonomes en code applicatif.
 * Seul le dossier web est public. Le reverse proxy et PostgreSQL restent
 * des services administrés par l'entreprise sur sa propre infrastructure.
 */
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { execFileSync } from "node:child_process";
import { cpSync, copyFileSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const root = resolve(import.meta.dirname, "..");
const client = join(root, "apps/web");
const requireWeb = createRequire(join(client,"package.json"));

/** Je contrôle les fichiers réellement remis. Un lien pourrait inclure le
 * répertoire d'un autre projet ou un profil contenant des données privées.
 */
export function manifest(directory) {
  function list(path) {
    return readdirSync(join(directory, path)).sort().flatMap(name => {
      const file = path ? path + "/" + name : name;
      const item = join(directory, file);
      const stat = lstatSync(item);
      if (stat.isSymbolicLink()) throw new Error("Lien interdit dans le paquet.");
      if (stat.isDirectory()) return list(file);
      if (file === "SHA256SUMS") return [];
      if (!stat.isFile() || !/^(?:stock-(?:admin|api)\.exe|edition\.txt|Caddyfile|LICENSE|start\.ps1|guide-terrain\.md|web\.md|web\/index\.html|web\/assets\/[a-zA-Z0-9._-]+\.(?:css|js|svg|png|woff2?))$/u.test(file)) {
        throw new Error("Fichier hors périmètre " + file);
      }
      return [createHash("sha256").update(readFileSync(item)).digest("hex") + "  " + file];
    });
  }
  return list("").join("\n") + "\n";
}

/** Je fixe la cible sur l'origine de la page. Ni les variables du développeur
 * ni ses fichiers de configuration ne doivent entrer dans le client livré.
 */
async function compile(directory) {
  const { build } = await import(pathToFileURL(requireWeb.resolve("vite")).href);
  const { default: react } = await import(pathToFileURL(requireWeb.resolve("@vitejs/plugin-react")).href);
  await build({
    root: client, configFile:false, envDir:false, envFile:false, publicDir:false,
    plugins:[react()], logLevel:"warn", envPrefix:"DONJ_UNUSED_PUBLIC_ENV_",
    define: {
      "import.meta.env.VITE_API_BASE_URL":JSON.stringify("/api"),
      "import.meta.env.VITE_DONJ_RUST_DEMO":JSON.stringify("0"),
      "import.meta.env.VITE_DESKTOP_MODE":JSON.stringify("0"),
      "import.meta.env.VITE_DEMO_PREFILL":JSON.stringify("0"),
      "import.meta.env.VITE_ENABLE_DETAILED_HEALTH":JSON.stringify("1"),
    },
    resolve:{alias:{
      "@rack-stock-pro/contracts":join(root,"packages/contracts/src/index.ts"),
      "@rack-stock-pro/domain":join(root,"packages/domain/src/index.ts")
    }},
    build:{outDir:directory,emptyOutDir:false,sourcemap:false},
  });
}

/** Un exécutable optimisé peut contenir des chemins de diagnostics du poste.
 * Les deux formes courantes des chaînes Windows sont contrôlées avant copie.
 */
export function checkPaths(bytes,profile) {
  if (!profile || profile.length<4) throw new Error("Profil de compilation non identifié.");
  const text=bytes.toString("latin1").replaceAll("\0","").replaceAll("\\","/").toLowerCase();
  if (text.includes(profile.replaceAll("\\","/").toLowerCase())) {
    throw new Error("Chemin de développement détecté dans le programme compilé.");
  }
}

/** La même compilation verrouillée que sur Windows évite d’inscrire les
 * chemins privés de Cargo dans le paquet. Les outils de charge sont exclus.
 */
function productionBinaries() {
  const target=join(root,"apps/desktop/.temp/stock-native-v2");
  const user=process.env.USERPROFILE;
  if (!user || !/^[a-z]:[\\/]/iu.test(user)) throw new Error("Profil de compilation absent.");
  for(const item of [join(root,"apps/desktop/.temp"),target]){
    const stat=lstatSync(item,{throwIfNoEntry:false});
    if (stat && (!stat.isDirectory() || realpathSync.native(item)!==item)) throw new Error("Cache de compilation non conforme.");
  }
  const flags=["--remap-path-prefix="+user+"=user","--remap-path-prefix="+root+"=stock"];
  execFileSync("cargo",["build","--manifest-path","backend/Cargo.toml","-p","stock-api","--locked","--offline",
    "--release","--bin","stock-api","--bin","stock-admin","-j","3"],{
      cwd:root,windowsHide:true,stdio:"inherit",
      env:{...process.env,CARGO_ENCODED_RUSTFLAGS:flags.join("\x1f"),CARGO_TARGET_DIR:target}
    });
  return join(target,"release");
}

/** Je ne remplace jamais une édition existante. Les deux livrables partagent
 * les mêmes programmes et le choix d'installation reste explicite.
 */
export async function pack(profile = "release") {
  if (process.platform !== "win32" || !["debug","release"].includes(profile)) throw new Error("Profil Windows inconnu.");
  const output = join(root,".temp");
  mkdirSync(output,{recursive:true});
  if (lstatSync(output).isSymbolicLink()) throw new Error("Répertoire de fabrication invalide.");
  const binaries = profile === "release" ? productionBinaries() : join(root,"backend/target/debug");
  const work = mkdtempSync(join(output,"web-"+profile+"-"));
  await compile(join(work,"client"));
  for (const edition of ["trial","company"]) {
    const name = "DONJ-STOCK-PRO-web-" + edition;
    const directory = join(work,name);
    mkdirSync(directory);
    cpSync(join(work,"client"),join(directory,"web"),{recursive:true,errorOnExist:true,force:false});
    for (const file of ["stock-api.exe","stock-admin.exe"]) {
      const source=join(binaries,file);
      if (!lstatSync(source).isFile()) throw new Error("Exécutable de stock non conforme.");
      if (profile==="release") checkPaths(readFileSync(source),process.env.USERPROFILE);
      copyFileSync(source,join(directory,file));
    }
    for (const file of ["infra/stock-web/start.ps1","infra/stock-web/Caddyfile","LICENSE","docs/rust/web.md","docs/rust/guide-terrain.md"]) {
      copyFileSync(join(root,file),join(directory,file.split("/").at(-1)));
    }
    writeFileSync(join(directory,"edition.txt"),edition+"\n");
    writeFileSync(join(directory,"SHA256SUMS"),manifest(directory));
    if (profile === "release") {
      const archive = join(work,name+".zip");
      execFileSync("tar.exe",["-a","-cf",archive,"-C",work,name],{windowsHide:true});
      const hash = createHash("sha256").update(readFileSync(archive)).digest("hex");
      writeFileSync(archive+".sha256",hash+"  "+name+".zip\n");
      console.log(edition,hash);
    }
  }
  console.log(work);
  return work;
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await pack(process.argv[2] ?? "release");
}
