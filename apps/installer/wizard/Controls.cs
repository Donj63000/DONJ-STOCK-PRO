// Je regroupe les contrôles pour donner à chaque page la même navigation
// clavier et la même hiérarchie. Les choix sont libellés, même sans couleurs.
using System;
using System.IO;
using System.Reflection;
using System.Windows;
using System.Windows.Automation;
using System.Windows.Controls;
using System.Windows.Media;
using System.Windows.Media.Imaging;

namespace Donj.Setup {
    internal partial class Wizard {
        readonly Window window;
        readonly StackPanel body;
        readonly Button next, previous, cancel;
        static Brush Ink(string code) { return (Brush)new BrushConverter().ConvertFromString(code); }
        T Find<T>(string name) where T : class { return window.FindName(name) as T; }
        static Stream Resource(string name) { return Assembly.GetExecutingAssembly().GetManifestResourceStream(name); }
        static BitmapImage ImageFrom(string name) {
            var result = new BitmapImage();
            using (var stream = Resource(name)) {
                result.BeginInit();
                result.CacheOption = BitmapCacheOption.OnLoad;
                result.StreamSource = stream;
                result.EndInit();
            }
            result.Freeze();
            return result;
        }
        static TextBlock Text(string text, double size, string color, bool bold) {
            return new TextBlock { Text = text, Foreground = Ink(color), FontSize = size, TextWrapping = TextWrapping.Wrap, FontWeight = bold ? FontWeights.SemiBold : FontWeights.Normal };
        }
        static T Add<T>(Panel parent, T item) where T : UIElement { parent.Children.Add(item); return item; }

        void Page(string heading, string sub, string kicker, string legend, bool network) {
            Find<TextBlock>("Heading").Text = heading;
            Find<TextBlock>("Subheading").Text = sub;
            Find<TextBlock>("Eyebrow").Text = kicker;
            Find<TextBlock>("Legend").Text = legend;
            Find<Image>("Art").Source = network ? serverArt : warehouseArt;
        }
        void Error(string message) {
            Find<TextBlock>("ErrorText").Text = message;
            Find<Border>("ErrorBox").Visibility = String.IsNullOrEmpty(message) ? Visibility.Collapsed : Visibility.Visible;
        }
        // La carte entière est activable, y compris au clavier avec Espace.
        void Option(string glyph, string title, string description, bool selected, Action choose) {
            var row = Add(body, new Button { HorizontalContentAlignment = HorizontalAlignment.Stretch, MinHeight = step==0 ? 83 : 72,
                Background = Ink(selected ? "#EBF8F3" : "#FFFFFF"), BorderBrush = Ink(selected ? "#167B63" : "#D4DEDB"),
                Padding = new Thickness(15,10,16,10), Margin = new Thickness(0,0,0,11) });
            var box = new DockPanel();
            var icon = new Border { Width=42, Height=42, CornerRadius=new CornerRadius(10), Background=Ink(selected ? "#134D40" : "#F0F5F3"),
                Margin=new Thickness(0,0,15,0), VerticalAlignment=VerticalAlignment.Center };
            var image = Text(glyph,21,selected ? "#FFFFFF" : "#315A50",false);
            image.FontFamily = new FontFamily("Segoe MDL2 Assets");
            image.HorizontalAlignment=HorizontalAlignment.Center; image.VerticalAlignment=VerticalAlignment.Center;
            icon.Child=image; box.Children.Add(icon);
            var mark = new Border { CornerRadius=new CornerRadius(10), Width=18, Height=18,
                VerticalAlignment=VerticalAlignment.Center, BorderThickness=new Thickness(selected ? 5 : 1.5),
                BorderBrush=Ink(selected ? "#137A61" : "#A0B4AF"), Background=Brushes.White, Margin=new Thickness(13,0,0,0) };
            DockPanel.SetDock(mark,Dock.Right); box.Children.Add(mark);
            var words = Add(box,new StackPanel {VerticalAlignment=VerticalAlignment.Center});
            Add(words,Text(title,16,"#122F2A",true));
            Add(words,Text(description,13.5,"#516761",false)).Margin=new Thickness(0,4,0,0);
            row.Content=box;
            AutomationProperties.SetName(row, title + (selected ? " sélectionné" : ""));
            AutomationProperties.SetHelpText(row, description);
            row.Click += delegate {
                Error(null);
                int index=body.Children.IndexOf(row);
                choose();
                if (index >= 0 && index < body.Children.Count && body.Children[index] is Button)
                    ((Button)body.Children[index]).Focus();
            };
        }
        void Tip(string text) {
            Add(body,new Border { Background=Ink("#F1F6F4"), CornerRadius=new CornerRadius(9), Padding=new Thickness(14,11,14,11),
                Child=Text(text,13,"#3B5E54",false),Margin=new Thickness(0,4,0,9) });
        }
        void Check(string text, bool current, Action<bool> set) {
            var check=Add(body,new CheckBox { Content=Text(text,14,"#183F36",false), IsChecked=current, Margin=new Thickness(1,6,0,9) });
            AutomationProperties.SetName(check,text);
            check.Click += delegate { set(check.IsChecked == true); };
        }
        Button Secondary(string label, Action click) {
            var b=Add(body,new Button { Content=label, HorizontalAlignment=HorizontalAlignment.Left, Margin=new Thickness(0,0,0,8), MinHeight=33, Padding=new Thickness(12,5,12,5), FontSize=13 });
            b.Click+=delegate {click();}; return b;
        }

