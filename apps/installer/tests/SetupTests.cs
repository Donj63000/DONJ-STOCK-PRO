// Je rends les vraies vues WPF dans des images pour vérifier les boutons,
// les étapes et la lisibilité sans écrire dans une installation Windows.
using System;
using System.IO;
using System.Windows;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;
using System.Net;
using System.Net.Sockets;

namespace Donj.Setup {
    internal static class Tests {
        static int checks;
        public static void Expect(bool valid, string message) {
            if (!valid) throw new Exception(message);
            checks++;
        }
        // Un champ incorrect doit bloquer avant la copie des programmes.
        static void Denied(Action operation) {
            try { operation(); }
            catch (InvalidOperationException) { checks++; return; }
            throw new Exception("Un formulaire incohérent a été accepté.");
        }
        [STAThread]
        public static int Main(string[] args) {
            try {
                var app = new Application { ShutdownMode = ShutdownMode.OnExplicitShutdown };
                foreach (string value in new [] { "", "https://x@y.fr", "file:///test", "http://example.fr", "http://127.0.0.1:80", "https://test:99999", "https://stock.test/abc", "https://stock.test?x", "https://stock.test:0", "http://192.168.10.1:8450", "https://stock.test:8443 --extra", "https://stock.test#x" })
                    Denied(delegate { SetupProfile.Address(value); });
                Expect(SetupProfile.Address(" HTTPS://STOCK.EXAMPLE.ORG:8443/ ") == "https://stock.example.org:8443","URL");
                var p = new SetupProfile();
                p.ValidateProfile();
                string demo = p.DefaultFolder();
                p.Edition = "company";
                Expect(demo != p.DefaultFolder(),"séparation des éditions");
                Denied(p.ValidateProfile);
                p.Company = "Entrepôt\u202E";
                Denied(p.ValidateProfile);
                p.Folder = @"C:\Dépôt\Stock";
                Denied(p.ValidateDestination);
                p.Folder = @"C:\Depot\Stock";
                p.ValidateDestination();
                p.Company = "Entrepôt d’essai";
                p.ValidateProfile();
                p.CreateSite = true;
                Denied(p.ValidateProfile);
                p.SiteName = "Centre"; p.ZoneName = "Réserve"; p.Site = "N1"; p.Zone = "A-1";
                Denied(p.ValidateProfile);
                p.Zone = "A1";
                p.ValidateProfile();
                p.Mode = "server"; p.User = "gestion";
                Denied(p.ValidateServer);
                p.Password = Guid.NewGuid().ToString();
                Denied(p.ValidateServer);
                p.Confirm = p.Password;
                p.ValidateServer();
                p.Port = "65536";
                Denied(p.ValidateServer);
                var listener = new TcpListener(IPAddress.Loopback,0);
                try {
                    listener.Start();
                    p.Port = ((IPEndPoint)listener.LocalEndpoint).Port.ToString();
                    Denied(p.CheckPort);
                } finally { listener.Stop(); }
                p.CheckPort();
                p.Lan = true;
                Denied(p.ValidateServer);
                p.Domain = "stock.example.org";
                Denied(p.ValidateServer);
                p.Mode = "client";
                p.Folder = @"C:\Dépôt\Stock";
                p.ValidateDestination();
                Denied(p.ValidateProfile);
                p.ClientUrl = "http://127.0.0.1:8450";
                p.ValidateProfile();
                new Wizard().Preview(args[0]);
                app.Shutdown();
                Console.WriteLine("OK - {0} contrôles",checks);
                return 0;
            } catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
        }
    }
    internal partial class Wizard {
        // Les tests emploient les mêmes événements que les clics de l'opérateur.
        static void Click(Button button) { button.RaiseEvent(new RoutedEventArgs(Button.ClickEvent)); }
        public void Preview(string path) {
            Snapshot(path,"01-composants");
            Click((Button)body.Children[1]);
            Tests.Expect(profile.Mode=="client","poste");
            Click(next);
            Tests.Expect(step==1,"connexion");
            profile.ClientUrl="https://stock.example.org:8450";
            Display();
            Snapshot(path,"02-connexion");
            Click(previous);
            Click((Button)body.Children[2]);
            Tests.Expect(profile.Mode=="server","serveur");
            Click(next);
            Snapshot(path,"03-essai");
            Click((Button)body.Children[1]);
            Click(next);
            Tests.Expect(step==1 && Find<Border>("ErrorBox").Visibility==Visibility.Visible,"refus nom vide");
            profile.Company="Ateliers Horizon";
            profile.CreateSite=true;
            profile.Site="S01"; profile.SiteName="Dépôt central";
            profile.Zone="Z01"; profile.ZoneName="Réserve";
            profile.Unit="carton";
            Display();
            Snapshot(path,"04-entreprise");
            Click(next);
            Tests.Expect(step==2,"configuration du serveur");
            profile.Domain="stock.example.org"; profile.User="responsable";
            Display();
            Snapshot(path,"05-reseau");
            Snapshot(path,"06-petit-ecran",790,490);
            step=Last;
            profile.Folder=@"C:\Stock\Ateliers";
            folderChosen=true;
            Display();
            Tests.Expect(!next.IsEnabled,"licence obligatoire");
            Snapshot(path,"07-recapitulatif");
            var licence=(CheckBox)body.Children[body.Children.Count-1];
            licence.IsChecked=true;
            licence.RaiseEvent(new RoutedEventArgs(CheckBox.ClickEvent));
            Tests.Expect(accepted && next.IsEnabled,"acceptation licence");
            Finished();
            Snapshot(path,"08-fin");
        }
        // Le rendu hors écran fonctionne aussi sur les machines de compilation
        // sans interaction avec le bureau de l'utilisateur.
        void Snapshot(string directory,string page,int width=1040,int height=680) {
            var surface = Find<Grid>("Root");
            surface.Measure(new Size(width,height));
            surface.Arrange(new Rect(0,0,width,height));
            surface.UpdateLayout();
            var point=next.TranslatePoint(new Point(0,0),surface);
            Tests.Expect(point.X>=0 && point.Y>0 && point.Y+next.ActualHeight<=height+1 && point.X+next.ActualWidth<=width+1,"Bouton hors cadre "+page);
            var shot = new RenderTargetBitmap(width,height,96,96,PixelFormats.Pbgra32);
            shot.Render(surface);
            var png = new PngBitmapEncoder();
            png.Frames.Add(BitmapFrame.Create(shot));
            using (var stream = File.Create(Path.Combine(directory,page+".png"))) png.Save(stream);
        }
    }
}
