// Je décris ici les réponses de l'assistant. La validation est commune aux
// pages et à l'installation pour qu'aucun champ masqué ne change le stock.
using System;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Net.NetworkInformation;
using System.Text;
using System.Text.RegularExpressions;
using System.Globalization;
using System.Security.Cryptography.X509Certificates;

namespace Donj.Setup {
    internal sealed class SetupProfile {
        public string Mode = "desktop", Edition = "trial", Company = "", Site = "", SiteName = "", Zone = "", ZoneName = "", Unit = "";
        public string Folder = "", ClientUrl = "", Domain = "", Port = "8450", Pfx = "", PfxPassword = "";
        public string User = "", Password = "", Confirm = "";
        public bool CreateSite = false, Lan = false, Shortcut = true, AutoStart = true;
        public bool IsServer { get { return Mode == "server" || Mode == "both"; } }
        public bool IsClient { get { return Mode == "client"; } }
        public bool IsTrial { get { return Edition == "trial"; } }
        public string Origin {
            get {
                if (IsClient) return Address(ClientUrl);
                if (!IsServer) return "";
                return Address((Lan ? "https://" + Domain.Trim().ToLowerInvariant() : "http://127.0.0.1") + ":" + Port.Trim());
            }
        }

        // Les dossiers de base restent indépendants entre un essai et un
        // stock d'entreprise, même si les deux éditions coexistent sur le PC.
        public string DefaultFolder() {
            string part = IsClient ? "Client" : (IsTrial ? "Essai" : "Entreprise");
            if (IsServer) part += Mode == "both" ? "-Partage" : "-Serveur";
            return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Programs", "Donj", "StockPro", part);
        }
        // PostgreSQL 18 relit certains chemins Windows dans la page de codes
        // locale. Je bloque un chemin ambigu avant de créer le moindre cluster.
        // Cette limite ne s'applique ni à l'entreprise ni au nom de ses sites.
        public void ValidateDestination() {
            if (!IsClient && Folder.Any(c => c > 127))
                throw new InvalidOperationException("Pour la base PostgreSQL, choisissez un dossier sans accent ni caractère spécial, par exemple C:\\Stock\\Donj. Les noms de l’entreprise et du site peuvent contenir des accents.");
        }
        public string ModeLabel {
            get { return IsClient ? "Logiciel seul" : Mode == "server" ? "Serveur seul" : Mode == "both" ? "Logiciel et serveur partagé" : "Logiciel et serveur local"; }
        }

        // Une URL de connexion ne peut jamais contenir de mot de passe,
        // commande, lien externe à suivre ou chemin d'administration.
        public static string Address(string text) {
            var value = (text ?? "").Trim().ToLowerInvariant();
            if (value.EndsWith("/", StringComparison.Ordinal)) value = value.Substring(0, value.Length - 1);
            var match = Regex.Match(value, @"\A(https?)://([a-z0-9.-]+)(?::([1-9][0-9]{0,4}))?\z", RegexOptions.CultureInvariant);
            string host = match.Groups[2].Value, digits = match.Groups[3].Value;
            int port = digits.Length == 0 ? 443 : int.Parse(digits, CultureInfo.InvariantCulture);
            bool local = match.Groups[1].Value == "http" && host == "127.0.0.1" && digits.Length != 0 && port >= 1024;
            if (!match.Success || port > 65535 || (!local && (match.Groups[1].Value != "https" || !ValidDomain(host))))
                throw new InvalidOperationException("Indiquez une adresse HTTPS complète, sans chemin. Pour ce PC seul, utilisez http://127.0.0.1 suivi du port.");
            return local ? value : "https://" + host + (port == 443 ? "" : ":" + digits);
        }
        public static bool ValidDomain(string host) {
            return host.Length <= 253 && host.Contains(".") && Regex.IsMatch(host.Split('.').Last(), "[a-z]") &&
                host.Split('.').All(s => Regex.IsMatch(s, @"\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\z", RegexOptions.CultureInvariant));
        }

