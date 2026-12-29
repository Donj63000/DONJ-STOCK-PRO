# Je dessine le monogramme DONJ en plusieurs tailles pour que le point
# rouge et le D restent lisibles dans le menu Démarrer et près de l'horloge.
param([Parameter(Mandatory)][string]$Path)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$sizes = @(16, 24, 32, 48, 64, 128, 256)
$writer = [IO.BinaryWriter]::new([IO.File]::Open($Path,[IO.FileMode]::CreateNew))
$images = [Collections.Generic.List[byte[]]]::new()
try {
    $writer.Write([uint16]0)
    $writer.Write([uint16]1)
    $writer.Write([uint16]$sizes.Count)
    $offset = 6 + 16 * $sizes.Count
    foreach ($size in $sizes) {
        $bitmap = [Drawing.Bitmap]::new($size,$size)
        $canvas = [Drawing.Graphics]::FromImage($bitmap)
        $png = [IO.MemoryStream]::new()
        $black = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(12,21,23))
        $red = [Drawing.SolidBrush]::new([Drawing.Color]::FromArgb(255,52,66))
        $box = [Drawing.Drawing2D.GraphicsPath]::new()
        try {
            $canvas.SmoothingMode = 'AntiAlias'
            $canvas.ScaleTransform($size/100,$size/100)
            $box.AddArc(0,0,36,36,180,90)
            $box.AddArc(64,0,36,36,270,90)
            $box.AddArc(64,64,36,36,0,90)
            $box.AddArc(0,64,36,36,90,90)
            $box.CloseFigure()
            $canvas.FillPath($black,$box)
            $canvas.FillEllipse([Drawing.Brushes]::White,14,21,58,58)
            $canvas.FillRectangle([Drawing.Brushes]::White,14,21,29,58)
            $canvas.FillEllipse($black,27,34,32,32)
            $canvas.FillRectangle($black,27,34,16,32)
            $canvas.FillRectangle([Drawing.Brushes]::White,33,40,9,20)
            $canvas.FillEllipse($red,72,65,15,15)
            $bitmap.Save($png,[Drawing.Imaging.ImageFormat]::Png)
            $images.Add($png.ToArray())
            $writer.Write([byte]($size%256))
            $writer.Write([byte]($size%256))
            $writer.Write([uint16]0)
            $writer.Write([uint16]1)
            $writer.Write([uint16]32)
            $writer.Write([uint32]$png.Length)
            $writer.Write([uint32]$offset)
            $offset += $png.Length
        } finally {
            $box.Dispose(); $black.Dispose(); $red.Dispose()
            $png.Dispose(); $canvas.Dispose(); $bitmap.Dispose()
        }
    }
    foreach ($image in $images) { $writer.Write($image) }
} finally { $writer.Dispose() }
