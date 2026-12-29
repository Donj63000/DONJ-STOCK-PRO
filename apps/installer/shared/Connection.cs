// Le client Windows vérifie l'identité du logiciel et l'état de sa base
// avant d'ouvrir la fenêtre. La confiance TLS reste celle de Windows.
using System;
using System.Net;
using System.Net.Http;
using System.IO;
using System.Diagnostics;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Donj.Setup {
    internal static class Connection {
        sealed class Health {
            public string service { get; set; }
            public string status { get; set; }
        }

        public static async Task Check(string url) {
            var origin = SetupProfile.Address(url);
            using (var handler = new HttpClientHandler { AllowAutoRedirect = false, UseCookies = false, UseDefaultCredentials = false, UseProxy = false })
            using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(7), MaxResponseContentBufferSize = 16384 }) {
                try {
                    using (var response = await client.GetAsync(origin + "/api/health/ready").ConfigureAwait(false)) {
                        if (response.StatusCode != HttpStatusCode.OK) throw new InvalidDataException("Le serveur ne se déclare pas prêt. Vérifiez le service, la base et l’adresse indiquée.");
                        var text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                        var result = new JavaScriptSerializer().Deserialize<Health>(text);
                        if (result == null || result.service != "donj-stock-api" || result.status != "ok")
                            throw new InvalidDataException("Cette adresse ne correspond pas à un serveur DONJ STOCK PRO disponible.");
                    }
                } catch (InvalidDataException) { throw; }
                  catch (Exception) { throw new InvalidOperationException("Connexion impossible. Vérifiez le nom du serveur, son port, le réseau et la validité du certificat."); }
            }
        }

        // La fenêtre applicative d'Edge garde les protections du navigateur.
        // Une autre configuration Windows peut ouvrir son navigateur habituel.
        public static void Open(string url) {
            string origin = SetupProfile.Address(url);
            foreach (var location in new [] {Environment.SpecialFolder.ProgramFilesX86, Environment.SpecialFolder.ProgramFiles}) {
                string edge = Path.Combine(Environment.GetFolderPath(location), "Microsoft", "Edge", "Application", "msedge.exe");
                if (!File.Exists(edge)) continue;
                Process.Start(new ProcessStartInfo(edge, "--app=" + origin) { UseShellExecute = false });
                return;
            }
            Process.Start(new ProcessStartInfo(origin) { UseShellExecute = true });
        }
    }
}
