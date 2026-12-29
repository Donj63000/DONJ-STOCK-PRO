// Je sépare la fiche de premier démarrage, les réglages permanents et les
// secrets. Aucun mot de passe n'est injecté dans un raccourci ou une commande.
using System;
using System.IO;
using System.Text;
using System.Security.Cryptography;
using System.Web.Script.Serialization;

namespace Donj.Setup {
    internal sealed class ManagerSettings {
        public int version { get; set; }
        public string mode { get; set; }
        public string origin { get; set; }
        public string edition { get; set; }
    }

    internal sealed class Secrets {
        public string password { get; set; }
        public string pfxPassword { get; set; }
    }

    internal static class Configuration {
        static readonly Encoding Utf8 = new UTF8Encoding(false, true);
        static readonly byte[] Purpose = Utf8.GetBytes("DONJ.STOCK.PRO/Server/v1");
        public static string Json(object value) { return new JavaScriptSerializer().Serialize(value); }

        // L'installateur travaille dans un répertoire neuf et privé.
        // Un fichier déjà présent doit interrompre la préparation.
        static void Create(string folder, string name, byte[] bytes) {
            using (var file = new FileStream(Path.Combine(folder, name), FileMode.CreateNew, FileAccess.Write, FileShare.None)) {
                file.Write(bytes, 0, bytes.Length);
                file.Flush(true);
            }
        }

        public static void Write(string folder, SetupProfile p) {
            p.ValidateProfile();
            p.ValidateServer();
            var settings = new ManagerSettings { version = 1, mode = p.Mode, origin = p.Origin, edition = p.Edition };
            Create(folder, "manager.json", Utf8.GetBytes(Json(settings)));
            if (p.IsClient) return;
            bool site = !p.IsTrial && p.CreateSite;
            var fields = new System.Collections.Generic.Dictionary<string, object> {
                {"version", 1}, {"edition", p.Edition},
                {"companyName", p.Company.Trim().Length > 0 ? p.Company.Trim() : "Démonstration DONJ STOCK PRO"},
                {"siteCode", site ? p.Site.Trim().ToUpperInvariant() : ""},
                {"siteName", site ? p.SiteName.Trim() : ""},
                {"zoneCode", site ? p.Zone.Trim().ToUpperInvariant() : ""},
                {"zoneName", site ? p.ZoneName.Trim() : ""},
                {"unit", p.IsTrial ? "" : p.Unit.Trim()}
            };
            if (p.IsServer) {
                fields.Add("origin", p.Origin);
                fields.Add("username", p.User.Trim());
                fields.Add("pfxPath", p.Lan ? "server.pfx" : "");
                if (p.Lan) Create(folder, "server.pfx", p.CheckCertificate());
                Create(folder, "credentials.bin", Encrypt(new Secrets { password = p.Password, pfxPassword = p.Lan ? p.PfxPassword : "" }));
            }
            Create(folder, p.IsServer ? "server.json" : "first-run.json", Utf8.GetBytes(Json(fields)));
        }

        // Les réglages relus depuis le disque restent des données non fiables.
        // Je valide l'URL à nouveau avant toute ouverture dans le navigateur.
        public static ManagerSettings Read(string folder) {
            string file = Path.Combine(folder, "manager.json");
            if (new FileInfo(file).Length > 4096) throw new InvalidDataException("Configuration locale trop grande.");
            var value = new JavaScriptSerializer().Deserialize<ManagerSettings>(File.ReadAllText(file, Utf8));
            if (value == null || value.version != 1 || (value.edition != "trial" && value.edition != "company") ||
                (value.mode != "desktop" && value.mode != "client" && value.mode != "server" && value.mode != "both") ||
                (value.mode != "desktop" && SetupProfile.Address(value.origin) != value.origin))
                throw new InvalidDataException("Le profil d’installation est invalide.");
            return value;
        }

        static byte[] Encrypt(Secrets credentials) {
            byte[] data = Utf8.GetBytes(Json(credentials));
            try { return ProtectedData.Protect(data, Purpose, DataProtectionScope.CurrentUser); }
            finally { Array.Clear(data, 0, data.Length); }
        }
        public static Secrets Unlock(string folder) {
            string path = Path.Combine(folder, "credentials.bin");
            if (new FileInfo(path).Length > 32768) throw new InvalidDataException("Coffre local invalide.");
            byte[] data = ProtectedData.Unprotect(File.ReadAllBytes(path), Purpose, DataProtectionScope.CurrentUser);
            try { return new JavaScriptSerializer().Deserialize<Secrets>(Utf8.GetString(data)); }
            finally { Array.Clear(data, 0, data.Length); }
        }

        // Après la première vérification, seul le mot de passe du fichier
        // PFX reste nécessaire. Le remplacement atomique permet une reprise.
        public static void ForgetAdministrator(string folder, Secrets secrets) {
            if (String.IsNullOrEmpty(secrets.password)) return;
            secrets.password = "";
            string pending = Guid.NewGuid().ToString("N") + ".bin";
            Create(folder, pending, Encrypt(secrets));
            File.Replace(Path.Combine(folder, pending), Path.Combine(folder, "credentials.bin"), null);
        }
    }
}