        // Les largeurs suivent la fenêtre et les libellés restent distincts des valeurs.
        StackPanel[] Pair(double fraction) {
            var grid = Add(body,new Grid());
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width=new GridLength(fraction,GridUnitType.Star) });
            grid.ColumnDefinitions.Add(new ColumnDefinition { Width=new GridLength(1-fraction,GridUnitType.Star) });
            var left=Add(grid,new StackPanel {Margin=new Thickness(0,0,8,0)});
            var right=Add(grid,new StackPanel {Margin=new Thickness(8,0,0,0)});
            Grid.SetColumn(right,1);
            return new []{left,right};
        }
        void Field(Panel parent, string label, string value, Action<string> change, bool secret = false, int limit = 160) {
            Add(parent,Text(label,13,"#1C3A34",true)).Margin=new Thickness(0,0,0,6);
            Control input;
            if (secret) {
                var field=new PasswordBox { Password=value, MaxLength=limit };
                field.PasswordChanged+=delegate { change(field.Password); };
                input=field;
            } else {
                var field=new TextBox { Text=value, MaxLength=limit };
                field.TextChanged+=delegate {change(field.Text);};
                input=field;
            }
            input.BorderThickness=new Thickness(0); input.Background=Brushes.Transparent;
            input.FontSize=14; input.VerticalContentAlignment=VerticalAlignment.Center;
            input.Foreground=Ink("#0C3029"); input.Padding=new Thickness(9,4,9,4);
            var outline=Add(parent,new Border {Child=input, Height=38,BorderBrush=Ink("#B4C7C1"),CornerRadius=new CornerRadius(7),
                BorderThickness=new Thickness(1),Margin=new Thickness(0,0,0,9)});
            input.GotKeyboardFocus+=delegate {outline.BorderBrush=Ink("#0F8469");};
            input.LostKeyboardFocus+=delegate {outline.BorderBrush=Ink("#B4C7C1");};
            AutomationProperties.SetName(input,label);
        }
        void Summary(string key,string value) {
            var row=Pair(0.31);
            Add(row[0],Text(key,13.5,"#59716A",false)).Margin=new Thickness(0,3,0,5);
            Add(row[1],Text(value,13.5,"#123F34",true)).Margin=new Thickness(0,3,0,5);
        }
    }
}
