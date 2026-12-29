// Je garde les services liés à la session Windows du responsable. La fermeture
// envoie STOP puis laisse le temps à PostgreSQL de terminer proprement.
using System;
using System.IO;
using System.Text;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Security.Cryptography;

namespace Donj.Setup {
    internal sealed class ServerHost : IDisposable {
        readonly string folder;
        Process process;
        string error;
        bool requested;
        public event Action Stopped;
        public ServerHost(string folder) { this.folder = folder; }

        // L'identité ne contient ni le nom de l'utilisateur ni celui du site.
        public static string Key(string folder) {
            using (var sha = SHA256.Create())
                return @"Local\DONJ.Stock.Server." + BitConverter.ToString(sha.ComputeHash(Encoding.UTF8.GetBytes(Path.GetFullPath(folder).TrimEnd('\\').ToUpperInvariant()))).Replace("-", "");
        }
        public static bool Running(string folder) {
            Mutex existing;
            if (!Mutex.TryOpenExisting(Key(folder), out existing)) return false;
            existing.Dispose();
            return true;
        }

        // Les secrets déchiffrés passent uniquement dans le tube privé du
        // processus démarré par ce gestionnaire. Aucun journal ne les reçoit.
        public async Task Start() {
            var secret = Configuration.Unlock(folder);
            var info = new ProcessStartInfo(Path.Combine(folder, "node.exe"), "server.cjs") {
                WorkingDirectory = folder, UseShellExecute = false, CreateNoWindow = true,
                RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
                StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
            };
            info.EnvironmentVariables.Clear();
            foreach (string key in new [] { "SystemRoot","WINDIR","TEMP","TMP","USERPROFILE","LOCALAPPDATA","APPDATA","COMSPEC","ProgramFiles","ProgramFiles(x86)","ProgramData" }) {
                string value = Environment.GetEnvironmentVariable(key);
                if (value != null) info.EnvironmentVariables[key] = value;
            }
            info.EnvironmentVariables["PATH"] = Environment.SystemDirectory + ";" + Environment.GetFolderPath(Environment.SpecialFolder.Windows);
            process = new Process { StartInfo = info, EnableRaisingEvents = true };
            process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) {
                if (!String.IsNullOrEmpty(e.Data) && e.Data.Length <= 270 && e.Data.IndexOf("://", StringComparison.Ordinal) < 0 && error == null)
                    error = e.Data;
            };
            process.Exited += delegate {
                var cb = Stopped;
                if (!requested && cb != null) cb();
            };
            process.Start();
            process.BeginErrorReadLine();
            try {
                byte[] bytes = Encoding.UTF8.GetBytes(Configuration.Json(secret) + "\n");
                try { process.StandardInput.BaseStream.Write(bytes, 0, bytes.Length); process.StandardInput.BaseStream.Flush(); }
                finally { Array.Clear(bytes, 0, bytes.Length); }
                var answer = process.StandardOutput.ReadLineAsync();
                if (await Task.WhenAny(answer, Task.Delay(210000)).ConfigureAwait(false) != answer)
                    throw new InvalidOperationException("La préparation a dépassé le délai prévu. Fermez puis relancez le serveur.");
                if (await answer.ConfigureAwait(false) != "READY" || process.HasExited) {
                    if (process.WaitForExit(3000)) process.WaitForExit();
                    throw new InvalidOperationException(error ?? "Le serveur ne peut pas démarrer. Vérifiez le port, les droits et les paramètres réseau.");
                }
                Configuration.ForgetAdministrator(folder, secret);
            } catch { Dispose(); throw; }
        }

        public void Dispose() {
            if (process == null) return;
            requested = true;
            try {
                if (!process.HasExited) {
                    try {
                        var stream = process.StandardInput.BaseStream;
                        var stop = Encoding.ASCII.GetBytes("STOP\n");
                        stream.Write(stop, 0, stop.Length);
                        stream.Flush();
                        process.StandardInput.Close();
                    } catch (IOException) { }
                    process.WaitForExit(150000);
                }
            } finally { process.Dispose(); process = null; }
        }
    }
}