        // Les codes physiques restent courts pour les étiquettes. Aucune
        // unité, implantation ni capacité n'est inventée par l'assistant.
        static void Name(string value, string label, int limit, bool optional) {
            if ((!optional && String.IsNullOrWhiteSpace(value)) || value.Trim().Length > limit || value.Any(Char.IsControl) || Regex.IsMatch(value, @"[\u202a-\u202e\u2066-\u2069]|[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]"))
                throw new InvalidOperationException(label + " doit contenir " + (optional ? "au plus " : "entre 1 et ") + limit + " caractères, sans saut de ligne.");
        }
        public void ValidateProfile() {
            if (!new [] {"client","server","both","desktop"}.Contains(Mode) || (Edition != "company" && Edition != "trial"))
                throw new InvalidOperationException("Choisissez une installation et une édition disponibles.");
            if (IsClient) { Address(ClientUrl); return; }
            Name(Company, "Le nom de l’entreprise", 160, IsTrial);
            if (IsTrial) return;
            Name(Unit, "L’unité", 64, true);
            if (!CreateSite) return;
            Name(SiteName, "Le nom du site", 160, false);
            Name(ZoneName, "Le nom de la zone", 160, false);
            foreach (var code in new [] {Site, Zone})
                if (!Regex.IsMatch(code.Trim(), @"\A[a-zA-Z0-9]{1,20}\z"))
                    throw new InvalidOperationException("Site et zone nécessitent chacun un code de 1 à 20 lettres ou chiffres, sans accents ni espaces.");
        }
        public void ValidateServer() {
            if (!IsServer) return;
            int port;
            if (!int.TryParse(Port.Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out port) || port < 1024 || port > 65535)
                throw new InvalidOperationException("Choisissez un port compris entre 1024 et 65535.");
            if (Lan && !ValidDomain(Domain.Trim().ToLowerInvariant())) throw new InvalidOperationException("Indiquez uniquement le nom DNS du serveur, par exemple stock.societe.fr.");
            Address(Origin);
            if (!Regex.IsMatch(User.Trim(), @"\A[a-z0-9._-]{3,64}\z")) throw new InvalidOperationException("Choisissez un identifiant de 3 à 64 caractères. Lettres minuscules, chiffres, point, tiret et tiret bas sont acceptés.");
            if (Password.Count(c => !Char.IsLowSurrogate(c)) < 14 || Encoding.UTF8.GetByteCount(Password) > 256 || Password.Any(Char.IsControl) || Password.Trim() != Password)
                throw new InvalidOperationException("Prévoyez au moins 14 caractères et 256 octets au maximum, sans espace au début ni à la fin.");
            if (Password != Confirm) throw new InvalidOperationException("Les mots de passe administrateur sont différents.");
            if (Lan) CheckCertificate();
        }

        // Je contrôle le fichier sans installer de certificat dans Windows.
        // Le serveur vérifie ensuite le nom DNS et la chaîne TLS avant READY.
        public byte[] CheckCertificate() {
            if (String.IsNullOrWhiteSpace(Pfx)) throw new InvalidOperationException("Choisissez le certificat .pfx de votre serveur.");
            var file = new FileInfo(Pfx);
            if (PfxPassword.Length == 0 || !file.Exists || file.Length == 0 || file.Length > 4 * 1024 * 1024 ||
                !String.Equals(file.Extension, ".pfx", StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Sélectionnez un certificat .pfx protégé par mot de passe de 4 Mo maximum.");
            var bytes = File.ReadAllBytes(file.FullName);
            try {
                using (var cert = new X509Certificate2(bytes, PfxPassword, X509KeyStorageFlags.EphemeralKeySet)) {
                    if (!cert.HasPrivateKey || cert.NotAfter < DateTime.Now || cert.NotBefore > DateTime.Now || !cert.Verify())
                        throw new InvalidOperationException("Certificat sans clé privée, non valide ou non approuvé sur ce poste.");
                }
            } catch (System.Security.Cryptography.CryptographicException) {
                throw new InvalidOperationException("Le certificat est illisible. Vérifiez le fichier PFX et son mot de passe.");
            }
            return bytes;
        }

        // Pour un partage, un nom qui désigne un autre ordinateur doit
        // être corrigé avant l'installation. Le serveur vérifie à nouveau
        // les interfaces lors du démarrage, car le réseau peut avoir changé.
        static bool PrivateV4(IPAddress address) {
            if (address.AddressFamily != AddressFamily.InterNetwork) return false;
            var bytes = address.GetAddressBytes();
            return bytes[0]==10 || (bytes[0]==192 && bytes[1]==168) ||
                (bytes[0]==172 && bytes[1]>=16 && bytes[1]<=31);
        }
        static IPAddress[] LocalNetwork(string domain) {
            var local = NetworkInterface.GetAllNetworkInterfaces()
                .Where(n=>n.OperationalStatus==OperationalStatus.Up)
                .SelectMany(n=>n.GetIPProperties().UnicastAddresses).Select(a=>a.Address).Where(PrivateV4).ToArray();
            try {
                var addresses = Dns.GetHostAddresses(domain).Where(ip=>ip.AddressFamily==AddressFamily.InterNetwork).Distinct().ToArray();
                if (addresses.Length>0 && addresses.All(local.Contains)) return addresses;
            } catch (SocketException) { }
            throw new InvalidOperationException("Le nom DNS doit désigner une adresse IPv4 privée de ce PC. Faites vérifier le réseau avant d’activer le partage.");
        }

        // Je vérifie le port sur les seules interfaces concernées, puis
        // le libère immédiatement. Le serveur le réserve au démarrage.
        public void CheckPort() {
            if (!IsServer) return;
            foreach (var address in Lan ? LocalNetwork(Domain.Trim()) : new [] {IPAddress.Loopback}) {
                var listener = new TcpListener(address, new Uri(Origin).Port);
                try { listener.ExclusiveAddressUse = true; listener.Start(); }
                catch (SocketException) { throw new InvalidOperationException("Ce port est déjà utilisé ou réservé. Choisissez un autre numéro."); }
                finally { listener.Stop(); }
            }
        }
    }
}
