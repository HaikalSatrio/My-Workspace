# Membuat Workspace.exe di folder aplikasi. Jalankan: powershell -File launcher\build.ps1
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$root = Split-Path -Parent $here
$ico = Join-Path $here 'workspace.ico'

# Ikon: logo bintang toska di atas kotak gelap membulat.
function New-IconPng([int]$size) {
  $bmp = New-Object System.Drawing.Bitmap $size, $size
  $g = [System.Drawing.Graphics]::FromImage($bmp)
  $g.SmoothingMode = 'AntiAlias'
  $g.Clear([System.Drawing.Color]::Transparent)
  $r = [single]($size * 0.22)
  $s = [single]($size - 1)
  $path = New-Object System.Drawing.Drawing2D.GraphicsPath
  $path.AddArc(0, 0, $r * 2, $r * 2, 180, 90)
  $path.AddArc($s - $r * 2, 0, $r * 2, $r * 2, 270, 90)
  $path.AddArc($s - $r * 2, $s - $r * 2, $r * 2, $r * 2, 0, 90)
  $path.AddArc(0, $s - $r * 2, $r * 2, $r * 2, 90, 90)
  $path.CloseFigure()
  $g.FillPath((New-Object System.Drawing.SolidBrush ([System.Drawing.Color]::FromArgb(255, 20, 20, 22))), $path)
  $pen = New-Object System.Drawing.Pen ([System.Drawing.Color]::FromArgb(255, 144, 223, 211)), ([single]([Math]::Max(1.5, $size * 0.085)))
  $pen.StartCap = 'Round'; $pen.EndCap = 'Round'
  $c = $size / 2.0; $a = $size * 0.30; $d = $a * 0.72
  $g.DrawLine($pen, [single]$c, [single]($c - $a), [single]$c, [single]($c + $a))
  $g.DrawLine($pen, [single]($c - $a), [single]$c, [single]($c + $a), [single]$c)
  $g.DrawLine($pen, [single]($c - $d), [single]($c - $d), [single]($c + $d), [single]($c + $d))
  $g.DrawLine($pen, [single]($c - $d), [single]($c + $d), [single]($c + $d), [single]($c - $d))
  $g.Dispose()
  $ms = New-Object System.IO.MemoryStream
  $bmp.Save($ms, [System.Drawing.Imaging.ImageFormat]::Png)
  $bmp.Dispose()
  return ,$ms.ToArray()
}

$sizes = 16, 24, 32, 48, 64, 128, 256
$images = foreach ($n in $sizes) { ,(New-IconPng $n) }
$fs = [System.IO.File]::Create($ico)
$w = New-Object System.IO.BinaryWriter $fs
$w.Write([uint16]0); $w.Write([uint16]1); $w.Write([uint16]$sizes.Count)
$offset = 6 + 16 * $sizes.Count
for ($i = 0; $i -lt $sizes.Count; $i++) {
  $n = $sizes[$i]; $b = $images[$i]
  $w.Write([byte]($n % 256)); $w.Write([byte]($n % 256)); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([uint16]1); $w.Write([uint16]32); $w.Write([uint32]$b.Length); $w.Write([uint32]$offset)
  $offset += $b.Length
}
foreach ($b in $images) { $w.Write($b) }
$w.Close()

$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
if (-not (Test-Path $csc)) { $csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework\v4.0.30319\csc.exe' }
$out = Join-Path $root 'Workspace.exe'
& $csc /nologo /target:winexe /optimize+ "/win32icon:$ico" "/out:$out" /r:System.Windows.Forms.dll (Join-Path $here 'Workspace.cs')
if ($LASTEXITCODE -ne 0) { throw 'Kompilasi gagal' }
Write-Output "Selesai: $out"
