/** Je vérifie que l'édition générique ne réutilise pas les données d'une autre installation Windows. */
import {describe,expect,it} from "vitest";
import {resolveRuntimePaths} from "./runtime-paths";
import {mkdtempSync, mkdirSync, unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {buildDatabaseUrl,createDesktopIdentity, loadOrCreateRuntimeConfig} from "./runtime-config";
describe("isolation Windows",()=>{
  it("isole les bases des éditions Rust, sans reprises automatiques",()=>{
    const paths=resolveRuntimePaths({isPackaged:true,executablePath:"C:/Applications/DonJDev/DonJDevRackPro.exe",resourcesPath:"C:/Applications/DonJDev/resources",desktopProjectDirectory:"C:/Sources/desktop"});
    expect(paths.dataDirectory).toMatch(/DONJ-STOCK-PRO-company-data$/u);
    expect(paths).not.toHaveProperty("migrationsDirectory");
    expect(paths).not.toHaveProperty("initialBackupPath");
  });
  it("conserve l'identité et refuse les configurations mélangées ou perdues", () => {
    const dir = mkdtempSync(join(tmpdir(),"stock-test-"));
    const file = join(dir, "runtime-config.json");
    const config = loadOrCreateRuntimeConfig(file,"trial");
    expect(loadOrCreateRuntimeConfig(file,"trial")).toEqual(config);
    expect(() => loadOrCreateRuntimeConfig(file,"company")).toThrow("incompatible");
    mkdirSync(join(dir,"postgres-data-v18"));
    unlinkSync(file);
    expect(() => loadOrCreateRuntimeConfig(file,"trial")).toThrow("absente");
  });
  it("encode le secret et garde une identité stable du poste",()=>{
    expect(buildDatabaseUrl("test @:/",5544)).toBe("postgresql://donjdev_rack_app:test%20%40%3A%2F@127.0.0.1:5544/donjdev_rack_pro");
    expect(createDesktopIdentity("LOCAL\\operateur","POSTE1")).toEqual(createDesktopIdentity("LOCAL\\operateur","POSTE1"));
  });
});
