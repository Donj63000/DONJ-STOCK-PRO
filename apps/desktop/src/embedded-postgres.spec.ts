/**
 * Je vérifie que le lancement Windows inspecte une base existante avant de toucher aux droits.
 * Une erreur d'édition ne doit jamais réinitialiser un compte technique ou restaurer du stock.
 */
import {beforeEach,describe,expect,it,vi} from "vitest";
import {EmbeddedPostgres} from "./embedded-postgres";
import {resolveRuntimePaths} from "./runtime-paths";
import {runCommand} from "./process-runner";

vi.mock("./process-runner",()=>({runCommand:vi.fn()}));
import { existsSync } from "node:fs";
vi.mock("node:fs",()=>({ lstatSync: () => ({isDirectory: () => true}),
  readFileSync:(path:string)=>path.endsWith("postmaster.pid")?`1234\n${paths.postgresDataDirectory}\n1\n55001\n`:
    path.endsWith("donj-owner")?"v2:company:test-id":path.endsWith("setup.pending")?"test-id":"18",
  existsSync:vi.fn(),mkdirSync:vi.fn(),readdirSync:()=>[],renameSync:vi.fn(),rmSync:vi.fn(),statSync:()=>({size:1}),unlinkSync:vi.fn(),writeFileSync:vi.fn()}));
const paths=resolveRuntimePaths({isPackaged:true,executablePath:"C:/Fixture/DonJDevRackPro.exe",resourcesPath:"C:/Fixture/resources",desktopProjectDirectory:"C:/Source"});
const config = { version: 2 as const, edition: "company" as const, installationId: "test-id", desktopPassword: "fixture", postgresOwnerPassword: "test-only", applicationPassword: "x".repeat(43), createdAt: "2026-01-01T00:00:00Z" };
beforeEach(()=> {
  vi.resetAllMocks();
  vi.mocked(existsSync).mockImplementation(path => !String(path).endsWith("setup.pending"));
});

describe("garde de démarrage Windows",()=>{
  it("refuse une base historique avant toute modification des rôles",async()=>{
    vi.mocked(runCommand).mockImplementation((_executable,args)=>{
      if(args.includes("status"))return Promise.resolve({exitCode:3,stdout:"",stderr:""});
      if(args.some(arg=>arg.includes("SELECT 1 FROM pg_database")))return Promise.resolve({exitCode:0,stdout:"1\n",stderr:""});
      if(args.includes("verify"))return Promise.reject(new Error("Base incompatible"));
      return Promise.resolve({exitCode:0,stdout:"",stderr:""});
    });
    await expect(new EmbeddedPostgres(paths,config,()=>undefined).start(55001)).rejects.toThrow("Base incompatible");
    expect(vi.mocked(runCommand).mock.calls.some(call=>call[2]?.stdin?.includes("CREATE ROLE"))).toBe(false);
    expect(vi.mocked(runCommand).mock.calls.some(call=>call[0].includes("pg_restore"))).toBe(false);
    const calls=vi.mocked(runCommand).mock.calls;
    expect(calls.find(call=>call[0].includes("pg_ctl")&&call[1][0]==="start")?.[2]?.captureOutput).toBe(false);
    expect(calls.filter(call=>call[0].includes("psql")).every(call=>call[2]?.captureOutput!==false)).toBe(true);
  });
  it("ouvre une nouvelle base sans importer une sauvegarde initiale",async()=>{
    vi.mocked(existsSync).mockReturnValue(true);
    vi.mocked(runCommand).mockImplementation((_executable,args)=>Promise.resolve({exitCode:args.includes("status")?3:0,stdout:"",stderr:""}));
    await expect(new EmbeddedPostgres(paths,config,()=>undefined).start(55001)).resolves.toEqual({databaseWasCreated:true});
    const calls = vi.mocked(runCommand).mock.calls;
    expect(calls.find(call=>call[0].includes("createdb"))?.[1]).toContain("--owner=donjdev_rack_owner");
    expect(calls.filter(call=>call[0].endsWith("stock-admin.exe")).map(call=>call[1][0])).toEqual(["init","bootstrap","verify"]);
    expect(calls.find(call=>call[1][0]==="verify")?.[2]?.env).not.toHaveProperty("DONJ_STOCK_ADMIN_DATABASE_URL");
    expect(vi.mocked(runCommand).mock.calls.some(call=>call[0].includes("pg_restore"))).toBe(false);
  });
  it("ne prend jamais la main sur un serveur déjà en service", async () => {
    vi.mocked(runCommand).mockResolvedValue({exitCode:0,stdout:"",stderr:""});
    const pg = new EmbeddedPostgres(paths,config,vi.fn());
    await expect(pg.start(55001)).rejects.toThrow("active");
    await pg.stop();
    expect(vi.mocked(runCommand).mock.calls.map(call=>call[1][0])).toEqual(["status"]);
  });
});
