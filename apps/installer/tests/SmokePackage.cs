// Je charge le véritable installateur de stock sans lancer ses fenêtres.
// Seul le mode de recette du moteur est autorisé. Les services utilisent des
// ports locaux libres et chaque rôle a un dossier et des données jetables.
using System;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Reflection;
using System.Security.Cryptography;
using System.Text;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Donj.Setup {
    internal static class SmokePackage {
        static readonly string Root = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory).TrimEnd('\\');
        static readonly Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
        static readonly List<object> Checks = new List<object>();
        static readonly HashSet<int> Ports = new HashSet<int>();
        static Assembly Package;
        static string Step;

        // Les messages viennent uniquement du banc, jamais des réponses serveur,
        // des exceptions d’authentification ou des paramètres de connexion.
        static void At(string step) {
            Step = step;
            Console.WriteLine(step);
        }
        static void Check(bool success, string reason) {
            if (success) return;
            Step += " / " + reason;
            throw new InvalidOperationException();
        }
        static string Hash(string path) {
            using (var input = File.OpenRead(path))
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
        }
        static Type FromPackage(string name) { return Package.GetType("Donj.Setup." + name, true); }
        static object Call(string type, string method, params object[] arguments) {
            return FromPackage(type).GetMethod(method, BindingFlags.Static | BindingFlags.Public)
                .Invoke(null, arguments);
        }

        // Je ne prescris jamais de port fixe à la machine. Le serveur
        // confirmera à son tour qu’il peut réserver la boucle locale.
        static int Port() {
            for (int attempt = 0; attempt < 20; ++attempt) {
                var socket = new TcpListener(IPAddress.Loopback, 0);
                try {
                    socket.ExclusiveAddressUse = true;
                    socket.Start();
                    int port = ((IPEndPoint)socket.LocalEndpoint).Port;
                    if (port >= 1024 && Ports.Add(port)) return port;
                } finally { socket.Stop(); }
            }
            throw new InvalidOperationException();
        }
        static string Secret() {
            byte[] data = new byte[32];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(data);
            return BitConverter.ToString(data).Replace("-", "");
        }

        // L’objet SetupProfile appartient bien à l’assembly de l’installateur.
        // Je ne réimplémente pas l’écriture des choix ni le traitement DPAPI.
        sealed class Scenario {
            public readonly string Mode, Edition, Folder, Origin, Password, Company;
            public readonly bool Server, Trial;
            public readonly string[] Components;
            public const string Admin = "controle.local";

            public Scenario(string mode, string edition, string clientUrl) {
                Mode = mode;
                Edition = edition;
                Folder = Path.Combine(Root, mode);
                Server = mode == "server" || mode == "both";
                Trial = edition == "trial";
                Company = "Atelier de contrôle " + mode;
                Origin = Server ? "http://127.0.0.1:" + Port() : clientUrl;
                Password = Secret();
                At(mode + " / préparation " + edition);
                Check(!Directory.Exists(Folder) && !File.Exists(Folder), "destination déjà occupée");
                var profile = Activator.CreateInstance(FromPackage("SetupProfile"), true);
                var fields = new Dictionary<string, object> {
                    {"Mode", mode}, {"Edition", edition}, {"Company", Company}, {"Folder", Folder},
                    {"Site", "depot"}, {"SiteName", "Dépôt pilote"}, {"Zone", "z1"}, {"ZoneName", "Réserve"},
                    {"Unit", "boîte"}, {"CreateSite", true}, {"Shortcut", false}, {"AutoStart", false},
                    {"Lan", false}, {"ClientUrl", clientUrl}, {"User", Admin}, {"Password", Password}, {"Confirm", Password}
                };
                if (Server) fields.Add("Port", new Uri(Origin).Port.ToString(System.Globalization.CultureInfo.InvariantCulture));
                foreach (var pair in fields) profile.GetType().GetField(pair.Key).SetValue(profile, pair.Value);
                foreach (string method in new [] {"ValidateProfile", "ValidateServer", "CheckPort"})
                    profile.GetType().GetMethod(method).Invoke(profile, null);

                At(mode + " / installation isolée");
                Action<string> configure = stage => Call("Configuration", "Write", stage, profile);
                Call("Deployment", "Install", Folder, Mode, Edition, false, false, configure, null, true);
                var receipt = File.ReadAllLines(FileName(".donj-installation-v1"), Utf8);
                var first = receipt[0].Split('\t');
                Check(first.Length == 8 && first[2] == Folder && first[3] == mode && first[4] == edition &&
                    first[5] == "test" && receipt.Skip(1).All(line => line.StartsWith("F\t", StringComparison.Ordinal)),
                    "reçu ou raccourci hors périmètre");
                Components = receipt.Skip(1).Select(line => line.Split('\t')[2]).ToArray();
                Inspect();
            }

            public string FileName(string name) { return Path.Combine(Folder, name); }
            void Expect(string name, bool expected) {
                Check(File.Exists(FileName(name)) == expected, "sélection incorrecte de " + name);
            }

            // Le client distant ne doit contenir que le lanceur, la licence,
            // le reçu et son adresse. Aucun serveur caché ni stock autonome.
            void Inspect() {
                At(Mode + " / composants et première configuration");
                bool desktop = Mode == "desktop";
                bool client = Mode == "client";
                foreach (string name in new [] {"DonjManager.exe", "LICENCE-DONJ-STOCK-PRO.txt", "manager.json"}) Expect(name, true);
                foreach (string name in new [] {"DonjStockPro.exe", "resources/app.asar", "resources/edition.txt", "first-run.json"})
                    Expect(name, desktop);
                foreach (string name in new [] {"node.exe", "server.cjs", "database.cjs", "gateway.cjs", "config.cjs",
                    "private.cjs", "first-run.cjs", "LICENSE.node.txt", "server.json", "credentials.bin"}) Expect(name, Server);
                foreach (string name in new [] {"resources/api/stock-api.exe", "resources/api/stock-admin.exe",
                    "resources/web/index.html", "resources/postgresql/bin/postgres.exe", "resources/postgresql/bin/pg_ctl.exe"})
                    Expect(name, !client);
                Expect("server.pfx", false);
                Check(!Directory.EnumerateFiles(Folder, "*.lnk", SearchOption.AllDirectories).Any(), "raccourci inattendu");
                var settings = Configuration.Read(Folder);
                Check(settings.mode == Mode && settings.origin == Origin && settings.edition == Edition, "réglages du gestionnaire");
                if (desktop) Check(File.ReadAllText(FileName("resources/edition.txt")).Trim() == Edition, "édition autonome");
                if (client) {
                    Check(Components.Length == 2 && Directory.GetFileSystemEntries(Folder).Length == 4, "contenu du client");
                } else {
                    string file = FileName(Server ? "server.json" : "first-run.json");
                    var raw = File.ReadAllBytes(file);
                    Check(raw.Length > 0 && raw[0] == (byte)'{', "encodage de la fiche");
                    var data = Read(Utf8.GetString(raw));
                    Check((int)data["version"] == 1 && (string)data["edition"] == Edition &&
                        (string)data["companyName"] == Company, "entreprise ou édition");
                    Check((string)data["siteCode"] == (Trial ? "" : "DEPOT") && (string)data["siteName"] == (Trial ? "" : "Dépôt pilote") &&
                        (string)data["zoneCode"] == (Trial ? "" : "Z1") && (string)data["zoneName"] == (Trial ? "" : "Réserve") &&
                        (string)data["unit"] == (Trial ? "" : "boîte"), "séparation entreprise et exemples");
                    if (Server) {
                        Check((string)data["origin"] == Origin && (string)data["username"] == Admin, "adresse ou administrateur");
                        Check(Configuration.Unlock(Folder).password == Password, "coffre de première ouverture");
                    }
                }
                CheckSecrets(this, new [] {Password});
            }

            // Le retrait est effectué par le vrai moteur sur sa propre copie.
            // Le test échoue si le programme reste présent ou si le stock disparaît.
            public void Withdraw() {
                At(Mode + " / désinstallation isolée");
                var preserved = new List<string> {"manager.json"};
                if (Mode == "desktop") preserved.Add("first-run.json");
                if (Server) preserved.AddRange(new [] {"server.json", "credentials.bin", "server-data/identity.dpapi",
                    "server-data/postgres-18/PG_VERSION", "server-data/postgres-18/stock.instance"});
                var before = preserved.ToDictionary(name => name, name => Hash(FileName(name)));
                Call("Deployment", "Uninstall", Folder, true);
                Check(Components.All(name => !File.Exists(FileName(name))) && !File.Exists(FileName(".donj-installation-v1")), "programme résiduel");
                Check(before.All(p => p.Value == Hash(FileName(p.Key))), "configuration ou base modifiée");
                Checks.Add(new { mode = Mode, edition = Edition, components = Components.Length, removed = true, preserved = before.Count });
            }
        }

        static Dictionary<string, object> Read(string json) {
            return Json.Deserialize<Dictionary<string, object>>(json);
        }

        // Je vérifie les valeurs générées, y compris si elles sont à cheval sur
        // deux blocs d’un journal. La mémoire reste bornée pour les fichiers WAL.
        static void CheckSecrets(Scenario test, IEnumerable<string> secrets) {
            var binary = Encoding.GetEncoding(28591);
            var markers = secrets.SelectMany(value => new [] { value, binary.GetString(Encoding.Unicode.GetBytes(value)) }).ToArray();
            int overlap = markers.Max(text => text.Length) - 1;
            var bytes = new byte[262144 + overlap];
            var sources = Directory.EnumerateFiles(test.Folder).Where(file =>
                !test.Components.Contains(Path.GetFileName(file), StringComparer.OrdinalIgnoreCase));
            string dir = test.FileName("server-data");
            if (Directory.Exists(dir)) sources = sources.Concat(Directory.EnumerateFiles(dir, "*", SearchOption.AllDirectories));
            foreach (string file in sources) {
                using (var stream = File.OpenRead(file)) {
                    int tail = 0, used;
                    while ((used = stream.Read(bytes, tail, bytes.Length - tail)) > 0) {
                        var block = binary.GetString(bytes, 0, tail + used);
                        Check(markers.All(marker => block.IndexOf(marker, StringComparison.Ordinal) < 0), "secret de recette écrit en clair");
                        int count = Math.Min(overlap, tail + used);
                        Buffer.BlockCopy(bytes, tail + used - count, bytes, 0, count);
                        tail = count;
                    }
                }
            }
        }

        // Le coffre chiffré doit appartenir à ce compte et correspondre à
        // l’identité renvoyée par l’API du candidat. Aucune valeur n’est exportée.
        static void CheckVault(Scenario test, string instance) {
            byte[] raw = ProtectedData.Unprotect(File.ReadAllBytes(test.FileName("server-data/identity.dpapi")), null,
                DataProtectionScope.CurrentUser);
            try {
                var state = Read(Utf8.GetString(raw));
                Check((string)state["id"] == instance && (string)state["phase"] == "ready" &&
                    (string)state["edition"] == test.Edition, "identité locale incohérente");
                var values = new [] {"owner","app","mfa"}.Select(name => (string)state[name]).ToArray();
                Check(values.All(text => text.Length >= 40) && values.Distinct().Count() == 3, "identifiants techniques");
                CheckSecrets(test, values.Concat(new [] { test.Password }));
            } finally { Array.Clear(raw, 0, raw.Length); }
        }

        // La lecture passe par la passerelle publique de la copie et son
        // authentification. Je n'interroge jamais les tables directement.
        static Dictionary<string,object> Request(HttpClient client, string path, object payload = null) {
            using (var request = new HttpRequestMessage(payload == null ? HttpMethod.Get : HttpMethod.Post, "/api/" + path)) {
                if (payload != null) request.Content = new StringContent(Configuration.Json(payload), Utf8, "application/json");
                using (var response = client.SendAsync(request).GetAwaiter().GetResult()) {
                    Check(response.StatusCode == HttpStatusCode.OK, "HTTP " + (int)response.StatusCode + " sur " + path.Split('?')[0]);
                    var body = response.Content.ReadAsStringAsync().GetAwaiter().GetResult();
                    return Read(body);
                }
            }
        }

        static Dictionary<string,object> Only(object data) {
            var rows = ((System.Collections.IEnumerable)data).Cast<Dictionary<string,object>>().ToArray();
            Check(rows.Length == 1, "une seule ligne attendue");
            return rows[0];
        }

        static string ReadBack(Scenario test) {
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseProxy = false, UseDefaultCredentials = false,
                    CookieContainer = new CookieContainer(), UseCookies = true })
            using (var http = new HttpClient(handler) { BaseAddress = new Uri(test.Origin), Timeout = TimeSpan.FromSeconds(15),
                    MaxResponseContentBufferSize = 1024 * 1024 }) {
                http.DefaultRequestHeaders.Add("Origin", test.Origin);
                http.DefaultRequestHeaders.Add("X-RackPro-Login", "1");
                var session = Request(http, "auth/login", new { username = Scenario.Admin, password = test.Password });
                http.DefaultRequestHeaders.Remove("X-RackPro-Login");
                http.DefaultRequestHeaders.Add("X-CSRF-Token", (string)session["csrfToken"]);
                var settings = Request(http, "installation");
                Check((string)settings["companyName"] == test.Company, "nom de l’entreprise");
                var site = Only(settings["sites"]);
                var zone = Only(site["zones"]);
                Check((string)site["code"] == "DEPOT" && (string)zone["code"] == (test.Trial ? "RESERVE" : "Z1"), "adresse préparée");
                var units = Request(http, "catalogue/entries?kind=UNIT");
                var stock = Request(http, "pallets?scopeMode=ALL_SITES&page=1&pageSize=10");
                Check((int)stock["total"] == (test.Trial ? 7 : 0), "quantité de palettes");
                if (test.Trial) {
                    Check((int)units["total"] == 3, "unités d’essai");
                    var quality = Only(Request(http, "batch-quality?lotNumber=ESSAI-CONTROLE-Q01")["items"]);
                    Check((string)quality["qualityStatus"] == "QUARANTINE", "lot de démonstration");
                } else {
                    Check((string)site["name"] == "Dépôt pilote" && (string)zone["name"] == "Réserve" &&
                        (string)Only(units["items"])["label"] == "boîte", "choix de première configuration");
                    Check((int)Request(http, "catalogue/products")["total"] == 0, "catalogue entreprise non vide");
                }
                using (var logout = http.PostAsync("/api/auth/logout", null).GetAwaiter().GetResult())
                    Check(logout.IsSuccessStatusCode, "fermeture de session");
                return (string)settings["instanceId"];
            }
        }

        // La visite dans le navigateur est facultative. J'utilise le Node du
        // poste de développement et je ne laisse que l'adresse du script dans
        // la ligne de commande. Les identifiants passent par le tube privé.
        static void VisitBrowser(Scenario test) {
            if (Environment.GetEnvironmentVariable("DONJ_SETUP_BROWSER_TEST") != "1") return;
            At("server / parcours navigateur");
            string node = Environment.GetEnvironmentVariable("DONJ_SETUP_TEST_NODE");
            string script = Path.GetFullPath(Path.Combine(Root, "..", "..", "apps", "installer", "tests", "browser.cjs"));
            Check(File.Exists(script) && File.Exists(node) && Path.IsPathRooted(node) &&
                String.Equals(Path.GetFileName(node), "node.exe", StringComparison.OrdinalIgnoreCase), "script ou Node de développement absent");
            var info = new ProcessStartInfo(node, "\"" + script + "\"") {
                WorkingDirectory = Root, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true
            };
            using (var child = Process.Start(info)) {
                byte[] input = Utf8.GetBytes(Configuration.Json(new {
                    origin = test.Origin, username = Scenario.Admin, password = test.Password,
                    companyName = test.Company, output = Root
                }));
                try {
                    var pipe = child.StandardInput.BaseStream;
                    pipe.Write(input, 0, input.Length);
                    pipe.Flush();
                } finally {
                    Array.Clear(input, 0, input.Length);
                    child.StandardInput.Close();
                }
                Check(child.WaitForExit(300000) && child.ExitCode == 0, "parcours navigateur non validé");
            }
            Checks.Add(new { mode = test.Mode, browser = true, exitCode = 0 });
        }

        // Je vérifie l’adresse du véritable serveur en fonctionnement, avant
        // puis après le retrait du mot de passe de démarrage du coffre DPAPI.
        static void Serve(Scenario test, bool serverOnly) {
            string instance = null;
            for (int round = 1; round <= 2; round++) {
                At(test.Mode + " / ouverture " + round);
                if (round == 2) Check(String.IsNullOrEmpty(Configuration.Unlock(test.Folder).password), "mot de passe conservé");
                using (var host = new ServerHost(test.Folder)) {
                    host.Start().GetAwaiter().GetResult();
                    Check(String.IsNullOrEmpty(Configuration.Unlock(test.Folder).password), "mot de passe de préparation non retiré");
                    At(test.Mode + " / santé et relecture " + round);
                    Connection.Check(test.Origin).GetAwaiter().GetResult();
                    string current = ReadBack(test);
                    if (instance != null) Check(instance == current, "identité après redémarrage");
                    instance = current;
                    if (test.Mode == "server" && round == 1) VisitBrowser(test);
                    if (!serverOnly && test.Mode == "server" && round == 1) {
                        var client = new Scenario("client", "company", test.Origin);
                        try {
                            var address = Configuration.Read(client.Folder).origin;
                            Check(address == test.Origin, "client relié au mauvais serveur");
                            ((Task)Call("Connection", "Check", address)).GetAwaiter().GetResult();
                        } finally { client.Withdraw(); }
                    }
                    At(test.Mode + " / fermeture " + round);
                }
                AssertClosed(test);
                CheckVault(test, instance);
                Checks.Add(new { mode = test.Mode, round, health = "ok", pallets = test.Trial ? 7 : 0,
                    checkedInitialValues = true, credentialCleared = true, noPlaintextMatch = true, closed = true });
            }
            if (test.Mode == "server") RunManager(test, instance);
        }

        // READY est émis par le gestionnaire qui possède la base de cette copie.
        // J'attends sa boucle de messages Windows puis j'adresse WM_QUIT à son
        // fil principal. Je n'énumère aucun autre processus et ne force pas l'arrêt.
        [System.Runtime.InteropServices.DllImport("user32.dll", EntryPoint="PostThreadMessageW", SetLastError=true)]
        static extern bool PostThreadMessage(int thread, uint message, IntPtr wParam, IntPtr lParam);
        [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
        static extern Microsoft.Win32.SafeHandles.SafeWaitHandle OpenThread(uint access, bool inherit, int thread);
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        static extern int GetProcessIdOfThread(Microsoft.Win32.SafeHandles.SafeWaitHandle handle);

        static void QuitManager(Process child, string expected) {
            Check(!child.HasExited && child.WaitForInputIdle(15000), "boucle Windows indisponible");
            child.Refresh();
            Check(String.Equals(child.MainModule.FileName, expected, StringComparison.OrdinalIgnoreCase), "binaire inattendu");
            var thread = child.Threads.Cast<ProcessThread>().OrderBy(t => t.StartTime).First();
            using (var handle = OpenThread(0x0800, false, thread.Id)) {
                Check(!handle.IsInvalid && GetProcessIdOfThread(handle) == child.Id && !child.HasExited, "fil étranger");
                Check(PostThreadMessage(thread.Id, 0x0012, IntPtr.Zero, IntPtr.Zero), "demande de fermeture refusée");
            }
            Check(child.WaitForExit(165000) && child.ExitCode == 0, "fermeture du gestionnaire incomplète");
        }

        static void RunManager(Scenario test, string instance) {
            At(test.Mode + " / gestionnaire réel --start");
            var path = test.FileName("DonjManager.exe");
            Check(!ServerHost.Running(test.Folder), "gestionnaire déjà actif");
            var info = new ProcessStartInfo(path, "--start") {
                WorkingDirectory = test.Folder, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardOutput = true, StandardOutputEncoding = Utf8
            };
            using (var child = Process.Start(info)) {
                var ready = child.StandardOutput.ReadLineAsync();
                Check(ready.Wait(225000) && ready.Result == "READY", "signal READY absent");
                try {
                    Check(ServerHost.Running(test.Folder), "mutex du gestionnaire absent");
                    Connection.Check(test.Origin).GetAwaiter().GetResult();
                    Check(ReadBack(test) == instance, "instance inattendue");
                } finally {
                    QuitManager(child, path);
                }
            }
            Check(!ServerHost.Running(test.Folder), "mutex du gestionnaire résiduel");
            AssertClosed(test);
            CheckVault(test, instance);
            Checks.Add(new { mode = test.Mode, manager = "--start", signal = "READY", health = "ok", quit = "WM_QUIT", closed = true });
        }

        static void AssertClosed(Scenario test) {
            Check(!File.Exists(test.FileName("server-data/postgres-18/postmaster.pid")), "serveur PostgreSQL encore en service");
            bool closed = false;
            try { Connection.Check(test.Origin).GetAwaiter().GetResult(); }
            catch (InvalidOperationException) { closed = true; }
            Check(closed, "port de service encore actif");
        }

        // Je conserve la preuve d’un échec partiel sans journaliser de réponse
        // brute. Les sorties de test ne partagent jamais une installation antérieure.
        public static int Main(string[] args) {
            try {
                At("Vérification du candidat et du répertoire réservé");
                var dir = new DirectoryInfo(Root);
                Check(dir.Parent.Name == ".temp" && System.Text.RegularExpressions.Regex.IsMatch(dir.Name, @"\Ait-[0-9a-f]{12}\z") &&
                    (dir.Attributes & FileAttributes.ReparsePoint) == 0, "répertoire de recette attendu");
                bool serverOnly = args.Length == 3 && args[2] == "--server-only";
                Check((args.Length == 2 || serverOnly) && Hash(args[0]) == args[1], "empreinte de l’installateur");
                using (var locked = File.Open(args[0], FileMode.Open, FileAccess.Read, FileShare.Read)) {
                    Package = Assembly.LoadFrom(args[0]);
                    Check(String.Equals(Path.GetFullPath(args[0]), Package.Location, StringComparison.OrdinalIgnoreCase) &&
                        Package.GetManifestResourceNames().Contains("payload.zip"), "programme chargé ou archive embarquée");
                    if (!serverOnly) new Scenario("desktop", "trial", "").Withdraw();
                    foreach (string mode in serverOnly ? new [] { "server" } : new [] { "server", "both" }) {
                        var test = new Scenario(mode, mode == "server" ? "company" : "trial", "");
                        Serve(test, serverOnly);
                        test.Withdraw();
                    }
                }
                File.WriteAllText(Path.Combine(Root, "recette.json"), Configuration.Json(new {
                    installerSha256 = args[1], completedUtc = DateTime.UtcNow.ToString("o"), sandbox = true, serverOnly, checks = Checks
                }), Utf8);
                Console.WriteLine(serverOnly ? "OK : serveur et gestionnaire retirés." : "OK : quatre rôles retirés et cinq arrêts serveur contrôlés.");
                return 0;
            } catch (Exception ex) {
                Console.Error.WriteLine("Échec : " + Step + " (" + ex.GetBaseException().GetType().Name + " / " + ex.GetBaseException().TargetSite.Name + ").");
                return 1;
            }
        }
    }
}
